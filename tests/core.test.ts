import { describe, expect, test } from "bun:test";
import sharp from "sharp";

import {
  ADBController,
  classifyAndroidVendor,
  deduplicateDevices,
  escapeAdbAsciiInput,
  extractAppPackage,
  extractMdnsHardwareSerial,
  extractPublicIpFromResponse,
  formatAdbConnectError,
  formatAdbInputError,
  formatAdbInstallError,
  isAdbConnectFailure,
  isAdbKeyboardReady,
  isDeviceDisconnectedError,
  isMdnsAutoSerial,
  isWirelessSerial,
  parseAdbDevicesOutput,
  parseAdbKeyboardStatus,
  parseCurrentAppOutput,
  parseDeviceProfile,
  parseDnsSdBrowse,
  parseDnsSdGetAddrInfo,
  parseDnsSdLookup,
  parseLaunchAppTarget,
  parseMdnsServices,
  parsePmUsersOutput,
  parseResolvedActivityComponent,
  parseScreenAwake,
  resolveAppPackageAlias,
} from "../src/adb";
import {
  inferLaunchAppQuery,
  normalizeCollectedPayload,
  normalizeCollectedPayloads,
  normSwipeToPixels,
  normToPixel,
  orientScreenSize,
  parseActionJson,
  PhoneAgentRunner,
  summarizeCollectedPayload,
  UiTreeCircuitBreaker,
} from "../src/agent";
import { VlmConcurrencyLimiter } from "../src/agent-manager";
import { AppDatabase } from "../src/db";
import { app, createApp } from "../src/index";
import {
  computeScreenSignatureFromSharp,
  DEFAULT_SAFETY_CONFIG,
  detectSensitiveReason,
  isSensitiveAction,
  SafetyMonitor,
} from "../src/safety";
import { extractJpegFrames, normalizeStreamOptions } from "../src/scrcpy-stream";
import {
  encodeInjectKeycode,
  encodeInjectTouchEvent,
  encodeWsJpegPacket,
  encodeWsVideoPacket,
  extractH264CodecString,
  extractH264SpsDimensions,
  SCRCPY_CODEC_H264,
  ScrcpyVideoParser,
  SC_KEY_ACTION_DOWN,
  SC_TOUCH_ACTION_DOWN,
  SC_TOUCH_ACTION_UP,
  WS_FRAME_KIND_JPEG,
  WS_FRAME_KIND_VIDEO,
  WS_VIDEO_FLAG_CONFIG,
  WS_VIDEO_FLAG_KEY,
} from "../src/scrcpy-protocol";
import { ScrcpyStreamManager } from "../src/scrcpy-stream";
import { buildUiTreeDigest, formatUiTreeForPrompt, parseUiBounds, parseUiHierarchyXml } from "../src/ui-tree";

async function makePng(r = 120, g = 130, b = 140): Promise<Buffer> {
  return sharp({
    create: { width: 64, height: 64, channels: 3, background: { r, g, b } },
  })
    .png()
    .toBuffer();
}

describe("Agent core helpers", () => {
  test("normToPixel scales and clamps coordinates", () => {
    expect(normToPixel(500, 500, 1080, 2400)).toEqual({ x: 540, y: 1200 });
    expect(normToPixel(0, 0, 1080, 2400)).toEqual({ x: 0, y: 0 });
    expect(normToPixel(1200, -50, 1080, 2400)).toEqual({ x: 1079, y: 0 });
  });

  test("parseActionJson extracts fenced JSON and strips <think> tags", () => {
    const raw = '```json\n{"thought": "点击搜索", "action": "tap", "x": 300, "y": 150}\n```';
    const parsed = parseActionJson(raw);
    expect(parsed.action).toBe("tap");
    expect(parsed.x).toBe(300);

    const withThink =
      '<think>考虑界面 {a: 1} 结构</think>\n```json\n{"thought": "点击 {搜索}", "action": "tap", "element_id": 2}\n```';
    const parsedThink = parseActionJson(withThink);
    expect(parsedThink.action).toBe("tap");
    expect(parsedThink.element_id).toBe(2);
    expect(parsedThink.thought).toBe("点击 {搜索}");

    expect(() => parseActionJson('{"thought": "no action"}')).toThrow();
  });
});

describe("SafetyMonitor", () => {
  test("triggers maxSteps and manual stop", () => {
    const mon = new SafetyMonitor({ ...DEFAULT_SAFETY_CONFIG, maxSteps: 3 });
    expect(mon.checkBeforeStep(1, false)).toBeNull();
    expect(mon.checkBeforeStep(4, false)).not.toBeNull();
    expect(mon.checkBeforeStep(1, true)).not.toBeNull();
  });

  test("triggers timeout", async () => {
    const mon = new SafetyMonitor({ ...DEFAULT_SAFETY_CONFIG, maxDurationSec: 0.05 });
    await Bun.sleep(70);
    const msg = mon.checkBeforeStep(1, false);
    expect(msg).not.toBeNull();
    expect(msg).toContain("超时");
  });

  test("detects stuck identical screens", async () => {
    const mon = new SafetyMonitor({ ...DEFAULT_SAFETY_CONFIG, maxSameScreen: 3 });
    const png = await makePng(50, 50, 50);
    expect(await mon.recordScreen(png)).toBeNull();
    expect(await mon.recordScreen(png)).toBeNull();
    const msg = await mon.recordScreen(png);
    expect(msg).not.toBeNull();
    expect(msg).toContain("无变化");
  });

  test("detects repeated actions and consecutive errors", () => {
    const mon = new SafetyMonitor({ ...DEFAULT_SAFETY_CONFIG, maxConsecutiveErrors: 2 });
    for (let i = 0; i < 3; i++) {
      expect(mon.recordAction("tap:500:500:")).toBeNull();
    }
    expect(mon.recordAction("tap:500:500:")).not.toBeNull();

    expect(mon.recordError("err1")).toBeNull();
    expect(mon.recordError("err2")).not.toBeNull();
  });

  test("detects sensitive keywords", () => {
    expect(isSensitiveAction("点击确认订单并支付", "")).toBe("支付");
    expect(isSensitiveAction("点击搜索框", "露营")).toBeNull();
  });
});

describe("ADB wireless helpers", () => {
  test("parseMdnsServices parses tls-connect and tls-pairing entries", () => {
    const raw = [
      "List of discovered mdns services",
      "adb-NBHEPB5HRKPRYDL7-q6jgGj\t_adb-tls-connect._tcp\t192.168.1.2:44757",
      "adb-NBHEPB5HRKPRYDL7-pair\t_adb-tls-pairing._tcp\t192.168.1.2:37123",
    ].join("\n");
    expect(parseMdnsServices(raw)).toEqual([
      {
        name: "adb-NBHEPB5HRKPRYDL7-q6jgGj",
        service: "_adb-tls-connect._tcp",
        address: "192.168.1.2:44757",
        kind: "connect",
      },
      {
        name: "adb-NBHEPB5HRKPRYDL7-pair",
        service: "_adb-tls-pairing._tcp",
        address: "192.168.1.2:37123",
        kind: "pairing",
      },
    ]);
  });

  test("isAdbConnectFailure detects failed connect stdout", () => {
    expect(isAdbConnectFailure("failed to connect to 192.168.1.2:5555")).toBe(true);
    expect(isAdbConnectFailure("cannot connect to 192.168.1.2:44757: Connection refused")).toBe(true);
    expect(isAdbConnectFailure("connected to 192.168.1.2:44757")).toBe(false);
  });

  test("formatAdbConnectError tailors hint based on whether a custom port was provided", () => {
    const msg5555 = formatAdbConnectError("192.168.1.2", "failed to connect to 192.168.1.2:5555");
    expect(msg5555).toContain("非 5555");

    const msgCustom = formatAdbConnectError("192.168.1.2:44757", "failed to connect to 192.168.1.2:44757");
    expect(msgCustom).toContain("44757");
    expect(msgCustom).not.toContain("非 5555");
    expect(msgCustom).toContain("使用配对码配对设备");
  });

  test("dns-sd parsers handle browse, lookup, and IPv4 resolution output", () => {
    const browseRaw = [
      "Browsing for _adb-tls-connect._tcp.local.",
      "Timestamp     A/R    Flags  if Domain               Service Type         Instance Name",
      "11:28:46.130  Add        2  14 local.               _adb-tls-connect._tcp. adb-NBHEPB5HRKPRYDL7-q6jgGj",
      "11:28:46.200  Add        2  14 local.               _adb-tls-pairing._tcp. adb-PAIRING-123",
      "11:28:46.300  Rmv        0  14 local.               _adb-tls-pairing._tcp. adb-PAIRING-123",
    ].join("\n");
    expect(parseDnsSdBrowse(browseRaw)).toEqual([
      {
        instanceName: "adb-NBHEPB5HRKPRYDL7-q6jgGj",
        serviceType: "_adb-tls-connect._tcp",
        domain: "local.",
        interfaceIndex: "14",
      },
    ]);

    const lookupRaw = [
      "Lookup adb-NBHEPB5HRKPRYDL7-q6jgGj._adb-tls-connect._tcp.local.",
      "11:29:02.158  adb-NBHEPB5HRKPRYDL7-q6jgGj._adb-tls-connect._tcp.local. can be reached at Android.local.:46625 (interface 14)",
      " api=36 name=PKB110 v=1",
    ].join("\n");
    expect(parseDnsSdLookup(lookupRaw)).toEqual({
      host: "Android.local.",
      port: 46625,
      interfaceIndex: "14",
    });

    const addrRaw = [
      "Timestamp     A/R  Flags         IF  Hostname                               Address                                      TTL",
      "11:29:11.078  Add  40000002      10  Android.local.                         10.0.0.5                                     120",
      "11:29:11.078  Add  40000002      14  Android.local.                         192.168.1.2                                  120",
    ].join("\n");
    expect(parseDnsSdGetAddrInfo(addrRaw, "14")).toBe("192.168.1.2");
    expect(parseDnsSdGetAddrInfo(addrRaw)).toBe("10.0.0.5");
  });

  test("deduplicateDevices merges IP:port and mDNS transports for the same phone", () => {
    expect(isWirelessSerial("192.168.1.2:37707")).toBe(true);
    expect(isWirelessSerial("adb-NBHEPB5HRKPRYDL7-q6jgGj._adb-tls-connect._tcp")).toBe(true);
    expect(isWirelessSerial("NBHEPB5HRKPRYDL7")).toBe(false);
    expect(extractMdnsHardwareSerial("adb-NBHEPB5HRKPRYDL7-q6jgGj._adb-tls-connect._tcp")).toBe(
      "NBHEPB5HRKPRYDL7",
    );

    const devices = [
      {
        serial: "192.168.1.2:37707",
        state: "device",
        model: "PKB110",
        product: "PKB110",
        transport_id: "9",
      },
      {
        serial: "adb-NBHEPB5HRKPRYDL7-q6jgGj._adb-tls-connect._tcp",
        state: "device",
        model: "PKB110",
        product: "PKB110",
        transport_id: "8",
      },
      {
        serial: "USB123456",
        state: "device",
        model: "Pixel",
        product: "Pixel",
        transport_id: "1",
      },
    ];
    const hwMap = new Map<string, string>([
      ["192.168.1.2:37707", "NBHEPB5HRKPRYDL7"],
      ["adb-NBHEPB5HRKPRYDL7-q6jgGj._adb-tls-connect._tcp", "NBHEPB5HRKPRYDL7"],
    ]);

    const merged = deduplicateDevices(devices, hwMap);
    expect(merged.length).toBe(2);
    expect(merged[0]?.serial).toBe("192.168.1.2:37707");
    expect(merged[0]?.alternate_serials).toEqual([
      "adb-NBHEPB5HRKPRYDL7-q6jgGj._adb-tls-connect._tcp",
    ]);
    expect(merged[1]?.serial).toBe("USB123456");
  });
});

describe("Elysia routes", () => {
  test("GET /api/presets returns presets", async () => {
    const res = await app.handle(new Request("http://localhost/api/presets"));
    expect(res.status).toBe(200);
    const data = (await res.json()) as Array<{ id: string }>;
    expect(data.some((p) => p.id === "qwen")).toBe(true);
  });

  test("POST /api/devices/pair validates 6-digit code", async () => {
    const res = await app.handle(
      new Request("http://localhost/api/devices/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: "192.168.1.2:37123", code: "abc" }),
      }),
    );
    expect(res.status).toBe(400);
    const data = (await res.json()) as { detail: string };
    expect(data.detail).toContain("6 位");
  });

  test("GET /api/agent/state exposes loop metadata", async () => {
    const res = await app.handle(new Request("http://localhost/api/agent/state"));
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, unknown>;
    expect("loop_mode" in data).toBe(true);
    expect("current_round" in data).toBe(true);
    expect("completed_rounds" in data).toBe(true);
  });
});

describe("Long-task safety & SQLite persistence", () => {
  test("SafetyMonitor supports unlimited duration, repeat allowance, and resetRound", async () => {
    const mon = new SafetyMonitor({
      ...DEFAULT_SAFETY_CONFIG,
      maxDurationSec: 0,
      maxSameScreen: 0,
      maxRepeatActions: 0,
    });
    expect(mon.checkBeforeStep(1, false)).toBeNull();
    const png = await makePng(10, 20, 30);
    for (let i = 0; i < 6; i++) {
      expect(await mon.recordScreen(png)).toBeNull();
      expect(mon.recordAction("tap:500:500:")).toBeNull();
    }

    const strictMon = new SafetyMonitor({ ...DEFAULT_SAFETY_CONFIG, maxRepeatActions: 2 });
    expect(strictMon.recordAction("tap:1:2:")).toBeNull();
    expect(strictMon.recordAction("tap:1:2:")).not.toBeNull();
    strictMon.resetRound();
    expect(strictMon.recordAction("tap:1:2:")).toBeNull();
  });

  test("AppDatabase persists devices, IP logs, saved tasks, runs, and events", () => {
    const db = new AppDatabase(":memory:");
    db.upsertDevice({
      serial: "192.168.1.2:44757",
      address: "192.168.1.2:44757",
      pair_address: "192.168.1.2:37123",
      paired: true,
      last_status: "connected",
    });
    expect(db.listDeviceHistory().length).toBe(1);
    expect(db.listDeviceHistory()[0]?.paired).toBe(1);

    db.addIpLog("192.168.1.2:44757", "1.2.3.4", "check");
    expect(db.listIpLogs()[0]?.ip).toBe("1.2.3.4");

    const tpl = db.saveTaskTemplate({
      name: "连续刷赞",
      task: "刷视频点赞",
      loop_mode: "infinite",
      target_rounds: 0,
      round_delay_sec: 1.5,
      rotate_ip_every: 10,
    });
    expect(db.listSavedTasks().length).toBe(1);

    const runId = db.createTaskRun({
      serial: "192.168.1.2:44757",
      task: "刷视频点赞",
      model: "qwen-vl-max",
      base_url: "https://example.com",
      loop_mode: "infinite",
      target_rounds: 0,
    });
    db.appendTaskEvent({
      runId,
      round: 2,
      step: 15,
      type: "step",
      action: "tap",
      coords: { x: 100, y: 200 },
      thought: "点赞",
      message: "已执行 tap",
      elapsed_sec: 12.3,
    });
    db.closeStaleRuns();
    expect(db.getTaskRun(runId)?.status).toBe("interrupted");
    expect(db.listTaskEvents(runId).length).toBe(1);

    db.deleteSavedTask(tpl.id);
    expect(db.listSavedTasks().length).toBe(0);
  });

  test("History and saved-task routes work end-to-end", async () => {
    const testApp = createApp(new AppDatabase(":memory:"));
    const createRes = await testApp.handle(
      new Request("http://localhost/api/tasks/saved", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "长循环任务",
          task: "自动刷帖点赞",
          loop_mode: "count",
          target_rounds: 50,
          round_delay_sec: 2,
          rotate_ip_every: 5,
        }),
      }),
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { task: { id: number; loop_mode: string } };
    expect(created.task.loop_mode).toBe("count");

    const listRes = await testApp.handle(new Request("http://localhost/api/tasks/saved"));
    const listed = (await listRes.json()) as { tasks: Array<{ id: number }> };
    expect(listed.tasks.length).toBe(1);

    const updateRes = await testApp.handle(
      new Request(`http://localhost/api/tasks/saved/${created.task.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "长循环任务（已更新）",
          task: "自动刷帖点赞并提高评论频率",
          loop_mode: "infinite",
          target_rounds: 0,
          round_delay_sec: 3,
          rotate_ip_every: 10,
          max_steps: 220,
          max_duration_sec: 720,
        }),
      }),
    );
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as {
      task: {
        id: number;
        name: string;
        task: string;
        loop_mode: string;
        rotate_ip_every: number;
        max_steps: number | null;
        max_duration_sec: number | null;
      };
    };
    expect(updated.task.name).toBe("长循环任务（已更新）");
    expect(updated.task.task).toBe("自动刷帖点赞并提高评论频率");
    expect(updated.task.loop_mode).toBe("infinite");
    expect(updated.task.rotate_ip_every).toBe(10);
    expect(updated.task.max_steps).toBe(220);
    expect(updated.task.max_duration_sec).toBe(720);

    const missingUpdateRes = await testApp.handle(
      new Request("http://localhost/api/tasks/saved/99999", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "不存在", task: "测试任务" }),
      }),
    );
    expect(missingUpdateRes.status).toBe(404);

    const badUpdateRes = await testApp.handle(
      new Request(`http://localhost/api/tasks/saved/${created.task.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "空任务", task: "   " }),
      }),
    );
    expect(badUpdateRes.status).toBe(400);

    const missRun = await testApp.handle(new Request("http://localhost/api/history/runs/999"));
    expect(missRun.status).toBe(404);

    const testModelRes = await testApp.handle(
      new Request("http://localhost/api/agent/test-model", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: "", base_url: "http://127.0.0.1:1/v1", model: "qwen-vl-max" }),
      }),
    );
    expect(testModelRes.status).toBe(400);

    const clearIpsRes = await testApp.handle(new Request("http://localhost/api/history/ips", { method: "DELETE" }));
    expect(clearIpsRes.status).toBe(200);

    const clearRunsRes = await testApp.handle(new Request("http://localhost/api/history/runs", { method: "DELETE" }));
    expect(clearRunsRes.status).toBe(200);

    const delRes = await testApp.handle(
      new Request(`http://localhost/api/tasks/saved/${created.task.id}`, { method: "DELETE" }),
    );
    expect(delRes.status).toBe(200);
  });
});

describe("UI tree & scrcpy stream helpers", () => {
  test("parseUiBounds & parseUiHierarchyXml extract interactive nodes with normalized centers", () => {
    expect(parseUiBounds("[100,200][300,400]")).toEqual({ x1: 100, y1: 200, x2: 300, y2: 400 });
    expect(parseUiBounds("bad")).toBeNull();

    const xml = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
      <hierarchy rotation="0">
        <node index="0" text="" resource-id="" class="android.widget.FrameLayout" clickable="false" enabled="true" bounds="[0,0][1080,2400]">
          <node index="0" text="点赞 &amp; 收藏" resource-id="com.app:id/btn_like" class="android.widget.Button" content-desc="" clickable="true" enabled="true" focusable="true" scrollable="false" long-clickable="false" checked="false" bounds="[800,1000][1000,1200]" />
          <node index="1" text="禁用按钮" resource-id="com.app:id/disabled" class="android.widget.Button" clickable="true" enabled="false" bounds="[100,100][200,200]" />
        </node>
      </hierarchy>`;

    const nodes = parseUiHierarchyXml(xml, 1080, 2400);
    expect(nodes.length).toBe(1);
    expect(nodes[0]?.id).toBe(1);
    expect(nodes[0]?.text).toBe("点赞 & 收藏");
    expect(nodes[0]?.resourceId).toBe("btn_like");
    expect(nodes[0]?.center).toEqual({ x: 900, y: 1100 });
    expect(nodes[0]?.normCenter).toEqual({ nx: 833, ny: 458 });

    const prompt = formatUiTreeForPrompt(nodes);
    expect(prompt).toContain("[1]");
    expect(prompt).toContain('text="点赞 & 收藏"');
  });

  test("extractJpegFrames parses split and back-to-back JPEG frames", () => {
    const f1 = Buffer.from([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]);
    const f2 = Buffer.from([0xff, 0xd8, 0x03, 0x04, 0x05, 0xff, 0xd9]);
    const partial = Buffer.from([0xff, 0xd8, 0xaa, 0xbb]);
    const combined = Buffer.concat([Buffer.from([0x00, 0x11]), f1, f2, partial]);

    const res = extractJpegFrames(combined);
    expect(res.frames.length).toBe(2);
    expect(res.frames[0]).toEqual(f1);
    expect(res.frames[1]).toEqual(f2);
    expect(res.rest).toEqual(partial);
  });

  test("GET /api/system/capabilities returns scrcpy and ffmpeg detection", async () => {
    const res = await app.handle(new Request("http://localhost/api/system/capabilities"));
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      available: boolean;
      scrcpyVersion: string;
      ffmpegPath: string;
      has_env_api_key: boolean;
    };
    expect(typeof data.available).toBe("boolean");
    expect(typeof data.has_env_api_key).toBe("boolean");
    expect(Array.isArray((data as { active_streams?: unknown[] }).active_streams)).toBe(true);
  });

  test("GET /api/devices/:serial/stream returns MJPEG multipart content type", async () => {
    const res = await app.handle(new Request("http://localhost/api/devices/offline-test/stream?stream=0"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("multipart/x-mixed-replace");
    await res.body?.cancel();
  });

  test("POST /api/devices/:serial/swipe and /long-press delegate normalized coords to ADB", async () => {
    const calls: string[] = [];
    const fakeAdb = {
      getScreenSize: async () => ({ width: 1080, height: 2400 }),
      swipe: async (serial: string, x1: number, y1: number, x2: number, y2: number, dur: number) => {
        calls.push(`swipe:${serial}:${x1},${y1}->${x2},${y2}:${dur}`);
      },
      longPress: async (serial: string, x: number, y: number, dur: number) => {
        calls.push(`long:${serial}:${x},${y}:${dur}`);
      },
    } as unknown as import("../src/adb").ADBController;

    const testApp = createApp(new AppDatabase(":memory:"), fakeAdb);
    const swipeRes = await testApp.handle(
      new Request("http://localhost/api/devices/dev1/swipe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nx1: 0.5, ny1: 0.8, nx2: 0.5, ny2: 0.2, duration_ms: 250 }),
      }),
    );
    expect(swipeRes.status).toBe(200);
    expect(await swipeRes.json()).toEqual({ x1: 540, y1: 1920, x2: 540, y2: 480, duration_ms: 250 });

    const lpRes = await testApp.handle(
      new Request("http://localhost/api/devices/dev1/long-press", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nx: 0.25, ny: 0.5, duration_ms: 800 }),
      }),
    );
    expect(lpRes.status).toBe(200);
    expect(await lpRes.json()).toEqual({ x: 270, y: 1200, duration_ms: 800 });
    expect(calls).toEqual(["swipe:dev1:540,1920->540,480:250", "long:dev1:270,1200:800"]);
  });

  test("parseAdbKeyboardStatus distinguishes installed, enabled, and active states", () => {
    const notInstalled = parseAdbKeyboardStatus("com.google.android.inputmethod.latin/.LatinIME", "", "");
    expect(notInstalled).toEqual({ installed: false, enabled: false, active: false });

    const installedNotEnabled = parseAdbKeyboardStatus(
      "com.google.android.inputmethod.latin/.LatinIME\ncom.android.adbkeyboard/.AdbIME",
      "com.google.android.inputmethod.latin/.LatinIME",
      "com.google.android.inputmethod.latin/.LatinIME",
    );
    expect(installedNotEnabled).toEqual({ installed: true, enabled: false, active: false });

    const ready = parseAdbKeyboardStatus(
      "com.android.adbkeyboard/.AdbIME",
      "com.android.adbkeyboard/.AdbIME",
      "com.android.adbkeyboard/.AdbIME\n",
    );
    expect(ready).toEqual({ installed: true, enabled: true, active: true });
  });

  test("extractPublicIpFromResponse parses plain text, raw HTTP, chunked responses, and rejects errors", () => {
    expect(extractPublicIpFromResponse("123.168.191.14\n")).toBe("123.168.191.14");
    expect(extractPublicIpFromResponse("240e:3b4:1234::1\n")).toBe("240e:3b4:1234::1");
    expect(
      extractPublicIpFromResponse(
        "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n当前 IP：112.224.180.170  来自于：中国 山东 济宁  联通",
      ),
    ).toBe("112.224.180.170");
    expect(
      extractPublicIpFromResponse(
        "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n10\r\n112.224.180.118\n\r\n0\r\n",
      ),
    ).toBe("112.224.180.118");
    expect(extractPublicIpFromResponse("HTTP/1.1 403 Forbidden\r\n\r\n1.2.3.4")).toBeNull();
    expect(extractPublicIpFromResponse("nc: connect: Connection refused")).toBeNull();
    expect(extractPublicIpFromResponse("127.0.0.1")).toBeNull();
    expect(extractPublicIpFromResponse("999.999.999.999")).toBeNull();
  });
});

describe("Audit regression fixes", () => {
  test("parseActionJson handles unclosed think tags and trailing braces", () => {
    const trailing = '{"thought": "点击", "action": "tap", "x": 120, "y": 240}\nNote: range {0..1000}';
    expect(parseActionJson(trailing)).toEqual({ thought: "点击", action: "tap", x: 120, y: 240 });

    const unclosedThink = "<think>reasoning {not json}";
    expect(() => parseActionJson(unclosedThink)).toThrow();
  });

  test("normToPixel guards NaN and orientScreenSize adapts to landscape frames", () => {
    expect(normToPixel(Number("abc"), undefined, 1080, 2400)).toEqual({ x: 540, y: 1200 });
    expect(orientScreenSize(1080, 2400, 900, 405)).toEqual({ width: 2400, height: 1080 });
    expect(orientScreenSize(1080, 2400, 405, 900)).toEqual({ width: 1080, height: 2400 });
  });

  test("normSwipeToPixels keeps swipe endpoints away from screen gesture edges", () => {
    expect(normSwipeToPixels(0, 1000, 1000, 0, 1080, 2374)).toEqual({
      p1: { x: 43, y: 2184 },
      p2: { x: 1037, y: 119 },
    });
    expect(normSwipeToPixels(500, 800, 500, 250, 1080, 2400)).toEqual({
      p1: { x: 540, y: 1920 },
      p2: { x: 540, y: 600 },
    });
  });

  test("isSensitiveAction avoids false positives on words containing pay and File Transfer", () => {
    expect(isSensitiveAction("点击 display 或 replay 按钮", "")).toBeNull();
    expect(isSensitiveAction("进入文件传输助手（File Transfer）聊天界面", "")).toBeNull();
    expect(isSensitiveAction("Click pay button now", "")).toBe("pay");
    expect(isSensitiveAction("Confirm bank transfer", "")).toBe("transfer");
  });

  test("isAdbKeyboardReady requires bound AdbIME and registered ADB_INPUT_B64 receiver", () => {
    const imeReady = [
      "mCurId=com.android.adbkeyboard/.AdbIME",
      "mActive=true mCurImeId=com.android.adbkeyboard/.AdbIME",
      "Input method service state for com.android.adbkeyboard.AdbIME@fe18890:",
    ].join("\n");
    const rcvReady = 'Action: "ADB_INPUT_B64"';
    expect(isAdbKeyboardReady(imeReady, rcvReady)).toBe(true);
    expect(isAdbKeyboardReady(imeReady, "")).toBe(false);
    expect(isAdbKeyboardReady("mCurId=com.bytedance.android.doubaoime/.ImeService", rcvReady)).toBe(false);
  });

  test("parseAdbDevicesOutput skips daemon startup messages and escapeAdbAsciiInput single-quotes shell metacharacters", () => {
    const out = [
      "* daemon not running; starting now at tcp:5037",
      "* daemon started successfully",
      "List of devices attached",
      "192.168.1.2:44757\tdevice product:PKB110 model:PKB110 transport_id:3",
    ].join("\n");
    const devs = parseAdbDevicesOutput(out);
    expect(devs.length).toBe(1);
    expect(devs[0]?.serial).toBe("192.168.1.2:44757");

    expect(escapeAdbAsciiInput("price $100 & 'hi'\n")).toBe("'price%s$100%s&%s'\\''hi'\\''%s'");
  });

  test("multi-vendor Android profile parsing and OEM permission error guidance", () => {
    expect(classifyAndroidVendor("Xiaomi", "Redmi")).toBe("xiaomi");
    expect(classifyAndroidVendor("OnePlus", "OnePlus")).toBe("oppo");
    expect(classifyAndroidVendor("vivo", "iQOO")).toBe("vivo");
    expect(classifyAndroidVendor("HUAWEI", "HONOR")).toBe("huawei");

    const oppoProfile = parseDeviceProfile([
      "manufacturer=OPPO",
      "brand=OPPO",
      "model=PKB110",
      "release=16",
      "sdk=36",
      "coloros=V16.1.0",
    ].join("\n"));
    expect(oppoProfile).toEqual({
      manufacturer: "OPPO",
      brand: "OPPO",
      model: "PKB110",
      marketName: "",
      androidRelease: "16",
      sdkInt: 36,
      romOs: "ColorOS V16.1.0",
      vendor: "oppo",
    });

    const miErr = formatAdbInputError("java.lang.SecurityException: Injecting to another application requires INJECT_EVENTS permission", "xiaomi");
    expect(miErr).toContain("USB 调试（安全设置）");
    expect(formatAdbInstallError("Failure [INSTALL_FAILED_USER_RESTRICTED]", "oppo")).toContain("禁止权限监控");
    expect(formatAdbInstallError("Failure [INSTALL_FAILED_ABORTED]", "huawei")).toContain("监控 ADB 安装应用");

    expect(parseCurrentAppOutput("mFocusedActivity: ActivityRecord{abc u0 com.miui.home/.launcher.Launcher t1}")).toContain("com.miui.home");
  });

  test("extractAppPackage, parseCurrentAppOutput, and UiTreeCircuitBreaker handle empty-tree apps and app switches", () => {
    const out = [
      "topResumedActivity=ActivityRecord{236114415 u0 com.android.launcher/.Launcher t32947}",
      "---WIN---",
    ].join("\n");
    const parsed = parseCurrentAppOutput(out);
    expect(extractAppPackage(parsed)).toBe("com.android.launcher");

    const breaker = new UiTreeCircuitBreaker(2);
    expect(breaker.shouldFetch("topResumedActivity=ActivityRecord{1 u0 com.tencent.mm/.ui.LauncherUI}")).toEqual({
      fetch: true,
      appSwitched: false,
    });
    expect(breaker.recordResult(0)).toEqual({ justSuspended: false });
    expect(breaker.isSuspended()).toBe(false);

    expect(breaker.shouldFetch("topResumedActivity=ActivityRecord{1 u0 com.tencent.mm/.ui.LauncherUI}")).toEqual({
      fetch: true,
      appSwitched: false,
    });
    expect(breaker.recordResult(0)).toEqual({ justSuspended: true });
    expect(breaker.isSuspended()).toBe(true);

    // Same app stays suspended; "unknown" does not falsely reset it
    expect(breaker.shouldFetch("topResumedActivity=ActivityRecord{1 u0 com.tencent.mm/.ui.LauncherUI}").fetch).toBe(false);
    expect(breaker.shouldFetch("unknown").fetch).toBe(false);

    // Switching to another app re-enables UI tree fetching
    expect(breaker.shouldFetch("topResumedActivity=ActivityRecord{2 u0 com.android.settings/.Settings}")).toEqual({
      fetch: true,
      appSwitched: true,
    });
    expect(breaker.isSuspended()).toBe(false);
    expect(breaker.recordResult(18)).toEqual({ justSuspended: false });
  });

  test("parseUiHierarchyXml decodes hex entities and emoji codepoints", () => {
    const xml = `<hierarchy><node text="Hi &#x1F600; &#65;" class="android.widget.TextView" clickable="true" enabled="true" bounds="[0,0][100,100]" /></hierarchy>`;
    const nodes = parseUiHierarchyXml(xml, 1080, 2400);
    expect(nodes[0]?.text).toBe("Hi 😀 A");
  });

  test("AppDatabase cascades task_run deletions and routes validate inputs and status codes", async () => {
    const db = new AppDatabase(":memory:");
    const testApp = createApp(db);
    const runId = db.createTaskRun({
      serial: "dev1",
      task: "test",
      model: "qwen-vl-max",
      base_url: "https://example.com/v1",
      loop_mode: "once",
      target_rounds: 1,
    });
    db.appendTaskEvent({ runId, round: 1, step: 1, type: "step", message: "ok" });
    expect(db.deleteTaskRun(runId)).toBe("running");

    const delRunning = await testApp.handle(new Request(`http://localhost/api/history/runs/${runId}`, { method: "DELETE" }));
    expect(delRunning.status).toBe(409);

    db.updateTaskRunProgress({ runId, status: "finished", ended: true });
    const delDone = await testApp.handle(new Request(`http://localhost/api/history/runs/${runId}`, { method: "DELETE" }));
    expect(delDone.status).toBe(200);
    expect(db.listTaskEvents(runId).length).toBe(0);

    const delMissing = await testApp.handle(new Request("http://localhost/api/history/runs/99999", { method: "DELETE" }));
    expect(delMissing.status).toBe(404);

    const badStart = await testApp.handle(
      new Request("http://localhost/api/agent/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serial: "dev1",
          task: "hello",
          api_key: "sk-test",
          base_url: "not-a-url",
          model: "qwen-vl-max",
        }),
      }),
    );
    expect(badStart.status).toBe(400);

    const notFound = await testApp.handle(new Request("http://localhost/api/does-not-exist"));
    expect(notFound.status).toBe(404);

    const badRunId = await testApp.handle(new Request("http://localhost/api/history/runs/abc"));
    expect(badRunId.status).toBe(400);

    const badDevId = await testApp.handle(new Request("http://localhost/api/history/devices/0", { method: "DELETE" }));
    expect(badDevId.status).toBe(400);

    const badSavedId = await testApp.handle(new Request("http://localhost/api/tasks/saved/not-a-num", { method: "DELETE" }));
    expect(badSavedId.status).toBe(400);

    const rootRes = await testApp.handle(new Request("http://localhost/"));
    expect(rootRes.status).toBe(200);
    const rootHtml = await rootRes.text();
    expect(rootHtml).toContain("Phone ADB Agent");
  });

  test("toggleAirplaneMode verifies state and falls back across ROM restrictions and wireless ADB", async () => {
    const makeStubAdb = (handler: (args: string[]) => string | Promise<string>) => {
      const adb = new ADBController();
      (adb as unknown as { runText: (args: string[]) => Promise<string> }).runText = async (args) => handler(args);
      return adb;
    };

    // Wireless ADB uses svc data without dropping Wi-Fi
    const wirelessCalls: string[] = [];
    const wirelessAdb = makeStubAdb((args) => {
      const cmd = args.join(" ");
      wirelessCalls.push(cmd);
      return "";
    });
    const wMsg = await wirelessAdb.toggleAirplaneMode("192.168.1.2:37707", 1);
    expect(wMsg).toContain("svc data");
    expect(wirelessCalls.some((c) => c.includes("airplane-mode"))).toBe(false);

    // USB ADB: cmd connectivity silently ignored (airplane_mode_on stays 0) -> falls back to svc data
    const usbCalls: string[] = [];
    const usbFallbackAdb = makeStubAdb((args) => {
      const cmd = args.join(" ");
      usbCalls.push(cmd);
      if (cmd.includes("settings get global airplane_mode_on")) return "0\n";
      if (cmd.includes("AIRPLANE_MODE")) return "SecurityException: Permission Denial";
      return "";
    });
    const uMsg = await usbFallbackAdb.toggleAirplaneMode("USB123456", 1);
    expect(uMsg).toContain("svc data");
    expect(usbCalls.some((c) => c.includes("svc data disable"))).toBe(true);

    // USB ADB: all methods blocked -> clear actionable error
    const blockedAdb = makeStubAdb((args) => {
      const cmd = args.join(" ");
      if (cmd.includes("settings get global airplane_mode_on")) return "0";
      return "SecurityException: Permission Denial";
    });
    await expect(blockedAdb.toggleAirplaneMode("USB123456", 1)).rejects.toThrow("下拉状态栏");
  });

  test("SafetyMonitor tracks screen changes and resets for intentional wait/feed swipes", async () => {
    const mon = new SafetyMonitor({ ...DEFAULT_SAFETY_CONFIG, maxSameScreen: 3, maxRepeatActions: 2 });
    const imgA = await makePng(20, 20, 20);
    const imgB = await makePng(220, 220, 220);
    // Construct two structurally distinct 16x16 patterns so average-hash differs
    const imgPatternA = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .composite([
        {
          input: await makePng(255, 255, 255),
          left: 0,
          top: 0,
          blend: "over",
        },
      ])
      .png()
      .toBuffer();
    const imgPatternB = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .composite([
        {
          input: await sharp({
            create: { width: 32, height: 64, channels: 3, background: { r: 0, g: 0, b: 0 } },
          })
            .png()
            .toBuffer(),
          left: 32,
          top: 0,
        },
      ])
      .png()
      .toBuffer();
    void imgA;
    void imgB;

    expect(await mon.recordScreen(imgPatternA)).toBeNull();
    expect(mon.didLastScreenChange()).toBe(true);
    expect(await mon.recordScreen(imgPatternA)).toBeNull();
    expect(mon.didLastScreenChange()).toBe(false);
    mon.resetSameScreen();
    expect(await mon.recordScreen(imgPatternA)).toBeNull();
    expect(await mon.recordScreen(imgPatternB)).toBeNull();
    expect(mon.didLastScreenChange()).toBe(true);

    expect(mon.recordAction("swipe::500:800:")).toBeNull();
    mon.resetActionStreak();
    expect(mon.recordAction("swipe::500:800:")).toBeNull();
  });

  test("PhoneAgentRunner wait action honors clamped duration_ms", async () => {
    const png = await makePng(10, 20, 30);
    const runner = new PhoneAgentRunner(
      new ADBController(),
      "dev1",
      "watch",
      "sk-test",
      "https://example.com/v1",
      "gpt-4o",
      DEFAULT_SAFETY_CONFIG,
      () => {},
      undefined,
      undefined,
      async () => ({ bytes: png, source: "screencap" }),
    );
    const dispatch = (
      runner as unknown as {
        dispatchStepAction: (
          action: string,
          payload: { action: string; duration_ms?: number },
          uiNodes: unknown[],
          w: number,
          h: number,
        ) => Promise<{ coordsInfo?: Record<string, number> }>;
      }
    ).dispatchStepAction.bind(runner);

    const t0 = Date.now();
    const res = await dispatch("wait", { action: "wait", duration_ms: 350 }, [], 1080, 2400);
    const elapsed = Date.now() - t0;
    expect(res.coordsInfo).toEqual({ duration_ms: 350 });
    expect(elapsed).toBeGreaterThanOrEqual(300);

    // Clamp below minimum (300ms) -> 300ms
    const clampedLow = await dispatch("wait", { action: "wait", duration_ms: 50 }, [], 1080, 2400);
    expect(clampedLow.coordsInfo).toEqual({ duration_ms: 300 });
  });

  test("normalizeStreamOptions defaults and clamps resolution and fps", () => {
    expect(normalizeStreamOptions()).toEqual({ maxSize: 900, maxFps: 30 });
    expect(normalizeStreamOptions({ maxSize: 1080, maxFps: 60 })).toEqual({ maxSize: 1080, maxFps: 60 });
    expect(normalizeStreamOptions({ maxSize: 100, maxFps: 120 })).toEqual({ maxSize: 360, maxFps: 60 });
    expect(normalizeStreamOptions({ maxSize: 4000, maxFps: 1 })).toEqual({ maxSize: 1920, maxFps: 5 });
  });

  test("ScrcpyVideoParser parses forward dummy byte, codec meta, and framed packets across split chunks", () => {
    const metas: Array<{ deviceName: string; codecId: number; width: number; height: number }> = [];
    const packets: Array<{ ptsUs: bigint; isConfig: boolean; isKey: boolean; payload: Buffer }> = [];
    const parser = new ScrcpyVideoParser(
      true,
      (m) => metas.push(m),
      (p) => packets.push(p),
    );

    const nameBuf = Buffer.alloc(64);
    nameBuf.write("PKB110", "utf-8");
    const codecBuf = Buffer.alloc(12);
    codecBuf.writeUInt32BE(SCRCPY_CODEC_H264, 0);
    codecBuf.writeUInt32BE(900, 4);
    codecBuf.writeUInt32BE(1980, 8);

    const spsPps = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x28, 0x00, 0x00, 0x00, 0x01, 0x68, 0xee]);
    const cfgHdr = Buffer.alloc(12);
    cfgHdr.writeBigUInt64BE(1n << 63n, 0);
    cfgHdr.writeUInt32BE(spsPps.length, 8);

    const idrPayload = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84]);
    const idrHdr = Buffer.alloc(12);
    idrHdr.writeBigUInt64BE((1n << 62n) | 12345n, 0);
    idrHdr.writeUInt32BE(idrPayload.length, 8);

    const fullStream = Buffer.concat([Buffer.from([0x00]), nameBuf, codecBuf, cfgHdr, spsPps, idrHdr, idrPayload]);
    // Feed irregular small chunks to verify incremental framing
    for (let i = 0; i < fullStream.length; i += 7) {
      parser.push(fullStream.subarray(i, i + 7));
    }

    expect(metas).toEqual([{ deviceName: "PKB110", codecId: SCRCPY_CODEC_H264, width: 900, height: 1980 }]);
    expect(packets.length).toBe(2);
    expect(packets[0]?.isConfig).toBe(true);
    expect(packets[0]?.isKey).toBe(false);
    expect(packets[1]?.isConfig).toBe(false);
    expect(packets[1]?.isKey).toBe(true);
    expect(packets[1]?.ptsUs).toBe(12345n);

    expect(extractH264CodecString(spsPps)).toBe("avc1.640028");
    expect(extractH264CodecString(Buffer.from([0x00, 0x01]))).toBe("avc1.42E01F");

    const wsVid = encodeWsVideoPacket(packets[1]!, 900, 1980, false);
    expect(wsVid[0]).toBe(WS_FRAME_KIND_VIDEO);
    expect(wsVid[1]).toBe(WS_VIDEO_FLAG_KEY);
    expect(wsVid.readUInt32BE(2)).toBe(900);
    expect(wsVid.readUInt32BE(6)).toBe(1980);
    expect(wsVid.subarray(18)).toEqual(idrPayload);

    const wsCfg = encodeWsVideoPacket(packets[0]!, 900, 1980, false);
    expect(wsCfg[1]).toBe(WS_VIDEO_FLAG_CONFIG);

    const wsJpg = encodeWsJpegPacket(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    expect(wsJpg[0]).toBe(WS_FRAME_KIND_JPEG);
  });

  test("scrcpy binary control encoders pack 32-byte touch and 14-byte keycode payloads", () => {
    const down = encodeInjectTouchEvent({
      action: SC_TOUCH_ACTION_DOWN,
      x: 500,
      y: 1200,
      width: 1080,
      height: 2374,
    });
    expect(down.length).toBe(32);
    expect(down.readUInt8(0)).toBe(2);
    expect(down.readUInt8(1)).toBe(SC_TOUCH_ACTION_DOWN);
    expect(down.readInt32BE(10)).toBe(500);
    expect(down.readInt32BE(14)).toBe(1200);
    expect(down.readUInt16BE(18)).toBe(1080);
    expect(down.readUInt16BE(20)).toBe(2374);
    expect(down.readUInt16BE(22)).toBe(0xffff);

    const up = encodeInjectTouchEvent({
      action: SC_TOUCH_ACTION_UP,
      x: 500,
      y: 1200,
      width: 1080,
      height: 2374,
    });
    expect(up.readUInt16BE(22)).toBe(0);

    const key = encodeInjectKeycode({ action: SC_KEY_ACTION_DOWN, keycode: 4 });
    expect(key.length).toBe(14);
    expect(key.readUInt8(0)).toBe(0);
    expect(key.readUInt8(1)).toBe(SC_KEY_ACTION_DOWN);
    expect(key.readUInt32BE(2)).toBe(4);
  });

  test("ScrcpyVideoParser handles scrcpy 5.x 16-byte session codec header and shifted packet flags", () => {
    const metas: Array<{ deviceName: string; codecId: number; width: number; height: number }> = [];
    const packets: Array<{ ptsUs: bigint; isConfig: boolean; isKey: boolean; payload: Buffer }> = [];
    const parser = new ScrcpyVideoParser(
      false,
      (m) => metas.push(m),
      (p) => packets.push(p),
    );

    const nameBuf = Buffer.alloc(64);
    nameBuf.write("PKB110", "utf-8");
    const codecBuf = Buffer.alloc(16);
    codecBuf.writeUInt32BE(SCRCPY_CODEC_H264, 0);
    codecBuf.writeUInt32BE(0x80000000, 4);
    codecBuf.writeUInt32BE(408, 8);
    codecBuf.writeUInt32BE(900, 12);

    const sps = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x1f]);
    const cfgHdr = Buffer.alloc(12);
    cfgHdr.writeBigUInt64BE(1n << 62n, 0);
    cfgHdr.writeUInt32BE(sps.length, 8);

    const idr = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x88]);
    const idrHdr = Buffer.alloc(12);
    idrHdr.writeBigUInt64BE((1n << 61n) | 555n, 0);
    idrHdr.writeUInt32BE(idr.length, 8);

    parser.push(Buffer.concat([nameBuf, codecBuf, cfgHdr, sps, idrHdr, idr]));
    expect(metas).toEqual([{ deviceName: "PKB110", codecId: SCRCPY_CODEC_H264, width: 408, height: 900 }]);
    expect(packets.length).toBe(2);
    expect(packets[0]?.isConfig).toBe(true);
    expect(packets[0]?.isKey).toBe(false);
    expect(packets[1]?.isConfig).toBe(false);
    expect(packets[1]?.isKey).toBe(true);
    expect(packets[1]?.ptsUs).toBe(555n);

    // Mid-stream 12-byte SESSION packet on orientation change (landscape 900x408, 0 payload bytes)
    const rotSession = Buffer.alloc(12);
    rotSession.writeBigUInt64BE((1n << 63n) | (1n << 32n), 0); // bit 63 = SESSION, flags = 1
    rotSession.writeUInt32BE(900, 4);
    rotSession.writeUInt32BE(408, 8);
    const idrLandscape = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x65, 0x99, 0xaa]);
    const idrLandscapeHdr = Buffer.alloc(12);
    idrLandscapeHdr.writeBigUInt64BE((1n << 61n) | 777n, 0);
    idrLandscapeHdr.writeUInt32BE(idrLandscape.length, 8);

    parser.push(Buffer.concat([rotSession, cfgHdr, sps, idrLandscapeHdr, idrLandscape]));
    expect(metas).toEqual([
      { deviceName: "PKB110", codecId: SCRCPY_CODEC_H264, width: 408, height: 900 },
      { deviceName: "PKB110", codecId: SCRCPY_CODEC_H264, width: 900, height: 408 },
    ]);
    expect(packets.length).toBe(4);
    expect(packets[2]?.isConfig).toBe(true);
    expect(packets[3]?.isKey).toBe(true);
    expect(packets[3]?.ptsUs).toBe(777n);
    expect(packets[3]?.payload).toEqual(idrLandscape);
  });

  test("parseScreenAwake detects awake vs asleep/dozing/off display states", () => {
    expect(parseScreenAwake("mWakefulness=Awake")).toBe(true);
    expect(parseScreenAwake("mWakefulness=Asleep")).toBe(false);
    expect(parseScreenAwake("mWakefulness=Dozing")).toBe(false);
    expect(parseScreenAwake("screenState=SCREEN_STATE_OFF")).toBe(false);
    expect(parseScreenAwake("screenState=SCREEN_STATE_ON")).toBe(true);
    expect(parseScreenAwake("Display Power: state=OFF\nmScreenState=OFF")).toBe(false);
    expect(parseScreenAwake("Display Power: state=ON")).toBe(true);
    expect(parseScreenAwake("")).toBe(true);
  });

  test("GET /api/devices/:serial/screen-state and POST /tap wake asleep devices", async () => {
    let awake = false;
    const calls: string[] = [];
    const fakeAdb = {
      getScreenSize: async () => ({ width: 1080, height: 2400 }),
      isScreenAwake: async () => awake,
      keyevent: async (serial: string, key: string) => {
        calls.push(`key:${serial}:${key}`);
        if (key === "KEYCODE_WAKEUP") awake = true;
      },
      tap: async (serial: string, x: number, y: number) => {
        calls.push(`tap:${serial}:${x},${y}`);
      },
    } as unknown as import("../src/adb").ADBController;

    const testApp = createApp(new AppDatabase(":memory:"), fakeAdb);

    const stateOffRes = await testApp.handle(new Request("http://localhost/api/devices/dev1/screen-state"));
    expect(stateOffRes.status).toBe(200);
    expect(await stateOffRes.json()).toEqual({ screen_awake: false });

    const wakeTapRes = await testApp.handle(
      new Request("http://localhost/api/devices/dev1/tap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nx: 0.5, ny: 0.5 }),
      }),
    );
    expect(wakeTapRes.status).toBe(200);
    expect(await wakeTapRes.json()).toEqual({ x: 540, y: 1200, woke: true });

    const stateOnRes = await testApp.handle(new Request("http://localhost/api/devices/dev1/screen-state"));
    expect(stateOnRes.status).toBe(200);
    expect(await stateOnRes.json()).toEqual({ screen_awake: true });

    const normalTapRes = await testApp.handle(
      new Request("http://localhost/api/devices/dev1/tap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nx: 0.5, ny: 0.5 }),
      }),
    );
    expect(normalTapRes.status).toBe(200);
    expect(await normalTapRes.json()).toEqual({ x: 540, y: 1200 });

    awake = false;
    const wakeRouteRes = await testApp.handle(
      new Request("http://localhost/api/devices/dev1/wake", { method: "POST" }),
    );
    expect(wakeRouteRes.status).toBe(200);
    expect(await wakeRouteRes.json()).toEqual({ status: "ok", screen_awake: true });
    expect(calls).toEqual([
      "key:dev1:KEYCODE_WAKEUP",
      "tap:dev1:540,1200",
      "key:dev1:KEYCODE_WAKEUP",
    ]);
  });

  test("WS /ws/devices/:serial/screen forwards touch/key across ElysiaWS wrappers and cleans up on close", async () => {
    const touched: Array<{ serial: string; action: string; nx: number; ny: number }> = [];
    const keyed: Array<{ serial: string; key: string }> = [];
    let unsubscribed = 0;

    const fakeAdb = {
      isScreenAwake: async () => true,
      keyevent: async () => {},
    } as unknown as import("../src/adb").ADBController;
    const fakeScrcpy = {
      hasControl: () => true,
      getStreamStats: () => ({
        tunnel_mode: "reverse",
        mode: "framed",
        control_ready: true,
        width: 326,
        height: 720,
        sock_fps: 30,
        sock_kbps: 200,
        sock_avg_gap_ms: 33,
        sock_max_gap_ms: 40,
        sock_packets: 10,
        total_sock_bytes: 20000,
        last_sock_gap_ms: 33,
        last_out_gap_ms: 0,
        ffmpeg_active: false,
      }),
      subscribeVideoPackets: async () => () => {
        unsubscribed++;
      },
      injectTouch: (serial: string, input: { action: "down" | "move" | "up"; nx: number; ny: number }) => {
        touched.push({ serial, action: input.action, nx: input.nx, ny: input.ny });
        return true;
      },
      injectKeycode: (serial: string, key: string) => {
        keyed.push({ serial, key });
        return true;
      },
    } as unknown as import("../src/scrcpy-stream").ScrcpyStreamManager;

    const { createDeviceRoutes } = await import("../src/routes/devices");
    const wsApp = createDeviceRoutes(fakeAdb, new AppDatabase(":memory:"), fakeScrcpy).listen(0);
    const port = wsApp.server?.port;
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/devices/dev1/screen?stream=1&codec=h264`);
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("ws open failed"));
      });
      await Bun.sleep(40);
      ws.send(JSON.stringify({ type: "touch", action: "down", nx: 0.25, ny: 0.5 }));
      ws.send(JSON.stringify({ type: "touch", action: "up", nx: 0.25, ny: 0.5 }));
      ws.send(JSON.stringify({ type: "key", key: "KEYCODE_BACK" }));
      await Bun.sleep(60);
      ws.close();
      await Bun.sleep(60);

      expect(touched).toEqual([
        { serial: "dev1", action: "down", nx: 0.25, ny: 0.5 },
        { serial: "dev1", action: "up", nx: 0.25, ny: 0.5 },
      ]);
      expect(keyed).toEqual([{ serial: "dev1", key: "KEYCODE_BACK" }]);
      expect(unsubscribed).toBe(1);
    } finally {
      await wsApp.stop(true);
    }
  });

  test("extractH264SpsDimensions parses Baseline/High SPS including frame cropping and emulation prevention", () => {
    // Minimal Baseline profile SPS: 1080x1920 (68x120 MBs -> 1088x1920, crop_right=4 -> 1080x1920)
    // Helper to build Exp-Golomb bitstreams for test verification
    const bits: number[] = [];
    const pushBits = (val: number, len: number) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };
    const pushUe = (v: number) => {
      const code = v + 1;
      const bitLen = Math.floor(Math.log2(code)) + 1;
      for (let i = 0; i < bitLen - 1; i++) bits.push(0);
      pushBits(code, bitLen);
    };
    const encodeSps = (profileIdc: number, mbsW: number, mbsH: number, cropR: number, cropB: number) => {
      bits.length = 0;
      pushBits(profileIdc, 8);
      pushBits(0x00, 8);
      pushBits(40, 8);
      pushUe(0); // sps_id
      if (profileIdc === 100) {
        pushUe(1); // chroma_format_idc = 1 (4:2:0)
        pushUe(0); // bit_depth_luma_minus8
        pushUe(0); // bit_depth_chroma_minus8
        pushBits(0, 1); // qpprime_y_zero_transform_bypass_flag
        pushBits(0, 1); // seq_scaling_matrix_present_flag
      }
      pushUe(0); // log2_max_frame_num_minus4
      pushUe(0); // pic_order_cnt_type
      pushUe(0); // log2_max_pic_order_cnt_lsb_minus4
      pushUe(1); // max_num_ref_frames
      pushBits(0, 1); // gaps_in_frame_num
      pushUe(mbsW - 1);
      pushUe(mbsH - 1);
      pushBits(1, 1); // frame_mbs_only_flag
      pushBits(1, 1); // direct_8x8_inference_flag
      const hasCrop = cropR > 0 || cropB > 0 ? 1 : 0;
      pushBits(hasCrop, 1);
      if (hasCrop) {
        pushUe(0);
        pushUe(cropR);
        pushUe(0);
        pushUe(cropB);
      }
      while (bits.length % 8 !== 0) bits.push(0);
      const raw: number[] = [];
      for (let i = 0; i < bits.length; i += 8) {
        let byte = 0;
        for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i + b]!;
        raw.push(byte);
      }
      // Escape 0x00 0x00 0x00..0x03 with emulation prevention byte 0x03
      const escaped: number[] = [0x00, 0x00, 0x00, 0x01, 0x67];
      let zeroCount = 0;
      for (const b of raw) {
        if (zeroCount >= 2 && b <= 3) {
          escaped.push(0x03);
          zeroCount = 0;
        }
        escaped.push(b);
        zeroCount = b === 0 ? zeroCount + 1 : 0;
      }
      return new Uint8Array(escaped);
    };

    expect(extractH264SpsDimensions(encodeSps(66, 68, 120, 4, 0))).toEqual({ width: 1080, height: 1920 });
    expect(extractH264SpsDimensions(encodeSps(100, 120, 68, 0, 4))).toEqual({ width: 1920, height: 1080 });
    expect(extractH264SpsDimensions(encodeSps(100, 26, 57, 4, 6))).toEqual({ width: 408, height: 900 });
    expect(extractH264SpsDimensions(new Uint8Array([0x00, 0x00, 0x01, 0x68]))).toBeNull();
  });

  test("ScrcpyStreamManager injectSwipe and orientation-sync injectTouch work without permanent blacklisting", async () => {
    const manager = new ScrcpyStreamManager(new ADBController());
    const writes: Buffer[] = [];
    const fakeCtrl = {
      destroyed: false,
      write: (buf: Buffer) => {
        writes.push(Buffer.from(buf));
      },
      destroy: () => {
        fakeCtrl.destroyed = true;
      },
    };
    const sessionsMap = (manager as unknown as { sessions: Map<string, Record<string, unknown>> }).sessions;
    sessionsMap.set("dev-rot", {
      serial: "dev-rot",
      closed: false,
      controlSocket: fakeCtrl,
      width: 408,
      height: 900,
      lastControlAt: 0,
    });

    // When client canvas reports landscape dimensions, injectTouch updates session dimensions before packing
    const ok = manager.injectTouch("dev-rot", { action: "down", nx: 0.5, ny: 0.5, w: 900, h: 408 });
    expect(ok).toBe(true);
    expect(writes.length).toBe(1);
    expect(writes[0]!.readUInt16BE(18)).toBe(900);
    expect(writes[0]!.readUInt16BE(20)).toBe(408);
    expect(writes[0]!.readInt32BE(10)).toBe(450);
    expect(writes[0]!.readInt32BE(14)).toBe(204);

    writes.length = 0;
    const swiped = await manager.injectSwipe("dev-rot", { nx1: 0.5, ny1: 0.7, nx2: 0.5, ny2: 0.3, durationMs: 80 });
    expect(swiped).toBe(true);
    expect(writes.length).toBeGreaterThanOrEqual(6);
    expect(writes[0]!.readUInt8(1)).toBe(SC_TOUCH_ACTION_DOWN);
    expect(writes[writes.length - 1]!.readUInt8(1)).toBe(SC_TOUCH_ACTION_UP);

    // Transient write error clears socket without adding to controlBlacklist
    fakeCtrl.write = () => {
      throw new Error("EPIPE");
    };
    expect(manager.injectTouch("dev-rot", { action: "down", nx: 0.5, ny: 0.5 })).toBe(false);
    const blacklist = (manager as unknown as { controlBlacklist: Set<string> }).controlBlacklist;
    expect(blacklist.has("dev-rot")).toBe(false);
  });

  test("WS /ws/devices/:serial/screen handles swipe fallback and key control_status sync", async () => {
    const adbCalls: string[] = [];
    const fakeAdb = {
      isScreenAwake: async () => true,
      getScreenSize: async () => ({ width: 1080, height: 2400 }),
      swipe: async (serial: string, x1: number, y1: number, x2: number, y2: number, dur: number) => {
        adbCalls.push(`swipe:${serial}:${x1},${y1}->${x2},${y2}:${dur}`);
      },
      keyevent: async (serial: string, key: string) => {
        adbCalls.push(`key:${serial}:${key}`);
      },
    } as unknown as import("../src/adb").ADBController;

    const fakeScrcpy = {
      hasControl: () => false,
      getStreamStats: () => null,
      subscribeVideoPackets: async () => () => {},
      injectTouch: () => false,
      injectSwipe: async () => false,
      injectKeycode: () => false,
    } as unknown as import("../src/scrcpy-stream").ScrcpyStreamManager;

    const { createDeviceRoutes } = await import("../src/routes/devices");
    const wsApp = createDeviceRoutes(fakeAdb, new AppDatabase(":memory:"), fakeScrcpy).listen(0);
    const port = wsApp.server?.port;
    const msgs: Array<{ type?: string; ready?: boolean }> = [];
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/devices/dev1/screen?stream=1&codec=h264`);
      ws.onmessage = (ev) => {
        if (typeof ev.data === "string") {
          msgs.push(JSON.parse(ev.data) as { type?: string; ready?: boolean });
        }
      };
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("ws open failed"));
      });
      await Bun.sleep(40);
      ws.send(JSON.stringify({ type: "swipe", nx1: 0.5, ny1: 0.8, nx2: 0.5, ny2: 0.2, duration_ms: 180 }));
      ws.send(JSON.stringify({ type: "key", key: "KEYCODE_HOME" }));
      await Bun.sleep(80);
      ws.close();
      await Bun.sleep(40);

      expect(adbCalls).toEqual(["swipe:dev1:540,1920->540,480:180", "key:dev1:KEYCODE_HOME"]);
      expect(msgs.some((m) => m.type === "control_status" && m.ready === false)).toBe(true);
    } finally {
      await wsApp.stop(true);
    }
  });

  test("AgentManager supports concurrent per-device runs and ADBController coalesces isScreenAwake probes", async () => {
    let awakeProbes = 0;
    let awakeVal = false;
    const fakeAdb = new ADBController();
    (fakeAdb as unknown as { runText: (args: string[]) => Promise<string> }).runText = async (args) => {
      const cmd = args.join(" ");
      if (cmd.includes("mWakefulness")) {
        awakeProbes++;
        await Bun.sleep(15);
        return awakeVal ? "mWakefulness=Awake" : "mWakefulness=Asleep";
      }
      if (cmd.includes("wm size")) return "Physical size: 1080x2400";
      return "";
    };

    // Concurrent isScreenAwake calls for same serial share one ADB probe
    const [a1, a2] = await Promise.all([fakeAdb.isScreenAwake("devA"), fakeAdb.isScreenAwake("devA")]);
    expect(a1).toBe(false);
    expect(a2).toBe(false);
    expect(awakeProbes).toBe(1);

    // Cache hit within 2s
    expect(await fakeAdb.isScreenAwake("devA")).toBe(false);
    expect(awakeProbes).toBe(1);

    // KEYCODE_WAKEUP invalidates cache
    awakeVal = true;
    await fakeAdb.keyevent("devA", "KEYCODE_WAKEUP");
    expect(await fakeAdb.isScreenAwake("devA")).toBe(true);
    expect(awakeProbes).toBe(2);

    // Multi-device AgentManager concurrency: devA and devB run independently
    const testApp = createApp(new AppDatabase(":memory:"), fakeAdb);
    // Stub scrcpy/adb screen size & capture: start two tasks that fail/stop gracefully or hang on fetch
    const startReq = (serial: string) =>
      testApp.handle(
        new Request("http://localhost/api/agent/start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            serial,
            task: "测试并发任务",
            api_key: "sk-test",
            base_url: "http://127.0.0.1:9/v1",
            model: "qwen-vl-max",
          }),
        }),
      );

    const [resA, resB] = await Promise.all([startReq("devA"), startReq("devB")]);
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);

    // Same-serial duplicate start returns 409 while devA is still active
    const dupA = await startReq("devA");
    expect(dupA.status).toBe(409);

    const stateARes = await testApp.handle(new Request("http://localhost/api/agent/state?serial=devA"));
    const stateA = (await stateARes.json()) as {
      serial: string;
      runs_by_serial: Record<string, { serial: string; running: boolean }>;
    };
    expect(stateA.serial).toBe("devA");
    expect(Boolean(stateA.runs_by_serial.devA)).toBe(true);
    expect(Boolean(stateA.runs_by_serial.devB)).toBe(true);

    // Targeted stop for devA only, then stop all
    await testApp.handle(
      new Request("http://localhost/api/agent/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serial: "devA" }),
      }),
    );
    await testApp.handle(
      new Request("http://localhost/api/agent/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ all: true }),
      }),
    );
  });

  test("Stream telemetry & step performance metrics persist and aggregate via history APIs", async () => {
    const db = new AppDatabase(":memory:");
    const testApp = createApp(db);

    db.recordStreamTelemetry({
      serial: "dev1",
      tunnel_mode: "reverse",
      mode: "framed",
      resolution: "720x1560",
      sock_fps: 58.5,
      sock_kbps: 2400,
      sock_avg_gap_ms: 17,
      sock_max_gap_ms: 34,
      ws_fps: 58,
      ws_kbps: 2380,
      ws_dropped: 0,
      ws_buffered_kb: 12,
      render_fps: 58,
      decode_queue: 1,
      decode_drops: 0,
      codec: "avc1.640028",
      ffmpeg_active: false,
    });
    db.recordStreamTelemetry({
      serial: "dev1",
      tunnel_mode: "reverse",
      mode: "framed",
      resolution: "720x1560",
      sock_fps: 29.5,
      sock_kbps: 1200,
      sock_avg_gap_ms: 34,
      sock_max_gap_ms: 120,
      ws_fps: 29,
      ws_kbps: 1180,
      ws_dropped: 2,
      ws_buffered_kb: 64,
      render_fps: 29,
      decode_queue: 3,
      decode_drops: 1,
      codec: "avc1.640028",
      ffmpeg_active: false,
    });

    const telRes = await testApp.handle(new Request("http://localhost/api/history/telemetry?serial=dev1"));
    expect(telRes.status).toBe(200);
    const telData = (await telRes.json()) as {
      summary: {
        samples: number;
        avg_sock_fps: number;
        avg_render_fps: number;
        max_gap_ms: number;
        total_ws_dropped: number;
        total_decode_drops: number;
      };
      samples: Array<{ serial: string }>;
    };
    expect(telData.summary.samples).toBe(2);
    expect(telData.summary.avg_sock_fps).toBe(44);
    expect(telData.summary.avg_render_fps).toBe(43.5);
    expect(telData.summary.max_gap_ms).toBe(120);
    expect(telData.summary.total_ws_dropped).toBe(2);
    expect(telData.summary.total_decode_drops).toBe(1);
    expect(telData.samples.length).toBe(2);

    const runId = db.createTaskRun({
      serial: "dev1",
      task: "perf test",
      model: "qwen-vl-max",
      base_url: "https://example.com/v1",
      loop_mode: "once",
      target_rounds: 1,
    });
    db.appendTaskEvent({
      runId,
      round: 1,
      step: 1,
      type: "step",
      action: "tap",
      metrics: { capture_ms: 40, ui_tree_ms: 1200, vlm_ms: 900, action_ms: 150, capture_source: "scrcpy" },
      message: "ok",
    });
    db.appendTaskEvent({
      runId,
      round: 1,
      step: 2,
      type: "step",
      action: "swipe",
      metrics: { capture_ms: 20, ui_tree_ms: 800, vlm_ms: 1100, action_ms: 250, capture_source: "scrcpy" },
      message: "ok",
    });

    const runDetailRes = await testApp.handle(new Request(`http://localhost/api/history/runs/${runId}`));
    expect(runDetailRes.status).toBe(200);
    const runDetail = (await runDetailRes.json()) as {
      perf_summary: {
        step_count: number;
        avg_capture_ms: number;
        avg_ui_tree_ms: number;
        avg_vlm_ms: number;
        avg_action_ms: number;
        scrcpy_steps: number;
        screencap_steps: number;
      };
    };
    expect(runDetail.perf_summary).toEqual({
      step_count: 2,
      avg_capture_ms: 30,
      avg_ui_tree_ms: 1000,
      avg_vlm_ms: 1000,
      avg_action_ms: 200,
      scrcpy_steps: 2,
      screencap_steps: 0,
    });

    const clrRes = await testApp.handle(new Request("http://localhost/api/history/telemetry", { method: "DELETE" }));
    expect(clrRes.status).toBe(200);
    expect(db.listStreamTelemetry().length).toBe(0);
  });

  test("deduplicateDevices merges USB + wireless transports of the same phone and prefers online USB", async () => {
    const mergedBothOnline = deduplicateDevices(
      [
        { serial: "192.168.1.2:37707", state: "device", model: "PKB110", product: "PKB110", transport_id: "9" },
        { serial: "NBHEPB5HRKPRYDL7", state: "device", model: "PKB110", product: "PKB110", transport_id: "2" },
        { serial: "USB999", state: "device", model: "Pixel", product: "Pixel", transport_id: "3" },
      ],
      new Map([["192.168.1.2:37707", "NBHEPB5HRKPRYDL7"]]),
    );
    expect(mergedBothOnline.length).toBe(2);
    expect(mergedBothOnline[0]?.serial).toBe("NBHEPB5HRKPRYDL7");
    expect(mergedBothOnline[0]?.alternate_serials).toEqual(["192.168.1.2:37707"]);
    expect(mergedBothOnline[1]?.serial).toBe("USB999");

    // If USB is unauthorized while wireless is online, wireless wins
    const mergedUsbAuth = deduplicateDevices(
      [
        { serial: "NBHEPB5HRKPRYDL7", state: "unauthorized", model: "", product: "", transport_id: "2" },
        { serial: "192.168.1.2:37707", state: "device", model: "PKB110", product: "PKB110", transport_id: "9" },
      ],
      new Map([["192.168.1.2:37707", "NBHEPB5HRKPRYDL7"]]),
    );
    expect(mergedUsbAuth.length).toBe(1);
    expect(mergedUsbAuth[0]?.serial).toBe("192.168.1.2:37707");
    expect(mergedUsbAuth[0]?.alternate_serials).toEqual(["NBHEPB5HRKPRYDL7"]);

    // ADBController.listDevices resolves ro.serialno when 1 USB + 1 wireless device are attached
    const adb = new ADBController();
    (adb as unknown as { runText: (args: string[], serial?: string) => Promise<string> }).runText = async (
      args,
      serial,
    ) => {
      if (args[0] === "devices") {
        return [
          "List of devices attached",
          "NBHEPB5HRKPRYDL7\tdevice product:PKB110 model:PKB110 transport_id:2",
          "192.168.1.2:37707\tdevice product:PKB110 model:PKB110 transport_id:9",
        ].join("\n");
      }
      if (args[0] === "shell" && args[2] === "ro.serialno" && serial === "192.168.1.2:37707") {
        return "NBHEPB5HRKPRYDL7\n";
      }
      return "";
    };
    const listed = await adb.listDevices();
    expect(listed.length).toBe(1);
    expect(listed[0]?.serial).toBe("NBHEPB5HRKPRYDL7");
    expect(listed[0]?.alternate_serials).toEqual(["192.168.1.2:37707"]);
  });

  test("disconnect stops running agent and clears scrcpy fallback blacklists; TTL expires blacklists", async () => {
    const fakeAdb = new ADBController();
    (fakeAdb as unknown as { runText: (args: string[]) => Promise<string> }).runText = async (args) => {
      const cmd = args.join(" ");
      if (cmd.includes("wm size")) return "Physical size: 1080x2400";
      if (cmd.includes("disconnect")) return "disconnected 192.168.1.2:37707";
      return "";
    };

    const manager = new ScrcpyStreamManager(fakeAdb);
    (manager as unknown as { controlBlacklist: Set<string> }).controlBlacklist.add("192.168.1.2:37707");
    (manager as unknown as { controlBlacklistUntil: Map<string, number> }).controlBlacklistUntil.set(
      "192.168.1.2:37707",
      Date.now() - 1,
    );
    (manager as unknown as { pruneExpiredFallbacks: (serial: string) => void }).pruneExpiredFallbacks(
      "192.168.1.2:37707",
    );
    expect((manager as unknown as { controlBlacklist: Set<string> }).controlBlacklist.has("192.168.1.2:37707")).toBe(
      false,
    );

    const testApp = createApp(new AppDatabase(":memory:"), fakeAdb);
    const startRes = await testApp.handle(
      new Request("http://localhost/api/agent/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serial: "192.168.1.2:37707",
          task: "测试断开停止",
          api_key: "sk-test",
          base_url: "http://127.0.0.1:9/v1",
          model: "qwen-vl-max",
        }),
      }),
    );
    expect(startRes.status).toBe(200);

    const discRes = await testApp.handle(
      new Request("http://localhost/api/devices/disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: "192.168.1.2:37707" }),
      }),
    );
    expect(discRes.status).toBe(200);
    await Bun.sleep(60);

    const stRes = await testApp.handle(new Request("http://localhost/api/agent/state?serial=192.168.1.2:37707"));
    const st = (await stRes.json()) as { running: boolean };
    expect(st.running).toBe(false);
  });

  test("saved tasks persist use_scrcpy/use_ui_tree and run detail reports truncation metadata", async () => {
    const db = new AppDatabase(":memory:");
    const testApp = createApp(db);

    const saveRes = await testApp.handle(
      new Request("http://localhost/api/tasks/saved", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "模板选项持久化",
          task: "测试选项",
          use_scrcpy: false,
          use_ui_tree: true,
        }),
      }),
    );
    expect(saveRes.status).toBe(200);
    const saved = (await saveRes.json()) as { task: { id: number; use_scrcpy: number | null; use_ui_tree: number | null } };
    expect(saved.task.use_scrcpy).toBe(0);
    expect(saved.task.use_ui_tree).toBe(1);

    const runId = db.createTaskRun({
      serial: "dev1",
      task: "long loop",
      model: "qwen-vl-max",
      base_url: "https://example.com/v1",
      loop_mode: "infinite",
      target_rounds: 0,
    });
    for (let i = 1; i <= 2005; i++) {
      db.appendTaskEvent({ runId, round: 1, step: i, type: "step", message: `step ${i}` });
    }
    const detailRes = await testApp.handle(new Request(`http://localhost/api/history/runs/${runId}`));
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      events: Array<{ step: number }>;
      events_total: number;
      events_truncated: boolean;
    };
    expect(detail.events.length).toBe(2000);
    expect(detail.events_total).toBe(2005);
    expect(detail.events_truncated).toBe(true);
  });

  test("resolveAppPackageAlias, launchApp, and PhoneAgentRunner controlBridge reuse", async () => {
    expect(resolveAppPackageAlias("微信")).toBe("com.tencent.mm");
    expect(resolveAppPackageAlias("com.example.demo")).toBe("com.example.demo");
    expect(resolveAppPackageAlias("unknown_app")).toBeNull();

    const adbCalls: string[] = [];
    const fakeAdb = new ADBController();
    (fakeAdb as unknown as { runText: (args: string[], serial?: string) => Promise<string> }).runText = async (args) => {
      const cmd = args.join(" ");
      adbCalls.push(cmd);
      if (cmd.includes("pm list packages")) return "package:com.custom.notes\n";
      if (cmd.includes("monkey -p com.tencent.mm")) return "Events injected: 1\n";
      if (cmd.includes("monkey -p com.custom.notes")) return "Events injected: 1\n";
      if (cmd.includes("monkey -p com.missing.app")) return "** No activities found to run, monkey aborted.\n";
      return "";
    };

    expect(await fakeAdb.launchApp("dev1", "微信")).toBe("com.tencent.mm");
    expect(await fakeAdb.launchApp("dev1", "notes")).toBe("com.custom.notes");
    await expect(fakeAdb.launchApp("dev1", "com.missing.app")).rejects.toThrow("未安装");

    const scrcpyCalls: string[] = [];
    const png = await makePng(10, 20, 30);
    const runner = new PhoneAgentRunner(
      fakeAdb,
      "dev1",
      "open app",
      "sk-test",
      "https://example.com/v1",
      "gpt-4o",
      DEFAULT_SAFETY_CONFIG,
      () => {},
      undefined,
      undefined,
      async () => ({ bytes: png, source: "screencap" }),
      true,
      {
        vlmMaxSide: 720,
        controlBridge: {
          hasControl: () => true,
          injectTouch: (_s, input) => {
            scrcpyCalls.push(`touch:${input.action}:${input.nx.toFixed(2)},${input.ny.toFixed(2)}`);
            return true;
          },
          injectSwipe: async (_s, input) => {
            scrcpyCalls.push(`swipe:${input.nx1.toFixed(2)}->${input.nx2.toFixed(2)}`);
            return true;
          },
          injectKeycode: (_s, key) => {
            scrcpyCalls.push(`key:${key}`);
            return true;
          },
        },
      },
    );

    const dispatch = (
      runner as unknown as {
        dispatchStepAction: (
          action: string,
          payload: Record<string, unknown>,
          uiNodes: unknown[],
          w: number,
          h: number,
        ) => Promise<{ coordsInfo?: Record<string, number> }>;
      }
    ).dispatchStepAction.bind(runner);

    adbCalls.length = 0;
    await dispatch("tap", { action: "tap", x: 500, y: 500 }, [], 1000, 2000);
    await dispatch("swipe", { action: "swipe", x: 500, y: 800, x2: 500, y2: 200, duration_ms: 200 }, [], 1000, 2000);
    await dispatch("back", { action: "back" }, [], 1000, 2000);
    await dispatch("launch_app", { action: "launch_app", app: "微信" }, [], 1000, 2000);

    expect(scrcpyCalls).toEqual([
      "touch:down:0.50,0.50",
      "touch:up:0.50,0.50",
      "swipe:0.50->0.50",
      "key:KEYCODE_BACK",
    ]);
    // Tap/swipe/back used scrcpy control without spawning adb input commands; launch_app called adb monkey
    expect(adbCalls.some((c) => c.includes("input tap") || c.includes("input swipe") || c.includes("keyevent"))).toBe(false);
    expect(adbCalls.some((c) => c.includes("monkey -p com.tencent.mm"))).toBe(true);
  });

  test("normalizeStreamOptions clamps bitRate, ensureStream honors reuseExisting, and VlmConcurrencyLimiter bounds concurrency", async () => {
    expect(normalizeStreamOptions({ maxSize: 1080, maxFps: 60, bitRate: 1500000 })).toEqual({
      maxSize: 1080,
      maxFps: 60,
      bitRate: 1500000,
    });
    expect(normalizeStreamOptions({ bitRate: 100 })).toEqual({
      maxSize: 900,
      maxFps: 30,
      bitRate: 500000,
    });

    const manager = new ScrcpyStreamManager(new ADBController());
    let stopped = 0;
    manager.stopStream = async () => {
      stopped++;
    };
    const fakeSession = {
      serial: "dev1",
      maxSize: 1080,
      maxFps: 60,
      bitRate: undefined,
      closed: false,
      lastUsedAt: 0,
    };
    (manager as unknown as { sessions: Map<string, unknown> }).sessions.set("dev1", fakeSession);

    const reused = await (
      manager as unknown as { ensureStream: (s: string, opts?: Record<string, unknown>) => Promise<unknown> }
    ).ensureStream("dev1", { maxSize: 540, maxFps: 15, reuseExisting: true });
    expect(reused).toBe(fakeSession);
    expect(stopped).toBe(0);

    // VlmConcurrencyLimiter caps active calls at maxConcurrent=2 and aborts queued calls immediately
    const limiter = new VlmConcurrencyLimiter(2);
    let active = 0;
    let maxSeen = 0;
    const ac = new AbortController();
    const acAborted = new AbortController();

    const makeJob = (ms: number, signal: AbortSignal) =>
      limiter.run(async () => {
        active++;
        maxSeen = Math.max(maxSeen, active);
        await Bun.sleep(ms);
        active--;
        return "ok";
      }, signal);

    const j1 = makeJob(40, ac.signal);
    const j2 = makeJob(40, ac.signal);
    const j3 = makeJob(10, ac.signal);
    const j4 = makeJob(10, acAborted.signal);
    acAborted.abort();

    await expect(j4).rejects.toThrow("Aborted");
    expect(await Promise.all([j1, j2, j3])).toEqual(["ok", "ok", "ok"]);
    expect(maxSeen).toBe(2);
  });

  test("PhoneAgentRunner pauses without waking asleep screens, resumes on confirmation, and supports pure-vision mode", async () => {
    let awake = false;
    const adbCalls: string[] = [];
    const adb = new ADBController();
    (adb as unknown as { runText: (args: string[]) => Promise<string> }).runText = async (args) => {
      const cmd = args.join(" ");
      adbCalls.push(cmd);
      if (cmd.includes("mWakefulness")) return awake ? "mWakefulness=Awake" : "mWakefulness=Asleep";
      if (cmd.includes("wm size")) return "Physical size: 1080x2400";
      if (cmd.includes("dumpsys activity activities")) return "topResumedActivity=ActivityRecord{1 u0 com.xingin.xhs/.index.v2.IndexActivityV2}";
      return "";
    };

    let dumpCalls = 0;
    (adb as unknown as { dumpUiHierarchyXml: () => Promise<string> }).dumpUiHierarchyXml = async () => {
      dumpCalls++;
      return "";
    };

    const capturedPrompts: string[] = [];
    const srv = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as {
          messages?: Array<{ role?: string; content?: string | Array<{ type?: string; text?: string }> }>;
        };
        const sys = body.messages?.[0]?.content;
        const usr = body.messages?.[1]?.content;
        const usrText = Array.isArray(usr) ? usr.find((c) => c.type === "text")?.text ?? "" : "";
        capturedPrompts.push(`${String(sys ?? "")}\n---\n${usrText}`);
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ thought: "done", action: "finish", reason: "ok" }) } }],
        });
      },
    });

    try {
      const events: Array<{ type: string; message: string }> = [];
      const png = await makePng(40, 80, 120);
      let runner!: PhoneAgentRunner;
      runner = new PhoneAgentRunner(
        adb,
        "dev-sleep-pause",
        "pure vision task",
        "sk-test",
        `http://127.0.0.1:${srv.port}/v1`,
        "gpt-4o",
        DEFAULT_SAFETY_CONFIG,
        (ev) => {
          events.push({ type: ev.type, message: ev.message });
          if (ev.type === "confirm_required") {
            setTimeout(() => {
              awake = true;
              runner.resolveConfirmation(true);
            }, 25);
          }
        },
        undefined,
        undefined,
        async () => ({ bytes: png, source: "screencap" }),
        false,
      );
      await runner.run();

      // Never sent KEYCODE_WAKEUP when asleep; paused via confirm_required and resumed when user unlocked
      expect(adbCalls.some((c) => c.includes("KEYCODE_WAKEUP"))).toBe(false);
      expect(dumpCalls).toBe(0);
      expect(events.some((e) => e.type === "confirm_required" && e.message.includes("息屏"))).toBe(true);
      expect(events.some((e) => e.type === "finished")).toBe(true);
      expect(capturedPrompts[0]).toContain("纯视觉极速模式");
      expect(capturedPrompts[0]).not.toContain("界面控件树");
    } finally {
      srv.stop(true);
    }

    // SafetyMonitor excludes paused duration from maxDurationSec
    const mon = new SafetyMonitor({ ...DEFAULT_SAFETY_CONFIG, maxDurationSec: 0.08 });
    await Bun.sleep(60);
    mon.addPausedMs(55);
    expect(mon.checkBeforeStep(1, false)).toBeNull();
  });

  test("Multi-app user parsing & launchApp routes secondary profiles via am start --user", async () => {
    const users = parsePmUsersOutput(
      "Users:\n\tUserInfo{0:Owner:4c13} running\n\tUserInfo{999:MultiApp:4001010} running\n",
    );
    expect(users).toEqual([
      { id: 0, name: "Owner", running: true, isMultiApp: false },
      { id: 999, name: "MultiApp", running: true, isMultiApp: true },
    ]);

    expect(parseLaunchAppTarget("小红书(多开)")).toEqual({ query: "小红书", userId: undefined, preferMultiApp: true });
    expect(parseLaunchAppTarget("com.xingin.xhs#999")).toEqual({
      query: "com.xingin.xhs",
      userId: 999,
      preferMultiApp: false,
    });
    expect(parseLaunchAppTarget("主小红书")).toEqual({ query: "小红书", userId: 0, preferMultiApp: false });
    expect(parseResolvedActivityComponent("priority=0\ncom.xingin.xhs/.index.v2.IndexActivityV2\n")).toBe(
      "com.xingin.xhs/.index.v2.IndexActivityV2",
    );

    const calls: string[] = [];
    const adb = new ADBController();
    (adb as unknown as { runText: (args: string[]) => Promise<string> }).runText = async (args) => {
      const cmd = args.join(" ");
      calls.push(cmd);
      if (cmd.includes("pm list users")) {
        return "Users:\n\tUserInfo{0:Owner:4c13} running\n\tUserInfo{999:MultiApp:4001010} running";
      }
      if (cmd.includes("pm list packages --user 999 com.xingin.xhs")) {
        return "package:com.xingin.xhs\n";
      }
      if (cmd.includes("resolve-activity --brief --user 999 com.xingin.xhs")) {
        return "priority=0\ncom.xingin.xhs/.index.v2.IndexActivityV2\n";
      }
      if (cmd.includes("am start --user 999 -n com.xingin.xhs/.index.v2.IndexActivityV2")) {
        return "Starting: Intent { cmp=com.xingin.xhs/.index.v2.IndexActivityV2 }\n";
      }
      return "";
    };

    const launched = await adb.launchApp("dev-1", "多开小红书");
    expect(launched).toBe("com.xingin.xhs (user 999)");
    expect(calls.some((c) => c.includes("am start --user 999 -n com.xingin.xhs/.index.v2.IndexActivityV2"))).toBe(true);
  });

  test("collect action normalizes post content, persists in SQLite, and exports CSV/JSON", async () => {
    const normalized = normalizeCollectedPayload(
      {
        action: "collect",
        collected: {
          title: "大三秋招实习避坑指南",
          author: "前端小陈",
          content: "整理了十条真实投递经验，简历一定写清量化产出。",
          tags: ["实习", "校招"],
          likes: "328",
          keyword: "实习",
          note_type: "图文",
        },
      },
      "topResumedActivity=ActivityRecord{1 u999 com.xingin.xhs/.index.v2.IndexActivityV2}",
    );
    expect(normalized?.title).toBe("大三秋招实习避坑指南");
    expect(normalized?.app_package).toBe("com.xingin.xhs");
    expect(normalizeCollectedPayload({ action: "collect", collected: {} })).toBeNull();

    const db = new AppDatabase(":memory:");
    const testApp = createApp(db);
    const runId = db.createTaskRun({
      serial: "dev-xhs",
      task: "采集小红书",
      model: "wb-proxy/deepseek-v4.1-flash",
      base_url: "http://127.0.0.1:3425/v1",
      loop_mode: "once",
      target_rounds: 1,
    });
    const saved = db.saveCollectedPost({ run_id: runId, serial: "dev-xhs", payload: normalized! });
    expect(saved.title).toBe("大三秋招实习避坑指南");

    const listRes = await testApp.handle(new Request(`http://localhost/api/collected?run_id=${runId}`));
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { posts: Array<{ title: string }>; total: number };
    expect(listJson.total).toBe(1);
    expect(listJson.posts[0]?.title).toBe("大三秋招实习避坑指南");

    const csvRes = await testApp.handle(new Request(`http://localhost/api/collected/export?format=csv&run_id=${runId}`));
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    expect(csvText).toContain("大三秋招实习避坑指南");
    expect(csvText).toContain("前端小陈");

    // Works for any app & preserves custom fields like price/condition (e.g., IdleFish)
    const idlefish = normalizeCollectedPayload(
      {
        action: "collect",
        collected: {
          title: "MacBook Pro 14 M1 Pro 16+512",
          author: "数码卖家",
          price: "¥5800",
          condition: "95新无拆修",
        },
      },
      "topResumedActivity=ActivityRecord{1 u999 com.taobao.idlefish/.MainActivity}",
    );
    expect(idlefish?.app_package).toBe("com.taobao.idlefish");
    expect(idlefish?.price).toBe("¥5800");
    db.saveCollectedPost({ run_id: runId, serial: "dev-xhs", payload: idlefish! });
    const csvWithExtras = await (
      await testApp.handle(new Request(`http://localhost/api/collected/export?format=csv&run_id=${runId}`))
    ).text();
    expect(csvWithExtras).toContain('"price","condition"');
    expect(csvWithExtras).toContain("¥5800");

    // Arbitrary schema-free objects without title/content AND array batch collect + task multi-app inference
    const batch = normalizeCollectedPayloads(
      {
        action: "collect",
        collected: [
          { device_model: "PKB110", ip: "192.168.1.2" },
          { device_model: "Pixel 8", ip: "192.168.1.3" },
        ],
      },
      "topResumedActivity=ActivityRecord{1 u0 com.android.settings/.Settings}",
    );
    expect(batch.length).toBe(2);
    expect(summarizeCollectedPayload(batch[0]!)).toContain("device_model: PKB110");
    expect(inferLaunchAppQuery("打开多开小红书搜索实习", "小红书")).toBe("小红书(多开)");
    expect(inferLaunchAppQuery("打开小红书搜索实习", "小红书")).toBe("小红书");

    const longBody = "这是一段很长的小红书发帖正文内容，用于验证控件树不会在40字符处截断导致无法采集完整正文。".repeat(2);
    const uiNodes = parseUiHierarchyXml(
      `<hierarchy><node text="${longBody}" resource-id="com.xingin.xhs:id/content" class="android.widget.TextView" content-desc="" clickable="false" long-clickable="false" scrollable="false" focusable="false" checked="false" enabled="true" bounds="[40,300][1040,900]"/></hierarchy>`,
      1080,
      2400,
    );
    const formatted = formatUiTreeForPrompt(uiNodes);
    expect(formatted).toContain(longBody);
  });

  test("Run-14/13/11 fixes: search clear exemption, confirmation pause tracking, luma/UI-tree change detection, micro-swipe expansion, and transient VLM retry", async () => {
    // 1) Delete all / search-box clearing is NOT flagged as sensitive, while real delete/pay still is
    expect(
      isSensitiveAction("需要先点击搜索框内的'Delete all'清空按钮清除旧文本并聚焦输入框", "", {
        action: "tap",
        targetLabel: "Delete all",
      }),
    ).toBeNull();
    expect(isSensitiveAction("点击删除当前搜索框中的旧关键词", "", { action: "tap", targetLabel: "清空" })).toBeNull();
    expect(isSensitiveAction("上滑跳过不需要支付的广告", "", { action: "swipe" })).toBeNull();
    expect(isSensitiveAction("点击删除这条笔记", "", { action: "tap", targetLabel: "删除" })).toBe("删除");
    expect(isSensitiveAction("Delete user account permanently", "", { action: "tap" })).toBe("delete");

    // 2) parseScreenAwake detects OFF/DOZE even if mWakefulness=Awake precedes it
    expect(parseScreenAwake("mWakefulness=Awake\nDisplay Power: state=OFF\nmScreenState=DOZE")).toBe(false);
    expect(parseScreenAwake("mWakefulness=Dreaming")).toBe(false);

    // 3) normSwipeToPixels expands tiny micro-swipes (<180 norm units) to effective scroll distance
    const expanded = normSwipeToPixels(540, 920, 540, 900, 1080, 2374);
    expect(Math.abs(expanded.p1.y - expanded.p2.y)).toBeGreaterThanOrEqual(550);

    // 4) UI tree aggregates descendant labels onto clickable obfuscated containers & exposes box bounds
    const nestedXml = `<hierarchy>
      <node text="" resource-id="0_resource_name_obfuscated" class="android.view.ViewGroup" clickable="true" enabled="true" bounds="[180,300][340,380]">
        <node text="Users" resource-id="" class="android.widget.TextView" clickable="false" enabled="true" bounds="[200,315][320,365]" />
      </node>
      <node text="" resource-id="0_resource_name_obfuscated" class="android.view.ViewGroup" clickable="true" enabled="true" bounds="[20,500][520,1100]">
        <node text="我找实习的三个途径" resource-id="" class="android.widget.TextView" clickable="false" enabled="true" bounds="[40,920][500,980]" />
        <node text="六斤" resource-id="" class="android.widget.TextView" clickable="false" enabled="true" bounds="[40,1000][200,1050]" />
      </node>
    </hierarchy>`;
    const parsedNested = parseUiHierarchyXml(nestedXml, 1080, 2374);
    expect(parsedNested[0]?.descendantText).toBe("Users");
    expect(parsedNested[2]?.descendantText).toBe("我找实习的三个途径 | 六斤");
    const promptTree = formatUiTreeForPrompt(parsedNested);
    expect(promptTree).toContain('inner="Users"');
    expect(promptTree).toContain('inner="我找实习的三个途径 | 六斤"');
    expect(promptTree).toContain("box=[");
    expect(promptTree).not.toContain("0_resource_name_obfuscated");

    // 5) Luma grid detects localized input/overlay changes & UI digest changes & skips error-retry strikes
    const baseImg = await sharp({
      create: { width: 128, height: 256, channels: 3, background: { r: 245, g: 245, b: 245 } },
    })
      .png()
      .toBuffer();
    const withInputBar = await sharp({
      create: { width: 128, height: 256, channels: 3, background: { r: 245, g: 245, b: 245 } },
    })
      .composite([
        {
          input: await sharp({
            create: { width: 96, height: 24, channels: 3, background: { r: 30, g: 30, b: 30 } },
          })
            .png()
            .toBuffer(),
          left: 16,
          top: 210,
        },
      ])
      .png()
      .toBuffer();
    const sigBase = await computeScreenSignatureFromSharp(sharp(baseImg));
    const sigTyped = await computeScreenSignatureFromSharp(sharp(withInputBar));
    const mon = new SafetyMonitor({ ...DEFAULT_SAFETY_CONFIG, maxSameScreen: 3 });
    expect(mon.recordObservation(sigBase, "10#a")).toBeNull();
    expect(mon.recordObservation(sigTyped, "10#a")).toBeNull();
    expect(mon.didLastScreenChange()).toBe(true);
    // Same pixels, but UI tree digest changed -> counts as changed
    expect(mon.recordObservation(sigTyped, "12#b")).toBeNull();
    expect(mon.didLastScreenChange()).toBe(true);
    // Error retry (skipStrikeIfUnchanged=true) does not advance streak
    expect(mon.recordObservation(sigTyped, "12#b", true)).toBeNull();
    expect(mon.recordObservation(sigTyped, "12#b")).toBeNull();
    expect(mon.recordObservation(sigTyped, "12#b")).not.toBeNull();

    // 6) PhoneAgentRunner pauses timer on sensitive confirmation AND retries transient 503 VLM errors
    let vlmCalls = 0;
    const vlmSrv = Bun.serve({
      port: 0,
      async fetch() {
        vlmCalls++;
        if (vlmCalls === 1) {
          return new Response("upstream timeout", { status: 503 });
        }
        if (vlmCalls === 2) {
          return Response.json({
            choices: [
              {
                message: {
                  content: JSON.stringify({ thought: "点击确认删除这条测试笔记", action: "tap", x: 500, y: 500 }),
                },
              },
            ],
          });
        }
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ thought: "完成", action: "finish", reason: "ok" }) } }],
        });
      },
    });
    const fakeAdb = new ADBController();
    (fakeAdb as unknown as { runText: (args: string[]) => Promise<string> }).runText = async (args) => {
      const cmd = args.join(" ");
      if (cmd.includes("mWakefulness")) return "mWakefulness=Awake";
      if (cmd.includes("wm size")) return "Physical size: 1080x2400";
      if (cmd.includes("dumpsys activity activities")) return "topResumedActivity=ActivityRecord{1 u0 com.demo/.Main}";
      return "";
    };
    (fakeAdb as unknown as { dumpUiHierarchyXml: () => Promise<string> }).dumpUiHierarchyXml = async () => "";

    try {
      const evs: Array<{ type: string; message: string; elapsed_sec?: number }> = [];
      let runner!: PhoneAgentRunner;
      runner = new PhoneAgentRunner(
        fakeAdb,
        "dev-retry",
        "test",
        "sk-test",
        `http://127.0.0.1:${vlmSrv.port}/v1`,
        "gpt-4o",
        { ...DEFAULT_SAFETY_CONFIG, maxDurationSec: 2.2, stepDelaySec: 0.2 },
        (ev) => {
          evs.push({ type: ev.type, message: ev.message, elapsed_sec: ev.elapsed_sec });
          if (ev.type === "confirm_required") {
            // Pause longer than maxDurationSec (2.2s) -> must NOT timeout because pausedMs is subtracted!
            setTimeout(() => runner.resolveConfirmation(true), 2300);
          }
        },
        undefined,
        undefined,
        async () => ({ bytes: withInputBar, source: "screencap" }),
        true,
        {
          controlBridge: {
            hasControl: () => true,
            injectTouch: () => true,
            injectSwipe: async () => true,
            injectKeycode: () => true,
          },
        },
      );
      await runner.run();
      expect(vlmCalls).toBe(3);
      expect(evs.some((e) => e.type === "error")).toBe(false);
      expect(evs.some((e) => e.type === "confirm_required")).toBe(true);
      expect(evs.some((e) => e.type === "finished")).toBe(true);
      expect(buildUiTreeDigest(parsedNested)).toContain("#");
    } finally {
      vlmSrv.stop(true);
    }
  });

  test("device disconnect stops scrcpy/screencap monitoring and closes screen WebSocket", async () => {
    expect(isDeviceDisconnectedError(new Error("adb: device '192.168.1.2:44757' not found"))).toBe(true);
    expect(isDeviceDisconnectedError(new Error("adb: device offline"))).toBe(true);
    expect(isDeviceDisconnectedError(new Error("transient timeout"))).toBe(false);

    expect(isMdnsAutoSerial("adb-NBHEPB5HRKPRYDL7-q6jgGj._adb-tls-connect._tcp")).toBe(true);
    expect(isMdnsAutoSerial("192.168.1.2:44757")).toBe(false);
    expect(isMdnsAutoSerial("NBHEPB5HRKPRYDL7")).toBe(false);

    // ScrcpyStreamManager.subscribeFrames exits immediately when device is disconnected instead of looping
    let screencapCalls = 0;
    let closeCallbacks = 0;
    const offlineAdb = {
      isDeviceConnected: async () => false,
      screenshotBytes: async () => {
        screencapCalls++;
        throw new Error("adb: device 'dev-gone' not found");
      },
    } as unknown as ADBController;
    const manager = new ScrcpyStreamManager(offlineAdb);
    const unsub = await manager.subscribeFrames(
      "dev-gone",
      () => {},
      () => {
        closeCallbacks++;
      },
      false,
    );
    unsub();
    expect(screencapCalls).toBe(0);
    expect(closeCallbacks).toBe(1);

    // WS /ws/devices/:serial/screen sends device_disconnected and closes immediately when device is offline
    let streamSubscribed = false;
    const fakeScrcpy = {
      hasControl: () => false,
      getStreamStats: () => null,
      stopStream: async () => {},
      subscribeVideoPackets: async () => {
        streamSubscribed = true;
        return () => {};
      },
      subscribeFrames: async () => {
        streamSubscribed = true;
        return () => {};
      },
    } as unknown as ScrcpyStreamManager;
    const fakeAdb = {
      isDeviceConnected: async () => false,
      isScreenAwake: async () => true,
    } as unknown as ADBController;

    const { createDeviceRoutes } = await import("../src/routes/devices");
    const wsApp = createDeviceRoutes(fakeAdb, new AppDatabase(":memory:"), fakeScrcpy).listen(0);
    const port = wsApp.server?.port;
    const msgs: Array<{ type?: string; serial?: string }> = [];
    try {
      const closedPromise = new Promise<void>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/devices/dev-gone/screen?stream=1&codec=h264`);
        ws.onmessage = (ev) => {
          if (typeof ev.data === "string") {
            msgs.push(JSON.parse(ev.data) as { type?: string; serial?: string });
          }
        };
        ws.onclose = () => resolve();
      });
      await Promise.race([
        closedPromise,
        Bun.sleep(1000).then(() => {
          throw new Error("Expected server to close WebSocket on disconnected device");
        }),
      ]);
      expect(streamSubscribed).toBe(false);
      expect(msgs.some((m) => m.type === "device_disconnected" && m.serial === "dev-gone")).toBe(true);
    } finally {
      await manager.dispose();
      await Promise.race([wsApp.stop(true), Bun.sleep(50)]);
    }
  });

  test("Semantic sensitive action classifier distinguishes real risks from browsing titles and search clearing", async () => {
    // 1) Browsing post title containing sensitive words with sensitive=false -> null (0 extra calls)
    expect(
      detectSensitiveReason({
        action: "tap",
        thought: "点进「大学生实习防诈骗：千万别随便转账交押金」这篇真实避坑笔记看看评论",
        targetInnerLabel: "大学生实习防诈骗：千万别随便转账交押金 | 小林",
        vlmSensitive: false,
      }),
    ).toBeNull();

    // 2) Clear search box button -> null
    expect(
      detectSensitiveReason({
        action: "tap",
        thought: "点击搜索框清空按钮 Delete all",
        targetOwnLabel: "Delete all",
        vlmSensitive: false,
      }),
    ).toBeNull();

    // 3) Model explicitly marks sensitive=true even without keyword in thought -> returns semantic reason
    expect(
      detectSensitiveReason({
        action: "tap",
        thought: "点击右下角红色主按钮",
        targetOwnLabel: "确认 ¥99.00",
        vlmSensitive: true,
        vlmSensitiveReason: "即将提交 99 元订单付款",
      }),
    ).toBe("即将提交 99 元订单付款");

    // 4) Guardrail: password field or high-risk button still catches risk even if vlmSensitive=false
    expect(
      detectSensitiveReason({
        action: "type",
        thought: "在当前输入框填写内容",
        actionText: "mypassword123",
        targetPassword: true,
        vlmSensitive: false,
      }),
    ).toContain("密码");
    expect(
      detectSensitiveReason({
        action: "tap",
        thought: "点击按钮",
        targetOwnLabel: "确认支付",
        vlmSensitive: false,
      }),
    ).toContain("确认支付");
  });

  test("web UI disconnect marks mDNS devices disconnected, closes active WS, and reconnect restores", async () => {
    const mdnsSerial = "adb-NBHEPB5HRKPRYDL7-q6jgGj._adb-tls-connect._tcp";
    let stoppedStreams = 0;
    const fakeAdb = {
      listDevices: async () => [
        { serial: mdnsSerial, state: "device", model: "PKB110", product: "PKB110", transport_id: "23" },
      ],
      isDeviceConnected: async () => true,
      isScreenAwake: async () => true,
      disconnect: async () => "mDNS 自动连接由手机托管",
    } as unknown as ADBController;
    const fakeScrcpy = {
      hasControl: () => false,
      getStreamStats: () => null,
      stopStream: async () => {
        stoppedStreams++;
      },
      clearDeviceFallbacks: () => {},
      subscribeVideoPackets: async () => () => {},
      subscribeFrames: async () => () => {},
    } as unknown as ScrcpyStreamManager;

    const { createDeviceRoutes } = await import("../src/routes/devices");
    const wsApp = createDeviceRoutes(fakeAdb, new AppDatabase(":memory:"), fakeScrcpy).listen(0);
    const port = wsApp.server?.port;
    const msgs: Array<{ type?: string; serial?: string }> = [];
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/devices/${encodeURIComponent(mdnsSerial)}/screen?stream=1&codec=h264`);
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("ws open failed"));
      });
      const closedPromise = new Promise<void>((resolve) => {
        ws.onmessage = (ev) => {
          if (typeof ev.data === "string") {
            msgs.push(JSON.parse(ev.data) as { type?: string; serial?: string });
          }
        };
        ws.onclose = () => resolve();
      });

      const discRes = await fetch(`http://127.0.0.1:${port}/api/devices/disconnect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: mdnsSerial }),
      });
      expect(discRes.status).toBe(200);

      await Promise.race([
        closedPromise,
        Bun.sleep(1000).then(() => {
          throw new Error("Expected active WS to close immediately on disconnect");
        }),
      ]);
      expect(stoppedStreams).toBeGreaterThanOrEqual(1);
      expect(msgs.some((m) => m.type === "device_disconnected" && m.serial === mdnsSerial)).toBe(true);

      const listAfterDisc = (await (await fetch(`http://127.0.0.1:${port}/api/devices`)).json()) as {
        devices: Array<{ serial: string; state: string }>;
      };
      expect(listAfterDisc.devices[0]?.state).toBe("disconnected");

      const reconnRes = await fetch(`http://127.0.0.1:${port}/api/devices/reconnect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: mdnsSerial }),
      });
      expect(reconnRes.status).toBe(200);

      const listAfterReconn = (await (await fetch(`http://127.0.0.1:${port}/api/devices`)).json()) as {
        devices: Array<{ serial: string; state: string }>;
      };
      expect(listAfterReconn.devices[0]?.state).toBe("device");
    } finally {
      await Promise.race([wsApp.stop(true), Bun.sleep(50)]);
    }
  });

  test("GET /api/devices/:serial/ip/latest returns most recent valid IP across primary and alternate serials", async () => {
    const db = new AppDatabase(":memory:");
    db.addIpLog("adb-ABC._adb-tls-connect._tcp", "123.168.191.14", "check");
    db.addIpLog("192.168.21.4:42675", "123.168.158.45", "check");
    db.addIpLog("192.168.21.4:42675", "", "rotate_fail", "no permission");
    db.addIpLog("192.168.21.4:42675", "未知（请稍后点“查当前IP”确认）", "rotate_ok", "ok");

    const { createDeviceRoutes } = await import("../src/routes/devices");
    const fakeAdb = {
      listDevices: async () => [],
      isDeviceConnected: async () => true,
      isScreenAwake: async () => true,
    } as unknown as ADBController;
    const fakeScrcpy = {
      hasControl: () => false,
      getStreamStats: () => null,
      stopStream: async () => {},
      subscribeVideoPackets: async () => () => {},
      subscribeFrames: async () => () => {},
    } as unknown as ScrcpyStreamManager;

    const appSrv = createDeviceRoutes(fakeAdb, db, fakeScrcpy).listen(0);
    const port = appSrv.server?.port;
    try {
      const res1 = (await (
        await fetch(
          `http://127.0.0.1:${port}/api/devices/${encodeURIComponent("adb-ABC._adb-tls-connect._tcp")}/ip/latest?alternates=${encodeURIComponent("192.168.21.4:42675")}`,
        )
      ).json()) as { ip: string; updated_at: string | null; action: string | null };
      expect(res1.ip).toBe("123.168.158.45");
      expect(res1.action).toBe("check");
      expect(res1.updated_at).toBeTruthy();

      const res2 = (await (
        await fetch(`http://127.0.0.1:${port}/api/devices/UNKNOWN_SERIAL/ip/latest`)
      ).json()) as { ip: string; updated_at: string | null };
      expect(res2.ip).toBe("");
      expect(res2.updated_at).toBeNull();
    } finally {
      await Promise.race([appSrv.stop(true), Bun.sleep(50)]);
    }
  });
});
