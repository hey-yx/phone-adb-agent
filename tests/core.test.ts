import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  buildActionRepeatSignature,
  buildReasoningRequestParams,
  buildSystemPrompt,
  encodeScreenshotForVlm,
  formatDurationLabel,
  getCollectedDedupKey,
  inferLaunchAppQuery,
  isCollectionTask,
  isDashScopeEndpoint,
  mergeCollectedPayloads,
  computeSwipeDurationMs,
  extractCollectedCommentsFromUiNodes,
  extractCollectedFromUiNodes,
  normalizeCollectedPayload,
  normalizeCollectedPayloads,
  normalizeCollectFields,
  normalizeCollectFieldSpecs,
  normSwipeToPixels,
  normToPixel,
  orientScreenSize,
  parseTaskStopDirective,
  parseActionJson,
  PhoneAgentRunner,
  summarizeCollectedPayload,
  UiTreeCircuitBreaker,
  VLM_ATTEMPT_TIMEOUT_MS,
} from "../src/agent";
import { VlmConcurrencyLimiter } from "../src/agent-manager";
import { AppDatabase } from "../src/db";
import { app, createApp } from "../src/index";
import {
  extractAccountIdFromUi,
  extractPostFingerprint,
  findMatchingMemory,
} from "../src/memory";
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
import {
  classifyModelVision,
  discoverPresets,
  parseLsofListeningPorts,
  parseSsListeningPorts,
  probeModelEndpoint,
} from "../src/local-presets";
import { buildUiTreeDigest, formatUiTreeForPrompt, parseUiBounds, parseUiHierarchyXml } from "../src/ui-tree";
import {
  buildPersonaPromptSection,
  isCommentTypingAction,
  parseBulkCommentLines,
  selectLibraryItemsForPrompt,
} from "../src/personas";
import { resolveModelCredentials } from "../src/utils";
import {
  applyApiKeyUpdate,
  applyProviderSelection,
  normalizePrefs,
} from "../web/src/utils/preferences";
import {
  buildCollectedDetailPairs,
  buildDynamicCollectedTable,
  parseCollectedPost,
} from "../web/src/utils/collected";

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

    const initialSavedCount = db.listSavedTasks().length;
    const tpl = db.saveTaskTemplate({
      name: "连续刷赞",
      task: "刷视频点赞",
      loop_mode: "infinite",
      target_rounds: 0,
      round_delay_sec: 1.5,
      rotate_ip_every: 10,
    });
    expect(db.listSavedTasks().length).toBe(initialSavedCount + 1);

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
    expect(db.listSavedTasks().length).toBe(initialSavedCount);
  });

  test("History and saved-task routes work end-to-end", async () => {
    const testApp = createApp(new AppDatabase(":memory:"));
    const initListRes = await testApp.handle(new Request("http://localhost/api/tasks/saved"));
    const initListed = (await initListRes.json()) as { tasks: Array<{ id: number }> };
    const initCount = initListed.tasks.length;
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
    expect(listed.tasks.length).toBe(initCount + 1);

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

describe("Local VLM preset discovery", () => {
  test("classifyModelVision distinguishes verified, inferred, non-vision, and unknown models", () => {
    expect(
      classifyModelVision({
        id: "wb-proxy/deepseek-v4.1-flash",
        modalities: { input: ["text", "image"], output: ["text"] },
      }),
    ).toBe("verified");
    expect(
      classifyModelVision({
        id: "wb-proxy/glm-5.3-flash",
        modalities: { input: ["text"], output: ["text"] },
      }),
    ).toBe("non_vision");
    expect(classifyModelVision({ id: "qwen2.5vl:7b", capabilities: ["completion", "vision"] })).toBe("verified");
    expect(classifyModelVision({ id: "qwen2.5:7b", capabilities: ["completion"] })).toBe("non_vision");
    expect(classifyModelVision({ id: "lm-vlm", type: "vlm" })).toBe("verified");
    expect(classifyModelVision({ id: "bge-m3", type: "embeddings" })).toBe("non_vision");
    expect(classifyModelVision({ id: "Qwen/Qwen2.5-VL-7B-Instruct" })).toBe("inferred");
    expect(classifyModelVision({ id: "autoglm-phone-9b" })).toBe("inferred");
    expect(classifyModelVision({ id: "custom-model-v1" })).toBe("unknown");
  });

  test("parseLsofListeningPorts extracts local ports and skips ignored system apps", () => {
    const sample = [
      "COMMAND     PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME",
      "ControlCe   649  mac   10u  IPv4 0x1 0t0 TCP *:7000 (LISTEN)",
      "WeChat    39660  mac   21u  IPv4 0x2 0t0 TCP 127.0.0.1:14013 (LISTEN)",
      "ollama    11223  mac   12u  IPv4 0x3 0t0 TCP 127.0.0.1:11434 (LISTEN)",
      "python3   88991  mac    4u  IPv4 0x4 0t0 TCP *:9123 (LISTEN)",
    ].join("\n");
    expect(parseLsofListeningPorts(sample)).toEqual([
      { port: 11434, processName: "ollama" },
      { port: 9123, processName: "python3" },
    ]);
  });

  test("discoverPresets derives local OpenAI-compatible and Ollama presets without hardcoded ports", async () => {
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "http://127.0.0.1:9123/v1/models") {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "text-only-llm",
                display_name: "Text Only",
                modalities: { input: ["text"], output: ["text"] },
              },
              {
                id: "fast-vlm",
                display_name: "Fast VLM",
                modalities: { input: ["text", "image"], output: ["text"] },
                reasoning: false,
                owned_by: "local-proxy",
              },
              {
                id: "heavy-vlm-pro",
                display_name: "Heavy VLM Pro",
                modalities: { input: ["text", "image"], output: ["text"] },
                reasoning: true,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "http://127.0.0.1:11434/api/tags") {
        return new Response(
          JSON.stringify({
            models: [{ name: "qwen2.5vl:7b" }, { name: "qwen2.5:7b" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "http://127.0.0.1:11434/api/show") {
        const body = JSON.parse(String(init?.body || "{}")) as { name?: string };
        const caps = body.name === "qwen2.5vl:7b" ? ["completion", "vision"] : ["completion"];
        return new Response(JSON.stringify({ capabilities: caps }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const presets = await discoverPresets({
      fetchImpl: fakeFetch,
      listListeningPorts: async () => [
        { port: 9123, processName: "python3" },
        { port: 11434, processName: "ollama" },
      ],
      env: {},
      timeoutMs: 300,
    });

    const local9123 = presets.find((p) => p.base_url === "http://127.0.0.1:9123/v1");
    expect(local9123).toBeTruthy();
    expect(local9123?.source).toBe("local_service");
    expect(local9123?.requires_api_key).toBe(false);
    expect(local9123?.default_model).toBe("fast-vlm");
    expect(local9123?.models?.map((m) => m.id)).toEqual(["fast-vlm", "heavy-vlm-pro"]);

    const ollama = presets.find((p) => p.base_url === "http://127.0.0.1:11434/v1");
    expect(ollama).toBeTruthy();
    expect(ollama?.detected_kind).toBe("ollama");
    expect(ollama?.default_model).toBe("qwen2.5vl:7b");
    expect(ollama?.models?.map((m) => m.id)).toEqual(["qwen2.5vl:7b"]);

    // Cloud presets remain present, and non-running ports (e.g. 3425) are NOT emitted
    expect(presets.some((p) => p.id === "qwen")).toBe(true);
    expect(presets.some((p) => p.base_url.includes(":3425"))).toBe(false);
  });

  test("resolveModelCredentials allows loopback URLs without key while requiring keys for remote URLs", () => {
    const localCreds = resolveModelCredentials({
      api_key: "",
      base_url: "http://127.0.0.1:11434/v1",
      model: "qwen2.5vl:7b",
    });
    expect(localCreds.ok).toBe(true);
    if (localCreds.ok) {
      expect(localCreds.apiKey).toBe("local");
    }

    const prevDash = process.env.DASHSCOPE_API_KEY;
    const prevOpenAi = process.env.OPENAI_API_KEY;
    const prevVlm = process.env.VLM_API_KEY;
    delete process.env.DASHSCOPE_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.VLM_API_KEY;
    try {
      const remoteCreds = resolveModelCredentials({
        api_key: "",
        base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        model: "qwen-vl-max",
      });
      expect(remoteCreds.ok).toBe(false);
    } finally {
      if (prevDash !== undefined) process.env.DASHSCOPE_API_KEY = prevDash;
      if (prevOpenAi !== undefined) process.env.OPENAI_API_KEY = prevOpenAi;
      if (prevVlm !== undefined) process.env.VLM_API_KEY = prevVlm;
    }
  });

  test("POST /api/presets/probe validates and probes custom OpenAI-compatible endpoints", async () => {
    const badRes = await app.handle(
      new Request("http://localhost/api/presets/probe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ base_url: "not-a-url" }),
      }),
    );
    expect(badRes.status).toBe(400);

    const probed = await probeModelEndpoint("http://127.0.0.1:8000", {
      fetchImpl: (async (url) => {
        if (String(url) === "http://127.0.0.1:8000/v1/models") {
          return new Response(JSON.stringify({ data: [{ id: "Qwen2.5-VL-7B-Instruct" }] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch,
      timeoutMs: 300,
    });
    expect(probed.ok).toBe(true);
    expect(probed.base_url).toBe("http://127.0.0.1:8000/v1");
    expect(probed.models[0]?.id).toBe("Qwen2.5-VL-7B-Instruct");
    expect(probed.models[0]?.vision_confidence).toBe("inferred");
  });

  test("discoverPresets covers Docker Model Runner, SGLang, Jan, auth-gated gateways, and ss parsing", async () => {
    const ssSample = [
      "State   Recv-Q  Send-Q  Local Address:Port   Peer Address:Port  Process",
      'LISTEN  0       128     127.0.0.1:30000      0.0.0.0:*          users:(("python3",pid=100,fd=3))',
      'LISTEN  0       128     *:1337               *:*                users:(("jan",pid=101,fd=4))',
    ].join("\n");
    expect(parseSsListeningPorts(ssSample)).toEqual([
      { port: 30000, processName: "python3" },
      { port: 1337, processName: "jan" },
    ]);

    const fakeFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "http://127.0.0.1:12434/engines/v1/models") {
        return new Response(JSON.stringify({ data: [{ id: "ai/qwen2.5-vl" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "http://127.0.0.1:30000/v1/models") {
        return new Response(JSON.stringify({ data: [{ id: "Qwen/Qwen3-VL-8B-Instruct" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "http://127.0.0.1:4000/v1/models") {
        return new Response(JSON.stringify({ error: { message: "Invalid Bearer API key" } }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const presets = await discoverPresets({
      fetchImpl: fakeFetch,
      listListeningPorts: async () => [],
      env: {},
      timeoutMs: 300,
    });

    const dmr = presets.find((p) => p.base_url === "http://127.0.0.1:12434/engines/v1");
    expect(dmr?.detected_kind).toBe("docker_model_runner");
    expect(dmr?.default_model).toBe("ai/qwen2.5-vl");

    const sglang = presets.find((p) => p.base_url === "http://127.0.0.1:30000/v1");
    expect(sglang?.label).toContain("SGLang");
    expect(sglang?.default_model).toBe("Qwen/Qwen3-VL-8B-Instruct");

    const litellm = presets.find((p) => p.base_url === "http://127.0.0.1:4000/v1");
    expect(litellm?.requires_api_key).toBe(true);
    expect(litellm?.label).toContain("需填 API Key");
  });

  test("Run-15 fixes: collect field aliases, tag splitting, comment count rescue, deduplication, and click->tap alias", async () => {
    const xhsApp = "topResumedActivity=ActivityRecord{1 u999 com.xingin.xhs/.index.v2.IndexActivityV2}";

    // 1) Alias mapping (search_keyword/post_time/topic_tags) + comment count rescue from comments:["218"]
    const post2 = normalizeCollectedPayload(
      {
        action: "collect",
        collected: {
          search_keyword: "实习",
          topic_tags: "无",
          post_time: "6d ago",
          title: "想问问这种靠谱吗",
          author: "不要啊",
          content: "想问问这种买的靠谱吗",
          likes: "201",
          collects: "73",
          comments: ["218"],
        },
      },
      xhsApp,
    );
    expect(post2?.keyword).toBe("实习");
    expect(post2?.publish_info).toBe("6d ago");
    expect(post2?.comments_count).toBe("218");
    expect(post2?.comments).toBeUndefined();
    expect(post2?.tags).toBeUndefined();
    expect(post2?.search_keyword).toBeUndefined();
    expect(post2?.post_time).toBeUndefined();
    expect(post2?.topic_tags).toBeUndefined();

    // 2) Tag splitting on space-separated #tags and Chinese dunhao '、'
    const post1 = normalizeCollectedPayload(
      {
        title: "舍友实习的公司又被查了",
        author: "YVV",
        content: "空壳公司被查了",
        tags: ["#实习备案 #虚假实习 #专升本 #实习照片"],
      },
      xhsApp,
    );
    expect(post1?.tags).toEqual(["#实习备案", "#虚假实习", "#专升本", "#实习照片"]);

    const post5 = normalizeCollectedPayload(
      {
        title: "实习签到",
        author: "Re",
        content: "每天上班打卡干三个月",
        tags: ["家人们求助、实习日记、实习签到、大学生实习"],
      },
      xhsApp,
    );
    expect(post5?.tags).toEqual(["家人们求助", "实习日记", "实习签到", "大学生实习"]);

    // 3) Stripping appended summary trailer from content & extracting inline #tags
    const post6 = normalizeCollectedPayload(
      {
        title: "实习怎么办",
        author: "小红薯633FA606",
        content:
          "没招了，我必须得搞定这个章#实习 #大学生；话题标签：#实习 #大学生；当前搜索关键词：实习怎么办；点赞16、收藏2、评论53",
      },
      xhsApp,
    );
    expect(post6?.content).toBe("没招了，我必须得搞定这个章#实习 #大学生");
    expect(post6?.keyword).toBe("实习怎么办");
    expect(post6?.likes).toBe("16");
    expect(post6?.collects).toBe("2");
    expect(post6?.comments_count).toBe("53");
    expect(post6?.tags).toEqual(["#实习", "#大学生"]);

    // 4) Dedup key & DB upsertCollectedPost distinguish different authors and merge same-author re-collects
    const db = new AppDatabase(":memory:");
    const runId = db.createTaskRun({
      serial: "dev-xhs",
      task: "采集小红书",
      model: "qwenwork/flash",
      base_url: "http://127.0.0.1:3425/v1",
      loop_mode: "once",
      target_rounds: 1,
    });
    const first = normalizeCollectedPayload(
      { title: "实习怎么办", author: "小红薯633FA606", content: "短正文", likes: "15", keyword: "实习怎么办" },
      xhsApp,
    )!;
    const dup = normalizeCollectedPayload(
      {
        title: "实习怎么办",
        author: "小红薯633FA606",
        content: "更完整的正文内容补充说明#实习",
        likes: "16",
        comments_count: "53",
        keyword: "实习怎么办",
      },
      xhsApp,
    )!;
    const otherAuthor = normalizeCollectedPayload(
      { title: "实习怎么办", author: "我要减肥！", content: "另一位用户的帖子", keyword: "实习" },
      xhsApp,
    )!;

    expect(getCollectedDedupKey(first)).toBe(getCollectedDedupKey(dup));
    expect(getCollectedDedupKey(first)).not.toBe(getCollectedDedupKey(otherAuthor));
    expect(mergeCollectedPayloads(first, dup).changed).toBe(true);

    const r1 = db.upsertCollectedPost({ run_id: runId, serial: "dev-xhs", payload: first });
    const r2 = db.upsertCollectedPost({ run_id: runId, serial: "dev-xhs", payload: dup });
    const r3 = db.upsertCollectedPost({ run_id: runId, serial: "dev-xhs", payload: otherAuthor });
    expect(r1.inserted).toBe(true);
    expect(r2.inserted).toBe(false);
    expect(r2.record.id).toBe(r1.record.id);
    expect(r2.record.content).toBe("更完整的正文内容补充说明#实习");
    expect(r2.record.comments_count).toBe("53");
    expect(r3.inserted).toBe(true);
    expect(db.countCollectedPosts(runId)).toBe(2);

    // Schema-free custom-field items also deduplicate and preserve merged extras
    const shopA1 = normalizeCollectedPayload({ title: "海底捞", content: "人均120", price: "¥120" })!;
    const shopA2 = normalizeCollectedPayload({ title: "海底捞", content: "人均120", rating: "4.9" })!;
    const mergedShop = mergeCollectedPayloads(shopA1, shopA2);
    expect(mergedShop.changed).toBe(true);
    expect(mergedShop.merged.price).toBe("¥120");
    expect(mergedShop.merged.rating).toBe("4.9");
    const s1 = db.upsertCollectedPost({ run_id: runId, serial: "dev-xhs", payload: shopA1 });
    const s2 = db.upsertCollectedPost({ run_id: runId, serial: "dev-xhs", payload: shopA2 });
    expect(s1.inserted).toBe(true);
    expect(s2.inserted).toBe(false);
    const s2Raw = JSON.parse(s2.record.raw_json) as Record<string, unknown>;
    expect(s2Raw.price).toBe("¥120");
    expect(s2Raw.rating).toBe("4.9");

    // 5) PhoneAgentRunner maps "click" -> "tap", skips duplicate collect, and injects collected summary in prompt
    const png1 = await sharp({
      create: { width: 100, height: 200, channels: 3, background: { r: 30, g: 30, b: 30 } },
    })
      .png()
      .toBuffer();
    const png2 = await sharp({
      create: { width: 100, height: 200, channels: 3, background: { r: 220, g: 220, b: 220 } },
    })
      .png()
      .toBuffer();
    let frameIdx = 0;
    const tappedCoords: Array<{ x: number; y: number }> = [];
    const fakeAdb = {
      getScreenSize: async () => ({ width: 1080, height: 2374 }),
      getCurrentApp: async () => xhsApp,
      dumpUiHierarchyXml: async () => "<hierarchy></hierarchy>",
      tap: async (_serial: string, x: number, y: number) => {
        tappedCoords.push({ x, y });
      },
    } as unknown as ADBController;

    const collectedInRunner: unknown[] = [];
    const events: Array<{ type: string; action?: string; message: string }> = [];
    const userPrompts: string[] = [];
    let stepCall = 0;
    const runner = new PhoneAgentRunner(
      fakeAdb,
      "dev-xhs",
      "采集小红书笔记",
      "sk-test",
      "http://127.0.0.1:1/v1",
      "qwenwork/flash",
      { ...DEFAULT_SAFETY_CONFIG, stepDelaySec: 0.05 },
      (ev) => events.push({ type: ev.type, action: ev.action, message: ev.message }),
      undefined,
      undefined,
      async () => ({ bytes: frameIdx++ % 2 === 0 ? png1 : png2, source: "scrcpy" }),
      false,
      {
        onCollect: (payload) => {
          collectedInRunner.push(payload);
        },
      },
    );

    const responses = [
      JSON.stringify({
        thought: "第一条收集",
        action: "collect",
        collected: { title: "实习怎么办", author: "小红薯633FA606", content: "正文内容", keyword: "实习怎么办" },
      }),
      JSON.stringify({
        thought: "重复收集同一条",
        action: "collect",
        collected: { title: "实习怎么办", author: "小红薯633FA606", content: "正文内容", keyword: "实习怎么办" },
      }),
      JSON.stringify({
        thought: "使用 click 别名点击",
        action: "click",
        x: 500,
        y: 500,
      }),
      JSON.stringify({
        thought: "完成",
        action: "finish",
        reason: "done",
      }),
    ];
    // Stub OpenAI client completion call inside runner
    (
      runner as unknown as {
        client: { chat: { completions: { create: (body: Record<string, unknown>) => Promise<unknown> } } };
      }
    ).client = {
      chat: {
        completions: {
          create: async (body: Record<string, unknown>) => {
            const messages = body.messages as Array<{ content: unknown }>;
            const userMsg = messages[1]?.content as Array<{ type: string; text?: string }>;
            userPrompts.push(userMsg.find((p) => p.type === "text")?.text ?? "");
            const content = responses[stepCall++] ?? responses[responses.length - 1]!;
            return { choices: [{ message: { content } }] };
          },
        },
      },
    };

    await runner.run();
    expect(collectedInRunner.length).toBe(1);
    expect(tappedCoords.length).toBe(1);
    expect(events.some((e) => e.message.includes("已跳过重复采集"))).toBe(true);
    expect(events.some((e) => e.action === "tap")).toBe(true);
    expect(userPrompts[1]).toContain("本轮已采集清单（共 1 条");
    expect(userPrompts[1]).toContain("《实习怎么办》 · 小红薯633FA606");
  });
});

describe("Personas & Comment Library", () => {
  test("AppDatabase seeds defaults once, supports persona & library CRUD, bulk import, and saved_tasks fields", async () => {
    const db = new AppDatabase(":memory:");
    const initialPersonas = db.listPersonas();
    const initialLibs = db.listCommentLibraries();
    expect(initialPersonas.length).toBe(3);
    expect(initialLibs.length).toBeGreaterThanOrEqual(2);

    const parsedBulk = parseBulkCommentLines(
      "种草推荐 | 续航真顶，露营用两天还有电\n[避坑提醒] 注意看防水等级，雨天别买IPX2以下\n纯路人点赞\n种草推荐 | 续航真顶，露营用两天还有电",
    );
    expect(parsedBulk).toEqual([
      { content: "续航真顶，露营用两天还有电", scene_tag: "种草推荐", weight: 1 },
      { content: "注意看防水等级，雨天别买IPX2以下", scene_tag: "避坑提醒", weight: 1 },
      { content: "纯路人点赞", scene_tag: "", weight: 1 },
    ]);

    const customPersona = db.createPersona({
      name: "户外装备老炮",
      role_tag: "硬核实测",
      description: "经常徒步露营的老玩家",
      tone_style: "干脆利落，15-35字",
      comment_rules: "先结合视频和评论区观点，再自然带出装备建议",
      default_intent: "推荐轻量化防水露营灯",
      default_comment_mode: "hybrid",
    });
    expect(customPersona.name).toBe("户外装备老炮");
    expect(customPersona.default_comment_mode).toBe("hybrid");

    const customLib = db.createCommentLibrary({
      name: "露营灯评论库",
      description: "露营类短视频评论素材",
      persona_id: customPersona.id,
    });
    expect(db.getPersona(customPersona.id)?.default_library_id).toBe(customLib.id);
    const addedItems = db.createCommentItemsBulk(customLib.id, parsedBulk);
    expect(addedItems.length).toBe(3);
    expect(db.getCommentLibrary(customLib.id)?.enabled_count).toBe(3);

    db.markCommentItemUsed(addedItems[0]!.id);
    expect(db.getCommentItem(addedItems[0]!.id)?.use_count).toBe(1);
    db.resetLibraryUsage(customLib.id);
    expect(db.getCommentItem(addedItems[0]!.id)?.use_count).toBe(0);

    const tpl = db.saveTaskTemplate({
      name: "刷露营视频评论",
      task: "打开抖音刷露营相关视频并评论",
      loop_mode: "count",
      target_rounds: 5,
      round_delay_sec: 2,
      rotate_ip_every: 0,
      persona_id: customPersona.id,
      library_id: customLib.id,
      comment_mode: "hybrid",
      promo_intent: "顺带推荐轻量化露营灯",
    });
    expect(tpl.persona_id).toBe(customPersona.id);
    expect(tpl.library_id).toBe(customLib.id);
    expect(tpl.comment_mode).toBe("hybrid");
    expect(tpl.promo_intent).toBe("顺带推荐轻量化露营灯");
  });

  test("Persona routes, bulk import, and AgentManager validation work end-to-end", async () => {
    const db = new AppDatabase(":memory:");
    const testApp = createApp(db);

    const listPersonasRes = await testApp.handle(new Request("http://localhost/api/personas"));
    expect(listPersonasRes.status).toBe(200);
    const { personas } = (await listPersonasRes.json()) as { personas: Array<{ id: number; name: string }> };
    expect(personas.length).toBe(3);

    const createLibRes = await testApp.handle(
      new Request("http://localhost/api/comment-libraries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "空测试库", description: "用于校验空库拦截" }),
      }),
    );
    expect(createLibRes.status).toBe(200);
    const { library: emptyLib } = (await createLibRes.json()) as { library: { id: number } };

    // library_only with empty library should fail fast with 400
    const startEmptyRes = await testApp.handle(
      new Request("http://localhost/api/agent/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serial: "emulator-5554",
          task: "刷文章发评论",
          api_key: "local",
          base_url: "http://127.0.0.1:11434/v1",
          model: "qwen3-vl",
          library_id: emptyLib.id,
          comment_mode: "library_only",
        }),
      }),
    );
    expect(startEmptyRes.status).toBe(400);
    const errBody = (await startEmptyRes.json()) as { detail: string };
    expect(errBody.detail).toContain("没有已启用的评论条目");

    // Bulk import items via route
    const bulkRes = await testApp.handle(
      new Request(`http://localhost/api/comment-libraries/${emptyLib.id}/items`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bulk_text: "场景A | 第一条评论\n场景B | 第二条评论",
        }),
      }),
    );
    expect(bulkRes.status).toBe(200);
    const bulkData = (await bulkRes.json()) as { created_count: number; items: Array<{ id: number; scene_tag: string }> };
    expect(bulkData.created_count).toBe(2);
    expect(bulkData.items[0]?.scene_tag).toBe("场景A");
  });

  test("buildPersonaPromptSection and PhoneAgentRunner track library usage, comment mode, and search exemption", async () => {
    const db = new AppDatabase(":memory:");
    const persona = db.listPersonas()[0]!;
    const lib = db.listCommentLibraries()[0]!;
    const libItems = db.listCommentItems(lib.id, true);
    expect(libItems.length).toBeGreaterThanOrEqual(2);

    const usedInRun = new Set<number>([libItems[0]!.id]);
    const ranked = selectLibraryItemsForPrompt(libItems, usedInRun, 10);
    expect(ranked[ranked.length - 1]?.id).toBe(libItems[0]!.id);

    const aiOnlyPrompt = buildPersonaPromptSection({
      persona,
      commentMode: "ai_only",
      libraryName: lib.name,
      promoIntent: "宣传新款便携咖啡机",
      libraryItems: libItems,
      usedIdsInRun: new Set(),
      postedComments: [],
    });
    expect(aiOnlyPrompt).toContain("纯 AI 风格自由发挥（不使用内容库）");
    expect(aiOnlyPrompt).toContain("宣传新款便携咖啡机");
    expect(aiOnlyPrompt).not.toContain(`[ID:${libItems[0]!.id}]`);

    const libOnlyPrompt = buildPersonaPromptSection({
      persona,
      commentMode: "library_only",
      libraryName: lib.name,
      promoIntent: "",
      libraryItems: libItems,
      usedIdsInRun: usedInRun,
      postedComments: ["之前发过的一条评论"],
    });
    expect(libOnlyPrompt).toContain("严格使用内容库");
    expect(libOnlyPrompt).toContain(`[ID:${libItems[0]!.id}] [本轮已用过-尽量避开]`);
    expect(libOnlyPrompt).toContain("之前发过的一条评论");

    expect(isCommentTypingAction("在搜索框输入关键词露营灯", "露营灯", {})).toBe(false);
    expect(isCommentTypingAction("在评论输入框输入评论", "说得太对了", { comment_used: true })).toBe(true);

    const png1 = await makePng(20, 40, 60);
    const png2 = await makePng(80, 120, 160);
    const png3 = await makePng(140, 180, 220);
    const frames = [png1, png2, png3];
    let frameIdx = 0;
    const typedTexts: string[] = [];
    const usedIdsCallback: number[] = [];
    const events: Array<{ message: string; action?: string }> = [];
    const capturedPrompts: string[] = [];

    const fakeAdb = {
      getScreenSize: async () => ({ width: 1080, height: 2400 }),
      getCurrentApp: async () => "com.ss.android.ugc.aweme",
      dumpUiHierarchyXml: async () => "",
      screenshotBytes: async () => frames[frameIdx++ % frames.length]!,
      inputText: async (_serial: string, text: string) => {
        typedTexts.push(text);
      },
      tap: async () => {},
      longPress: async () => {},
      swipe: async () => {},
      keyevent: async () => {},
      launchApp: async () => "com.ss.android.ugc.aweme",
      isScreenAwake: async () => true,
      restorePreviousIme: async () => {},
    } as unknown as ADBController;

    const runner = new PhoneAgentRunner(
      fakeAdb,
      "dev-persona",
      "刷露营视频并根据评论区氛围发评论",
      "sk-test",
      "http://127.0.0.1:1/v1",
      "qwen-vl-max",
      { ...DEFAULT_SAFETY_CONFIG, stepDelaySec: 0.05 },
      (ev) => events.push({ message: ev.message, action: ev.action }),
      undefined,
      undefined,
      async () => ({ bytes: frames[frameIdx++ % frames.length]!, source: "scrcpy" }),
      false,
      {
        personaConfig: {
          persona,
          libraryId: lib.id,
          libraryName: lib.name,
          commentMode: "hybrid",
          promoIntent: "自然推荐轻量化露营灯",
          getLibraryItems: () => db.listCommentItems(lib.id, true),
          onUseLibraryItem: (id) => {
            usedIdsCallback.push(id);
            db.markCommentItemUsed(id);
          },
        },
      },
    );

    const firstItem = libItems[0]!;
    const responses = [
      JSON.stringify({
        thought: "在搜索框输入搜索关键词",
        action: "type",
        text: "露营装备",
      }),
      JSON.stringify({
        thought: "查看视频和评论区后，结合人设在评论区输入评论",
        action: "type",
        text: `${firstItem.content}（顺便安利下轻量化露营灯）`,
        comment_used: true,
        library_item_id: firstItem.id,
      }),
      JSON.stringify({
        thought: "完成评论任务",
        action: "finish",
        reason: "done",
      }),
    ];
    let stepCall = 0;
    (
      runner as unknown as {
        client: { chat: { completions: { create: (body: Record<string, unknown>) => Promise<unknown> } } };
      }
    ).client = {
      chat: {
        completions: {
          create: async (body: Record<string, unknown>) => {
            const messages = body.messages as Array<{ content: unknown }>;
            const userMsg = messages[1]?.content as Array<{ type: string; text?: string }>;
            capturedPrompts.push(userMsg.find((p) => p.type === "text")?.text ?? "");
            const content = responses[stepCall++] ?? responses[responses.length - 1]!;
            return { choices: [{ message: { content } }] };
          },
        },
      },
    };

    await runner.run();
    expect(typedTexts).toEqual(["露营装备", `${firstItem.content}（顺便安利下轻量化露营灯）`]);
    expect(usedIdsCallback).toEqual([firstItem.id]);
    expect(db.getCommentItem(firstItem.id)?.use_count).toBe(1);
    expect(events.some((e) => e.message.includes(`内容库#${firstItem.id}`))).toBe(true);
    // Step 1 prompt includes persona + intent + library; Step 3 prompt should NOT include search keyword "露营装备" as posted comment, but SHOULD include posted comment!
    expect(capturedPrompts[0]).toContain("【人物风格与评论策略】");
    expect(capturedPrompts[0]).toContain("自然推荐轻量化露营灯");
    expect(capturedPrompts[2]).toContain("本任务已发表过的评论");
    expect(capturedPrompts[2]).toContain(firstItem.content);
    expect(capturedPrompts[2]).not.toContain("- 露营装备\n");
  });
});

describe("Schema-free & Chinese-alias collected rendering and normalization", () => {
  test("normalizeCollectedPayload maps Chinese aliases, drops placeholders, and preserves custom fields", () => {
    const xhsApp = "topResumedActivity=ActivityRecord{1 u999 com.xingin.xhs/.index.v2.IndexActivityV2}";
    const cnPost = normalizeCollectedPayload(
      {
        action: "collect",
        collected: {
          关键词: "大学生找不到工作",
          标题: "好崩溃呀0实习",
          作者昵称: "奶蛙第一腿毛",
          发帖正文: "大四会计学0实习求助",
          话题标签: ["#应届生", "#求职"],
          点赞数: "1048",
          收藏数: "未显示",
          评论数: "219",
          发布时间: "Oct 17",
          地区: "Guangxi",
        },
      },
      xhsApp,
    );
    expect(cnPost?.keyword).toBe("大学生找不到工作");
    expect(cnPost?.title).toBe("好崩溃呀0实习");
    expect(cnPost?.author).toBe("奶蛙第一腿毛");
    expect(cnPost?.content).toBe("大四会计学0实习求助");
    expect(cnPost?.tags).toEqual(["#应届生", "#求职"]);
    expect(cnPost?.likes).toBe("1048");
    expect(cnPost?.collects).toBeUndefined();
    expect(cnPost?.comments_count).toBe("219");
    expect(cnPost?.publish_info).toBe("Oct 17");
    expect(cnPost?.地区).toBe("Guangxi");
    expect(cnPost?.标题).toBeUndefined();
    expect(cnPost?.作者昵称).toBeUndefined();
  });

  test("frontend collected utils render legacy Chinese raw_json and arbitrary custom schemas without empty rows", async () => {
    // 1) Legacy DB row where standard SQL columns are empty and raw_json has Chinese keys
    const legacyRow = {
      id: 14,
      run_id: 16,
      serial: "192.168.21.4:33595",
      app_package: "com.xingin.xhs",
      keyword: "",
      note_type: "",
      title: "",
      author: "",
      content: "",
      tags_json: "[]",
      likes: "",
      collects: "",
      comments_count: "",
      publish_info: "",
      comments_json: "[]",
      raw_json: JSON.stringify({
        关键词: "大学生找不到工作",
        标题: "好崩溃呀0实习",
        作者昵称: "奶蛙第一腿毛",
        发帖正文: "大四会计学0实习求助",
        话题标签: ["#应届生", "#求职"],
        点赞数: "1048",
        收藏数: "未显示",
        评论数: "219",
        发布时间: "Oct 17",
        地区: "Guangxi",
        app_package: "com.xingin.xhs",
      }),
      created_at: "2026-11-27T02:44:36.287Z",
    };

    const parsedLegacy = parseCollectedPost(legacyRow);
    expect(parsedLegacy.sourceSummary).toBe("大学生找不到工作 · com.xingin.xhs");
    expect(parsedLegacy.mainSummary).toBe("《好崩溃呀0实习》 大四会计学0实习求助");
    expect(parsedLegacy.extraSummary).toContain("奶蛙第一腿毛");
    expect(parsedLegacy.extraSummary).toContain("赞 1048");
    expect(parsedLegacy.extraSummary).not.toContain("未显示");
    expect(parsedLegacy.extraSummary).toContain("地区: Guangxi");

    const legacyPairs = buildCollectedDetailPairs(legacyRow);
    expect(legacyPairs.every(([, val]) => val && val !== "—")).toBe(true);
    expect(legacyPairs.some(([label, val]) => label === "地区" && val === "Guangxi")).toBe(true);
    expect(legacyPairs.some(([label]) => label === "精选评论")).toBe(false);

    // 2) Completely schema-free custom fields without title/author/content
    const customRow1 = {
      id: 21,
      run_id: 18,
      serial: "dev-1",
      app_package: "com.taobao.idlefish",
      keyword: "",
      note_type: "",
      title: "",
      author: "",
      content: "",
      tags_json: "[]",
      likes: "",
      collects: "",
      comments_count: "",
      publish_info: "",
      comments_json: "[]",
      raw_json: JSON.stringify({
        商品名: "MacBook Pro 14",
        价格: "¥5800",
        成色: "95新",
        地区: "杭州",
      }),
      created_at: "2026-11-27T03:00:00.000Z",
    };
    const parsedCustom = parseCollectedPost(customRow1);
    expect(parsedCustom.mainSummary).toBe("商品名: MacBook Pro 14");
    expect(parsedCustom.extraSummary).toBe("价格: ¥5800 · 成色: 95新 · 地区: 杭州");

    const customPairs = buildCollectedDetailPairs(customRow1);
    expect(customPairs.map(([k]) => k)).toEqual(["商品名", "价格", "成色", "地区", "来源设备 / 应用", "采集时间"]);

    const dynLegacy = buildDynamicCollectedTable([legacyRow]);
    expect(dynLegacy.columns.map((c) => c.label)).toEqual([
      "关键词",
      "标题",
      "作者",
      "正文内容",
      "标签",
      "点赞",
      "评论数",
      "补充信息",
      "地区",
    ]);

    const dynCustom = buildDynamicCollectedTable([customRow1]);
    expect(dynCustom.columns.map((c) => c.label)).toEqual(["商品名", "价格", "成色", "地区"]);
    expect(dynCustom.rows[0]?.cells["custom:价格"]).toBe("¥5800");

    // 3) CSV export merges legacy Chinese aliases into unified columns
    const db = new AppDatabase(":memory:");
    const testApp = createApp(db);
    const runId = db.createTaskRun({
      serial: "192.168.21.4:33595",
      task: "采集",
      model: "qwenwork/flash",
      base_url: "http://127.0.0.1:3425/v1",
      loop_mode: "once",
      target_rounds: 1,
    });
    db.db
      .query(
        `INSERT INTO collected_posts (run_id, serial, app_package, raw_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(runId, "192.168.21.4:33595", "com.xingin.xhs", legacyRow.raw_json, legacyRow.created_at);
    const csvRes = await testApp.handle(new Request(`http://localhost/api/collected/export?format=csv&run_id=${runId}`));
    const csvText = await csvRes.text();
    const headerLine = csvText.split("\r\n")[0]!;
    expect(headerLine).toContain('"标题"');
    expect(headerLine).toContain('"作者"');
    expect(headerLine).toContain('"正文内容"');
    expect(headerLine).toContain('"地区"');
    expect(headerLine).not.toContain('"作者昵称"');
    expect(headerLine).not.toContain('"发帖正文"');
  });

  test("task templates and runs persist collect_fields, inject prompt constraints, and order dynamic columns", async () => {
    expect(normalizeCollectFields(["商品名, 价格", "店铺", "价格", " 成色 "])).toEqual([
      "商品名",
      "价格",
      "店铺",
      "成色",
    ]);
    expect(
      normalizeCollectFieldSpecs([
        { key: "price", label: "价格" },
        { key: "shop_name", label: "店铺名称" },
      ]),
    ).toEqual([
      { key: "price", label: "价格" },
      { key: "shop_name", label: "店铺名称" },
    ]);

    const db = new AppDatabase(":memory:");
    const testApp = createApp(db);

    // Default collection templates seeded once
    const listCollectRes = await testApp.handle(new Request("http://localhost/api/collect-templates"));
    expect(listCollectRes.status).toBe(200);
    const listCollectData = (await listCollectRes.json()) as {
      templates: Array<{ id: number; name: string; fields: Array<{ key: string; label: string }> }>;
    };
    expect(listCollectData.templates.length).toBeGreaterThanOrEqual(2);

    // Create, update, and bind custom collection template
    const createCollectRes = await testApp.handle(
      new Request("http://localhost/api/collect-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "测试商品采集模板",
          description: "只采集商品名、价格和地区",
          fields: [
            { key: "product_name", label: "商品名称" },
            { key: "price", label: "价格" },
            { key: "region", label: "发货地" },
          ],
        }),
      }),
    );
    expect(createCollectRes.status).toBe(200);
    const createdCollect = (await createCollectRes.json()) as {
      template: { id: number; name: string; fields: Array<{ key: string; label: string }> };
    };
    expect(createdCollect.template.fields).toEqual([
      { key: "product_name", label: "商品名称" },
      { key: "price", label: "价格" },
      { key: "region", label: "发货地" },
    ]);

    const createRes = await testApp.handle(
      new Request("http://localhost/api/tasks/saved", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "闲鱼比价采集",
          task: "搜索 MacBook Pro 并采集商品信息",
          loop_mode: "once",
          collect_template_id: createdCollect.template.id,
          collect_fields: [
            { key: "price", label: "价格" },
            { key: "product_name", label: "商品名称" },
            { key: "region", label: "发货地" },
          ],
        }),
      }),
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as {
      task: { id: number; collect_template_id: number | null; collect_fields: Array<{ key: string; label: string }> };
    };
    expect(created.task.collect_template_id).toBe(createdCollect.template.id);
    expect(created.task.collect_fields).toEqual([
      { key: "price", label: "价格" },
      { key: "product_name", label: "商品名称" },
      { key: "region", label: "发货地" },
    ]);

    const updateRes = await testApp.handle(
      new Request(`http://localhost/api/tasks/saved/${created.task.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "闲鱼比价采集",
          task: "搜索 MacBook Pro 并采集商品信息",
          loop_mode: "once",
          collect_template_id: createdCollect.template.id,
          collect_fields: [
            { key: "region", label: "发货地" },
            { key: "price", label: "价格" },
            { key: "product_name", label: "商品名称" },
          ],
        }),
      }),
    );
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as {
      task: { collect_fields: Array<{ key: string; label: string }> };
    };
    expect(updated.task.collect_fields.map((f) => f.key)).toEqual(["region", "price", "product_name"]);

    // Strict restriction: Chinese label remaps to English key, and unlisted fields are stripped
    const restricted = normalizeCollectedPayload(
      {
        action: "collect",
        collected: {
          商品名称: "MacBook Pro 14",
          price: "¥5800",
          发货地: "杭州",
          多余字段: "不应保留",
        },
      },
      "topResumedActivity=ActivityRecord{1 u0 com.taobao.idlefish/.MainActivity}",
      createdCollect.template.fields,
    );
    expect(restricted).toEqual({
      product_name: "MacBook Pro 14",
      price: "¥5800",
      region: "杭州",
      app_package: "com.taobao.idlefish",
    });

    // Dynamic table + frontend labelMap display Chinese labels for English keys
    const ordered = buildDynamicCollectedTable(
      [
        {
          id: 1,
          run_id: 1,
          serial: "dev-1",
          app_package: "com.taobao.idlefish",
          keyword: "",
          note_type: "",
          title: "",
          author: "",
          content: "",
          tags_json: "[]",
          likes: "",
          collects: "",
          comments_count: "",
          publish_info: "",
          comments_json: "[]",
          raw_json: JSON.stringify(restricted),
          created_at: "2026-11-27T03:00:00.000Z",
        },
      ],
      [{ key: "region", label: "发货地" }, { key: "price", label: "价格" }, { key: "product_name", label: "商品名称" }],
    );
    expect(ordered.columns.map((c) => c.label)).toEqual(["发货地", "价格", "商品名称"]);
    expect(ordered.rows[0]?.cells["custom:price"]).toBe("¥5800");

    // Verify upsertCollectedPost dedups content-only items without title
    const dedupRunId = db.createTaskRun({
      serial: "dev-1",
      task: "内容去重测试",
      model: "qwen-vl-max",
      base_url: "http://127.0.0.1:1/v1",
      loop_mode: "once",
      target_rounds: 1,
    });
    const c1 = db.upsertCollectedPost({
      run_id: dedupRunId,
      serial: "dev-1",
      payload: { content: "同一段无标题正文", app_package: "com.xingin.xhs" },
    });
    const c2 = db.upsertCollectedPost({
      run_id: dedupRunId,
      serial: "dev-1",
      payload: { content: "同一段无标题正文", likes: "99", app_package: "com.xingin.xhs" },
    });
    expect(c1.inserted).toBe(true);
    expect(c2.inserted).toBe(false);
    expect(c2.record.likes).toBe("99");

    // Verify PhoneAgentRunner injects planned collectFieldSpecs into VLM prompt & allows 5 distinct custom-key collects
    const png1 = await makePng(20, 40, 60);
    const png2 = await makePng(210, 210, 210);
    let fIdx = 0;
    const fakeAdb = {
      getScreenSize: async () => ({ width: 1080, height: 2400 }),
      getCurrentApp: async () => "com.taobao.idlefish",
      dumpUiHierarchyXml: async () => "",
    } as unknown as ADBController;
    const prompts: string[] = [];
    const collectedInRunner: unknown[] = [];
    const runner = new PhoneAgentRunner(
      fakeAdb,
      "dev-1",
      "采集商品价格",
      "sk-test",
      "http://127.0.0.1:1/v1",
      "qwen-vl-max",
      { ...DEFAULT_SAFETY_CONFIG, maxRepeatActions: 4, stepDelaySec: 0.05 },
      () => {},
      undefined,
      undefined,
      async () => ({ bytes: fIdx++ % 2 === 0 ? png1 : png2, source: "scrcpy" }),
      false,
      {
        collectFieldSpecs: [
          { key: "product_name", label: "商品名称" },
          { key: "price", label: "价格" },
          { key: "region", label: "发货地" },
        ],
        onCollect: (payload) => collectedInRunner.push(payload),
      },
    );
    const runnerReplies = [1, 2, 3, 4, 5].map((n) =>
      JSON.stringify({
        action: "collect",
        collected: { product_name: `商品 ${n}`, price: `¥${n * 100}`, region: "杭州" },
      }),
    );
    runnerReplies.push(JSON.stringify({ action: "finish", reason: "done" }));
    let rIdx = 0;
    (
      runner as unknown as {
        client: { chat: { completions: { create: (body: Record<string, unknown>) => Promise<unknown> } } };
      }
    ).client = {
      chat: {
        completions: {
          create: async (body: Record<string, unknown>) => {
            const messages = body.messages as Array<{ content: unknown }>;
            const userMsg = messages[1]?.content as Array<{ type: string; text?: string }>;
            prompts.push(userMsg.find((p) => p.type === "text")?.text ?? "");
            const content = runnerReplies[rIdx++] ?? runnerReplies[runnerReplies.length - 1]!;
            return { choices: [{ message: { content } }] };
          },
        },
      },
    };
    await runner.run();
    expect(prompts[0]).toContain("【采集字段模板限制");
    expect(prompts[0]).toContain("product_name（商品名称）");
    expect(collectedInRunner.length).toBe(5);
  });

  test("Default seeds are business-neutral and external seed.json auto-injects idempotently", async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    // 1. Built-in defaults should be generic / business-neutral
    const defaultDb = new AppDatabase(":memory:");
    const defaultPersonaNames = defaultDb.listPersonas().map((p) => p.name);
    expect(defaultPersonaNames).not.toContain("实习求职过来人");
    expect(defaultPersonaNames).toContain("真实体验分享者");
    expect(defaultDb.listCollectionTemplates().map((t) => t.name)).toContain("图文笔记采集");
    const defaultTaskNames = defaultDb.listSavedTasks().map((t) => t.name);
    expect(defaultTaskNames).toContain("示例：自动更新小红书昵称与头像");
    expect(defaultTaskNames).toContain("示例：自动更新抖音昵称与头像");
    expect(defaultTaskNames).toContain("抖音漫游养号");
    expect(defaultTaskNames).toContain("小红书漫游养号");
    // Re-seeding default saved tasks via route is idempotent
    const defaultApp = createApp(defaultDb);
    const seedTasksRes = await defaultApp.handle(
      new Request("http://localhost/api/tasks/saved/seed-defaults", { method: "POST" }),
    );
    expect(seedTasksRes.status).toBe(200);
    const seedTasksJson = (await seedTasksRes.json()) as { added: number };
    expect(seedTasksJson.added).toBe(0);
    defaultDb.db.close();

    // 2. External seed.json auto-detect & inject on init + idempotent re-apply
    const dir = mkdtempSync(join(tmpdir(), "phone-adb-seed-test-"));
    try {
      const seedFile = join(dir, "seed.json");
      writeFileSync(
        seedFile,
        JSON.stringify({
          personas: [
            {
              name: "咖啡器材玩家",
              role_tag: "手冲爱好者",
              description: "关注萃取参数与性价比器材",
              tone_style: "客观温和，20-40字",
              comment_rules: "先看正文器材型号再聊体验",
              default_comment_mode: "hybrid",
              default_library_name: "咖啡器材互动库",
            },
          ],
          comment_libraries: [
            {
              name: "咖啡器材互动库",
              description: "手冲与意式器材评论素材",
              persona_name: "咖啡器材玩家",
              items: [
                { scene_tag: "磨豆机", content: "这台刀盘均匀度确实稳，日常手冲够用了", weight: 3 },
                { scene_tag: "水温", content: "深烘豆降两度水温喝起来苦感会少很多", weight: 2 },
              ],
            },
          ],
          collection_templates: [
            {
              name: "咖啡评测采集",
              description: "采集咖啡器材评测字段",
              fields: [
                { key: "brand", label: "品牌" },
                { key: "price", label: "价格" },
              ],
            },
          ],
          saved_tasks: [
            {
              name: "咖啡评测巡检",
              task: "打开小红书搜索手冲磨豆机评测并评论采集",
              loop_mode: "count",
              target_rounds: 3,
              persona_name: "咖啡器材玩家",
              library_name: "咖啡器材互动库",
              comment_mode: "hybrid",
              promo_intent: "自然交流萃取体验",
              collect_template_name: "咖啡评测采集",
            },
          ],
        }),
        "utf8",
      );

      const seededDb = new AppDatabase(":memory:", { seedPath: seedFile });
      const personas = seededDb.listPersonas();
      const libs = seededDb.listCommentLibraries();
      const collectTpls = seededDb.listCollectionTemplates();
      const savedTasks = seededDb.listSavedTasks();

      expect(personas.map((p) => p.name)).toEqual(["咖啡器材玩家"]);
      expect(libs.map((l) => l.name)).toEqual(["咖啡器材互动库"]);
      expect(libs[0]?.item_count).toBe(2);
      expect(personas[0]?.default_library_id).toBe(libs[0]?.id);
      expect(collectTpls.map((t) => t.name)).toEqual(["咖啡评测采集"]);
      expect(savedTasks.length).toBe(1);
      expect(savedTasks[0]?.persona_id).toBe(personas[0]?.id);
      expect(savedTasks[0]?.library_id).toBe(libs[0]?.id);
      expect(savedTasks[0]?.collect_template_id).toBe(collectTpls[0]?.id);
      expect(savedTasks[0]?.collect_fields).toEqual([
        { key: "brand", label: "品牌" },
        { key: "price", label: "价格" },
      ]);

      // Idempotent re-apply adds 0 duplicates
      const reapply = seededDb.applySeedConfig(seedFile);
      expect(reapply.added_personas).toBe(0);
      expect(reapply.added_libraries).toBe(0);
      expect(reapply.added_collect_templates).toBe(0);
      expect(reapply.added_saved_tasks).toBe(0);
      seededDb.db.close();

      // 3. Invalid JSON seed falls back cleanly to built-in defaults
      const badSeedFile = join(dir, "bad-seed.json");
      writeFileSync(badSeedFile, "{ not valid json", "utf8");
      const fallbackDb = new AppDatabase(":memory:", { seedPath: badSeedFile });
      expect(fallbackDb.listPersonas().map((p) => p.name)).toContain("真实体验分享者");
      fallbackDb.db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("Cross-platform preflight discovery and Windows netstat parsing work cleanly", async () => {
    const { parseNetstatListeningPorts } = await import("../src/local-presets");
    const { formatPreflightReport, resolveScrcpyServerCandidates } = await import("../src/preflight");

    const winNetstat = [
      "Active Connections",
      "  Proto  Local Address          Foreign Address        State           PID",
      "  TCP    127.0.0.1:11434        0.0.0.0:0              LISTENING       1234",
      "  TCP    0.0.0.0:8000           0.0.0.0:0              LISTENING       5678",
      "  TCP    [::1]:1234             [::]:0                 LISTENING       9012",
      "  TCP    127.0.0.1:5432         0.0.0.0:0              LISTENING       4444",
      "  TCP    127.0.0.1:11434        127.0.0.1:55123        ESTABLISHED     1234",
    ].join("\r\n");
    const parsedWin = parseNetstatListeningPorts(winNetstat);
    expect(parsedWin.map((p) => p.port)).toEqual([11434, 8000, 1234]);

    const winCandidates = resolveScrcpyServerCandidates("C:\\tools\\scrcpy\\scrcpy.exe", "win32", undefined);
    expect(winCandidates.some((c) => c.endsWith("scrcpy-server"))).toBe(true);
    const linuxCandidates = resolveScrcpyServerCandidates("/usr/bin/scrcpy", "linux", undefined);
    expect(linuxCandidates).toContain("/usr/share/scrcpy/scrcpy-server");
    const macCandidates = resolveScrcpyServerCandidates("/opt/homebrew/bin/scrcpy", "darwin", undefined);
    expect(macCandidates).toContain("/opt/homebrew/share/scrcpy/scrcpy-server");

    const sampleMissing = {
      ok: false,
      platform: "win32" as NodeJS.Platform,
      missing: ["scrcpy", "ffmpeg"] as Array<"adb" | "scrcpy" | "scrcpy-server" | "ffmpeg">,
      tools: [
        { id: "adb" as const, label: "ADB", ok: true, path: "C:\\adb.exe", version: "1.0.41" },
        { id: "scrcpy" as const, label: "scrcpy", ok: false, path: "", version: "", detail: "missing scrcpy" },
        { id: "scrcpy-server" as const, label: "scrcpy-server", ok: false, path: "", version: "" },
        { id: "ffmpeg" as const, label: "ffmpeg", ok: false, path: "", version: "", detail: "missing ffmpeg" },
      ],
    };
    expect(formatPreflightReport(sampleMissing, "win32")).toContain("scoop install adb scrcpy ffmpeg");
    expect(formatPreflightReport(sampleMissing, "darwin")).toContain("brew install android-platform-tools scrcpy ffmpeg");
    expect(formatPreflightReport(sampleMissing, "linux")).toContain("sudo apt install -y adb scrcpy ffmpeg");
  });
});

describe("Built-in VitePress docs routes", () => {
  test("GET /docs redirects to /docs/, /docs/go-console returns to /, and /docs/ serves built HTML", async () => {
    const resRedirect = await app.handle(new Request("http://127.0.0.1/docs"));
    expect(resRedirect.status).toBe(302);
    expect(resRedirect.headers.get("location")).toBe("/docs/");

    const resGoConsole = await app.handle(new Request("http://127.0.0.1/docs/go-console"));
    expect(resGoConsole.status).toBe(302);
    expect(resGoConsole.headers.get("location")).toBe("/");

    const resIndex = await app.handle(new Request("http://127.0.0.1/docs/"));
    expect(resIndex.status).toBe(200);
    const html = await resIndex.text();
    expect(html).toContain("Phone ADB Agent");
    expect(html).toContain('<link rel="canonical" href="https://hey-yx.com/phoneagent/docs/">');
    expect(html).toContain("https://hey-yx.com/phoneagent/docs/og-cover.png");
    expect(html).toContain('"@type":"SoftwareApplication"');

    const resGuide = await app.handle(new Request("http://127.0.0.1/docs/guide/quickstart"));
    expect(resGuide.status).toBe(200);
    const guideHtml = await resGuide.text();
    expect(guideHtml).toContain("3 分钟快速上手");
    expect(guideHtml).toContain('<link rel="canonical" href="https://hey-yx.com/phoneagent/docs/guide/quickstart">');
    expect(guideHtml).toContain('"@type":"TechArticle"');

    const resCompare = await app.handle(new Request("http://127.0.0.1/docs/guide/architecture-comparison"));
    expect(resCompare.status).toBe(200);
    const compareHtml = await resCompare.text();
    expect(compareHtml).toContain("架构原理与方案对比");
    expect(compareHtml).toContain('"@type":"TechArticle"');

    const resFaq = await app.handle(new Request("http://127.0.0.1/docs/guide/faq"));
    expect(resFaq.status).toBe(200);
    const faqHtml = await resFaq.text();
    expect(faqHtml).toContain('"@type":"FAQPage"');
    expect(faqHtml).toContain('"@type":"BreadcrumbList"');
  });

  test("serves root and docs logo, favicon, SEO, and GEO assets with expected Content-Type", async () => {
    const cases: Array<{ path: string; contentType: string; contains?: string }> = [
      { path: "/favicon.svg", contentType: "image/svg+xml" },
      { path: "/favicon.ico", contentType: "image/x-icon" },
      { path: "/favicon-32x32.png", contentType: "image/png" },
      { path: "/apple-touch-icon.png", contentType: "image/png" },
      { path: "/logo.svg", contentType: "image/svg+xml" },
      { path: "/og-cover.png", contentType: "image/png" },
      { path: "/docs/favicon.svg", contentType: "image/svg+xml" },
      { path: "/docs/logo.svg", contentType: "image/svg+xml" },
      { path: "/docs/og-cover.png", contentType: "image/png" },
      { path: "/docs/robots.txt", contentType: "text/plain", contains: "Sitemap: https://hey-yx.com/phoneagent/docs/sitemap.xml" },
      { path: "/docs/sitemap.xml", contentType: "application/xml", contains: "https://hey-yx.com/phoneagent/docs/guide/architecture-comparison" },
      { path: "/docs/llms.txt", contentType: "text/plain", contains: "https://hey-yx.com/phoneagent/docs/llms-full.txt" },
      { path: "/docs/llms-full.txt", contentType: "text/plain", contains: "Phone ADB Agent" },
      { path: "/docs/guide/quickstart.md", contentType: "text/markdown", contains: "Canonical URL: https://hey-yx.com/phoneagent/docs/guide/quickstart" },
    ];

    for (const item of cases) {
      const res = await app.handle(new Request(`http://127.0.0.1${item.path}`));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")?.toLowerCase()).toContain(item.contentType);
      const buf = await res.arrayBuffer();
      expect(buf.byteLength).toBeGreaterThan(0);
      if (item.contains) {
        const text = new TextDecoder().decode(buf);
        expect(text).toContain(item.contains);
      }
    }
  });
});

describe("Collected field formatting and raw screencap parsing", () => {
  test("formatCollectedFieldValue, normalizeCollectedPayload, and formatUiTreeForPrompt preserve original layout losslessly", async () => {
    const { formatCollectedFieldValue } = await import("../web/src/utils/collected");

    expect(formatCollectedFieldValue("¥5800")).toBe("¥5800");
    expect(formatCollectedFieldValue("第一行\\n第二行\\t缩进")).toBe("第一行\n第二行\t缩进");
    expect(formatCollectedFieldValue('["评论一","评论二"]')).toBe("1. 评论一\n2. 评论二");
    expect(formatCollectedFieldValue('{"price":"5800","city":"杭州"}')).toBe('{\n  "price": "5800",\n  "city": "杭州"\n}');

    // Original single-paragraph prose is preserved verbatim without artificial line chopping
    const singleParagraph =
      "本人26届毕业生，7月毕业到现在投了快500份简历了，大部分都石沉大海或者初筛挂掉，希望能赶在年底前顺利上岸拿到心仪的工作机会。";
    expect(formatCollectedFieldValue(singleParagraph)).toBe(singleParagraph);

    // Multi-line & blank-line layout is preserved verbatim across UI tree -> normalize -> storage -> UI display
    const originalLayout = "第一行\n第二行\n\n第二段第一句\n第二段第二句";
    const normalized = normalizeCollectedPayload({
      action: "collect",
      collected: {
        title: "原文排版测试",
        content: originalLayout,
        notes: "要点一\\n要点二\\n\\n补充说明",
      },
    });
    expect(normalized?.content).toBe(originalLayout);
    expect(normalized?.notes).toBe("要点一\n要点二\n\n补充说明");
    expect(formatCollectedFieldValue(normalized?.content ?? "")).toBe(originalLayout);

    // Long multi-paragraph UI tree TextView (>240 chars) preserves \n and \n\n without early truncation
    const longMultiPara = `${"第一段内容展示原文排版细节。".repeat(12)}\n\n${"第二段内容继续保留完整段落。".repeat(10)}`;
    const escapedXml = longMultiPara.replace(/\n/g, "&#10;");
    const treePrompt = formatUiTreeForPrompt(
      parseUiHierarchyXml(
        `<hierarchy rotation="0"><node text="${escapedXml}" class="android.widget.TextView" bounds="[0,100][800,600]" /></hierarchy>`,
        1080,
        2400,
      ),
    );
    expect(treePrompt).toContain("\\n\\n第二段内容继续保留完整段落");
  });

  test("parseRawScreencapFrame handles 12-byte, 16-byte RGBA, RGB_888, and invalid buffers", async () => {
    const { parseRawScreencapFrame } = await import("../src/adb");

    // 12-byte Android <=10 RGBA_8888 header
    const w = 120;
    const h = 80;
    const buf12 = new Uint8Array(12 + w * h * 4);
    const dv12 = new DataView(buf12.buffer);
    dv12.setUint32(0, w, true);
    dv12.setUint32(4, h, true);
    dv12.setUint32(8, 1, true);
    buf12[12] = 0xab;
    const p12 = parseRawScreencapFrame(buf12);
    expect(p12).not.toBeNull();
    expect(p12?.width).toBe(120);
    expect(p12?.height).toBe(80);
    expect(p12?.channels).toBe(4);
    expect(p12?.pixels[0]).toBe(0xab);

    // 16-byte Android 11+ RGBA_8888 header with colorspace
    const buf16 = new Uint8Array(16 + w * h * 4);
    const dv16 = new DataView(buf16.buffer);
    dv16.setUint32(0, w, true);
    dv16.setUint32(4, h, true);
    dv16.setUint32(8, 1, true);
    dv16.setUint32(12, 0x080a0000, true);
    buf16[16] = 0xcd;
    const p16 = parseRawScreencapFrame(buf16);
    expect(p16).not.toBeNull();
    expect(p16?.channels).toBe(4);
    expect(p16?.pixels[0]).toBe(0xcd);

    // RGB_888 (3 channels)
    const bufRgb = new Uint8Array(16 + w * h * 3);
    const dvRgb = new DataView(bufRgb.buffer);
    dvRgb.setUint32(0, w, true);
    dvRgb.setUint32(4, h, true);
    dvRgb.setUint32(8, 3, true);
    const pRgb = parseRawScreencapFrame(bufRgb);
    expect(pRgb?.channels).toBe(3);

    // Unsupported pixel format -> null
    const dvBadFmt = new DataView(buf16.slice().buffer);
    dvBadFmt.setUint32(8, 99, true);
    expect(parseRawScreencapFrame(new Uint8Array(dvBadFmt.buffer))).toBeNull();

    // Truncated payload -> null
    expect(parseRawScreencapFrame(buf16.subarray(0, 100))).toBeNull();
  });
});

describe("Bugfix regressions", () => {
  test("normalizeCollectedPayload preserves explicit non-canonical keys from allowedSpecs and upsertCollectedPost merges custom-field updates in place", () => {
    const specs = [
      { key: "desc", label: "商品描述" },
      { key: "time", label: "上架时间" },
    ];
    const first = normalizeCollectedPayload(
      { action: "collect", collected: { desc: "轻量露营灯", time: "2小时前" } },
      "com.taobao.idlefish/MainActivity",
      specs,
    );
    expect(first).not.toBeNull();
    expect(first?.desc).toBe("轻量露营灯");
    expect(first?.time).toBe("2小时前");

    const db = new AppDatabase(":memory:");
    const runId = db.createTaskRun({
      serial: "DEV_CUSTOM",
      task: "采集自定义字段",
      model: "qwen-vl-max",
      base_url: "https://example.com/v1",
      loop_mode: "once",
      target_rounds: 1,
      collect_fields: specs,
    });

    const initialPayload = { desc: "轻量露营灯", app_package: "com.taobao.idlefish" };
    const r1 = db.upsertCollectedPost({ run_id: runId, serial: "DEV_CUSTOM", payload: initialPayload });
    expect(r1.inserted).toBe(true);

    const mergedPayload = { ...initialPayload, time: "2小时前" };
    const r2 = db.upsertCollectedPost({
      run_id: runId,
      serial: "DEV_CUSTOM",
      payload: mergedPayload,
      previousPayload: initialPayload,
    });
    expect(r2.inserted).toBe(false);
    expect(db.countCollectedPosts(runId)).toBe(1);
    expect(JSON.parse(r2.record.raw_json).time).toBe("2小时前");
    db.db.close();
  });

  test("ScrcpyStreamManager fallback tiers run when internal startup cleanup occurs, and external stopStream still aborts", async () => {
    const mgr = new ScrcpyStreamManager(new ADBController());
    const attempts: Array<{ codecOptsBlacklisted: boolean; controlBlacklisted: boolean; raw: boolean }> = [];
    const fakeInternals = mgr as unknown as {
      startStreamInternal: (serial: string, opts: { maxSize: number; maxFps: number }) => Promise<unknown>;
      ensureStream: (serial: string) => Promise<unknown>;
      cleanupSession: (serial: string) => Promise<void>;
      codecOptsBlacklist: Set<string>;
      controlBlacklist: Set<string>;
      rawFallbackSerials: Set<string>;
      isDeviceOnline: (serial: string) => Promise<boolean>;
    };

    fakeInternals.isDeviceOnline = async () => true;
    fakeInternals.startStreamInternal = async (serial: string) => {
      const snap = {
        codecOptsBlacklisted: fakeInternals.codecOptsBlacklist.has(serial),
        controlBlacklisted: fakeInternals.controlBlacklist.has(serial),
        raw: fakeInternals.rawFallbackSerials.has(serial),
      };
      attempts.push(snap);
      // Simulate internal cleanupSession during failed startup attempt
      await fakeInternals.cleanupSession(serial);
      if (snap.codecOptsBlacklisted) {
        return {
          serial,
          closed: false,
          maxSize: 900,
          maxFps: 30,
          lastUsedAt: Date.now(),
        };
      }
      return null;
    };

    const res = await fakeInternals.ensureStream("FALLBACK_DEV");
    expect(res).not.toBeNull();
    // 1st attempt + retryClean + codecOptsBlacklist tier
    expect(attempts.length).toBe(3);
    expect(attempts[2]?.codecOptsBlacklisted).toBe(true);
    await mgr.dispose();

    // Now verify external stopStream() aborts further fallback retries
    const mgr2 = new ScrcpyStreamManager(new ADBController());
    const internals2 = mgr2 as unknown as typeof fakeInternals;
    let attempts2 = 0;
    internals2.isDeviceOnline = async () => true;
    internals2.startStreamInternal = async (serial: string) => {
      attempts2++;
      await mgr2.stopStream(serial);
      return null;
    };
    const abortedRes = await internals2.ensureStream("ABORT_DEV");
    expect(abortedRes).toBeNull();
    expect(attempts2).toBe(1);
    await mgr2.dispose();
  });

  test("parseLsofListeningPorts captures 0.0.0.0 listeners alongside loopback", () => {
    const lsofOut = [
      "COMMAND   PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME",
      "vllm    12345  mac   10u  IPv4 0x1234      0t0  TCP 0.0.0.0:8000 (LISTEN)",
      "ollama  12346  mac   11u  IPv4 0x1235      0t0  TCP 127.0.0.1:11434 (LISTEN)",
    ].join("\n");
    const parsed = parseLsofListeningPorts(lsofOut);
    expect(parsed.map((p) => p.port)).toEqual([8000, 11434]);
  });

  test("VLM timeout is 15s, tap repeat detection buckets nearby coords, UiTreeCircuitBreaker cools down, and PhoneAgentRunner emits tap feedback", async () => {
    expect(VLM_ATTEMPT_TIMEOUT_MS).toBe(15_000);

    // Nearby blind tap nudges collapse into the same repeat bucket
    const sig1 = buildActionRepeatSignature("tap", { action: "tap", x: 889, y: 560 });
    const sig2 = buildActionRepeatSignature("tap", { action: "tap", x: 878, y: 540 });
    const sigFar = buildActionRepeatSignature("tap", { action: "tap", x: 320, y: 800 });
    expect(sig1).toBe(sig2);
    expect(sig1).not.toBe(sigFar);

    // UiTreeCircuitBreaker cools down periodically and supports forced one-shot probe
    const breaker = new UiTreeCircuitBreaker(2, 2);
    breaker.shouldFetch("com.ss.android.ugc.aweme");
    breaker.recordResult(0);
    breaker.shouldFetch("com.ss.android.ugc.aweme");
    breaker.recordResult(0);
    expect(breaker.isSuspended()).toBe(true);
    expect(breaker.shouldFetch("com.ss.android.ugc.aweme").fetch).toBe(false);
    expect(breaker.shouldFetch("com.ss.android.ugc.aweme").fetch).toBe(false);
    expect(breaker.shouldFetch("com.ss.android.ugc.aweme").fetch).toBe(true);
    breaker.requestProbeOnce();
    expect(breaker.shouldFetch("com.ss.android.ugc.aweme").fetch).toBe(true);

    // Visual crosshair overlay renders cleanly
    const basePng = await makePng(40, 80, 120);
    const plainJpeg = await encodeScreenshotForVlm(basePng, 896, null);
    const markedJpeg = await encodeScreenshotForVlm(basePng, 896, { nx: 880, ny: 520 });
    expect(markedJpeg.length).toBeGreaterThan(0);
    expect(markedJpeg).not.toBe(plainJpeg);

    // PhoneAgentRunner records normalized coords in history and injects tap-miss guidance after 2 consecutive taps
    const pngA = await makePng(30, 30, 30);
    const pngB = await makePng(220, 220, 220);
    let frameTurn = 0;
    const fakeAdb = {
      getScreenSize: async () => ({ width: 1080, height: 2400 }),
      getCurrentApp: async () => "com.ss.android.ugc.aweme",
      dumpUiHierarchyXml: async () => "",
      tap: async () => {},
      swipe: async () => {},
    } as unknown as ADBController;
    const prompts: string[] = [];
    const runner = new PhoneAgentRunner(
      fakeAdb,
      "dev-tap-fb",
      "刷视频互动",
      "sk-test",
      "http://127.0.0.1:1/v1",
      "qwen-vl-max",
      { ...DEFAULT_SAFETY_CONFIG, maxRepeatActions: 4, stepDelaySec: 0.05 },
      () => {},
      undefined,
      undefined,
      async () => ({ bytes: frameTurn++ % 2 === 0 ? pngA : pngB, source: "scrcpy" }),
      false,
    );
    const replies = [
      JSON.stringify({ thought: "第1次点评论", action: "tap", x: 880, y: 520 }),
      JSON.stringify({ thought: "第2次点评论", action: "tap", x: 885, y: 650 }),
      JSON.stringify({ thought: "改用上滑跳过", action: "swipe", x: 200, y: 800, x2: 220, y2: 400 }),
      JSON.stringify({ thought: "完成", action: "finish", reason: "done" }),
    ];
    let idx = 0;
    (
      runner as unknown as {
        client: { chat: { completions: { create: (body: Record<string, unknown>) => Promise<unknown> } } };
      }
    ).client = {
      chat: {
        completions: {
          create: async (body: Record<string, unknown>) => {
            const messages = body.messages as Array<{ content: unknown }>;
            const userMsg = messages[1]?.content as Array<{ type: string; text?: string }>;
            prompts.push(userMsg.find((p) => p.type === "text")?.text ?? "");
            const content = replies[idx++] ?? replies[replies.length - 1]!;
            return { choices: [{ message: { content } }] };
          },
        },
      },
    };
    await runner.run();
    expect(prompts[1]).toContain("【点击位置回显】");
    expect(prompts[1]).toContain("norm=(880,520)");
    expect(prompts[2]).toContain("【连续点击纠偏警告】");
    expect(prompts[2]).toContain("(885, 650)");
    expect(prompts[3]).not.toContain("【连续点击纠偏警告】");
  });

  test("VLM empty response triggers fast in-place retry, UI tree precedes captureFrame, and type honors clear", async () => {
    const png = await sharp({
      create: { width: 100, height: 200, channels: 3, background: { r: 30, g: 60, b: 90 } },
    })
      .png()
      .toBuffer();
    const order: string[] = [];
    const inputCalls: Array<{ text: string; clear?: boolean }> = [];
    const events: string[] = [];

    const fakeAdb = {
      getScreenSize: async () => ({ width: 1080, height: 2400 }),
      getCurrentApp: async () => "com.xingin.xhs",
      dumpUiHierarchyXml: async () => {
        await Bun.sleep(20);
        order.push("ui_tree");
        return '<hierarchy rotation="0"><node index="0" text="htlabs" class="android.widget.EditText" clickable="true" focusable="true" bounds="[100,200][900,320]" /></hierarchy>';
      },
      inputText: async (_serial: string, text: string, opts?: { clear?: boolean }) => {
        inputCalls.push({ text, clear: opts?.clear });
      },
    } as unknown as ADBController;

    const runner = new PhoneAgentRunner(
      fakeAdb,
      "dev-sync-retry",
      "修改昵称",
      "sk-test",
      "http://127.0.0.1:1/v1",
      "qwen-vl-max",
      { ...DEFAULT_SAFETY_CONFIG, stepDelaySec: 0.05 },
      (ev) => {
        if (ev.type === "error" || ev.type === "status") {
          events.push(`${ev.type}:${ev.message ?? ""}`);
        }
      },
      undefined,
      undefined,
      async () => {
        order.push("capture");
        return { bytes: png, source: "scrcpy" };
      },
      true,
    );

    const replies = [
      "",
      JSON.stringify({ thought: "清空并输入新昵称", action: "type", text: "周三的阳光", clear: true }),
      JSON.stringify({ thought: "完成", action: "finish", reason: "done" }),
    ];
    let idx = 0;
    const messageCounts: number[] = [];
    (
      runner as unknown as {
        client: { chat: { completions: { create: (body: Record<string, unknown>) => Promise<unknown> } } };
      }
    ).client = {
      chat: {
        completions: {
          create: async (body: Record<string, unknown>) => {
            const messages = body.messages as Array<{ content: unknown }>;
            messageCounts.push(messages.length);
            const content = replies[idx++] ?? replies[replies.length - 1]!;
            return { choices: [{ message: { content } }] };
          },
        },
      },
    };

    await runner.run();
    expect(order.slice(0, 2)).toEqual(["ui_tree", "capture"]);
    expect(messageCounts[0]).toBe(2);
    expect(messageCounts[1]).toBe(3);
    expect(inputCalls).toEqual([{ text: "周三的阳光", clear: true }]);
    expect(events.some((e) => e.startsWith("error:"))).toBe(false);
    expect(events.some((e) => e.includes("就地快速重试"))).toBe(true);
  });

  test("Incremental collect merges comments across swipes, injects working memory & keyword counts, and backfills DB author/title in place", async () => {
    const pngA = await makePng(35, 70, 105);
    const pngB = await makePng(200, 160, 110);
    const frames = [pngA, pngB, pngA, pngB, pngB, pngA];
    let frameTurn = 0;
    const fakeAdb = {
      getScreenSize: async () => ({ width: 1080, height: 2400 }),
      getCurrentApp: async () => "com.xingin.xhs",
      dumpUiHierarchyXml: async () => "",
      swipe: async () => {},
      keyevent: async () => {},
    } as unknown as ADBController;

    const db = new AppDatabase(":memory:");
    const runId = db.createTaskRun({
      serial: "dev-inc-collect",
      task: "采集小红书笔记与评论",
      model: "qwen-vl-max",
      base_url: "http://127.0.0.1:1/v1",
      loop_mode: "once",
      target_rounds: 1,
    });

    const prompts: string[] = [];
    const events: string[] = [];
    const runner = new PhoneAgentRunner(
      fakeAdb,
      "dev-inc-collect",
      "采集小红书笔记与评论",
      "sk-test",
      "http://127.0.0.1:1/v1",
      "qwen-vl-max",
      { ...DEFAULT_SAFETY_CONFIG, stepDelaySec: 0.05 },
      (ev) => {
        if (ev.message) events.push(ev.message);
      },
      undefined,
      undefined,
      async () => ({ bytes: frames[frameTurn++] ?? pngA, source: "scrcpy" }),
      false,
      {
        collectFieldSpecs: [
          { key: "keyword", label: "关键词" },
          { key: "title", label: "标题" },
          { key: "author", label: "作者昵称" },
          { key: "content", label: "正文内容" },
          { key: "comments", label: "评论列表" },
          { key: "comments_count", label: "评论数" },
        ],
        onCollect: (payload, meta) => {
          db.upsertCollectedPost({
            run_id: runId,
            serial: "dev-inc-collect",
            payload,
            previousPayload: meta.previousPayload,
          });
        },
      },
    );

    const replies = [
      JSON.stringify({
        thought: "先在顶部采集正文与基础信息",
        action: "collect",
        collected: {
          keyword: "实习盖章",
          title: "实习鉴定表怎么盖章",
          content: "正文详情内容",
          comments_count: "120",
        },
      }),
      JSON.stringify({
        thought: "上滑进入评论区",
        action: "swipe",
        x: 500,
        y: 800,
        x2: 500,
        y2: 300,
      }),
      JSON.stringify({
        thought: "补充第一屏评论并补全作者",
        action: "collect",
        collected: {
          author: "小雪学姐",
          comments: ["评论1：找人事盖章", "评论2：部门章不行"],
        },
      }),
      JSON.stringify({
        thought: "继续上滑看是否到底",
        action: "swipe",
        x: 500,
        y: 800,
        x2: 500,
        y2: 300,
      }),
      JSON.stringify({
        thought: "画面未变已到底部，返回列表",
        action: "back",
      }),
      JSON.stringify({
        thought: "全部结束",
        action: "finish",
        reason: "done",
      }),
    ];
    let idx = 0;
    (
      runner as unknown as {
        client: { chat: { completions: { create: (body: Record<string, unknown>) => Promise<unknown> } } };
      }
    ).client = {
      chat: {
        completions: {
          create: async (body: Record<string, unknown>) => {
            const messages = body.messages as Array<{ content: unknown }>;
            const userMsg = messages[1]?.content as Array<{ type: string; text?: string }>;
            prompts.push(userMsg.find((p) => p.type === "text")?.text ?? "");
            const content = replies[idx++] ?? replies[replies.length - 1]!;
            return { choices: [{ message: { content } }] };
          },
        },
      },
    };

    await runner.run();

    // First prompt has no previous step result; subsequent prompts include real-time screen-change feedback
    expect(prompts[0]).not.toContain("【上一步结果】");
    expect(prompts[1]).toContain("【上一步结果】Step 1: collect");
    expect(prompts[1]).toContain("→ 画面已变化");
    expect(prompts[4]).toContain("【上一步结果】Step 4: swipe");
    expect(prompts[4]).toContain("→ 画面几乎无变化（若为滑屏可能已到底部");

    // Prompt after first collect should include keyword counts, missing-field warning, and schema-free working memory
    expect(prompts[1]).toContain("各关键词已采篇数：实习盖章 1篇");
    expect(prompts[1]).toContain("【当前活跃采集记录（同页增量上下文）】");
    expect(prompts[1]).toContain("当前条目：《实习鉴定表怎么盖章》");
    expect(prompts[1]).toContain("comments：已采 0 条 / 页面总数 120");
    expect(events.some((m) => m.includes("评论区待补采（页面总评 120，当前已采 0 条"))).toBe(true);
    expect(events.some((m) => m.includes("缺 author"))).toBe(true);

    // Prompt after incremental comment collect (prompt[3], before swipe/back) should show merged comments and author
    expect(prompts[3]).toContain("【当前活跃采集记录（同页增量上下文）】");
    expect(prompts[3]).toContain("当前条目：《实习鉴定表怎么盖章》 · 小雪学姐");
    expect(prompts[3]).toContain("comments：已采 2 条 / 页面总数 120");
    expect(prompts[3]).toContain("最近已采：「评论1：找人事盖章」；「评论2：部门章不行」");

    // Prompt after back (prompt[5]) should clear active working memory
    expect(prompts[5]).not.toContain("【当前活跃采集记录");
    expect(prompts[5]).toContain("（评论 2/120）");

    // SQLite should contain only 1 merged row with backfilled author and 2 comments
    const rows = db.listCollectedPosts({ runId });
    expect(rows.length).toBe(1);
    expect(rows[0]?.author).toBe("小雪学姐");
    expect(rows[0]?.title).toBe("实习鉴定表怎么盖章");
    expect(JSON.parse(rows[0]?.comments_json ?? "[]")).toEqual(["评论1：找人事盖章", "评论2：部门章不行"]);
    db.db.close();
  });

  test("Multi-screen comment memory preserves overlapping comment order across 3 swipes without duplication", async () => {
    const png1 = await makePng(20, 40, 60);
    const png2 = await makePng(60, 80, 100);
    const png3 = await makePng(100, 120, 140);
    const png4 = await makePng(140, 160, 180);
    const png5 = await makePng(180, 200, 220);
    const frames = [png1, png2, png3, png4, png4, png5, png5, png1];
    let frameIdx = 0;

    const fakeAdb = {
      getScreenSize: async () => ({ width: 1080, height: 2400 }),
      getCurrentApp: async () => "tv.danmaku.bili",
      dumpUiHierarchyXml: async () => "",
      swipe: async () => {},
      keyevent: async () => {},
    } as unknown as ADBController;

    const db = new AppDatabase(":memory:");
    const runId = db.createTaskRun({
      serial: "dev-mem-3screens",
      task: "B站单视频多屏评论记忆采集",
      model: "qwen-vl-max",
      base_url: "http://127.0.0.1:1/v1",
      loop_mode: "once",
      target_rounds: 1,
    });

    const prompts: string[] = [];
    const runner = new PhoneAgentRunner(
      fakeAdb,
      "dev-mem-3screens",
      "B站单视频多屏评论记忆采集",
      "sk-test",
      "http://127.0.0.1:1/v1",
      "qwen-vl-max",
      { ...DEFAULT_SAFETY_CONFIG, stepDelaySec: 0.05 },
      () => {},
      undefined,
      undefined,
      async () => ({ bytes: frames[frameIdx++] ?? png1, source: "scrcpy" }),
      false,
      {
        collectFieldSpecs: [
          { key: "title", label: "视频标题" },
          { key: "author", label: "作者/UP主" },
          { key: "comments_count", label: "评论数" },
          { key: "comments", label: "评论列表" },
        ],
        onCollect: (payload, meta) => {
          db.upsertCollectedPost({
            run_id: runId,
            serial: "dev-mem-3screens",
            payload,
            previousPayload: meta.previousPayload,
          });
        },
      },
    );

    const replies = [
      JSON.stringify({
        thought: "采集视频顶部信息",
        action: "collect",
        collected: { title: "ADB 调试实战", author: "极客阿哲", comments_count: "6" },
      }),
      JSON.stringify({ thought: "滑到第1屏评论", action: "swipe", x: 500, y: 800, x2: 500, y2: 300 }),
      JSON.stringify({
        thought: "采第1屏评论",
        action: "collect",
        collected: { comments: ["C1: 很实用", "C2: 无线调试真香", "C3: 求开源地址"] },
      }),
      JSON.stringify({ thought: "滑到第2屏评论", action: "swipe", x: 500, y: 800, x2: 500, y2: 300 }),
      JSON.stringify({
        thought: "采第2屏评论（含重叠C3）",
        action: "collect",
        collected: { comments: ["C3: 求开源地址", "C4: 支持Mac吗", "C5: 已三连"] },
      }),
      JSON.stringify({ thought: "继续滑到底部", action: "swipe", x: 500, y: 800, x2: 500, y2: 300 }),
      JSON.stringify({
        thought: "画面未变到底，补采最后一条并准备结束",
        action: "collect",
        collected: { comments: ["C5: 已三连", "C6: 感谢分享"] },
      }),
      JSON.stringify({ thought: "完成", action: "finish", reason: "done" }),
    ];
    let idx = 0;
    (
      runner as unknown as {
        client: { chat: { completions: { create: (body: Record<string, unknown>) => Promise<unknown> } } };
      }
    ).client = {
      chat: {
        completions: {
          create: async (body: Record<string, unknown>) => {
            const messages = body.messages as Array<{ content: unknown }>;
            const userMsg = messages[1]?.content as Array<{ type: string; text?: string }>;
            prompts.push(userMsg.find((p) => p.type === "text")?.text ?? "");
            const content = replies[idx++] ?? replies[replies.length - 1]!;
            return { choices: [{ message: { content } }] };
          },
        },
      },
    };

    await runner.run();

    // After 1st comment batch: prompt[3] shows 3 comments & previews
    expect(prompts[3]).toContain("comments：已采 3 条 / 页面总数 6");
    expect(prompts[3]).toContain("最近已采：「C1: 很实用」；「C2: 无线调试真香」；「C3: 求开源地址」");
    // After 2nd comment batch: prompt[5] shows deduplicated 5 comments
    expect(prompts[5]).toContain("comments：已采 5 条 / 页面总数 6");
    expect(prompts[5]).toContain("最近已采：「C3: 求开源地址」；「C4: 支持Mac吗」；「C5: 已三连」");
    // Step 6 swipe got identical png5 -> prompt[6] warns screen unchanged
    expect(prompts[6]).toContain("→ 画面几乎无变化（若为滑屏可能已到底部");
    // Final DB row has all 6 unique comments in exact order
    const rows = db.listCollectedPosts({ runId });
    expect(rows.length).toBe(1);
    expect(JSON.parse(rows[0]?.comments_json ?? "[]")).toEqual([
      "C1: 很实用",
      "C2: 无线调试真香",
      "C3: 求开源地址",
      "C4: 支持Mac吗",
      "C5: 已三连",
      "C6: 感谢分享",
    ]);
    db.db.close();
  });

  test("Custom-schema subset re-collect on same page is deduplicated instead of creating a duplicate row", async () => {
    const png1 = await makePng(30, 60, 90);
    const png2 = await makePng(90, 120, 150);
    let frameIdx = 0;
    const fakeAdb = {
      getScreenSize: async () => ({ width: 1080, height: 2400 }),
      getCurrentApp: async () => "com.android.settings",
      dumpUiHierarchyXml: async () => "",
    } as unknown as ADBController;

    const db = new AppDatabase(":memory:");
    const runId = db.createTaskRun({
      serial: "dev-subset-dedup",
      task: "采集设备信息",
      model: "qwen-vl-max",
      base_url: "http://127.0.0.1:1/v1",
      loop_mode: "once",
      target_rounds: 1,
    });
    const events: string[] = [];
    const runner = new PhoneAgentRunner(
      fakeAdb,
      "dev-subset-dedup",
      "采集设备信息",
      "sk-test",
      "http://127.0.0.1:1/v1",
      "qwen-vl-max",
      { ...DEFAULT_SAFETY_CONFIG, stepDelaySec: 0.05 },
      (ev) => {
        if (ev.message) events.push(ev.message);
      },
      undefined,
      undefined,
      async () => ({ bytes: frameIdx++ % 2 === 0 ? png1 : png2, source: "scrcpy" }),
      false,
      {
        collectFieldSpecs: [
          { key: "device_model", label: "设备型号" },
          { key: "android_version", label: "系统版本" },
          { key: "device_name", label: "设备名称" },
        ],
        onCollect: (payload, meta) => {
          db.upsertCollectedPost({
            run_id: runId,
            serial: "dev-subset-dedup",
            payload,
            previousPayload: meta.previousPayload,
          });
        },
      },
    );
    const replies = [
      JSON.stringify({
        thought: "采集全部设备信息",
        action: "collect",
        collected: { device_model: "Find X8", android_version: "16.0.10", device_name: "OPPO Find X8" },
      }),
      JSON.stringify({
        thought: "重复采集其中一个字段",
        action: "collect",
        collected: { device_name: "OPPO Find X8" },
      }),
      JSON.stringify({ thought: "完成", action: "finish", reason: "done" }),
    ];
    let idx = 0;
    (
      runner as unknown as {
        client: { chat: { completions: { create: () => Promise<unknown> } } };
      }
    ).client = {
      chat: {
        completions: {
          create: async () => ({ choices: [{ message: { content: replies[idx++] ?? replies[2]! } }] }),
        },
      },
    };

    await runner.run();
    expect(db.listCollectedPosts({ runId }).length).toBe(1);
    expect(events.some((m) => m.includes("已跳过重复采集"))).toBe(true);
    db.db.close();
  });

  test("parseLaunchAppTarget preserves package names ending in 2, and custom entity keys (shop) dedup & merge richer fields", async () => {
    const { parseLaunchAppTarget } = await import("../src/adb/controller");
    expect(parseLaunchAppTarget("com.coloros.weather2")).toEqual({
      query: "com.coloros.weather2",
      preferMultiApp: false,
      userId: undefined,
    });
    expect(parseLaunchAppTarget("小红书2")).toEqual({
      query: "小红书",
      preferMultiApp: true,
      userId: undefined,
    });

    const db = new AppDatabase(":memory:");
    const runId = db.createTaskRun({
      serial: "dev-shop-dedup",
      task: "高德门店采集",
      model: "qwen-vl-max",
      base_url: "http://127.0.0.1:1/v1",
      loop_mode: "once",
      target_rounds: 1,
    });
    const first = { shop: "幸运咖(梁宝寺店)", rating: "3.9", hours: "明日08:20-22:50", app_package: "com.autonavi.minimap" };
    const second = { shop: "幸运咖(梁宝寺店)", rating: "3.9", hours: "休息中·明日08:20-22:50", app_package: "com.autonavi.minimap" };
    const { merged, changed } = mergeCollectedPayloads(first, second);
    expect(changed).toBe(true);
    expect(merged.hours).toBe("休息中·明日08:20-22:50");
    db.upsertCollectedPost({ run_id: runId, serial: "dev-shop-dedup", payload: first });
    db.upsertCollectedPost({ run_id: runId, serial: "dev-shop-dedup", payload: merged, previousPayload: first });
    const rows = db.listCollectedPosts({ runId });
    expect(rows.length).toBe(1);
    expect(JSON.parse(rows[0]!.raw_json).hours).toBe("休息中·明日08:20-22:50");
    db.db.close();
  });

  test("normalizeCollectedPayload formats object-shaped comments cleanly and resolveAppPackageAlias covers FlClash/flomo/YouTube/X", async () => {
    const { resolveAppPackageAlias } = await import("../src/adb/controller");
    expect(resolveAppPackageAlias("FlClash")).toBe("com.follow.clash");
    expect(resolveAppPackageAlias("flomo")).toBe("com.flomo.app");
    expect(resolveAppPackageAlias("YouTube")).toBe("com.google.android.youtube");
    expect(resolveAppPackageAlias("X")).toBe("com.twitter.android");

    const normalized = normalizeCollectedPayload({
      title: "秋天的诗",
      author: "摄影师莉莉刘",
      comments: [
        { author: "小凯997", content: "享受生活", likes: "0" },
        { author: "路人甲", content: "拍得真好", likes: "12" },
      ],
    });
    expect(normalized?.comments).toEqual(["小凯997：享受生活", "路人甲：拍得真好（赞12）"]);
  });
});

describe("usage stats", () => {
  test("addUsage accumulates per day/serial", async () => {
    const { AppDatabase } = await import("../src/db");
    const db = new AppDatabase(":memory:");
    db.addUsage("a", { ws_bytes: 1000, stream_secs: 1 });
    db.addUsage("a", { ws_bytes: 500, stream_secs: 1 });
    db.addUsage("a", { llm_calls: 1, ok: false, req_bytes: 10, resp_bytes: 0 });
    db.addUsage("b", { llm_calls: 1, ok: true, prompt_tokens: 5, completion_tokens: 2 });
    const s = db.getUsageStats(7);
    expect(s.total.ws_bytes).toBe(1500);
    expect(s.total.llm_calls).toBe(2);
    expect(s.total.llm_errors).toBe(1);
    expect(s.total.prompt_tokens).toBe(5);
    expect(s.by_device.length).toBe(2);
    expect(s.daily.length).toBe(1);
  });

  test("getRunStats aggregates run outcomes", async () => {
    const { AppDatabase } = await import("../src/db");
    const db = new AppDatabase(":memory:");
    const now = new Date().toISOString();
    const later = new Date(Date.now() + 10_000).toISOString();
    const ins = (serial: string, status: string, steps: number, ended: string | null) =>
      (db as any).db
        .query(
          "INSERT INTO task_runs (serial, task, model, status, total_steps, started_at, ended_at) VALUES (?, 't', 'm', ?, ?, ?, ?)",
        )
        .run(serial, status, steps, now, ended);
    ins("a", "finished", 4, later);
    ins("a", "interrupted", 2, later);
    ins("b", "running", 0, null);
    const r = db.getRunStats(7);
    expect(r.total.runs).toBe(3);
    expect(r.total.finished).toBe(1);
    expect(r.total.interrupted).toBe(1);
    expect(r.total.running).toBe(1);
    expect(r.total.timed_runs).toBe(2);
    expect(Math.round(r.total.duration_sec)).toBe(20);
    expect(r.by_device[0]!.key).toBe("a");
    expect(r.daily.length).toBe(1);
  });
});

describe("execution intelligence and loop safeguards", () => {
  test("SafetyMonitor detects 2-step and 3-step ping-pong loops", () => {
    const mon2 = new SafetyMonitor({ ...DEFAULT_SAFETY_CONFIG, maxRepeatActions: 4 });
    expect(mon2.recordAction("tap:1:::")).toBeNull();
    expect(mon2.recordAction("back::::")).toBeNull();
    expect(mon2.recordAction("tap:1:::")).toBeNull();
    expect(mon2.recordAction("back::::")).toBeNull();
    expect(mon2.recordAction("tap:1:::")).toBeNull();
    const msg2 = mon2.recordAction("back::::");
    expect(msg2).not.toBeNull();
    expect(msg2).toContain("往返死循环");

    const mon3 = new SafetyMonitor({ ...DEFAULT_SAFETY_CONFIG, maxRepeatActions: 4 });
    expect(mon3.recordAction("tap:1:::")).toBeNull();
    expect(mon3.recordAction("tap:2:::")).toBeNull();
    expect(mon3.recordAction("back::::")).toBeNull();
    expect(mon3.recordAction("tap:1:::")).toBeNull();
    expect(mon3.recordAction("tap:2:::")).toBeNull();
    const msg3 = mon3.recordAction("back::::");
    expect(msg3).not.toBeNull();
    expect(msg3).toContain("往返死循环");
  });

  test("PhoneAgentRunner records failed action errors, persists workingMemory, appends outcomes, and supports type focus+submit", async () => {
    const pngA = await sharp({
      create: { width: 100, height: 200, channels: 3, background: { r: 20, g: 40, b: 60 } },
    })
      .png()
      .toBuffer();
    const pngB = await sharp({
      create: { width: 100, height: 200, channels: 3, background: { r: 200, g: 210, b: 220 } },
    })
      .png()
      .toBuffer();

    let frameIdx = 0;
    const tapped: Array<{ x: number; y: number }> = [];
    const typed: Array<{ text: string; clear?: boolean }> = [];
    const keys: string[] = [];

    const fakeAdb = {
      getScreenSize: async () => ({ width: 1080, height: 2400 }),
      getCurrentApp: async () => "com.xingin.xhs",
      dumpUiHierarchyXml: async () =>
        '<hierarchy rotation="0"><node index="0" text="搜索" class="android.widget.EditText" clickable="true" focusable="true" bounds="[100,100][900,200]" /></hierarchy>',
      tap: async (_serial: string, x: number, y: number) => {
        tapped.push({ x, y });
      },
      inputText: async (_serial: string, text: string, opts?: { clear?: boolean }) => {
        typed.push({ text, clear: opts?.clear });
      },
      keyevent: async (_serial: string, key: string) => {
        keys.push(key);
      },
      launchApp: async () => {
        throw new Error("未找到应用 UnknownApp");
      },
    } as unknown as ADBController;

    const prompts: string[] = [];
    const runner = new PhoneAgentRunner(
      fakeAdb,
      "dev-intel",
      "搜索关键词并完成",
      "sk-test",
      "http://127.0.0.1:1/v1",
      "qwen-vl-max",
      { ...DEFAULT_SAFETY_CONFIG, maxConsecutiveErrors: 3, stepDelaySec: 0.05 },
      () => {},
      undefined,
      undefined,
      async () => ({ bytes: frameIdx++ < 2 ? pngA : pngB, source: "scrcpy" }),
      true,
    );

    const replies = [
      JSON.stringify({
        thought: "先尝试拉起 UnknownApp",
        action: "launch_app",
        app: "UnknownApp",
        memory: "已完成准备，正在打开目标应用",
      }),
      JSON.stringify({
        thought: "拉起失败，直接在当前页搜索",
        action: "type",
        element_id: 1,
        text: "旅行攻略",
        clear: true,
        submit: true,
        memory: "已提交关键词：旅行攻略",
      }),
      JSON.stringify({
        thought: "搜索完成",
        action: "finish",
        reason: "done",
      }),
    ];
    let idx = 0;
    (
      runner as unknown as {
        client: { chat: { completions: { create: (body: Record<string, unknown>) => Promise<unknown> } } };
      }
    ).client = {
      chat: {
        completions: {
          create: async (body: Record<string, unknown>) => {
            const messages = body.messages as Array<{ content: unknown }>;
            const userMsg = messages[1]?.content as Array<{ type: string; text?: string }>;
            prompts.push(userMsg.find((p) => p.type === "text")?.text ?? "");
            const content = replies[idx++] ?? replies[replies.length - 1]!;
            return { choices: [{ message: { content } }] };
          },
        },
      },
    };

    await runner.run();

    // Step 1 failed -> error & workingMemory must appear in Step 2 prompt
    expect(prompts[1]).toContain("[FAILED]: launch_app(UnknownApp) -> 未找到应用 UnknownApp");
    expect(prompts[1]).toContain("【任务进度备忘】已完成准备，正在打开目标应用");

    // Step 2 used type with element_id focus + submit -> tap, inputText, KEYCODE_ENTER all ran
    expect(tapped).toEqual([{ x: 500, y: 150 }]);
    expect(typed).toEqual([{ text: "旅行攻略", clear: true }]);
    expect(keys).toEqual(["KEYCODE_ENTER"]);

    // Step 3 prompt should carry updated workingMemory and outcome tag on Step 2 history
    expect(prompts[2]).toContain("【任务进度备忘】已提交关键词：旅行攻略");
    expect(prompts[2]).toContain("[结果: 画面已变化]");
  });

  test("ADBController.inputText routes multiline ASCII text via ADB_INPUT_B64", async () => {
    const { ADBController } = await import("../src/adb/controller");
    const ctrl = new ADBController();
    const calls: string[][] = [];
    (ctrl as unknown as { runText: (args: string[], serial?: string) => Promise<string> }).runText = async (args) => {
      calls.push(args);
      const joined = args.join(" ");
      if (joined.includes("ime list")) return "com.android.adbkeyboard/.AdbIME\n";
      if (joined.includes("default_input_method")) return "com.android.adbkeyboard/.AdbIME\n";
      if (joined.includes("dumpsys package com.android.adbkeyboard")) return "packageName=com.android.adbkeyboard\n";
      if (joined.includes("mCurrentInputMethodId") || joined.includes("---RCV---")) {
        return "mCurrentInputMethodId=com.android.adbkeyboard/.AdbIME\n---RCV---\ncom.android.adbkeyboard/.AdbInputMethodReceiver\n";
      }
      return "";
    };

    await ctrl.inputText("dev-ml", "line1\nline2");
    expect(calls.some((c) => c.includes("ADB_INPUT_B64"))).toBe(true);
    expect(calls.some((c) => c.includes("input") && c.includes("text"))).toBe(false);
  });

  test("computeSwipeDurationMs scales with screen-relative travel and extractCollectedFromUiNodes extracts lossless content", () => {
    const shortDur = computeSwipeDurationMs({ x: 540, y: 1800 }, { x: 540, y: 1200 }, 1080, 2400);
    const tallDur = computeSwipeDurationMs({ x: 540, y: 2040 }, { x: 540, y: 360 }, 1080, 2400);
    expect(shortDur).toBeGreaterThanOrEqual(450);
    expect(tallDur).toBeGreaterThan(shortDur);
    expect(tallDur).toBeLessThanOrEqual(820);
    expect(computeSwipeDurationMs({ x: 540, y: 1800 }, { x: 540, y: 600 }, 1080, 2400, 280)).toBe(280);

    const nodes = parseUiHierarchyXml(
      `<hierarchy rotation="0">
        <node index="0" text="2026-05-31 23:07&#10;#头脑风暴 第一行&#10;第二行" class="android.widget.TextView" clickable="true" bounds="[40,200][1000,500]" />
        <node index="1" text="#日常 简单记一下" class="android.widget.TextView" clickable="true" bounds="[40,520][1000,720]" />
        <node index="2" text="2026-05-31 22:31" class="android.widget.TextView" clickable="false" bounds="[40,740][400,790]" />
        <node index="3" text="#灵感 单独日期节点配对正文" class="android.widget.TextView" clickable="true" bounds="[40,800][1000,950]" />
      </hierarchy>`,
      1080,
      2400,
    );
    const items = extractCollectedFromUiNodes([1, 2, 1, 3, 4], nodes, { keyword: "flomo" });
    expect(items.length).toBe(3);
    expect(items[0]).toMatchObject({
      keyword: "flomo",
      publish_info: "2026-05-31 23:07",
      content: "#头脑风暴 第一行\n第二行",
      tags: ["#头脑风暴"],
    });
    expect(items[1]).toMatchObject({
      keyword: "flomo",
      content: "#日常 简单记一下",
      tags: ["#日常"],
    });
    expect(items[2]).toMatchObject({
      keyword: "flomo",
      publish_info: "2026-05-31 22:31",
      content: "#灵感 单独日期节点配对正文",
      tags: ["#灵感"],
    });
  });

  test("UI preferences & model API key persist in SQLite across restarts via /api/preferences", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "phone-adb-prefs-test-"));
    const dbPath = join(dir, "prefs.db");

    try {
      const db1 = new AppDatabase(dbPath);
      const app1 = createApp(db1);

      const initRes = await app1.handle(new Request("http://localhost/api/preferences"));
      expect(initRes.status).toBe(200);
      expect(await initRes.json()).toEqual({ preferences: null });

      const payload = {
        provider: "qwen",
        model: "qwen-vl-max",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        apiKey: "sk-persisted-secret-12345",
      };
      const putRes = await app1.handle(
        new Request("http://localhost/api/preferences", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ preferences: payload }),
        }),
      );
      expect(putRes.status).toBe(200);
      expect(await putRes.json()).toEqual({ ok: true, preferences: payload });
      db1.db.close();

      // 模拟服务重启：使用同一数据库路径重新初始化 AppDatabase 与应用
      const db2 = new AppDatabase(dbPath);
      const app2 = createApp(db2);
      const afterRestartRes = await app2.handle(new Request("http://localhost/api/preferences"));
      expect(afterRestartRes.status).toBe(200);
      expect(await afterRestartRes.json()).toEqual({ preferences: payload });
      db2.db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("DashScope reasoning adapter, dynamic system prompt, and VLM param fallback work cleanly", async () => {
    expect(isDashScopeEndpoint("https://dashscope.aliyuncs.com/compatible-mode/v1")).toBe(true);
    expect(isDashScopeEndpoint("https://dashscope-intl.aliyuncs.com/compatible-mode/v1")).toBe(true);
    expect(isDashScopeEndpoint("https://api.openai.com/v1")).toBe(false);

    expect(buildReasoningRequestParams("https://dashscope.aliyuncs.com/compatible-mode/v1", "none")).toEqual({
      enable_thinking: false,
    });
    expect(buildReasoningRequestParams("https://dashscope.aliyuncs.com/compatible-mode/v1", "low")).toEqual({
      enable_thinking: true,
      thinking_budget: 512,
    });
    expect(buildReasoningRequestParams("https://api.openai.com/v1", "low")).toEqual({
      reasoning_effort: "low",
    });

    const singlePrompt = buildSystemPrompt(true, false);
    expect(singlePrompt).not.toContain("abort_loop");
    const loopPrompt = buildSystemPrompt(true, true);
    expect(loopPrompt).toContain("abort_loop");
    const pureVisionPrompt = buildSystemPrompt(false, false);
    expect(pureVisionPrompt).toContain("纯视觉极速模式");
    expect(pureVisionPrompt).not.toContain("abort_loop");

    // Verify askVlm falls back smoothly if endpoint rejects response_format and enable_thinking without burning retry budget.
    const seenBodies: Array<Record<string, unknown>> = [];
    const runner = new PhoneAgentRunner(
      {
        getScreenSize: async () => ({ width: 1080, height: 1920 }),
        getCurrentApp: async () => "com.android.settings/.Settings",
        dumpUiHierarchyXml: async () => "",
        screenshotBytes: async () => await sharp({ create: { width: 100, height: 200, channels: 3, background: "#000" } }).png().toBuffer(),
        tap: async () => {},
      } as unknown as ADBController,
      "192.168.1.50:5555",
      "打开设置",
      "sk-test",
      "https://dashscope.aliyuncs.com/compatible-mode/v1",
      "qwen3-vl-plus",
      { maxSteps: 2, maxDurationSec: 30, maxSameScreen: 0, maxRepeatActions: 0, maxConsecutiveErrors: 2, stepDelaySec: 0.2, confirmSensitiveActions: false },
      () => {},
      undefined,
      undefined,
      undefined,
      false,
      { reasoningEffort: "none" },
    );

    const fakeClient = {
      chat: {
        completions: {
          create: async (body: Record<string, unknown>) => {
            seenBodies.push({ ...body });
            if ("response_format" in body) {
              throw new Error("400 Invalid parameter: response_format is not supported for this model");
            }
            if ("enable_thinking" in body) {
              throw new Error("400 Unknown field: enable_thinking");
            }
            return {
              choices: [{ message: { content: JSON.stringify({ action: "finish", reason: "done" }) } }],
              usage: { prompt_tokens: 10, completion_tokens: 5 },
            };
          },
        },
      },
    };
    (runner as unknown as { client: typeof fakeClient }).client = fakeClient;
    await runner.run();

    expect(seenBodies.length).toBe(3);
    expect(seenBodies[0]).toMatchObject({ response_format: { type: "json_object" }, enable_thinking: false });
    expect(seenBodies[1]).not.toHaveProperty("response_format");
    expect(seenBodies[1]).toMatchObject({ enable_thinking: false });
    expect(seenBodies[2]).not.toHaveProperty("response_format");
    expect(seenBodies[2]).not.toHaveProperty("enable_thinking");
  });

  test("getCollectedDedupKey deduplicates custom schema fields and avoids false collisions on short enums", () => {
    const k1 = getCollectedDedupKey({ app_package: "com.shop", product_title: "降噪耳机 Pro", price: "999" });
    const k2 = getCollectedDedupKey({ app_package: "com.shop", product_title: "降噪耳机 Pro", price: "999", stock: "有货" });
    expect(k1).toBe(k2);
    expect(k1).toContain("custom:com.shop|product_title=");

    const q1 = getCollectedDedupKey({ app_package: "com.qa", question: "如何降低无线 ADB 延迟？" });
    const q2 = getCollectedDedupKey({ app_package: "com.qa", question: "如何降低无线 ADB 延迟？", answer: "用 5GHz Wi-Fi" });
    expect(q1).toBe(q2);

    // Short non-semantic fields without descriptive text should not collide across distinct records
    const e1 = getCollectedDedupKey({ app_package: "com.app", status: "ok", tag: "a" });
    const e2 = getCollectedDedupKey({ app_package: "com.app", status: "ok", tag: "b" });
    expect(e1).not.toBe(e2);
  });

  test("per-preset API keys are isolated across providers and migrate legacy single apiKey", () => {
    const presets = [
      {
        id: "local_openai_compatible_3425",
        label: "本地代理 :3425",
        base_url: "http://127.0.0.1:3425/v1",
        default_model: "deepseek-v4.1-flash-free",
        notes: "",
        source: "local_service" as const,
        requires_api_key: false,
      },
      {
        id: "qwen",
        label: "阿里云百炼 Qwen-VL",
        base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        default_model: "qwen3.8-flash",
        notes: "",
        source: "builtin" as const,
        requires_api_key: true,
      },
      {
        id: "zhipu",
        label: "智谱 AI",
        base_url: "https://open.bigmodel.cn/api/paas/v4",
        default_model: "glm-4.6v-flash",
        notes: "",
        source: "builtin" as const,
        requires_api_key: true,
      },
    ];

    // 1. Legacy single apiKey migrates only into the active provider (qwen)
    const migrated = normalizePrefs({
      provider: "qwen",
      model: "qwen3.8-flash",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      apiKey: "sk-aliyun-only",
    });
    expect(migrated.apiKey).toBe("sk-aliyun-only");
    expect(migrated.apiKeysByProvider).toEqual({ qwen: "sk-aliyun-only" });

    // 2. Switching to local 3425 does NOT inherit the Alibaba key
    const onLocal = applyProviderSelection(migrated, "local_openai_compatible_3425", presets);
    expect(onLocal.provider).toBe("local_openai_compatible_3425");
    expect(onLocal.baseUrl).toBe("http://127.0.0.1:3425/v1");
    expect(onLocal.apiKey).toBe("");
    expect(onLocal.apiKeysByProvider.qwen).toBe("sk-aliyun-only");

    // 3. Switching to zhipu and entering a separate key keeps qwen untouched
    const onZhipu = applyProviderSelection(onLocal, "zhipu", presets);
    expect(onZhipu.apiKey).toBe("");
    const onZhipuWithKey = applyApiKeyUpdate(onZhipu, "sk-zhipu-key");
    expect(onZhipuWithKey.apiKey).toBe("sk-zhipu-key");
    expect(onZhipuWithKey.apiKeysByProvider).toEqual({
      qwen: "sk-aliyun-only",
      local_openai_compatible_3425: "",
      zhipu: "sk-zhipu-key",
    });

    // 4. Switching back to qwen restores the Alibaba key
    const backToQwen = applyProviderSelection(onZhipuWithKey, "qwen", presets);
    expect(backToQwen.apiKey).toBe("sk-aliyun-only");
    expect(backToQwen.apiKeysByProvider.zhipu).toBe("sk-zhipu-key");
  });

  test("resolveModelCredentials isolates provider-specific env keys from local and other cloud endpoints", () => {
    const prevDash = process.env.DASHSCOPE_API_KEY;
    const prevVlm = process.env.VLM_API_KEY;
    const prevZhipu = process.env.ZHIPU_API_KEY;
    const prevBigModel = process.env.BIGMODEL_API_KEY;
    const prevZhipuAi = process.env.ZHIPUAI_API_KEY;
    process.env.DASHSCOPE_API_KEY = "sk-env-dashscope";
    delete process.env.VLM_API_KEY;
    delete process.env.ZHIPU_API_KEY;
    delete process.env.BIGMODEL_API_KEY;
    delete process.env.ZHIPUAI_API_KEY;
    try {
      const localCreds = resolveModelCredentials({
        api_key: "",
        base_url: "http://127.0.0.1:3425/v1",
        model: "deepseek-v4.1-flash-free",
      });
      expect(localCreds.ok).toBe(true);
      if (localCreds.ok) {
        expect(localCreds.apiKey).toBe("local");
      }

      const zhipuCreds = resolveModelCredentials({
        api_key: "",
        base_url: "https://open.bigmodel.cn/api/paas/v4",
        model: "glm-4.6v-flash",
      });
      expect(zhipuCreds.ok).toBe(false);

      const qwenCreds = resolveModelCredentials({
        api_key: "",
        base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        model: "qwen3.8-flash",
      });
      expect(qwenCreds.ok).toBe(true);
      if (qwenCreds.ok) {
        expect(qwenCreds.apiKey).toBe("sk-env-dashscope");
      }
    } finally {
      if (prevDash !== undefined) process.env.DASHSCOPE_API_KEY = prevDash;
      else delete process.env.DASHSCOPE_API_KEY;
      if (prevVlm !== undefined) process.env.VLM_API_KEY = prevVlm;
      if (prevZhipu !== undefined) process.env.ZHIPU_API_KEY = prevZhipu;
      if (prevBigModel !== undefined) process.env.BIGMODEL_API_KEY = prevBigModel;
      if (prevZhipuAi !== undefined) process.env.ZHIPUAI_API_KEY = prevZhipuAi;
    }
  });

  test("single-post comment collect aggregates element_ids, tolerates transient back, merges sub_comments/overwrites, and preserves cross-round dedup", async () => {
    const uiNodes = parseUiHierarchyXml(
      `<hierarchy rotation="0">
        <node text="评论1：这章真的有人盖吗" content-desc="" bounds="[40,300][900,380]" />
        <node text="评论2：我朋友也干过" content-desc="" bounds="[40,400][900,480]" />
      </hierarchy>`,
      1080,
      2400,
    );
    const agg = extractCollectedCommentsFromUiNodes([1, 2, 1], uiNodes, { keyword: "实习盖章" });
    expect(agg).toEqual({
      keyword: "实习盖章",
      comments: ["评论1：这章真的有人盖吗", "评论2：我朋友也干过"],
    });

    // mergeCollectedPayloads & upsertCollectedPost support sub_comments union and field overwrite
    const { merged, changed } = mergeCollectedPayloads(
      {
        title: "实习盖章离谱经历",
        content: "纯文本帖子正文内容",
        likes: "12",
        comments: ["评论A"],
        sub_comments: ["回复A1"],
        analysis: "初步分析",
      },
      {
        title: "实习盖章离谱经历",
        likes: "15",
        comments: ["评论A", "评论B"],
        sub_comments: ["回复A1", "回复A2"],
        analysis: "完整分析",
      },
    );
    expect(changed).toBe(true);
    expect(merged.likes).toBe("15");
    expect(merged.comments).toEqual(["评论A", "评论B"]);
    expect(merged.sub_comments).toEqual(["回复A1", "回复A2"]);
    expect(merged.analysis).toBe("完整分析");

    const db = new AppDatabase(":memory:");
    const runId = db.createTaskRun({
      serial: "dev-xhs-opt",
      task: "小红书采集实习盖章评论",
      model: "mock-vlm",
      base_url: "http://mock",
      loop_mode: "count",
      target_rounds: 2,
    });
    const r1 = db.upsertCollectedPost({
      run_id: runId,
      serial: "dev-xhs-opt",
      payload: {
        title: "实习盖章离谱经历",
        content: "纯文本帖子正文内容",
        likes: "12",
        comments: ["评论A"],
        sub_comments: ["回复A1"],
      },
    });
    const r2 = db.upsertCollectedPost({
      run_id: runId,
      serial: "dev-xhs-opt",
      payload: merged,
    });
    expect(r1.inserted).toBe(true);
    expect(r2.inserted).toBe(false);
    expect(r2.record.id).toBe(r1.record.id);
    expect(r2.record.likes).toBe("15");
    expect(JSON.parse(r2.record.raw_json).sub_comments).toEqual(["回复A1", "回复A2"]);

    // Runner test: 2 rounds, active post element_ids aggregation, transient back retention, cross-round prompt memory & comment guide
    const screenPng = await sharp({
      create: { width: 1080, height: 2400, channels: 3, background: { r: 245, g: 245, b: 245 } },
    })
      .png()
      .toBuffer();
    let stepScreenSeed = 0;
    const makeNextPng = async () => {
      stepScreenSeed += 1;
      return sharp({
        create: {
          width: 1080,
          height: 2400,
          channels: 3,
          background: { r: (stepScreenSeed * 25) % 250, g: 200, b: 180 },
        },
      })
        .png()
        .toBuffer();
    };
    const fakeAdb = {
      getScreenSize: async () => ({ width: 1080, height: 2400 }),
      isScreenAsleep: async () => false,
      getCurrentApp: async () => "com.xingin.xhs/.index.v2.IndexActivityV2",
      screencap: makeNextPng,
      dumpUiHierarchyXml: async () =>
        `<hierarchy rotation="0">
          <node text="评论1：这章真的有人盖吗" content-desc="" bounds="[40,300][900,380]" />
          <node text="评论2：我朋友也干过" content-desc="" bounds="[40,400][900,480]" />
        </hierarchy>`,
      keyevent: async () => {},
      tap: async () => {},
      swipe: async () => {},
    } as unknown as ADBController;
    expect(screenPng.length).toBeGreaterThan(0);

    const actions = [
      // Round 1: collect plain-text post (no title), transient back (e.g. close popup), collect comments via element_ids, finish
      {
        thought: "采集纯文本帖子正文",
        action: "collect",
        collected: {
          keyword: "实习盖章",
          content: "朋友公司让我自己刻个萝卜章盖实习证明，离大谱了",
        },
      },
      { thought: "关掉弹出的键盘或大图", action: "back" },
      { thought: "用控件树批量采集评论区", action: "collect", element_ids: [1, 2] },
      { thought: "本篇完成", action: "finish", reason: "round 1 done" },
      // Round 2: inspect prompt for previousRoundsCollectedSummaries and finish
      { thought: "查看第2轮提示词后结束", action: "finish", reason: "round 2 done" },
    ];
    const prompts: string[] = [];
    const runner = new PhoneAgentRunner(
      fakeAdb,
      "dev-xhs-opt",
      "打开小红书搜索实习盖章，展开折叠评论并收集子评论，一个帖子为一篇",
      "mock-key",
      "http://127.0.0.1:9999/v1",
      "mock-vlm",
      { ...DEFAULT_SAFETY_CONFIG, maxSteps: 10, stepDelaySec: 0 },
      () => {},
      { loopMode: "count", targetRounds: 2, roundDelaySec: 0, rotateIpEvery: 0 },
      undefined,
      async () => ({ bytes: await makeNextPng(), source: "scrcpy" as const }),
      true,
      {
        onCollect: (payload, meta) => {
          db.upsertCollectedPost({
            run_id: runId,
            serial: "dev-xhs-opt",
            payload,
            previousPayload: meta.previousPayload,
          });
        },
      },
    );
    (runner as unknown as {
      client: { chat: { completions: { create: (req: { messages: Array<{ content: unknown }> }) => Promise<{ choices: Array<{ message: { content: string } }> }> } } };
    }).client = {
      chat: {
        completions: {
          create: async (req) => {
            const userMsg = req.messages[1]?.content;
            if (Array.isArray(userMsg)) {
              const textPart = userMsg.find((p) => (p as { type?: string }).type === "text") as { text?: string } | undefined;
              if (textPart?.text) prompts.push(textPart.text);
            }
            const nextAction = actions[prompts.length - 1] ?? { thought: "done", action: "finish", reason: "done" };
            return { choices: [{ message: { content: JSON.stringify(nextAction) } }] };
          },
        },
      },
    };

    await runner.run();

    // First prompt includes comment & sub-comment guide
    expect(prompts[0]).toContain("【评论与子评论采集规范】");
    expect(prompts[0]).toContain("展开 X 条回复");
    // Round 2 prompt retains Round 1 post in history list so it won't be clicked again
    expect(prompts[prompts.length - 1]).toContain("历史轮次已采集清单");
    expect(prompts[prompts.length - 1]).toContain("朋友公司让我自己刻个萝卜章盖实习证明");

    // In DB, only 1 new post was inserted for this runner (total 2 in this runId including r1 above), with both comments merged!
    const posts = db.listCollectedPosts({ runId });
    expect(posts.length).toBe(2);
    const plainPost = posts.find((p) => p.content.includes("萝卜章"));
    expect(plainPost).toBeDefined();
    expect(JSON.parse(plainPost!.comments_json)).toEqual(["评论1：这章真的有人盖吗", "评论2：我朋友也干过"]);

    // Search-box clear "Delete" button should not trigger false sensitive pause
    expect(
      detectSensitiveReason({
        action: "tap",
        thought: "点击搜索框里的叉号清空旧关键词",
        targetOwnLabel: "Delete",
        vlmSensitive: false,
      }),
    ).toBeNull();
    expect(
      detectSensitiveReason({
        action: "tap",
        thought: "删除这条笔记",
        targetOwnLabel: "Delete",
        vlmSensitive: false,
      }),
    ).not.toBeNull();
  });

  test("deleting persona, library, or collection template clears saved_tasks references and init cleans dangling ids", () => {
    const dir = mkdtempSync(join(tmpdir(), "phone-agent-dangling-"));
    try {
      const dbPath = join(dir, "test.db");
      const db1 = new AppDatabase(dbPath, { seedPath: null });
      const persona = db1.createPersona({ name: "临时人设", tone_style: "测试风格" });
      const lib = db1.createCommentLibrary({ name: "临时话术库", persona_id: persona.id });
      const tpl = db1.createCollectionTemplate({ name: "临时采集模板", fields: ["title"] });

      const saved = db1.saveTaskTemplate({
        name: "引用测试模板",
        task: "刷一刷首页",
        loop_mode: "once",
        target_rounds: 1,
        round_delay_sec: 2,
        rotate_ip_every: 0,
        persona_id: persona.id,
        library_id: lib.id,
        collect_template_id: tpl.id,
      });

      expect(db1.deletePersona(persona.id)).toBe(true);
      expect(db1.listSavedTasks().find((t) => t.id === saved.id)?.persona_id).toBeNull();
      expect(db1.getCommentLibrary(lib.id)?.persona_id).toBeNull();

      expect(db1.deleteCommentLibrary(lib.id)).toBe(true);
      expect(db1.listSavedTasks().find((t) => t.id === saved.id)?.library_id).toBeNull();

      expect(db1.deleteCollectionTemplate(tpl.id)).toBe(true);
      expect(db1.listSavedTasks().find((t) => t.id === saved.id)?.collect_template_id).toBeNull();

      // Simulate historical dangling references written before cleanup existed
      db1.db.query("UPDATE saved_tasks SET persona_id = 999, library_id = 888, collect_template_id = 777 WHERE id = ?").run(saved.id);
      db1.db.close();

      const db2 = new AppDatabase(dbPath, { seedPath: null });
      const cleaned = db2.listSavedTasks().find((t) => t.id === saved.id);
      expect(cleaned?.persona_id).toBeNull();
      expect(cleaned?.library_id).toBeNull();
      expect(cleaned?.collect_template_id).toBeNull();
      db2.db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("PhoneAgentRunner pauses on take_over and resumes in-place when user confirms continue", async () => {
    const adb = new ADBController();
    (adb as unknown as { runText: (args: string[]) => Promise<string> }).runText = async (args) => {
      const cmd = args.join(" ");
      if (cmd.includes("mWakefulness")) return "mWakefulness=Awake";
      if (cmd.includes("wm size")) return "Physical size: 1080x2400";
      if (cmd.includes("dumpsys activity activities")) return "topResumedActivity=ActivityRecord{1 u0 com.ss.android.ugc.aweme/.main.MainActivity}";
      return "";
    };
    (adb as unknown as { dumpUiHierarchyXml: () => Promise<string> }).dumpUiHierarchyXml = async () => "";

    let vlmStep = 0;
    const srv = Bun.serve({
      port: 0,
      async fetch() {
        vlmStep++;
        if (vlmStep === 1) {
          return Response.json({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    thought: "收到来电弹窗，请求人工接管",
                    action: "take_over",
                    reason: "手机收到来电，请处理通话后继续",
                  }),
                },
              },
            ],
          });
        }
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({ thought: "来电已处理，继续并完成任务", action: "finish", reason: "done" }),
              },
            },
          ],
        });
      },
    });

    try {
      const events: Array<{ type: string; action?: string; message: string }> = [];
      const png = await makePng(40, 80, 120);
      let runner!: PhoneAgentRunner;
      runner = new PhoneAgentRunner(
        adb,
        "dev-takeover-pause",
        "刷视频任务",
        "sk-test",
        `http://127.0.0.1:${srv.port}/v1`,
        "gpt-4o",
        DEFAULT_SAFETY_CONFIG,
        (ev) => {
          events.push({ type: ev.type, action: ev.action, message: ev.message });
          if (ev.type === "confirm_required") {
            setTimeout(() => runner.resolveConfirmation(true), 25);
          }
        },
        undefined,
        undefined,
        async () => ({ bytes: png, source: "screencap" }),
        false,
      );
      await runner.run();

      expect(vlmStep).toBe(2);
      expect(events.some((e) => e.type === "confirm_required" && e.action === "take_over")).toBe(true);
      expect(events.some((e) => e.type === "status" && e.message.includes("人工接管已完成"))).toBe(true);
      expect(events.some((e) => e.type === "finished")).toBe(true);
      expect(events.some((e) => e.type === "interrupted")).toBe(false);
    } finally {
      srv.stop(true);
    }
  });
});

describe("task stop directive & prompt time awareness", () => {
  test("parseTaskStopDirective extracts duration, step limit, and return-home intent without false positives", () => {
    expect(parseTaskStopDirective("打开抖音刷视频 5 分钟后停止")).toEqual({
      targetDurationSec: 300,
      targetSteps: undefined,
      returnHomeOnFinish: false,
    });

    expect(parseTaskStopDirective("执行 10 步后退出app返回到主页停止")).toEqual({
      targetDurationSec: undefined,
      targetSteps: 10,
      returnHomeOnFinish: true,
    });

    expect(parseTaskStopDirective("运行 1.5 小时后自动返回桌面停止")).toEqual({
      targetDurationSec: 5400,
      targetSteps: undefined,
      returnHomeOnFinish: true,
    });

    expect(parseTaskStopDirective("每条视频观看 5 秒，共刷 3 条后回到发现页继续")).toEqual({
      targetDurationSec: undefined,
      targetSteps: undefined,
      returnHomeOnFinish: false,
    });

    expect(formatDurationLabel(45)).toBe("45秒");
    expect(formatDurationLabel(150)).toBe("2分30秒");
    expect(formatDurationLabel(3660)).toBe("1小时1分");
  });

  test("PhoneAgentRunner injects elapsed time and auto-returns home on step/duration stop or premature finish", async () => {
    const keyevents: string[] = [];
    const adb = new ADBController();
    (adb as unknown as { runText: (args: string[]) => Promise<string> }).runText = async (args) => {
      const cmd = args.join(" ");
      if (cmd.includes("mWakefulness")) return "mWakefulness=Awake";
      if (cmd.includes("wm size")) return "Physical size: 1080x2400";
      if (cmd.includes("dumpsys activity activities")) return "topResumedActivity=ActivityRecord{1 u0 com.ss.android.ugc.aweme/.main.MainActivity}";
      return "";
    };
    (adb as unknown as { dumpUiHierarchyXml: () => Promise<string> }).dumpUiHierarchyXml = async () => "";
    (adb as unknown as { keyevent: (serial: string, key: string) => Promise<void> }).keyevent = async (_serial, key) => {
      keyevents.push(key);
    };

    const seenUserTexts: string[] = [];
    let callCount = 0;
    const srv = Bun.serve({
      port: 0,
      async fetch(req) {
        callCount++;
        const body = (await req.json()) as {
          messages: Array<{ role: string; content: string | Array<{ type: string; text?: string }> }>;
        };
        const userMsg = body.messages.find((m) => m.role === "user");
        const textPart = Array.isArray(userMsg?.content)
          ? userMsg.content.find((c) => c.type === "text")?.text ?? ""
          : String(userMsg?.content ?? "");
        seenUserTexts.push(textPart);

        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  thought: "继续刷下一条",
                  action: "wait",
                  duration_ms: 300,
                }),
              },
            },
          ],
        });
      },
    });

    try {
      const events: Array<{ type: string; message: string }> = [];
      const png = await makePng(40, 80, 120);
      const runner = new PhoneAgentRunner(
        adb,
        "dev-stop-directive",
        "打开抖音执行 2 步后退出app返回到主页停止",
        "sk-test",
        `http://127.0.0.1:${srv.port}/v1`,
        "gpt-4o",
        { ...DEFAULT_SAFETY_CONFIG, stepDelaySec: 0.2, maxSameScreen: 0 },
        (ev) => {
          events.push({ type: ev.type, message: ev.message });
        },
        undefined,
        undefined,
        async () => ({ bytes: png, source: "screencap" }),
        false,
      );
      await runner.run();

      expect(callCount).toBe(2);
      expect(seenUserTexts[0]).toContain("已运行：");
      expect(seenUserTexts[0]).toContain("第 1/2 步");
      expect(seenUserTexts[1]).toContain("【收尾提醒】");
      expect(keyevents).toContain("KEYCODE_HOME");
      expect(events.some((e) => e.type === "finished" && e.message.includes("已自动返回桌面"))).toBe(true);
      expect(events.some((e) => e.type === "interrupted")).toBe(false);
    } finally {
      srv.stop(true);
    }
  });
});

describe("agent memory system & non-collection collect guard", () => {
  test("isCollectionTask hides collect action for non-collection tasks", () => {
    expect(isCollectionTask("打开小红书刷露营视频并评论")).toBe(false);
    expect(isCollectionTask("打开小红书搜索露营并采集帖子内容")).toBe(true);
    expect(isCollectionTask("刷视频", [{ key: "title", label: "标题" }])).toBe(true);

    const nonCollectPrompt = buildSystemPrompt(true, false, false);
    expect(nonCollectPrompt).toContain("严禁输出 action=\"collect\"");
    expect(nonCollectPrompt).not.toContain("- collect: 通用数据采集动作");

    const collectPrompt = buildSystemPrompt(true, false, true);
    expect(collectPrompt).toContain("- collect: 通用数据采集动作");
  });

  test("extractPostFingerprint and findMatchingMemory match duplicate posts and DB/routes persist memories", async () => {
    const fp = extractPostFingerprint({
      currentApp: "com.xingin.xhs/.index.v2.IndexActivityV2",
      uiNodes: [
        { id: 1, text: "户外老王", contentDesc: "", descendantText: "", resourceId: "com.xingin.xhs:id/author_name", className: "TextView", clickable: true, longClickable: false, scrollable: false, focusable: false, checked: false, password: false, bounds: { x1: 40, y1: 120, x2: 220, y2: 170 }, center: { x: 130, y: 145 }, normCenter: { nx: 120, ny: 145 } },
        { id: 2, text: "周末去安吉露营真的太治愈了，推荐这几个免费营地", contentDesc: "", descendantText: "", resourceId: "com.xingin.xhs:id/title", className: "TextView", clickable: false, longClickable: false, scrollable: false, focusable: false, checked: false, password: false, bounds: { x1: 40, y1: 220, x2: 900, y2: 320 }, center: { x: 470, y: 270 }, normCenter: { nx: 470, ny: 270 } },
        { id: 3, text: "说点什么...", contentDesc: "", descendantText: "", resourceId: "com.xingin.xhs:id/comment_et", className: "EditText", clickable: true, longClickable: false, scrollable: false, focusable: true, checked: false, password: false, bounds: { x1: 40, y1: 920, x2: 700, y2: 980 }, center: { x: 370, y: 950 }, normCenter: { nx: 370, ny: 950 } },
      ],
    });
    expect(fp).not.toBeNull();
    expect(fp?.appPackage).toBe("com.xingin.xhs");
    expect(fp?.author).toBe("户外老王");
    expect(fp?.title).toContain("周末去安吉露营");

    const db = new AppDatabase(":memory:");
    const saved = db.addAgentMemory({
      serial: "dev-mem-1",
      app_package: fp!.appPackage,
      entity_key: fp!.entityKey,
      title: fp!.title,
      author: fp!.author,
      action_kind: "commented",
      content: "营地看起来很不错！",
    });
    expect(saved?.id).toBeGreaterThan(0);

    const loaded = db.listAgentMemories({ serial: "dev-mem-1" });
    expect(loaded.length).toBe(1);
    expect(findMatchingMemory(loaded, fp, "commented")?.content).toBe("营地看起来很不错！");

    const appInst = createApp(db);
    const getRes = await appInst.handle(new Request("http://localhost/api/memories?serial=dev-mem-1"));
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as { memories: Array<{ title: string }> };
    expect(getBody.memories.length).toBe(1);

    const delRes = await appInst.handle(new Request("http://localhost/api/memories?serial=dev-mem-1", { method: "DELETE" }));
    expect(delRes.status).toBe(200);
    expect(db.listAgentMemories({ serial: "dev-mem-1" }).length).toBe(0);
  });

  test("PhoneAgentRunner blocks duplicate comment on the same post and ignores collect on non-collection task", async () => {
    const inputTexts: string[] = [];
    const adb = new ADBController();
    (adb as unknown as { runText: (args: string[]) => Promise<string> }).runText = async (args) => {
      const cmd = args.join(" ");
      if (cmd.includes("mWakefulness")) return "mWakefulness=Awake";
      if (cmd.includes("wm size")) return "Physical size: 1080x2400";
      if (cmd.includes("dumpsys activity activities")) return "topResumedActivity=ActivityRecord{1 u0 com.xingin.xhs/.index.v2.IndexActivityV2}";
      return "";
    };
    (adb as unknown as { dumpUiHierarchyXml: () => Promise<string> }).dumpUiHierarchyXml = async () =>
      `<hierarchy rotation="0">
        <node text="露营博主" resource-id="com.xingin.xhs:id/author_name" class="android.widget.TextView" bounds="[40,150][260,210]" />
        <node text="江浙沪超美高山草甸露营攻略分享" resource-id="com.xingin.xhs:id/note_title" class="android.widget.TextView" bounds="[40,240][960,340]" />
        <node text="发送" resource-id="com.xingin.xhs:id/send_btn" class="android.widget.TextView" clickable="true" bounds="[900,2180][1040,2260]" />
      </hierarchy>`;
    (adb as unknown as { inputText: (serial: string, text: string) => Promise<void> }).inputText = async (_s, text) => {
      inputTexts.push(text);
    };
    (adb as unknown as { tap: () => Promise<void> }).tap = async () => {};

    const recordedMemories: Array<{ title: string; content: string }> = [];
    const seenUserTexts: string[] = [];
    let stepNum = 0;
    const srv = Bun.serve({
      port: 0,
      async fetch(req) {
        stepNum++;
        const body = (await req.json()) as {
          messages: Array<{ role: string; content: string | Array<{ type: string; text?: string }> }>;
        };
        const userMsg = body.messages.find((m) => m.role === "user");
        const textPart = Array.isArray(userMsg?.content)
          ? userMsg.content.find((c) => c.type === "text")?.text ?? ""
          : String(userMsg?.content ?? "");
        seenUserTexts.push(textPart);

        if (stepNum === 1) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "准备在评论区留言", action: "type", text: "草甸好美", comment_used: true }) } }],
          });
        }
        if (stepNum === 2) {
          // Retry typing before clicking send: must NOT be blocked by Memory
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "上一步没输全，重新在评论区输入", action: "type", text: "草甸好美啊！", clear: true, comment_used: true }) } }],
          });
        }
        if (stepNum === 3) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "点击发送按钮提交评论", action: "tap", element_id: 3 }) } }],
          });
        }
        if (stepNum === 4) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "想顺手记录这篇文章", action: "collect", collected: { title: "江浙沪" } }) } }],
          });
        }
        if (stepNum === 5) {
          // Now it's already sent and committed -> must be blocked
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "再评论一句", action: "type", text: "再赞一个", comment_used: true }) } }],
          });
        }
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ thought: "完成", action: "finish", reason: "done" }) } }],
        });
      },
    });

    try {
      const events: Array<{ type: string; message: string }> = [];
      const png = await makePng(40, 80, 120);
      const runner = new PhoneAgentRunner(
        adb,
        "dev-mem-e2e",
        "打开小红书刷露营攻略并评论，不要重复评论",
        "sk-test",
        `http://127.0.0.1:${srv.port}/v1`,
        "gpt-4o",
        { ...DEFAULT_SAFETY_CONFIG, stepDelaySec: 0.2, maxSameScreen: 0 },
        (ev) => events.push({ type: ev.type, message: ev.message }),
        undefined,
        undefined,
        async () => ({ bytes: png, source: "screencap" }),
        true,
        {
          onRecordMemory: (m) => recordedMemories.push({ title: m.title, content: m.content }),
        },
      );
      await runner.run();

      expect(inputTexts).toEqual(["草甸好美", "草甸好美啊！"]);
      expect(recordedMemories.length).toBe(1);
      expect(recordedMemories[0]?.title).toContain("江浙沪超美高山草甸露营攻略分享");
      expect(recordedMemories[0]?.content).toBe("草甸好美啊！");
      expect(seenUserTexts[3]).toContain("【Memory 防重警告】");
      expect(seenUserTexts[4]).toContain("【Memory 已处理文章清单");
      expect(events.some((e) => e.message.includes("当前非采集任务，已忽略 collect"))).toBe(true);
      expect(events.some((e) => e.message.includes("Memory防重拦截"))).toBe(true);
      expect(events.some((e) => e.type === "finished")).toBe(true);
    } finally {
      srv.stop(true);
    }
  });

  test("extractPostFingerprint handles vertical video bottom author/caption and PhoneAgentRunner locks activePostContext across comment scroll", async () => {
    const videoFp = extractPostFingerprint({
      currentApp: "com.xingin.xhs/.detail.VideoDetailActivity",
      uiNodes: [
        { id: 1, text: "@露营小向导", contentDesc: "", descendantText: "", resourceId: "com.xingin.xhs:id/nick", className: "TextView", clickable: true, longClickable: false, scrollable: false, focusable: false, checked: false, password: false, bounds: { x1: 40, y1: 1850, x2: 300, y2: 1910 }, center: { x: 170, y: 1880 }, normCenter: { nx: 160, ny: 790 } },
        { id: 2, text: "川西秘境星空露营vlog，夜晚零下五度太震撼了", contentDesc: "", descendantText: "", resourceId: "com.xingin.xhs:id/desc", className: "TextView", clickable: false, longClickable: false, scrollable: false, focusable: false, checked: false, password: false, bounds: { x1: 40, y1: 1930, x2: 860, y2: 2040 }, center: { x: 450, y: 1985 }, normCenter: { nx: 420, ny: 845 } },
      ],
    });
    expect(videoFp?.author).toBe("露营小向导");
    expect(videoFp?.title).toContain("川西秘境星空露营vlog");

    let stepIdx = 0;
    const adb = new ADBController();
    (adb as unknown as { runText: (args: string[]) => Promise<string> }).runText = async (args) => {
      const cmd = args.join(" ");
      if (cmd.includes("mWakefulness")) return "mWakefulness=Awake";
      if (cmd.includes("wm size")) return "Physical size: 1080x2400";
      if (cmd.includes("dumpsys activity activities")) return "topResumedActivity=ActivityRecord{1 u0 com.xingin.xhs/.detail.NoteDetailActivity}";
      return "";
    };
    (adb as unknown as { dumpUiHierarchyXml: () => Promise<string> }).dumpUiHierarchyXml = async () => {
      if (stepIdx === 0) {
        return `<hierarchy rotation="0">
          <node text="山野阿杰" resource-id="com.xingin.xhs:id/author_name" class="android.widget.TextView" bounds="[40,140][220,190]" />
          <node text="原帖标题：天目山周末轻装徒步露营路线" resource-id="com.xingin.xhs:id/note_title" class="android.widget.TextView" bounds="[40,220][960,310]" />
          <node text="说点什么..." resource-id="com.xingin.xhs:id/comment_et" class="android.widget.EditText" bounds="[40,2180][640,2280]" />
          <node text="关注" class="android.widget.TextView" bounds="[800,140][960,190]" />
        </hierarchy>`;
      }
      // Scrolled into comments: original title/author are off-screen
      return `<hierarchy rotation="0">
        <node text="路人甲：这条路线新手能走吗？" resource-id="com.xingin.xhs:id/comment_item" class="android.widget.TextView" bounds="[40,400][800,480]" />
        <node text="说点什么..." resource-id="com.xingin.xhs:id/comment_et" class="android.widget.EditText" bounds="[40,2180][640,2280]" />
      </hierarchy>`;
    };
    (adb as unknown as { inputText: () => Promise<void> }).inputText = async () => {};

    const recorded: Array<{ title: string; author: string }> = [];
    const srv = Bun.serve({
      port: 0,
      async fetch() {
        stepIdx++;
        if (stepIdx === 1) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "上滑看评论区", action: "swipe", x: 500, y: 780, x2: 500, y2: 300 }) } }],
          });
        }
        if (stepIdx === 2) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "发表评论", action: "type", text: "路线很友好！", submit: true, comment_used: true }) } }],
          });
        }
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ thought: "完成", action: "finish", reason: "done" }) } }],
        });
      },
    });

    try {
      const png = await makePng(40, 80, 120);
      const runner = new PhoneAgentRunner(
        adb,
        "dev-ctx-lock",
        "打开小红书推荐流评论笔记",
        "sk-test",
        `http://127.0.0.1:${srv.port}/v1`,
        "gpt-4o",
        { ...DEFAULT_SAFETY_CONFIG, stepDelaySec: 0.2, maxSameScreen: 0 },
        () => {},
        undefined,
        undefined,
        async () => ({ bytes: png, source: "screencap" }),
        true,
        {
          onRecordMemory: (m) => recorded.push({ title: m.title, author: m.author }),
        },
      );
      await runner.run();

      expect(recorded.length).toBe(1);
      expect(recorded[0]?.title).toContain("天目山周末轻装徒步露营路线");
      expect(recorded[0]?.author).toBe("山野阿杰");
    } finally {
      srv.stop(true);
    }
  });

  test("extractPostFingerprint ignores EditText/comment placeholders and PhoneAgentRunner preserves post context across back from sub-panel", async () => {
    const overlayFp = extractPostFingerprint({
      currentApp: "com.xingin.xhs/.detail.NoteDetailActivity",
      uiNodes: [
        { id: 1, text: "留下你的想法吧", contentDesc: "", descendantText: "", resourceId: "com.xingin.xhs:id/input", className: "android.widget.EditText", clickable: true, longClickable: false, scrollable: false, focusable: true, checked: false, password: false, bounds: { x1: 40, y1: 1100, x2: 800, y2: 1200 }, center: { x: 420, y: 1150 }, normCenter: { nx: 390, ny: 480 } },
        { id: 2, text: "发送", contentDesc: "", descendantText: "", resourceId: "com.xingin.xhs:id/send", className: "android.widget.TextView", clickable: true, longClickable: false, scrollable: false, focusable: false, checked: false, password: false, bounds: { x1: 840, y1: 1100, x2: 1020, y2: 1200 }, center: { x: 930, y: 1150 }, normCenter: { nx: 860, ny: 480 } },
      ],
    });
    expect(overlayFp).toBeNull();

    let stepIdx = 0;
    const adb = new ADBController();
    (adb as unknown as { runText: (args: string[]) => Promise<string> }).runText = async (args) => {
      const cmd = args.join(" ");
      if (cmd.includes("mWakefulness")) return "mWakefulness=Awake";
      if (cmd.includes("wm size")) return "Physical size: 1080x2400";
      if (cmd.includes("dumpsys activity activities")) return "topResumedActivity=ActivityRecord{1 u0 com.xingin.xhs/.detail.NoteDetailActivity}";
      return "";
    };
    (adb as unknown as { dumpUiHierarchyXml: () => Promise<string> }).dumpUiHierarchyXml = async () => {
      if (stepIdx === 0) {
        return `<hierarchy rotation="0">
          <node text="没招了" resource-id="com.xingin.xhs:id/author_name" class="android.widget.TextView" bounds="[40,140][220,190]" />
          <node text="找了几个月都没找到实习，实习章要怎么办啊" resource-id="com.xingin.xhs:id/note_title" class="android.widget.TextView" bounds="[40,220][960,310]" />
          <node text="说点什么..." resource-id="com.xingin.xhs:id/comment_et" class="android.widget.EditText" bounds="[40,2180][640,2280]" />
          <node text="关注" class="android.widget.TextView" bounds="[800,140][960,190]" />
        </hierarchy>`;
      }
      if (stepIdx === 1) {
        // Product picker panel inside post
        return `<hierarchy rotation="0">
          <node text="本店商品" class="android.widget.TextView" bounds="[40,1200][300,1260]" />
        </hierarchy>`;
      }
      // Back to comment input overlay
      return `<hierarchy rotation="0">
        <node text="留下你的想法吧" resource-id="com.xingin.xhs:id/comment_et" class="android.widget.EditText" bounds="[40,1100][800,1200]" />
        <node text="发送" class="android.widget.TextView" bounds="[840,1100][1020,1200]" />
      </hierarchy>`;
    };
    (adb as unknown as { inputText: () => Promise<void> }).inputText = async () => {};
    (adb as unknown as { keyevent: () => Promise<void> }).keyevent = async () => {};

    const recorded: Array<{ title: string; author: string }> = [];
    const srv = Bun.serve({
      port: 0,
      async fetch() {
        stepIdx++;
        if (stepIdx === 1) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "打开商品面板", action: "tap", x: 500, y: 900 }) } }],
          });
        }
        if (stepIdx === 2) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "关闭商品面板回到评论框", action: "back" }) } }],
          });
        }
        if (stepIdx === 3) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "发表评论", action: "type", text: "同蹲一个路子", submit: true, comment_used: true }) } }],
          });
        }
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ thought: "完成", action: "finish", reason: "done" }) } }],
        });
      },
    });

    try {
      const png = await makePng(40, 80, 120);
      const runner = new PhoneAgentRunner(
        adb,
        "dev-subpanel-back",
        "小红书评论",
        "sk-test",
        `http://127.0.0.1:${srv.port}/v1`,
        "gpt-4o",
        { ...DEFAULT_SAFETY_CONFIG, stepDelaySec: 0.2, maxSameScreen: 0 },
        () => {},
        undefined,
        undefined,
        async () => ({ bytes: png, source: "screencap" }),
        true,
        {
          onRecordMemory: (m) => recorded.push({ title: m.title, author: m.author }),
        },
      );
      await runner.run();

      expect(recorded.length).toBe(1);
      expect(recorded[0]?.title).toContain("找了几个月都没找到实习");
      expect(recorded[0]?.author).toBe("没招了");
    } finally {
      srv.stop(true);
    }
  });

  test("type action preserves attached product tag (#...) even when model sends clear=true", async () => {
    let stepIdx = 0;
    const inputCalls: Array<{ text: string; clear: boolean }> = [];
    const tapCalls: Array<{ x: number; y: number }> = [];
    const adb = new ADBController();
    (adb as unknown as { runText: (args: string[]) => Promise<string> }).runText = async (args) => {
      const cmd = args.join(" ");
      if (cmd.includes("mWakefulness")) return "mWakefulness=Awake";
      if (cmd.includes("wm size")) return "Physical size: 1080x2400";
      if (cmd.includes("dumpsys activity activities")) return "topResumedActivity=ActivityRecord{1 u0 com.xingin.xhs/.detail.NoteDetailActivity}";
      return "";
    };
    (adb as unknown as { dumpUiHierarchyXml: () => Promise<string> }).dumpUiHierarchyXml = async () => {
      return `<hierarchy rotation="0">
        <node text="#～哔业材料点折里～" resource-id="com.xingin.xhs:id/comment_et" class="android.widget.EditText" bounds="[40,1100][800,1200]" />
        <node text="发送" class="android.widget.TextView" bounds="[840,1100][1020,1200]" />
      </hierarchy>`;
    };
    (adb as unknown as { inputText: (serial: string, text: string, opts?: { clear?: boolean }) => Promise<void> }).inputText = async (_s, text, opts) => {
      inputCalls.push({ text, clear: Boolean(opts?.clear) });
    };
    (adb as unknown as { tap: (serial: string, x: number, y: number) => Promise<void> }).tap = async (_s, x, y) => {
      tapCalls.push({ x, y });
    };

    const srv = Bun.serve({
      port: 0,
      async fetch() {
        stepIdx++;
        if (stepIdx === 1) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "发表评论", action: "type", element_id: 1, text: "网上找要看天眼查", clear: true, comment_used: true }) } }],
          });
        }
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ thought: "完成", action: "finish", reason: "done" }) } }],
        });
      },
    });

    try {
      const png = await makePng(40, 80, 120);
      const runner = new PhoneAgentRunner(
        adb,
        "dev-keep-product-tag",
        "小红书评论",
        "sk-test",
        `http://127.0.0.1:${srv.port}/v1`,
        "gpt-4o",
        { ...DEFAULT_SAFETY_CONFIG, stepDelaySec: 0.2, maxSameScreen: 0 },
        () => {},
        undefined,
        undefined,
        async () => ({ bytes: png, source: "screencap" }),
        true,
      );
      await runner.run();

      expect(inputCalls).toEqual([{ text: "网上找要看天眼查", clear: false }]);
      expect(tapCalls.length).toBe(0);
    } finally {
      srv.stop(true);
    }
  });

  test("agent_memories isolates posts by account_id in DB and routes", async () => {
    const db = new AppDatabase(":memory:");
    db.addAgentMemory({
      serial: "dev-acc-1",
      account_id: "xhs_1001",
      app_package: "com.xingin.xhs",
      entity_key: "com.xingin.xhs::campingguide::authora",
      title: "安吉免费露营地攻略",
      author: "AuthorA",
      action_kind: "commented",
      content: "账号1的评论",
    });
    db.addAgentMemory({
      serial: "dev-acc-1",
      account_id: "xhs_1002",
      app_package: "com.xingin.xhs",
      entity_key: "com.xingin.xhs::campingguide::authora",
      title: "安吉免费露营地攻略",
      author: "AuthorA",
      action_kind: "commented",
      content: "账号2的评论",
    });

    const acc1Memories = db.listAgentMemories({ serial: "dev-acc-1", accountId: "xhs_1001" });
    const acc2Memories = db.listAgentMemories({ serial: "dev-acc-1", accountId: "xhs_1002" });
    const defaultMemories = db.listAgentMemories({ serial: "dev-acc-1", accountId: "" });
    expect(acc1Memories.length).toBe(1);
    expect(acc1Memories[0]?.content).toBe("账号1的评论");
    expect(acc2Memories.length).toBe(1);
    expect(acc2Memories[0]?.content).toBe("账号2的评论");
    expect(defaultMemories.length).toBe(0);

    const appInst = createApp(db);
    const getAcc1 = await appInst.handle(new Request("http://localhost/api/memories?serial=dev-acc-1&account_id=xhs_1001"));
    expect(getAcc1.status).toBe(200);
    const body1 = (await getAcc1.json()) as { memories: Array<{ account_id: string; content: string }> };
    expect(body1.memories.length).toBe(1);
    expect(body1.memories[0]?.account_id).toBe("xhs_1001");

    const delAcc1 = await appInst.handle(
      new Request("http://localhost/api/memories?serial=dev-acc-1&account_id=xhs_1001", { method: "DELETE" }),
    );
    expect(delAcc1.status).toBe(200);
    expect(db.listAgentMemories({ serial: "dev-acc-1", accountId: "xhs_1001" }).length).toBe(0);
    expect(db.listAgentMemories({ serial: "dev-acc-1", accountId: "xhs_1002" }).length).toBe(1);
  });

  test("extractAccountIdFromUi extracts own profile ID and ignores third-party profiles", () => {
    const ownId = extractAccountIdFromUi("com.xingin.xhs/.index.v2.IndexActivityV2", [
      { id: 1, text: "编辑资料", contentDesc: "", descendantText: "", resourceId: "", className: "TextView", clickable: true, longClickable: false, scrollable: false, focusable: false, checked: false, password: false, bounds: { x1: 100, y1: 300, x2: 300, y2: 360 }, center: { x: 200, y: 330 }, normCenter: { nx: 200, ny: 330 } },
      { id: 2, text: "小红书号：95271234", contentDesc: "", descendantText: "", resourceId: "", className: "TextView", clickable: false, longClickable: false, scrollable: false, focusable: false, checked: false, password: false, bounds: { x1: 100, y1: 200, x2: 400, y2: 240 }, center: { x: 250, y: 220 }, normCenter: { nx: 250, ny: 220 } },
    ]);
    expect(ownId).toBe("95271234");

    const otherId = extractAccountIdFromUi("com.xingin.xhs/.profile.OtherUserActivity", [
      { id: 1, text: "关注", contentDesc: "", descendantText: "", resourceId: "", className: "TextView", clickable: true, longClickable: false, scrollable: false, focusable: false, checked: false, password: false, bounds: { x1: 100, y1: 300, x2: 300, y2: 360 }, center: { x: 200, y: 330 }, normCenter: { nx: 200, ny: 330 } },
      { id: 2, text: "发私信", contentDesc: "", descendantText: "", resourceId: "", className: "TextView", clickable: true, longClickable: false, scrollable: false, focusable: false, checked: false, password: false, bounds: { x1: 320, y1: 300, x2: 500, y2: 360 }, center: { x: 410, y: 330 }, normCenter: { nx: 410, ny: 330 } },
      { id: 3, text: "小红书号：88888888", contentDesc: "", descendantText: "", resourceId: "", className: "TextView", clickable: false, longClickable: false, scrollable: false, focusable: false, checked: false, password: false, bounds: { x1: 100, y1: 200, x2: 400, y2: 240 }, center: { x: 250, y: 220 }, normCenter: { nx: 250, ny: 220 } },
    ]);
    expect(otherId).toBe("");
  });

  test("PhoneAgentRunner auto-binds account_id from UI and does not skip posts commented by another account", async () => {
    const db = new AppDatabase(":memory:");
    const fp = extractPostFingerprint({
      currentApp: "com.xingin.xhs/.index.v2.IndexActivityV2",
      hintTitle: "周末露营好去处",
      hintAuthor: "露营达人",
    })!;
    // Account A already commented on this post
    db.addAgentMemory({
      serial: "dev-switch-acc",
      account_id: "acc_A",
      app_package: fp.appPackage,
      entity_key: fp.entityKey,
      title: fp.title,
      author: fp.author,
      action_kind: "commented",
      content: "A号评过啦",
    });

    let stepIdx = 0;
    const inputTexts: string[] = [];
    const adb = new ADBController();
    (adb as unknown as { runText: (args: string[]) => Promise<string> }).runText = async (args) => {
      const cmd = args.join(" ");
      if (cmd.includes("mWakefulness")) return "mWakefulness=Awake";
      if (cmd.includes("wm size")) return "Physical size: 1080x2400";
      if (cmd.includes("dumpsys activity activities")) return "topResumedActivity=ActivityRecord{1 u0 com.xingin.xhs/.index.v2.IndexActivityV2}";
      return "";
    };
    (adb as unknown as { dumpUiHierarchyXml: () => Promise<string> }).dumpUiHierarchyXml = async () => {
      if (stepIdx === 0) {
        // Step 1: on home feed before visiting personal profile
        return `<hierarchy rotation="0">
          <node text="我" class="android.widget.TextView" clickable="true" bounds="[860,2260][1040,2360]" />
        </hierarchy>`;
      }
      if (stepIdx === 1) {
        // Step 2: on personal profile page showing account B's ID
        return `<hierarchy rotation="0">
          <node text="编辑资料" class="android.widget.TextView" clickable="true" bounds="[40,300][260,360]" />
          <node text="小红书号：acc_B" class="android.widget.TextView" bounds="[40,200][400,260]" />
        </hierarchy>`;
      }
      // Step 3+: on post detail page
      return `<hierarchy rotation="0">
        <node text="露营达人" resource-id="com.xingin.xhs:id/author_name" class="android.widget.TextView" bounds="[40,150][260,210]" />
        <node text="周末露营好去处" resource-id="com.xingin.xhs:id/note_title" class="android.widget.TextView" bounds="[40,240][960,340]" />
        <node text="说点什么..." resource-id="com.xingin.xhs:id/comment_et" class="android.widget.EditText" bounds="[40,2180][800,2260]" />
      </hierarchy>`;
    };
    (adb as unknown as { inputText: (serial: string, text: string) => Promise<void> }).inputText = async (_s, text) => {
      inputTexts.push(text);
    };
    (adb as unknown as { tap: () => Promise<void> }).tap = async () => {};

    const seenUserTexts: string[] = [];
    const srv = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { messages: Array<{ role: string; content: Array<{ type: string; text?: string }> }> };
        const userMsg = body.messages.find((m) => m.role === "user");
        seenUserTexts.push(userMsg?.content.find((c) => c.type === "text")?.text ?? "");
        stepIdx++;
        if (stepIdx === 1) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "去我页绑定账号", action: "tap", element_id: 1 }) } }],
          });
        }
        if (stepIdx === 2) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "去帖子页", action: "tap", element_id: 1 }) } }],
          });
        }
        if (stepIdx === 3) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "评论", action: "type", element_id: 3, text: "B号新评论", submit: true, post_title: "周末露营好去处", author: "露营达人" }) } }],
          });
        }
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ thought: "完成", action: "finish", reason: "done" }) } }],
        });
      },
    });

    try {
      const png = await makePng(40, 80, 120);
      const runner = new PhoneAgentRunner(
        adb,
        "dev-switch-acc",
        "打开小红书给露营帖子发评论",
        "sk-test",
        `http://127.0.0.1:${srv.port}/v1`,
        "gpt-4o",
        { ...DEFAULT_SAFETY_CONFIG, stepDelaySec: 0.2, maxSameScreen: 0 },
        () => {},
        undefined,
        undefined,
        async () => ({ bytes: png, source: "screencap" }),
        true,
        {
          initialMemories: db.listAgentMemories({ serial: "dev-switch-acc", accountId: "" }),
          loadMemoriesForAccount: (accId) => db.listAgentMemories({ serial: "dev-switch-acc", accountId: accId }),
          onRecordMemory: (mem) => {
            db.addAgentMemory(mem);
          },
        },
      );
      await runner.run();

      // Step 1 (before account_id detected) must instruct model to bind account_id first;
      // Step 2 (after acc_B detected) must clear that forced prompt and NOT skip post commented by acc_A.
      expect(seenUserTexts[0]).toContain("【强制动作：先绑定当前账号 ID】");
      expect(seenUserTexts[1]).not.toContain("【强制动作：先绑定当前账号 ID】");
      expect(inputTexts).toEqual(["B号新评论"]);
      expect(seenUserTexts[2]).not.toContain("【Memory 防重警告】");
      const accBMemories = db.listAgentMemories({ serial: "dev-switch-acc", accountId: "acc_B" });
      expect(accBMemories.length).toBe(1);
      expect(accBMemories[0]?.content).toBe("B号新评论");
      expect(db.listAgentMemories({ serial: "dev-switch-acc", accountId: "acc_A" }).length).toBe(1);
    } finally {
      srv.stop(true);
    }
  });

  test("POST /api/memories/bind migrates unassigned memories to target account_id without duplicate conflicts", async () => {
    const db = new AppDatabase(":memory:");
    db.addAgentMemory({
      serial: "dev-bind-1",
      account_id: "",
      app_package: "com.xingin.xhs",
      entity_key: "com.xingin.xhs::oldpost1::author1",
      title: "历史文章1",
      author: "Author1",
      action_kind: "commented",
      content: "旧评论1",
    });
    db.addAgentMemory({
      serial: "dev-bind-1",
      account_id: "",
      app_package: "com.xingin.xhs",
      entity_key: "com.xingin.xhs::shared::author2",
      title: "冲突文章",
      author: "Author2",
      action_kind: "commented",
      content: "旧冲突评论",
    });
    db.addAgentMemory({
      serial: "dev-bind-1",
      account_id: "xhs_main",
      app_package: "com.xingin.xhs",
      entity_key: "com.xingin.xhs::shared::author2",
      title: "冲突文章",
      author: "Author2",
      action_kind: "commented",
      content: "新主号评论",
    });

    const appInst = createApp(db);
    const bindRes = await appInst.handle(
      new Request("http://localhost/api/memories/bind", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ account_id: "xhs_main", serial: "dev-bind-1" }),
      }),
    );
    expect(bindRes.status).toBe(200);
    const bindBody = (await bindRes.json()) as { updated: number };
    expect(bindBody.updated).toBe(1);
    expect(db.listAgentMemories({ serial: "dev-bind-1", accountId: "" }).length).toBe(0);
    const mainMemories = db.listAgentMemories({ serial: "dev-bind-1", accountId: "xhs_main" });
    expect(mainMemories.length).toBe(2);
    expect(mainMemories.find((m) => m.title === "冲突文章")?.content).toBe("新主号评论");
  });

  test("PhoneAgentRunner skips dedup, forced account binding, and memory recording when memoryEnabled is false", async () => {
    const inputTexts: string[] = [];
    const recorded: unknown[] = [];
    const adb = new ADBController();
    (adb as unknown as { runText: (args: string[]) => Promise<string> }).runText = async (args) => {
      const cmd = args.join(" ");
      if (cmd.includes("mWakefulness")) return "mWakefulness=Awake";
      if (cmd.includes("wm size")) return "Physical size: 1080x2400";
      if (cmd.includes("dumpsys activity activities")) return "topResumedActivity=ActivityRecord{1 u0 com.xingin.xhs/.index.v2.IndexActivityV2}";
      return "";
    };
    (adb as unknown as { dumpUiHierarchyXml: () => Promise<string> }).dumpUiHierarchyXml = async () =>
      `<hierarchy rotation="0">
        <node text="露营博主" resource-id="com.xingin.xhs:id/author_name" class="android.widget.TextView" bounds="[40,150][260,210]" />
        <node text="同一篇露营帖子" resource-id="com.xingin.xhs:id/note_title" class="android.widget.TextView" bounds="[40,240][960,340]" />
        <node text="说点什么..." resource-id="com.xingin.xhs:id/comment_et" class="android.widget.EditText" bounds="[40,2180][800,2260]" />
      </hierarchy>`;
    (adb as unknown as { inputText: (serial: string, text: string) => Promise<void> }).inputText = async (_s, text) => {
      inputTexts.push(text);
    };
    (adb as unknown as { tap: () => Promise<void> }).tap = async () => {};

    let stepIdx = 0;
    const seenUserTexts: string[] = [];
    const srv = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { messages: Array<{ role: string; content: Array<{ type: string; text?: string }> }> };
        const userMsg = body.messages.find((m) => m.role === "user");
        seenUserTexts.push(userMsg?.content.find((c) => c.type === "text")?.text ?? "");
        stepIdx++;
        if (stepIdx === 1) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "评论", action: "type", element_id: 3, text: "未开启防重的评论", submit: true, post_title: "同一篇露营帖子", author: "露营博主" }) } }],
          });
        }
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ thought: "完成", action: "finish", reason: "done" }) } }],
        });
      },
    });

    try {
      const png = await makePng(40, 80, 120);
      const fp = extractPostFingerprint({
        currentApp: "com.xingin.xhs/.index.v2.IndexActivityV2",
        hintTitle: "同一篇露营帖子",
        hintAuthor: "露营博主",
      })!;
      const runner = new PhoneAgentRunner(
        adb,
        "dev-mem-off",
        "打开小红书发一条评论",
        "sk-test",
        `http://127.0.0.1:${srv.port}/v1`,
        "gpt-4o",
        { ...DEFAULT_SAFETY_CONFIG, stepDelaySec: 0.2, maxSameScreen: 0 },
        () => {},
        undefined,
        undefined,
        async () => ({ bytes: png, source: "screencap" }),
        true,
        {
          memoryEnabled: false,
          initialMemories: [
            {
              serial: "dev-mem-off",
              account_id: "",
              app_package: fp.appPackage,
              entity_key: fp.entityKey,
              title: fp.title,
              author: fp.author,
              action_kind: "commented",
              content: "旧评论",
              created_at: new Date().toISOString(),
            },
          ],
          onRecordMemory: (mem) => recorded.push(mem),
        },
      );
      await runner.run();

      expect(seenUserTexts[0]).not.toContain("【强制动作：先绑定当前账号 ID】");
      expect(seenUserTexts[0]).not.toContain("【Memory 防重警告】");
      expect(seenUserTexts[0]).not.toContain("【Memory 已处理文章清单");
      expect(inputTexts).toEqual(["未开启防重的评论"]);
      expect(recorded.length).toBe(0);
    } finally {
      srv.stop(true);
    }
  });
});

describe("auto switch ADBKeyBoard on agent control", () => {
  test("ADBController.switchToAdbKeyboard switches IME and restorePreviousIme restores original IME", async () => {
    const { ADBController } = await import("../src/adb/controller");
    const ctrl = new ADBController();
    let currentIme = "com.sohu.inputmethod.sogou/.SogouIME";
    const imeSetCalls: string[] = [];

    (ctrl as unknown as { runText: (args: string[], serial?: string) => Promise<string> }).runText = async (args) => {
      const joined = args.join(" ");
      if (joined.includes("ime list")) return "com.sohu.inputmethod.sogou/.SogouIME\ncom.android.adbkeyboard/.AdbIME\n";
      if (joined.includes("default_input_method")) return `${currentIme}\n`;
      if (joined.startsWith("shell ime set ")) {
        currentIme = args[3] ?? currentIme;
        imeSetCalls.push(currentIme);
        return "";
      }
      if (joined.includes("---RCV---")) {
        return `mCurId=${currentIme}\ncom.android.adbkeyboard.AdbIME\n---RCV---\nADB_INPUT_B64\n`;
      }
      return "";
    };

    const res = await ctrl.switchToAdbKeyboard("dev-ime");
    expect(res.switched).toBe(true);
    expect(res.previousIme).toBe("com.sohu.inputmethod.sogou/.SogouIME");
    expect(imeSetCalls).toEqual(["com.android.adbkeyboard/.AdbIME"]);

    await ctrl.restorePreviousIme("dev-ime");
    expect(imeSetCalls).toEqual(["com.android.adbkeyboard/.AdbIME", "com.sohu.inputmethod.sogou/.SogouIME"]);
  });

  test("PhoneAgentRunner.run() switches to ADBKeyBoard on start, restores on finish, and tolerates switch failure", async () => {
    const srv = Bun.serve({
      port: 0,
      fetch: () =>
        Response.json({
          choices: [{ message: { content: JSON.stringify({ thought: "完成", action: "finish", reason: "ok" }) } }],
        }),
    });

    try {
      const png = await makePng(30, 60, 90);
      const callOrder: string[] = [];
      const events: string[] = [];

      const adbOk = {
        getScreenSize: async () => ({ width: 1080, height: 2400 }),
        getCurrentApp: async () => "com.android.settings",
        dumpUiHierarchyXml: async () => "",
        screenshotBytes: async () => png,
        isScreenAwake: async () => true,
        switchToAdbKeyboard: async () => {
          callOrder.push("switch");
          return { switched: true, previousIme: "com.google.android.inputmethod.latin/.LatinIME" };
        },
        restorePreviousIme: async () => {
          callOrder.push("restore");
        },
      } as unknown as ADBController;

      const runner1 = new PhoneAgentRunner(
        adbOk,
        "dev-ime-1",
        "检查设置",
        "sk-test",
        `http://127.0.0.1:${srv.port}/v1`,
        "gpt-4o",
        { ...DEFAULT_SAFETY_CONFIG, stepDelaySec: 0.05 },
        (ev) => events.push(ev.message),
        undefined,
        undefined,
        async () => ({ bytes: png, source: "screencap" }),
        false,
      );
      await runner1.run();
      expect(callOrder).toEqual(["switch", "restore"]);
      expect(events.some((m) => m.includes("已自动切换为 ADBKeyBoard 输入法"))).toBe(true);

      // Failure during switchToAdbKeyboard should warn and still complete the run
      const warnEvents: string[] = [];
      let restoredOnErr = false;
      const adbErr = {
        getScreenSize: async () => ({ width: 1080, height: 2400 }),
        getCurrentApp: async () => "com.android.settings",
        dumpUiHierarchyXml: async () => "",
        screenshotBytes: async () => png,
        isScreenAwake: async () => true,
        switchToAdbKeyboard: async () => {
          throw new Error("install blocked");
        },
        restorePreviousIme: async () => {
          restoredOnErr = true;
        },
      } as unknown as ADBController;

      const runner2 = new PhoneAgentRunner(
        adbErr,
        "dev-ime-2",
        "检查设置",
        "sk-test",
        `http://127.0.0.1:${srv.port}/v1`,
        "gpt-4o",
        { ...DEFAULT_SAFETY_CONFIG, stepDelaySec: 0.05 },
        (ev) => warnEvents.push(`${ev.type}:${ev.message}`),
        undefined,
        undefined,
        async () => ({ bytes: png, source: "screencap" }),
        false,
      );
      await runner2.run();
      expect(restoredOnErr).toBe(true);
      expect(warnEvents.some((m) => m.includes("自动切换 ADBKeyBoard 输入法失败"))).toBe(true);
      expect(warnEvents.some((m) => m.startsWith("finished:"))).toBe(true);
    } finally {
      srv.stop(true);
    }
  });

  test("tapping non-send buttons like 添加(1) with future-tense thought does not prematurely commit Memory", async () => {
    let stepIdx = 0;
    const adb = new ADBController();
    (adb as unknown as { runText: (args: string[]) => Promise<string> }).runText = async (args) => {
      const cmd = args.join(" ");
      if (cmd.includes("mWakefulness")) return "mWakefulness=Awake";
      if (cmd.includes("wm size")) return "Physical size: 1080x2400";
      if (cmd.includes("dumpsys activity activities")) return "topResumedActivity=ActivityRecord{1 u0 com.xingin.xhs/.detail.NoteDetailActivity}";
      return "";
    };
    (adb as unknown as { dumpUiHierarchyXml: () => Promise<string> }).dumpUiHierarchyXml = async () => {
      if (stepIdx === 0) {
        return `<hierarchy rotation="0">
          <node text="小雪学姐" resource-id="com.xingin.xhs:id/author_name" class="android.widget.TextView" bounds="[40,140][220,190]" />
          <node text="提前确认实习单位可加盖有效公章" resource-id="com.xingin.xhs:id/note_title" class="android.widget.TextView" bounds="[40,220][960,310]" />
          <node text="说点什么..." resource-id="com.xingin.xhs:id/comment_et" class="android.widget.EditText" bounds="[40,2180][640,2280]" />
          <node text="关注" class="android.widget.TextView" bounds="[800,140][960,190]" />
        </hierarchy>`;
      }
      if (stepIdx === 1) {
        return `<hierarchy rotation="0">
          <node text="添加(1)" class="android.widget.TextView" bounds="[700,2100][980,2200]" />
        </hierarchy>`;
      }
      return `<hierarchy rotation="0">
        <node text="~ 毕业材料点折里 ~" resource-id="com.xingin.xhs:id/comment_et" class="android.widget.EditText" bounds="[40,1100][800,1200]" />
        <node text="发送" class="android.widget.TextView" bounds="[840,1100][1020,1200]" />
      </hierarchy>`;
    };
    (adb as unknown as { tap: () => Promise<void> }).tap = async () => {};

    const recorded: Array<{ title: string; author: string; content: string }> = [];
    const srv = Bun.serve({
      port: 0,
      async fetch() {
        stepIdx++;
        if (stepIdx === 1) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "点击添加(1)挂载商品，然后点击发送", action: "tap", element_id: 1 }) } }],
          });
        }
        if (stepIdx === 2) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "关闭面板后再点击发送", action: "tap", x: 500, y: 300 }) } }],
          });
        }
        if (stepIdx === 3) {
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ thought: "点击发送按钮", action: "tap", element_id: 2 }) } }],
          });
        }
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ thought: "完成", action: "finish", reason: "done" }) } }],
        });
      },
    });

    try {
      const png = await makePng(40, 80, 120);
      const runner = new PhoneAgentRunner(
        adb,
        "dev-no-premature-commit",
        "小红书评论",
        "sk-test",
        `http://127.0.0.1:${srv.port}/v1`,
        "gpt-4o",
        { ...DEFAULT_SAFETY_CONFIG, stepDelaySec: 0.2, maxSameScreen: 0 },
        () => {},
        undefined,
        undefined,
        async () => ({ bytes: png, source: "screencap" }),
        true,
        {
          onRecordMemory: (m) => recorded.push({ title: m.title, author: m.author, content: m.content }),
        },
      );
      await runner.run();

      expect(recorded.length).toBe(1);
      expect(recorded[0]?.author).toBe("小雪学姐");
      expect(recorded[0]?.content).toBe("[商品评论]");
    } finally {
      srv.stop(true);
    }
  });
});
