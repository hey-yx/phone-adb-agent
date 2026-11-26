import OpenAI from "openai";

import type { ADBController } from "./adb";
import { type AgentEvent, type LoopConfig, PhoneAgentRunner, type ReasoningEffortLevel } from "./agent";
import type { AppDatabase } from "./db";
import type { ScrcpyStreamManager } from "./scrcpy-stream";
import { extractOpenAiMessageText, resolveModelCredentials } from "./utils";

export interface RuntimeState {
  runner: PhoneAgentRunner | null;
  serial: string;
  running: boolean;
  waiting_confirm: boolean;
  confirm_message: string;
  run_id: number | null;
  loop_mode: "once" | "count" | "infinite";
  current_round: number;
  target_rounds: number;
  completed_rounds: number;
  total_steps: number;
  collected_count: number;
  events_offset: number;
  events: AgentEvent[];
}

export interface DeviceRunSummary {
  serial: string;
  running: boolean;
  waiting_confirm: boolean;
  run_id: number | null;
  loop_mode: "once" | "count" | "infinite";
  current_round: number;
  target_rounds: number;
  completed_rounds: number;
  total_steps: number;
  collected_count: number;
}

export interface StartAgentInput {
  serial: string;
  task: string;
  api_key: string;
  base_url: string;
  model: string;
  max_steps: number;
  max_duration_sec: number;
  max_same_screen: number;
  max_consecutive_errors?: number;
  max_repeat_actions?: number;
  step_delay_sec: number;
  confirm_sensitive_actions: boolean;
  loop_mode?: "once" | "count" | "infinite";
  target_rounds?: number;
  round_delay_sec?: number;
  rotate_ip_every?: number;
  use_scrcpy?: boolean;
  use_ui_tree?: boolean;
  vlm_max_side?: number;
  app_user_id?: number | null;
  reasoning_effort?: ReasoningEffortLevel;
}

export class VlmConcurrencyLimiter {
  private active = 0;
  private readonly queue: Array<{
    resolve: () => void;
    reject: (err: Error) => void;
    signal: AbortSignal;
    onAbort: () => void;
  }> = [];

  constructor(readonly maxConcurrent: number) {}

  async run<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) {
      throw new Error("Aborted");
    }
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve, reject) => {
        const entry = {
          resolve,
          reject,
          signal,
          onAbort: () => {
            const idx = this.queue.indexOf(entry);
            if (idx !== -1) this.queue.splice(idx, 1);
            reject(new Error("Aborted"));
          },
        };
        signal.addEventListener("abort", entry.onAbort, { once: true });
        this.queue.push(entry);
      });
    }
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();
      if (next) {
        next.signal.removeEventListener("abort", next.onAbort);
        next.resolve();
      }
    }
  }
}

const MAX_MEMORY_EVENTS = 1000;

function createEmptyRuntimeState(serial = ""): RuntimeState {
  return {
    runner: null,
    serial,
    running: false,
    waiting_confirm: false,
    confirm_message: "",
    run_id: null,
    loop_mode: "once",
    current_round: 0,
    target_rounds: 1,
    completed_rounds: 0,
    total_steps: 0,
    collected_count: 0,
    events_offset: 0,
    events: [],
  };
}

export class AgentManager {
  private readonly states = new Map<string, RuntimeState>();
  private readonly cleanupPendingBySerial = new Map<string, Promise<void>>();
  private readonly startingBySerial = new Set<string>();
  private readonly vlmLimiter = new VlmConcurrencyLimiter(
    Math.min(16, Math.max(1, Math.round(Number(process.env.VLM_MAX_CONCURRENT) || 3))),
  );
  private lastActiveSerial = "";

  constructor(
    private readonly db: AppDatabase,
    private readonly adb: ADBController,
    private readonly scrcpy: ScrcpyStreamManager,
  ) {}

  private getOrCreateState(serial: string): RuntimeState {
    let state = this.states.get(serial);
    if (!state) {
      state = createEmptyRuntimeState(serial);
      this.states.set(serial, state);
    }
    return state;
  }

  private pushEventFor(state: RuntimeState, ev: AgentEvent): void {
    state.events.push(ev);
    if (state.events.length > MAX_MEMORY_EVENTS) {
      const drop = state.events.length - MAX_MEMORY_EVENTS;
      state.events.splice(0, drop);
      state.events_offset += drop;
    }
    if (typeof ev.round === "number" && ev.round > state.current_round) {
      state.current_round = ev.round;
    }
    if (ev.step > state.total_steps) {
      state.total_steps = ev.step;
    }
    if (ev.type === "status" && ev.action === "finish" && typeof ev.round === "number") {
      state.completed_rounds = Math.max(state.completed_rounds, ev.round);
    }

    if (state.run_id !== null) {
      this.db.appendTaskEvent({
        runId: state.run_id,
        round: ev.round ?? Math.max(1, state.current_round),
        step: ev.step,
        type: ev.type,
        action: ev.action,
        coords: ev.coords,
        metrics: ev.metrics ? { ...ev.metrics } : undefined,
        thought: ev.thought,
        message: ev.message,
        elapsed_sec: ev.elapsed_sec,
      });

      if (ev.type === "status" && ev.action === "finish") {
        this.db.updateTaskRunProgress({
          runId: state.run_id,
          completedRounds: state.completed_rounds,
          totalSteps: state.total_steps,
        });
      }
    }

    if (ev.type === "confirm_required") {
      state.waiting_confirm = true;
      state.confirm_message = ev.message;
    } else if (ev.type === "finished" || ev.type === "interrupted") {
      if (ev.type === "finished") {
        if (ev.action === "abort_loop") {
          const doneBeforeAbort =
            typeof ev.round === "number" ? Math.max(0, ev.round - 1) : state.completed_rounds;
          state.completed_rounds = Math.max(state.completed_rounds, doneBeforeAbort);
        } else {
          state.completed_rounds = Math.max(
            state.completed_rounds,
            ev.round ?? (state.loop_mode === "once" ? 1 : state.current_round),
          );
        }
      }
      state.running = false;
      state.waiting_confirm = false;
      state.confirm_message = "";
      if (state.run_id !== null) {
        this.db.updateTaskRunProgress({
          runId: state.run_id,
          completedRounds: state.completed_rounds,
          totalSteps: state.total_steps,
          status: ev.type,
          summary: ev.message,
          ended: true,
        });
      }
    } else if (ev.type === "step" && state.run_id !== null) {
      this.db.updateTaskRunProgress({
        runId: state.run_id,
        completedRounds: state.completed_rounds,
        totalSteps: state.total_steps,
      });
    }
  }

  async start(
    body: StartAgentInput,
  ): Promise<{ ok: true; run_id: number } | { ok: false; status: number; detail: string }> {
    const serial = body.serial.trim();
    if (!serial) {
      return { ok: false, status: 400, detail: "请先选择要操作的设备。" };
    }

    const existing = this.states.get(serial);
    if (existing?.running || this.startingBySerial.has(serial)) {
      return { ok: false, status: 409, detail: `设备 ${serial} 当前已有任务正在运行，请先停止。` };
    }

    this.startingBySerial.add(serial);
    try {
      const pending = this.cleanupPendingBySerial.get(serial);
      if (pending) {
        await pending;
      }
      if (this.states.get(serial)?.running) {
        return { ok: false, status: 409, detail: `设备 ${serial} 当前已有任务正在运行，请先停止。` };
      }

      const task = body.task.trim();
      if (!task) {
        return { ok: false, status: 400, detail: "请填写要执行的任务描述。" };
      }
      const creds = resolveModelCredentials(body);
      if (!creds.ok) {
        return { ok: false, status: 400, detail: creds.detail };
      }

      const loopMode = body.loop_mode ?? "once";
      const targetRounds =
        loopMode === "once" ? 1 : loopMode === "infinite" ? 0 : Math.max(1, body.target_rounds ?? 10);
      const loopConfig: LoopConfig = {
        loopMode,
        targetRounds,
        roundDelaySec: body.round_delay_sec ?? 2.0,
        rotateIpEvery: body.rotate_ip_every ?? 0,
      };

      const runId = this.db.createTaskRun({
        serial,
        task,
        model: creds.model,
        base_url: creds.baseUrl,
        loop_mode: loopMode,
        target_rounds: targetRounds,
      });

      const state = this.getOrCreateState(serial);
      state.events = [];
      state.events_offset = 0;
      state.serial = serial;
      state.running = true;
      state.waiting_confirm = false;
      state.confirm_message = "";
      state.run_id = runId;
      state.loop_mode = loopMode;
      state.current_round = 1;
      state.target_rounds = targetRounds;
      state.completed_rounds = 0;
      state.total_steps = 0;
      state.collected_count = 0;
      this.lastActiveSerial = serial;

      const useScrcpy = body.use_scrcpy ?? true;
      const useUiTree = body.use_ui_tree ?? true;

      const runner = new PhoneAgentRunner(
        this.adb,
        serial,
        task,
        creds.apiKey,
        creds.baseUrl,
        creds.model,
        {
          maxSteps: body.max_steps,
          maxDurationSec: body.max_duration_sec,
          maxSameScreen: body.max_same_screen,
          maxConsecutiveErrors: body.max_consecutive_errors ?? 3,
          maxRepeatActions: body.max_repeat_actions ?? (loopMode === "once" ? 4 : 0),
          stepDelaySec: body.step_delay_sec,
          confirmSensitiveActions: body.confirm_sensitive_actions,
        },
        (ev) => this.pushEventFor(state, ev),
        loopConfig,
        (devSerial, ip, ok, detail) => {
          this.db.addIpLog(devSerial, ip, ok ? "rotate_ok" : "rotate_fail", detail);
        },
        (devSerial) => this.scrcpy.captureFrame(devSerial, useScrcpy),
        useUiTree,
        {
          controlBridge: this.scrcpy,
          vlmMaxSide: body.vlm_max_side,
          preferredAppUser: body.app_user_id ?? null,
          reasoningEffort: body.reasoning_effort ?? "",
          onCollect: (payload) => {
            this.db.saveCollectedPost({ run_id: runId, serial, payload });
            state.collected_count += 1;
          },
          scheduleVlmCall: (fn, signal) => this.vlmLimiter.run(fn, signal),
        },
      );
      state.runner = runner;

      const runPromise = runner
        .run()
        .catch((err) => {
          if (state.run_id === runId && state.running) {
            const msg = err instanceof Error ? err.message : String(err);
            this.pushEventFor(state, {
              type: "interrupted",
              step: state.total_steps,
              round: Math.max(1, state.current_round),
              total_rounds: targetRounds,
              message: `任务执行发生未捕获异常: ${msg}`,
            });
          }
        })
        .finally(() => {
          if (state.runner === runner) {
            state.runner = null;
          }
          if (state.running && state.run_id === runId) {
            state.running = false;
            state.waiting_confirm = false;
            state.confirm_message = "";
            this.db.updateTaskRunProgress({
              runId,
              completedRounds: state.completed_rounds,
              totalSteps: state.total_steps,
              status: "interrupted",
              ended: true,
            });
          }
          if (this.cleanupPendingBySerial.get(serial) === runPromise) {
            this.cleanupPendingBySerial.delete(serial);
          }
        });

      this.cleanupPendingBySerial.set(serial, runPromise);
      return { ok: true, run_id: runId };
    } finally {
      this.startingBySerial.delete(serial);
    }
  }

  stop(serial?: string, all = false): void {
    if (all) {
      for (const state of this.states.values()) {
        state.runner?.requestStop();
      }
      return;
    }
    const target = serial?.trim();
    if (target) {
      this.states.get(target)?.runner?.requestStop();
      return;
    }
    const fallback =
      (this.lastActiveSerial ? this.states.get(this.lastActiveSerial) : undefined) ??
      [...this.states.values()].find((s) => s.running);
    fallback?.runner?.requestStop();
  }

  confirm(approved: boolean, serial?: string): void {
    const target = serial?.trim();
    const state = target
      ? this.states.get(target)
      : [...this.states.values()].find((s) => s.waiting_confirm) ??
        (this.lastActiveSerial ? this.states.get(this.lastActiveSerial) : undefined);
    if (!state) return;
    state.waiting_confirm = false;
    state.confirm_message = "";
    state.runner?.resolveConfirmation(approved);
  }

  private buildRunsBySerial(): Record<string, DeviceRunSummary> {
    const out: Record<string, DeviceRunSummary> = {};
    for (const [serial, s] of this.states.entries()) {
      out[serial] = {
        serial,
        running: s.running,
        waiting_confirm: s.waiting_confirm,
        run_id: s.run_id,
        loop_mode: s.loop_mode,
        current_round: s.current_round,
        target_rounds: s.target_rounds,
        completed_rounds: s.completed_rounds,
        total_steps: s.total_steps,
        collected_count: s.collected_count,
      };
    }
    return out;
  }

  getState(sinceRaw: unknown, serialRaw?: unknown) {
    const requestedSerial = typeof serialRaw === "string" ? serialRaw.trim() : "";
    const state = requestedSerial
      ? (this.states.get(requestedSerial) ?? createEmptyRuntimeState(requestedSerial))
      : (this.lastActiveSerial ? this.states.get(this.lastActiveSerial) : undefined) ??
        [...this.states.values()].find((s) => s.running) ??
        createEmptyRuntimeState("");

    const totalEvents = state.events_offset + state.events.length;
    const n = Number(sinceRaw);
    const since = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    const sliceFrom = Math.max(0, since - state.events_offset);
    const events = sliceFrom === 0 ? state.events : state.events.slice(sliceFrom);
    return {
      serial: state.serial,
      running: state.running,
      waiting_confirm: state.waiting_confirm,
      confirm_message: state.confirm_message,
      run_id: state.run_id,
      loop_mode: state.loop_mode,
      current_round: state.current_round,
      target_rounds: state.target_rounds,
      completed_rounds: state.completed_rounds,
      total_steps: state.total_steps,
      collected_count: state.collected_count,
      events_offset: state.events_offset,
      total_events: totalEvents,
      events,
      runs_by_serial: this.buildRunsBySerial(),
    };
  }

  async testModel(input: { api_key: string; base_url: string; model: string }) {
    const creds = resolveModelCredentials(input);
    if (!creds.ok) {
      return { ok: false as const, detail: creds.detail };
    }
    const t0 = Date.now();
    try {
      const client = new OpenAI({
        apiKey: creds.apiKey,
        baseURL: creds.baseUrl,
        timeout: 15_000,
      });
      const resp = await client.chat.completions.create({
        model: creds.model,
        max_tokens: 16,
        messages: [{ role: "user", content: "Reply OK" }],
      });
      const reply = extractOpenAiMessageText(resp.choices[0]?.message?.content, " ").trim();
      return {
        ok: true as const,
        model: creds.model,
        latency_ms: Date.now() - t0,
        reply: reply.slice(0, 80),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false as const, detail: `模型连通测试失败: ${msg}` };
    }
  }
}
