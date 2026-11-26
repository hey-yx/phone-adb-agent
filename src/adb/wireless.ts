export interface DeviceInfo {
  serial: string;
  state: string;
  model: string;
  product: string;
  transport_id: string;
  alternate_serials?: string[];
}

export interface MdnsServiceInfo {
  name: string;
  service: string;
  address: string;
  kind: "connect" | "pairing" | "other";
}

export interface DnsSdBrowseEntry {
  instanceName: string;
  serviceType: string;
  domain: string;
  interfaceIndex: string;
}

export function isWirelessSerial(serial: string): boolean {
  return serial.includes(":") || serial.includes("_adb-tls-connect") || serial.includes("_adb._tcp");
}

export function isMdnsAutoSerial(serial: string): boolean {
  return Boolean(serial && !serial.includes(":") && (serial.includes("_adb-tls-connect") || serial.includes("_adb._tcp")));
}

/** Extract hardware serial from mDNS transport name like `adb-NBHEPB5HRKPRYDL7-q6jgGj._adb-tls-connect._tcp`. */
export function extractMdnsHardwareSerial(serial: string): string | null {
  const match = /^adb-(.+)-[A-Za-z0-9]{6}\._adb(?:-tls-connect)?\._tcp$/.exec(serial.trim());
  return match?.[1] ?? null;
}

function devicePriorityScore(d: DeviceInfo): number {
  let score = 0;
  if (d.state === "device") score += 1000;
  if (!isWirelessSerial(d.serial)) score += 200;
  else if (d.serial.includes(":")) score += 100;
  const tid = Number(d.transport_id);
  if (Number.isFinite(tid)) score += tid;
  return score;
}

/**
 * Collapses duplicate ADB transports pointing to the same physical device
 * (e.g. USB + `192.168.1.2:37707` + `adb-SERIAL-..._adb-tls-connect._tcp`).
 */
export function deduplicateDevices(
  devices: DeviceInfo[],
  hardwareSerialMap?: Map<string, string>,
): DeviceInfo[] {
  const deviceGroups = new Map<string, DeviceInfo[]>();
  const result: Array<{ kind: "direct"; device: DeviceInfo } | { kind: "group"; hwKey: string }> = [];

  for (const d of devices) {
    const hwKey =
      hardwareSerialMap?.get(d.serial) ||
      extractMdnsHardwareSerial(d.serial) ||
      (!isWirelessSerial(d.serial) ? d.serial : "");
    if (!hwKey) {
      result.push({ kind: "direct", device: d });
      continue;
    }
    let group = deviceGroups.get(hwKey);
    if (!group) {
      group = [];
      deviceGroups.set(hwKey, group);
      result.push({ kind: "group", hwKey });
    }
    group.push(d);
  }

  return result.map((entry) => {
    if (entry.kind === "direct") return entry.device;
    const group = deviceGroups.get(entry.hwKey)!;
    if (group.length === 1) return group[0]!;
    const sorted = [...group].sort((a, b) => devicePriorityScore(b) - devicePriorityScore(a));
    const winner = sorted[0]!;
    const alternate_serials = sorted.slice(1).map((x) => x.serial);
    return { ...winner, alternate_serials };
  });
}

export function isAdbConnectFailure(output: string): boolean {
  return /(?:failed to connect|cannot connect|unable to connect|connection refused|no route to host|timed out|failed to authenticate|empty host name)/i.test(
    output,
  );
}

export function formatAdbConnectError(address: string, adbOutput: string): string {
  const portMatch = /:(\d+)$/.exec(address.trim());
  const port = portMatch ? Number(portMatch[1]) : null;
  if (port === null || port === 5555) {
    return `${adbOutput}。提示：Android 11+ 无线调试端口非 5555（请看手机「无线调试」页面显示的 IP:端口）；若首次连接此电脑，请先点击「使用配对码配对设备」完成一次配对。`;
  }
  return `${adbOutput}。提示：已按指定端口 ${port} 发起连接但未能建立调试会话。常见原因：1) 首次连接此电脑尚未配对（请先在手机点「使用配对码配对设备」，并在下方输入配对端口与 6 位配对码完成一次配对）；2) 手机无线调试开关重开后动态端口已变化，请重新扫描 mDNS 或核对当前端口；3) 局域网不可达、路由器 AP 隔离或代理/VPN 干扰。`;
}

export function classifyMdnsServiceKind(service: string): MdnsServiceInfo["kind"] {
  if (service.includes("tls-pairing")) return "pairing";
  if (service.includes("tls-connect") || service.includes("_adb._tcp")) return "connect";
  return "other";
}

export function parseMdnsServices(output: string): MdnsServiceInfo[] {
  const services: MdnsServiceInfo[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("List of discovered")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 3) continue;
    const name = parts[0] ?? "";
    const service = parts[1] ?? "";
    const address = parts[2] ?? "";
    if (!address.includes(":")) continue;
    services.push({ name, service, address, kind: classifyMdnsServiceKind(service) });
  }
  return services;
}

/** Parse `dns-sd -B` output into active service instances, applying Add/Rmv events in order. */
export function parseDnsSdBrowse(output: string): DnsSdBrowseEntry[] {
  const active = new Map<string, DnsSdBrowseEntry>();
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = /^\S+\s+(Add|Rmv)\s+\d+\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const [, action, interfaceIndex, domain, rawServiceType, rawInstance] = match;
    const serviceType = rawServiceType!.replace(/\.$/, "");
    const instanceName = rawInstance!.trim();
    const key = `${serviceType}\0${instanceName}`;
    if (action === "Rmv") {
      active.delete(key);
      continue;
    }
    active.set(key, {
      instanceName,
      serviceType,
      domain: domain!,
      interfaceIndex: interfaceIndex!,
    });
  }
  return [...active.values()];
}

/** Parse `dns-sd -L` output for target host, port, and interface index. */
export function parseDnsSdLookup(output: string): { host: string; port: number; interfaceIndex?: string } | null {
  for (const rawLine of output.split(/\r?\n/)) {
    const match = /can be reached at\s+(.+):(\d+)\s+\(interface\s+(\d+)\)/.exec(rawLine);
    if (!match) continue;
    const host = match[1]!.trim();
    const port = Number(match[2]);
    if (!host || !Number.isInteger(port) || port <= 0) continue;
    return { host, port, interfaceIndex: match[3] };
  }
  return null;
}

/** Parse `dns-sd -G v4` output, preferring the address on `preferredInterface`. */
export function parseDnsSdGetAddrInfo(output: string, preferredInterface?: string): string | null {
  let fallbackIp: string | null = null;
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = /^\S+\s+Add\s+\S+\s+(\d+)\s+\S+\s+(\d{1,3}(?:\.\d{1,3}){3})\s+\d+/.exec(line);
    if (!match) continue;
    const [, iface, ip] = match;
    if (!ip || ip === "0.0.0.0") continue;
    if (preferredInterface && iface === preferredInterface) return ip;
    if (!fallbackIp) fallbackIp = ip;
  }
  return fallbackIp;
}

export function parseAdbDevicesOutput(output: string): DeviceInfo[] {
  const devices: DeviceInfo[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("*") || line.startsWith("List of devices attached")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const serial = parts[0] ?? "";
    const state = parts[1] ?? "unknown";
    if (!serial || serial === "*") continue;
    const meta: Record<string, string> = {};
    for (const token of parts.slice(2)) {
      const idx = token.indexOf(":");
      if (idx > 0) {
        meta[token.slice(0, idx)] = token.slice(idx + 1);
      }
    }
    devices.push({
      serial,
      state,
      model: meta.model ?? "",
      product: meta.product ?? "",
      transport_id: meta.transport_id ?? "",
    });
  }
  return devices;
}
