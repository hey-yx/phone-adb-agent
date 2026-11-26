export interface PublicIpEndpoint {
  host: string;
  port: number;
  path: string;
  url: string;
}

export const PUBLIC_IP_ENDPOINTS: PublicIpEndpoint[] = [
  { host: "members.3322.org", port: 80, path: "/dyndns/getip", url: "http://members.3322.org/dyndns/getip" },
  { host: "myip.ipip.net", port: 80, path: "/", url: "https://myip.ipip.net" },
  { host: "ifconfig.me", port: 80, path: "/ip", url: "https://ifconfig.me/ip" },
  { host: "ident.me", port: 80, path: "/", url: "https://ident.me" },
  { host: "checkip.amazonaws.com", port: 80, path: "/", url: "https://checkip.amazonaws.com" },
  { host: "api.ipify.org", port: 80, path: "/", url: "https://api.ipify.org" },
];

function decodeChunkedHttpBody(rawBody: string): string {
  const buf = Buffer.from(rawBody, "utf8");
  const chunks: Buffer[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl === -1) break;
    const sizeToken = buf.subarray(pos, nl).toString("utf8").replace(/\r$/, "").split(";")[0]?.trim() ?? "";
    if (!/^[0-9a-fA-F]+$/.test(sizeToken)) return rawBody;
    const chunkSize = Number.parseInt(sizeToken, 16);
    if (chunkSize === 0) break;
    const start = nl + 1;
    const end = Math.min(buf.length, start + chunkSize);
    chunks.push(buf.subarray(start, end));
    pos = end;
    if (buf[pos] === 0x0d) pos += 1;
    if (buf[pos] === 0x0a) pos += 1;
  }
  return chunks.length > 0 ? Buffer.concat(chunks).toString("utf8") : rawBody;
}

/** Extracts a public IPv4/IPv6 address from plain-text or raw HTTP responses (e.g. from `curl` or `toybox nc`). */
export function extractPublicIpFromResponse(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let body = trimmed;
  if (/^HTTP\/\d(?:\.\d)?\s+/i.test(trimmed)) {
    const sepMatch = /\r?\n\r?\n/.exec(trimmed);
    if (!sepMatch || sepMatch.index === undefined) return null;
    const headers = trimmed.slice(0, sepMatch.index);
    const statusLine = headers.split(/\r?\n/, 1)[0] ?? "";
    if (!/^HTTP\/\d(?:\.\d)?\s+2\d\d\b/i.test(statusLine)) return null;
    body = trimmed.slice(sepMatch.index + sepMatch[0].length);
    if (/^transfer-encoding:\s*chunked\b/im.test(headers)) {
      body = decodeChunkedHttpBody(body);
    }
  }

  const ipv4Match =
    /(?:^|[^\d.])((?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})(?:$|[^\d.])/.exec(
      body,
    );
  if (ipv4Match?.[1]) {
    const ip = ipv4Match[1];
    if (ip !== "0.0.0.0" && !ip.startsWith("127.")) {
      return ip;
    }
  }

  const compact = body.trim();
  if (
    compact.length <= 64 &&
    compact.includes(":") &&
    !compact.includes(" ") &&
    /^[0-9a-fA-F:]+$/.test(compact) &&
    compact !== "::" &&
    compact !== "::1"
  ) {
    return compact;
  }

  return null;
}
