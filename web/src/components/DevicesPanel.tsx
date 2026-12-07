import { useRef, useState, type KeyboardEvent } from "react";
import { api, isWirelessDeviceSerial } from "../api/client";
import type { DeviceInfo, DevicePreflightReport, DeviceRunSummary, MdnsServiceInfo, TabId } from "../types";
import { MultiDeviceWall } from "./MultiDeviceWall";

interface DevicesPanelProps {
  visible: boolean;
  enterDir?: "next" | "prev";
  devices: DeviceInfo[];
  selectedSerial: string;
  onSelectDevice: (serial: string) => void;
  onSwitchTab: (tab: TabId) => void;
  onRefreshDevices: () => Promise<void>;
  onStopDevice: (serial: string) => Promise<void>;
  onConfirmDevice: (serial: string, approved: boolean) => Promise<void>;
  onNotify: (message: string, type?: "info" | "success" | "error") => void;
  wirelessAddr: string;
  setWirelessAddr: (v: string) => void;
  pairAddr: string;
  setPairAddr: (v: string) => void;
  mdnsServices: MdnsServiceInfo[];
  scanningMdns: boolean;
  mdnsError: string;
  onScanMdns: () => Promise<void>;
  runsBySerial?: Record<string, DeviceRunSummary>;
}

export function DevicesPanel({
  visible,
  enterDir,
  devices,
  selectedSerial,
  onSelectDevice,
  onSwitchTab,
  onRefreshDevices,
  onStopDevice,
  onConfirmDevice,
  onNotify,
  wirelessAddr,
  setWirelessAddr,
  pairAddr,
  setPairAddr,
  mdnsServices,
  scanningMdns,
  mdnsError,
  onScanMdns,
  runsBySerial,
}: DevicesPanelProps) {
  const [showWall, setShowWall] = useState(false);
  const [pairCode, setPairCode] = useState("");
  const [connectBusy, setConnectBusy] = useState(false);
  const [pairBusy, setPairBusy] = useState(false);
  const [rowBusy, setRowBusy] = useState<Record<string, boolean>>({});
  const [connectError, setConnectError] = useState("");
  const [pairError, setPairError] = useState("");
  const [shakeTarget, setShakeTarget] = useState<"wireless" | "pairAddr" | "pairCode" | null>(null);
  const pairCodeRef = useRef<HTMLInputElement | null>(null);

  const triggerShake = (target: "wireless" | "pairAddr" | "pairCode") => {
    setShakeTarget(null);
    requestAnimationFrame(() => setShakeTarget(target));
    setTimeout(() => setShakeTarget(null), 280);
  };

  const runPreflight = async (serial: string) => {
    const key = `pre:${serial}`;
    setRowBusy((prev) => ({ ...prev, [key]: true }));
    try {
      const rep = await api<DevicePreflightReport>(`/api/devices/${encodeURIComponent(serial)}/preflight`);
      const p = rep.profile;
      const osLabel = [
        p.brand || p.manufacturer,
        p.model,
        p.romOs || (p.androidRelease ? `Android ${p.androidRelease}` : ""),
      ]
        .filter(Boolean)
        .join(" · ");
      if (!rep.input_inject_ok) {
        onNotify(`${osLabel || serial} 触控权限受限：${rep.input_inject_error}`, "error");
        return;
      }
      if (!rep.screen_awake || !rep.screen_unlocked) {
        onNotify(`${osLabel || serial} 当前未亮屏或未解锁，建议解锁后再启动任务`, "info");
        return;
      }
      const imeTip =
        rep.adb_keyboard?.installed && rep.adb_keyboard?.enabled
          ? "中文输入就绪"
          : "ADBKeyBoard 未就绪（可点检测中文输入）";
      const sizeTip = rep.screen_size ? `${rep.screen_size.width}x${rep.screen_size.height}` : "";
      onNotify(
        `自检通过：${osLabel || serial}${sizeTip ? ` (${sizeTip})` : ""} · 模拟触控正常 · ${imeTip}`,
        "success",
      );
    } catch (err) {
      onNotify(`兼容性自检失败: ${(err as Error).message}`, "error");
    } finally {
      setRowBusy((prev) => ({ ...prev, [key]: false }));
    }
  };

  const checkAndSetupAdbKeyboard = async (serial: string) => {
    const key = `ime:${serial}`;
    setRowBusy((prev) => ({ ...prev, [key]: true }));
    try {
      const status = await api<{ installed: boolean; enabled: boolean }>(
        `/api/devices/${encodeURIComponent(serial)}/adb-keyboard`,
      );
      if (status.installed && status.enabled) {
        onNotify(`设备 ${serial} 已安装并启用 ADBKeyBoard，可正常输入中文`, "success");
        return;
      }
      onNotify(
        status.installed
          ? "检测到手机已安装 ADBKeyBoard 但未启用，正在自动启用…"
          : "未检测到 ADBKeyBoard，正在自动下载并推送安装到手机…",
        "info",
      );
      const res = await api<{ action_taken?: string }>(
        `/api/devices/${encodeURIComponent(serial)}/adb-keyboard/ensure`,
        { method: "POST" },
      );
      onNotify(
        res.action_taken === "installed_and_enabled"
          ? `已自动安装并启用 ADBKeyBoard（${serial}）`
          : `已自动启用 ADBKeyBoard（${serial}）`,
        "success",
      );
    } catch (err) {
      onNotify(`ADBKeyBoard 检查/安装失败: ${(err as Error).message}`, "error");
    } finally {
      setRowBusy((prev) => ({ ...prev, [key]: false }));
    }
  };

  const disconnectDevice = async (address: string) => {
    const key = `disc:${address}`;
    setRowBusy((prev) => ({ ...prev, [key]: true }));
    try {
      const res = await api<{ message?: string }>("/api/devices/disconnect", {
        method: "POST",
        body: JSON.stringify({ address }),
      });
      onNotify(res.message || `已断开 ${address}`, "info");
      await onRefreshDevices();
    } catch (err) {
      onNotify(`断开失败: ${(err as Error).message}`, "error");
    } finally {
      setRowBusy((prev) => ({ ...prev, [key]: false }));
    }
  };

  const reconnectDevice = async (address: string) => {
    const key = `reconn:${address}`;
    setRowBusy((prev) => ({ ...prev, [key]: true }));
    try {
      const res = await api<{ message?: string }>("/api/devices/reconnect", {
        method: "POST",
        body: JSON.stringify({ address }),
      });
      onSelectDevice(address);
      onNotify(res.message || `已重新接入 ${address}`, "success");
      await onRefreshDevices();
    } catch (err) {
      onNotify(`重新接入失败: ${(err as Error).message}`, "error");
    } finally {
      setRowBusy((prev) => ({ ...prev, [key]: false }));
    }
  };

  const connectWireless = async (overrideAddr?: string) => {
    const addr = (overrideAddr ?? wirelessAddr).trim();
    setConnectError("");
    if (!addr) {
      setConnectError("请输入 IP:端口，例如 192.168.1.2:44757");
      triggerShake("wireless");
      onNotify("请输入 IP:端口", "error");
      return;
    }
    setConnectBusy(true);
    try {
      const res = await api<{ message?: string }>("/api/devices/connect", {
        method: "POST",
        body: JSON.stringify({ address: addr }),
      });
      onNotify(res.message || "无线连接成功", "success");
      await onRefreshDevices();
    } catch (err) {
      const msg = (err as Error).message;
      setConnectError(msg);
      triggerShake("wireless");
      onNotify(`无线连接失败: ${msg}`, "error");
    } finally {
      setConnectBusy(false);
    }
  };

  const pairWireless = async () => {
    const addr = pairAddr.trim();
    const code = pairCode.trim();
    setPairError("");
    if (!addr) {
      setPairError("请输入手机「使用配对码配对设备」显示的 IP:端口");
      triggerShake("pairAddr");
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      setPairError("请输入 6 位数字配对码");
      triggerShake("pairCode");
      return;
    }
    setPairBusy(true);
    try {
      const res = await api<{ message?: string }>("/api/devices/pair", {
        method: "POST",
        body: JSON.stringify({ address: addr, code }),
      });
      onNotify(res.message || "无线配对成功，现在可以直接点击上方连接", "success");
      void onScanMdns();
    } catch (err) {
      const msg = (err as Error).message;
      setPairError(msg);
      triggerShake("pairCode");
      onNotify(`无线配对失败: ${msg}`, "error");
    } finally {
      setPairBusy(false);
    }
  };

  const handleWirelessKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void connectWireless();
    }
  };

  const handlePairCodeKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void pairWireless();
    }
  };

  return (
    <section
      className="tab-panel"
      id="panelDevices"
      role="tabpanel"
      aria-labelledby="tabDevices"
      hidden={!visible}
      data-enter={visible ? enterDir : undefined}
    >
      <div className="view-header">
        <div>
          <h1 className="view-title">设备连接与管理</h1>
          <p className="view-desc">
            插上 USB 数据线或使用同 Wi-Fi 无线调试即可连接手机；首次使用可先查看图文连接教程。
          </p>
        </div>
        <div className="btn-group">
          <a
            href="/docs/guide/connect-device"
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-sm btn-ghost"
          >
            连接教程 ↗
          </a>
          <button
            type="button"
            className={`btn btn-sm ${showWall ? "btn-primary" : "btn-secondary"}`}
            id="toggleWallBtn"
            onClick={() => setShowWall((v) => !v)}
          >
            {showWall ? "收起同屏墙" : "多机同屏墙"}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            id="scanMdnsBtn"
            disabled={scanningMdns}
            aria-busy={scanningMdns ? "true" : undefined}
            onClick={() => void onScanMdns()}
          >
            {scanningMdns && <span className="inline-spinner" aria-hidden="true" />}
            <span>{scanningMdns ? "扫描中…" : "扫描局域网设备"}</span>
          </button>
        </div>
      </div>

      {!devices.length && (
        <div className="device-quickstart-grid" aria-label="手机连接快速指引">
          <div className="device-quickstart-card">
            <div className="device-quickstart-head">
              <strong>方式一：USB 数据线直连（推荐）</strong>
              <span className="ev-tag finished">最稳定</span>
            </div>
            <p className="field-hint">
              1. 手机打开「设置 → 关于手机」，连续点击版本号 7 次开启开发者模式。<br />
              2. 进入「开发者选项 → 开启 USB 调试」，用数据线连接电脑并在手机上点「允许」。
            </p>
          </div>
          <div className="device-quickstart-card">
            <div className="device-quickstart-head">
              <strong>方式二：同 Wi-Fi 无线连接</strong>
              <span className="ev-tag">免插线</span>
            </div>
            <p className="field-hint">
              1. 确保手机和电脑连接同一 Wi-Fi，在手机「开发者选项」开启「无线调试」。<br />
              2. 点击右上角「扫描局域网设备」或按下方提示输入 IP、端口与 6 位配对码。
            </p>
          </div>
        </div>
      )}

      <MultiDeviceWall
        visible={visible && showWall}
        devices={devices}
        selectedSerial={selectedSerial}
        runsBySerial={runsBySerial}
        onSelectDevice={onSelectDevice}
        onSwitchTab={onSwitchTab}
        onStopDevice={onStopDevice}
        onConfirmDevice={onConfirmDevice}
        onNotify={onNotify}
      />

      <div className="table-scroll">
        <table className="bx-table" aria-label="已连接 Android 设备清单">
          <thead>
            <tr>
              <th scope="col">设备序列号 / 地址</th>
              <th scope="col">连接状态</th>
              <th scope="col">设备型号</th>
              <th scope="col">操作</th>
            </tr>
          </thead>
          <tbody id="deviceTableBody">
            {!devices.length ? (
              <tr className="row-empty">
                <td colSpan={4} className="table-empty-cell">
                  暂无已接入设备，请插入 USB 或在下方发起无线连接。
                </td>
              </tr>
            ) : (
              devices.map((d) => {
                const isSelected = d.serial === selectedSerial;
                return (
                  <tr key={d.serial}>
                    <td className="mono">
                      <div>{d.serial}</div>
                      {Array.isArray(d.alternate_serials) && d.alternate_serials.length > 0 && (
                        <div className="trace-thought">{`已自动合并同机连接: ${d.alternate_serials.join(", ")}`}</div>
                      )}
                    </td>
                    <td>
                      <span className={`ev-tag ${d.state === "device" ? "finished" : "interrupted"}`}>
                        {d.state === "disconnected" ? "已断开" : d.state}
                      </span>
                      {runsBySerial?.[d.serial]?.running && (
                        <span className="ev-tag step" style={{ marginLeft: "6px" }}>
                          {`运行中 #${runsBySerial[d.serial]!.total_steps}`}
                        </span>
                      )}
                    </td>
                    <td>{d.model || "未上报型号"}</td>
                    <td>
                      <div className="btn-group">
                        {d.state === "disconnected" ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            disabled={Boolean(rowBusy[`reconn:${d.serial}`])}
                            aria-busy={rowBusy[`reconn:${d.serial}`] ? "true" : undefined}
                            onClick={() => void reconnectDevice(d.serial)}
                          >
                            {rowBusy[`reconn:${d.serial}`] && <span className="inline-spinner" aria-hidden="true" />}
                            <span>{rowBusy[`reconn:${d.serial}`] ? "接入中…" : "重新接入"}</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            className={isSelected ? "btn btn-sm btn-primary" : "btn btn-sm btn-secondary"}
                            onClick={() => {
                              onSelectDevice(d.serial);
                              onSwitchTab("console");
                            }}
                          >
                            {isSelected ? "当前使用" : "设为当前"}
                          </button>
                        )}
                        {d.state === "device" && (
                          <>
                            <button
                              type="button"
                              className="btn btn-sm btn-secondary"
                              disabled={Boolean(rowBusy[`pre:${d.serial}`])}
                              aria-busy={rowBusy[`pre:${d.serial}`] ? "true" : undefined}
                              onClick={() => void runPreflight(d.serial)}
                            >
                              {rowBusy[`pre:${d.serial}`] && <span className="inline-spinner" aria-hidden="true" />}
                              <span>{rowBusy[`pre:${d.serial}`] ? "自检中…" : "连接自检"}</span>
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm btn-secondary"
                              disabled={Boolean(rowBusy[`ime:${d.serial}`])}
                              aria-busy={rowBusy[`ime:${d.serial}`] ? "true" : undefined}
                              onClick={() => void checkAndSetupAdbKeyboard(d.serial)}
                            >
                              {rowBusy[`ime:${d.serial}`] && <span className="inline-spinner" aria-hidden="true" />}
                              <span>{rowBusy[`ime:${d.serial}`] ? "配置中…" : "中文输入配置"}</span>
                            </button>
                          </>
                        )}
                        {d.state !== "disconnected" && isWirelessDeviceSerial(d.serial) && (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost-muted"
                            disabled={Boolean(rowBusy[`disc:${d.serial}`])}
                            aria-busy={rowBusy[`disc:${d.serial}`] ? "true" : undefined}
                            onClick={() => void disconnectDevice(d.serial)}
                          >
                            {rowBusy[`disc:${d.serial}`] && <span className="inline-spinner" aria-hidden="true" />}
                            <span>{rowBusy[`disc:${d.serial}`] ? "断开中…" : "断开"}</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="split-grid-2">
        <div className="grid-pane">
          <h2 className="section-head">
            <span>局域网自动发现</span>
          </h2>
          <span className="field-hint">
            手机开启「开发者选项 → 无线调试」并与电脑连在同一个 Wi-Fi 时，可自动扫描出连接与配对端口。
          </span>
          <div className="mdns-list" id="mdnsList">
            {scanningMdns ? (
              <div className="mdns-row">
                <span className="field-hint mdns-scanning-row">
                  <span className="inline-spinner" aria-hidden="true" />
                  <span>正在扫描局域网无线调试设备…</span>
                </span>
              </div>
            ) : mdnsError ? (
              <div className="mdns-row">
                <span className="field-hint">{`扫描失败: ${mdnsError}`}</span>
              </div>
            ) : !mdnsServices.length ? (
              <div className="mdns-row">
                <span className="field-hint">
                  暂未发现 mDNS 设备（请确认手机「无线调试」开关已打开且与本机同处一个 Wi-Fi）
                </span>
              </div>
            ) : (
              mdnsServices.map((svc) => {
                const alreadyConnected = devices.some(
                  (d) =>
                    d.state === "device" &&
                    (d.serial === svc.address ||
                      (Array.isArray(d.alternate_serials) && d.alternate_serials.includes(svc.address))),
                );
                return (
                  <div key={`${svc.kind}:${svc.address}`} className="mdns-row">
                    <div className="mdns-meta">
                      <span className="mdns-addr mono">{svc.address}</span>
                      <span className="mdns-kind">
                        {svc.kind === "pairing"
                          ? "配对服务 (_adb-tls-pairing)"
                          : "无线调试端口 (_adb-tls-connect)"}
                      </span>
                    </div>
                    {svc.kind === "pairing" ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        onClick={() => {
                          setPairAddr(svc.address);
                          pairCodeRef.current?.focus();
                        }}
                      >
                        填入配对
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={alreadyConnected ? "btn btn-sm btn-secondary" : "btn btn-sm btn-primary"}
                        disabled={alreadyConnected}
                        onClick={() => {
                          setWirelessAddr(svc.address);
                          void connectWireless(svc.address);
                        }}
                      >
                        {alreadyConnected ? "已连接" : "立即连接"}
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="grid-pane">
          <h2 className="section-head">手动无线连接与配对</h2>

          <label className="field">
            <span className="field-label">1. 连接地址（Android 11+ 填「无线调试」页面显示的动态端口）</span>
            <div className="input-row">
              <span className="field-control">
                <input
                  id="wirelessAddr"
                  className={`input mono${connectError ? " is-error" : ""}${shakeTarget === "wireless" ? " is-shaking" : ""}`}
                  type="text"
                  placeholder="192.168.1.2:44757"
                  value={wirelessAddr}
                  onChange={(e) => {
                    setConnectError("");
                    setWirelessAddr(e.target.value);
                  }}
                  onKeyDown={handleWirelessKeyDown}
                />
              </span>
              <button
                type="button"
                className="btn btn-primary"
                id="connectWirelessBtn"
                disabled={connectBusy}
                aria-busy={connectBusy ? "true" : undefined}
                onClick={() => void connectWireless()}
              >
                {connectBusy && <span className="inline-spinner" aria-hidden="true" />}
                <span>{connectBusy ? "连接中…" : "连接"}</span>
              </button>
            </div>
            {connectError && (
              <span className="field-error" id="wirelessConnectError" role="alert">
                {connectError}
              </span>
            )}
          </label>

          <div className="field">
            <span className="field-label">2. 首次连接这台电脑？使用 Android 11+ 六位配对码配对</span>
            <span className="field-hint">
              在手机「无线调试 → 使用配对码配对设备」弹窗中读取配对 IP:端口 与 6 位数字配对码。
            </span>
          </div>

          <div className="field-grid-2">
            <label className="field">
              <span className="field-label">配对 IP:端口</span>
              <span className="field-control">
                <input
                  id="pairAddr"
                  className={`input mono${pairError ? " is-error" : ""}${shakeTarget === "pairAddr" ? " is-shaking" : ""}`}
                  type="text"
                  placeholder="192.168.1.2:37123"
                  value={pairAddr}
                  onChange={(e) => {
                    setPairError("");
                    setPairAddr(e.target.value);
                  }}
                />
              </span>
            </label>
            <label className="field">
              <span className="field-label">6 位配对码</span>
              <span className="field-control">
                <input
                  ref={pairCodeRef}
                  id="pairCode"
                  className={`input mono tabular${pairError ? " is-error" : ""}${shakeTarget === "pairCode" ? " is-shaking" : ""}`}
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="123456"
                  value={pairCode}
                  onChange={(e) => {
                    setPairError("");
                    setPairCode(e.target.value);
                  }}
                  onKeyDown={handlePairCodeKeyDown}
                />
              </span>
            </label>
          </div>

          <div className="input-row">
            <button
              type="button"
              className="btn btn-secondary"
              id="pairWirelessBtn"
              disabled={pairBusy}
              aria-busy={pairBusy ? "true" : undefined}
              onClick={() => void pairWireless()}
            >
              {pairBusy && <span className="inline-spinner" aria-hidden="true" />}
              <span>{pairBusy ? "配对中…" : "执行配对"}</span>
            </button>
            <span className="field-hint">配对完成后再点击上方「连接」</span>
          </div>
          {pairError && (
            <span className="field-error" id="pairError" role="alert">
              {pairError}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
