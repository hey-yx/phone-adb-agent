import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AppDatabase } from "../src/db";
import { createApp } from "../src/index";
import { getRunTracePath, getRunVideoPath, resolveRecordingsDir, RunRecorder } from "../src/run-recorder";
import type { ScrcpyStreamManager, TouchInjectEvent } from "../src/scrcpy-stream";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "phone-adb-rec-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("RunRecorder and recording routes", () => {
  it("groups touch events into gestures and writes trace.json", async () => {
    const dir = makeTempDir();
    const listeners = new Set<(ev: TouchInjectEvent) => void>();
    const mockScrcpy = {
      subscribeTouchEvents: (_serial: string, fn: (ev: TouchInjectEvent) => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      detectEnv: async () => ({ available: false, scrcpyPath: "", scrcpyVersion: "", ffmpegPath: "", serverPath: "" }),
    } as unknown as ScrcpyStreamManager;

    const recorder = new RunRecorder({
      runId: 42,
      serial: "TEST_DEV",
      scrcpy: mockScrcpy,
      recordingsDir: dir,
      enableVideo: false,
    });
    recorder.start();

    recorder.recordAgentEvent({
      type: "step",
      round: 1,
      step: 2,
      action: "swipe",
      message: "上滑翻页",
      metrics: { capture_ms: 80, ui_tree_ms: 120, vlm_ms: 1200, action_ms: 520, capture_source: "scrcpy" },
    });

    const base = Date.now();
    for (const ev of [
      { serial: "TEST_DEV", action: "down" as const, nx: 0.5, ny: 0.8, w: 1080, h: 2400, atMs: base + 10 },
      { serial: "TEST_DEV", action: "move" as const, nx: 0.5, ny: 0.55, w: 1080, h: 2400, atMs: base + 100 },
      { serial: "TEST_DEV", action: "up" as const, nx: 0.5, ny: 0.3, w: 1080, h: 2400, atMs: base + 220 },
    ]) {
      for (const fn of listeners) fn(ev);
    }

    const res = await recorder.stop();
    expect(res.traceAvailable).toBe(true);
    expect(res.videoAvailable).toBe(false);
    expect(res.gestureCount).toBe(1);

    const tracePath = getRunTracePath(dir, 42);
    expect(existsSync(tracePath)).toBe(true);
    const parsed = JSON.parse(await Bun.file(tracePath).text());
    expect(parsed.run_id).toBe(42);
    expect(parsed.width).toBe(1080);
    expect(parsed.height).toBe(2400);
    expect(parsed.gestures).toHaveLength(1);
    expect(parsed.gestures[0].action).toBe("swipe");
    expect(parsed.gestures[0].step).toBe(2);
    expect(parsed.gestures[0].points).toHaveLength(3);
    expect(parsed.steps).toHaveLength(1);
  });

  it("serves trace & video with Range support and cleans up on run delete", async () => {
    const dir = makeTempDir();
    const dbPath = join(dir, "phone-agent.db");
    const db = new AppDatabase(dbPath, { seedPath: null });
    const runId = db.createTaskRun({
      serial: "DEV1",
      task: "测试录制回放",
      model: "qwen-vl-max",
      base_url: "https://example.com/v1",
      loop_mode: "once",
      target_rounds: 1,
    });
    db.updateTaskRunProgress({ runId, completedRounds: 1, totalSteps: 2, status: "finished", ended: true });
    db.setTaskRunRecording(runId, true, true);

    const recDir = resolveRecordingsDir(dbPath)!;
    const mp4Path = getRunVideoPath(recDir, runId);
    const tracePath = getRunTracePath(recDir, runId);
    await Bun.write(tracePath, JSON.stringify({ version: 1, run_id: runId, gestures: [], steps: [] }));
    writeFileSync(mp4Path, Buffer.from("0123456789abcdef"));

    const app = createApp(db);

    const traceRes = await app.handle(new Request(`http://localhost/api/history/runs/${runId}/trace`));
    expect(traceRes.status).toBe(200);
    const traceBody = (await traceRes.json()) as { available: boolean; trace: { run_id: number } };
    expect(traceBody.available).toBe(true);
    expect(traceBody.trace.run_id).toBe(runId);

    const videoRangeRes = await app.handle(
      new Request(`http://localhost/api/history/runs/${runId}/video`, {
        headers: { Range: "bytes=0-3" },
      }),
    );
    expect(videoRangeRes.status).toBe(206);
    expect(videoRangeRes.headers.get("content-range")).toBe("bytes 0-3/16");
    expect(await videoRangeRes.text()).toBe("0123");

    const delRes = await app.handle(new Request(`http://localhost/api/history/runs/${runId}`, { method: "DELETE" }));
    expect(delRes.status).toBe(200);
    expect(existsSync(mp4Path)).toBe(false);
    expect(existsSync(tracePath)).toBe(false);
  });

  it("subscribes video with reuseExisting=true and auto-resubscribes if stream closes mid-run", async () => {
    const dir = makeTempDir();
    const touchListeners = new Set<(ev: TouchInjectEvent) => void>();
    const receivedOpts: Array<{ reuseExisting?: boolean } | undefined> = [];
    const closeCallbacks: Array<(() => void) | undefined> = [];
    let unsubCount = 0;

    const mockScrcpy = {
      subscribeTouchEvents: (_serial: string, fn: (ev: TouchInjectEvent) => void) => {
        touchListeners.add(fn);
        return () => touchListeners.delete(fn);
      },
      detectEnv: async () => ({
        available: true,
        scrcpyPath: "/usr/bin/scrcpy",
        scrcpyVersion: "3.1",
        ffmpegPath: "/usr/bin/ffmpeg",
        serverPath: "/tmp/scrcpy-server.jar",
      }),
      subscribeVideoPackets: async (
        _serial: string,
        _onPacket: unknown,
        onClose?: () => void,
        options?: { reuseExisting?: boolean },
      ) => {
        receivedOpts.push(options);
        closeCallbacks.push(onClose);
        return () => {
          unsubCount++;
        };
      },
    } as unknown as ScrcpyStreamManager;

    const recorder = new RunRecorder({
      runId: 99,
      serial: "TEST_RECONNECT",
      scrcpy: mockScrcpy,
      recordingsDir: dir,
      enableVideo: true,
    });
    recorder.start();

    await Bun.sleep(30);
    expect(receivedOpts).toHaveLength(1);
    expect(receivedOpts[0]).toEqual({ reuseExisting: true });

    // Simulate stream closing mid-run (e.g. live viewer reconnected); RunRecorder should resubscribe.
    closeCallbacks[0]?.();
    await Bun.sleep(450);

    expect(receivedOpts).toHaveLength(2);
    expect(receivedOpts[1]).toEqual({ reuseExisting: true });

    await recorder.stop();
    expect(unsubCount).toBe(1);
  });
});
