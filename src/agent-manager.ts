import { existsSync, readFileSync, unlinkSync } from "node:fs";
import OpenAI from "openai";
import sharp from "sharp";

import type { ADBController } from "./adb";
import {
  type AgentEvent,
  type CollectFieldSpec,
  type LoopConfig,
  normalizeCollectFieldSpecs,
  PhoneAgentRunner,
  type ReasoningEffortLevel,
} from "./agent";
import type { AppDatabase } from "./db";
import { normalizeAccountId } from "./memory";
import { type AgentPersonaRuntimeConfig, type CommentMode, normalizeCommentMode } from "./personas";
import {
  buildProfileUpdatePromptSuffix,
  fetchAvatarBuffer,
  fetchNicknameFromCustomApi,
  generateNicknames,
  normalizeAvatarJpeg,
  normalizeProfileUpdateConfig,
  type ProfileUpdateConfig,
  resolveAvatarFilePath,
  writeAvatarFile,
} from "./profile-assets";
import type { ScrcpyStreamManager } from "./scrcpy-stream";
import { getRunTracePath, pruneOldRecordingVideos, resolveRecordingsDir, RunRecorder } from "./run-recorder";
import { extractOpenAiMessageText, resolveModelCredentials } from "./utils";

let cachedTestPngDataUrl: string | null = null;
async function getTestPngDataUrl(): Promise<string> {
  if (!cachedTestPngDataUrl) {
    const buf = await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 24, g: 24, b: 28 } },
    })
      .png()
      .toBuffer();
    cachedTestPngDataUrl = `data:image/png;base64,${buf.toString("base64")}`;
  }
  return cachedTestPngDataUrl;
}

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
  memory_enabled?: boolean;
  hybrid_mode?: boolean;
  auto_push_comment_image?: boolean;
  account_id?: string | null;
  reasoning_effort?: ReasoningEffortLevel;
  persona_id?: number | null;
  library_id?: number | null;
  comment_mode?: CommentMode | "";
  promo_intent?: string;
  collect_template_id?: number | null;
  collect_fields?: Array<CollectFieldSpec | string>;
  profile_update?: {
    enabled: boolean;
    update_avatar?: boolean;
    update_nickname?: boolean;
    avatar_mode?: "pool" | "api";
    avatar_provider?: string;
    avatar_custom_url?: string;
    avatar_custom_json_path?: string;
    avatar_group?: string;
    nickname_mode?: "pool" | "generate" | "custom_api";
    nickname_style?: string;
    nickname_custom_url?: string;
    nickname_custom_json_path?: string;
    cleanup_avatar?: boolean;
  } | null;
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
  private readonly recorders = new Map<number, RunRecorder>();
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
      this.recorders.get(state.run_id)?.recordAgentEvent(ev);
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

      const rawPersonaId =
        typeof body.persona_id === "number" && Number.isInteger(body.persona_id) && body.persona_id > 0
          ? body.persona_id
          : null;
      const persona = rawPersonaId !== null ? this.db.getPersona(rawPersonaId) : null;
      if (rawPersonaId !== null && !persona) {
        return { ok: false, status: 400, detail: `未找到指定的人物风格 (#${rawPersonaId})，请重新选择。` };
      }

      const rawLibraryId =
        typeof body.library_id === "number" && Number.isInteger(body.library_id) && body.library_id > 0
          ? body.library_id
          : null;
      let library = rawLibraryId !== null ? this.db.getCommentLibrary(rawLibraryId) : null;
      if (rawLibraryId !== null && !library) {
        return { ok: false, status: 400, detail: `未找到指定的评论内容库 (#${rawLibraryId})，请重新选择。` };
      }

      const promoIntent = (body.promo_intent ?? "").trim();
      const hasPersonaFeatures = Boolean(persona || library || promoIntent || body.comment_mode);
      const effectiveMode: CommentMode | "" = hasPersonaFeatures
        ? normalizeCommentMode(body.comment_mode, persona?.default_comment_mode ?? (library ? "hybrid" : "ai_only"))
        : "";

      if (!library && persona && effectiveMode !== "ai_only") {
        if (persona.default_library_id) {
          library = this.db.getCommentLibrary(persona.default_library_id);
        }
        if (!library) {
          const bound = this.db.listCommentLibraries().find((l) => l.persona_id === persona.id);
          if (bound) library = bound;
        }
      }

      if (effectiveMode === "library_only") {
        if (!library) {
          return { ok: false, status: 400, detail: "「严格使用内容库」模式必须先选择一个评论内容库。" };
        }
        const enabledItems = this.db.listCommentItems(library.id, true);
        if (enabledItems.length === 0) {
          return {
            ok: false,
            status: 400,
            detail: `评论内容库「${library.name}」中没有已启用的评论条目，请先添加或启用文案。`,
          };
        }
      }

      const personaConfig: AgentPersonaRuntimeConfig | undefined = hasPersonaFeatures
        ? {
            persona,
            libraryId: library?.id ?? null,
            libraryName: library?.name ?? "",
            commentMode: effectiveMode as CommentMode,
            promoIntent,
            getLibraryItems: () => (library ? this.db.listCommentItems(library.id, true) : []),
            onUseLibraryItem: (itemId) => {
              this.db.markCommentItemUsed(itemId);
            },
          }
        : undefined;

      const rawCollectTplId =
        typeof body.collect_template_id === "number" &&
        Number.isInteger(body.collect_template_id) &&
        body.collect_template_id > 0
          ? body.collect_template_id
          : null;
      const collectTemplate = rawCollectTplId !== null ? this.db.getCollectionTemplate(rawCollectTplId) : null;
      if (rawCollectTplId !== null && !collectTemplate) {
        return { ok: false, status: 400, detail: `未找到指定的采集字段模板 (#${rawCollectTplId})，请重新选择。` };
      }

      const inlineCollectSpecs = normalizeCollectFieldSpecs(body.collect_fields);
      const collectFieldSpecs = inlineCollectSpecs.length
        ? inlineCollectSpecs
        : (collectTemplate?.fields ?? []);

      const profileUpdate: ProfileUpdateConfig | null = normalizeProfileUpdateConfig(body.profile_update);
      let pickedAvatarId: number | null = null;
      let pickedNicknameId: number | null = null;
      let targetNickname = "";
      let remoteAvatarPath = "";
      let avatarLabel = "";

      if (profileUpdate?.enabled) {
        if (profileUpdate.update_avatar) {
          let rawAvatarBuf: Buffer | null = null;
          let avatarSource = "";

          if (profileUpdate.avatar_mode === "pool") {
            const pooled = this.db.pickNextProfileAvatar(profileUpdate.avatar_group);
            if (pooled) {
              const existingPath = resolveAvatarFilePath(pooled.filename);
              if (existingPath && existsSync(existingPath)) {
                rawAvatarBuf = readFileSync(existingPath);
                pickedAvatarId = pooled.id;
                avatarSource = pooled.source;
                avatarLabel = pooled.label || pooled.filename;
              }
            }
          }

          if (!rawAvatarBuf) {
            const seed = `${profileUpdate.avatar_provider}-${serial}-${Date.now()}`;
            const fetched = await fetchAvatarBuffer(profileUpdate.avatar_provider, {
              seed,
              customUrl: profileUpdate.avatar_custom_url,
              customJsonPath: profileUpdate.avatar_custom_json_path,
            });
            rawAvatarBuf = fetched.buffer;
            avatarSource = fetched.usedFallback ? `${profileUpdate.avatar_provider}:fallback` : profileUpdate.avatar_provider;
            avatarLabel = `${profileUpdate.avatar_provider} (${fetched.seed.slice(0, 12)})`;
            if (profileUpdate.avatar_mode === "pool") {
              const savedBuf = await normalizeAvatarJpeg(rawAvatarBuf, { jitter: false });
              const poolFilename = `av_auto_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.jpg`;
              writeAvatarFile(poolFilename, savedBuf);
              const createdAvatar = this.db.createProfileAvatar({
                filename: poolFilename,
                source: avatarSource,
                group_name: profileUpdate.avatar_group ?? "",
                label: avatarLabel,
              });
              pickedAvatarId = createdAvatar.id;
            }
          }

          const jitteredBuf = await normalizeAvatarJpeg(rawAvatarBuf, { jitter: true });
          const tmpFilename = `tmp_push_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.jpg`;
          const tmpLocalPath = writeAvatarFile(tmpFilename, jitteredBuf);
          try {
            const pushed = await this.adb.pushAvatarToGallery(serial, tmpLocalPath, body.app_user_id);
            remoteAvatarPath = pushed.remotePath;
          } catch (err) {
            return {
              ok: false,
              status: 400,
              detail: err instanceof Error ? err.message : String(err),
            };
          } finally {
            try {
              unlinkSync(tmpLocalPath);
            } catch {
              // ignore
            }
          }
        }

        if (profileUpdate.update_nickname) {
          if (profileUpdate.nickname_mode === "pool") {
            const pooledNick = this.db.pickNextProfileNickname(profileUpdate.nickname_style);
            if (pooledNick) {
              targetNickname = pooledNick.nickname;
              pickedNicknameId = pooledNick.id;
            } else {
              const existingSet = new Set(this.db.listProfileNicknames().map((n) => n.nickname));
              const generated = generateNicknames(profileUpdate.nickname_style, 1, existingSet);
              if (generated[0]) {
                const inserted = this.db.createProfileNicknamesBulk([
                  { nickname: generated[0].nickname, style: generated[0].style, source: "auto" },
                ]);
                targetNickname = generated[0].nickname;
                pickedNicknameId = inserted.items[0]?.id ?? null;
              }
            }
          } else if (profileUpdate.nickname_mode === "custom_api") {
            try {
              targetNickname = await fetchNicknameFromCustomApi(
                profileUpdate.nickname_custom_url ?? "",
                profileUpdate.nickname_custom_json_path,
              );
            } catch {
              const generated = generateNicknames(profileUpdate.nickname_style, 1);
              targetNickname = generated[0]?.nickname ?? "";
            }
          } else {
            const existingSet = new Set(this.db.listProfileNicknames().map((n) => n.nickname));
            const generated = generateNicknames(profileUpdate.nickname_style, 1, existingSet);
            targetNickname = generated[0]?.nickname ?? "";
          }
        }
      }

      const profileSuffix = profileUpdate?.enabled
        ? buildProfileUpdatePromptSuffix({
            targetNickname: targetNickname || undefined,
            avatarPushed: Boolean(remoteAvatarPath),
          })
        : "";
      const effectiveTask = profileSuffix ? `${task}\n\n${profileSuffix}` : task;

      const runId = this.db.createTaskRun({
        serial,
        task,
        model: creds.model,
        base_url: creds.baseUrl,
        loop_mode: loopMode,
        target_rounds: targetRounds,
        persona_id: persona?.id ?? null,
        persona_name: persona?.name ?? "",
        library_id: library?.id ?? null,
        comment_mode: effectiveMode,
        promo_intent: promoIntent || persona?.default_intent || "",
        collect_template_id: collectTemplate?.id ?? null,
        collect_template_name: collectTemplate?.name ?? "",
        collect_fields: collectFieldSpecs,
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

      let runner: PhoneAgentRunner;
      try {
        if (profileUpdate?.enabled && (remoteAvatarPath || targetNickname)) {
          const parts: string[] = [];
          if (remoteAvatarPath) parts.push(`已推送头像至相册 (${avatarLabel || "已就绪"})`);
          if (targetNickname) parts.push(`目标昵称「${targetNickname}」`);
          this.pushEventFor(state, {
            type: "status",
            step: 0,
            round: 1,
            total_rounds: targetRounds,
            message: `资料更新就绪：${parts.join("；")}`,
          });
        }

        const useScrcpy = body.use_scrcpy ?? true;
        const useUiTree = body.use_ui_tree ?? true;

        const recorder = new RunRecorder({
          runId,
          serial,
          scrcpy: this.scrcpy,
          recordingsDir: resolveRecordingsDir(this.db.dbPath),
          enableVideo: useScrcpy,
        });
        this.recorders.set(runId, recorder);
        recorder.start();

        const memoryEnabled = Boolean(body.memory_enabled);
        const initialAccountId = memoryEnabled ? normalizeAccountId(body.account_id) : "";

        runner = new PhoneAgentRunner(
          this.adb,
          serial,
          effectiveTask,
          creds.apiKey,
          creds.baseUrl,
          creds.model,
          {
            maxSteps: body.max_steps,
            maxDurationSec: body.max_duration_sec,
            maxSameScreen: body.max_same_screen,
            maxConsecutiveErrors: body.max_consecutive_errors ?? 3,
            maxRepeatActions: body.max_repeat_actions ?? 4,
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
            memoryEnabled,
            hybridMode: body.hybrid_mode !== false,
            autoPushCommentImage: body.auto_push_comment_image !== false,
            accountId: initialAccountId,
            reasoningEffort: body.reasoning_effort ?? "",
            personaConfig,
            collectFieldSpecs,
            initialMemories: memoryEnabled
              ? this.db.listAgentMemories({
                  serial,
                  accountId: initialAccountId,
                  sinceDays: 7,
                  limit: 80,
                })
              : [],
            loadMemoriesForAccount: memoryEnabled
              ? (accId) => this.db.listAgentMemories({ serial, accountId: accId, sinceDays: 7, limit: 80 })
              : undefined,
            onRecordMemory: memoryEnabled
              ? (mem) => {
                  this.db.addAgentMemory(mem);
                }
              : undefined,
            onCollect: (payload, meta) => {
              const saved = this.db.upsertCollectedPost({
                run_id: runId,
                serial,
                payload,
                previousPayload: meta.previousPayload,
                recordId: meta.recordId,
              });
              if (saved.inserted) {
                state.collected_count += 1;
              }
              return saved.record.id;
            },
            scheduleVlmCall: (fn, signal) => this.vlmLimiter.run(fn, signal),
            onLlmUsage: (u) => this.db.addUsage(serial, { ...u, llm_calls: 1 }),
          },
        );
        state.runner = runner;
      } catch (startErr) {
        const msg = startErr instanceof Error ? startErr.message : String(startErr);
        const recorder = this.recorders.get(runId);
        if (recorder) {
          this.recorders.delete(runId);
          void recorder.stop().catch(() => {});
        }
        state.runner = null;
        state.running = false;
        state.waiting_confirm = false;
        state.confirm_message = "";
        this.db.updateTaskRunProgress({
          runId,
          completedRounds: 0,
          totalSteps: 0,
          status: "interrupted",
          summary: `任务初始化失败: ${msg}`,
          ended: true,
        });
        if (remoteAvatarPath && profileUpdate?.cleanup_avatar !== false) {
          void this.adb.removeAvatarFromGallery(serial, remoteAvatarPath, body.app_user_id).catch(() => {});
        }
        return { ok: false, status: 500, detail: `任务初始化失败: ${msg}` };
      }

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
        .finally(async () => {
          const recorder = this.recorders.get(runId);
          if (recorder) {
            this.recorders.delete(runId);
            try {
              const rec = await recorder.stop();
              this.db.setTaskRunRecording(runId, rec.videoAvailable, rec.traceAvailable);
              if (rec.videoAvailable) {
                const recDir = resolveRecordingsDir(this.db.dbPath);
                const prunedIds = pruneOldRecordingVideos(recDir, 20);
                for (const oldRunId of prunedIds) {
                  const hasTrace = Boolean(recDir && existsSync(getRunTracePath(recDir, oldRunId)));
                  this.db.setTaskRunRecording(oldRunId, false, hasTrace);
                }
              }
            } catch {
              // ignore recorder finalize error
            }
          }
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
          if (state.completed_rounds > 0) {
            if (pickedAvatarId !== null) {
              this.db.markProfileAvatarUsed(pickedAvatarId, serial);
            }
            if (pickedNicknameId !== null) {
              this.db.markProfileNicknameUsed(pickedNicknameId, serial);
            }
          }
          if (remoteAvatarPath && profileUpdate?.cleanup_avatar !== false) {
            void this.adb.removeAvatarFromGallery(serial, remoteAvatarPath, body.app_user_id).catch(() => {});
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

  /** Requests stop and waits for pending run cleanup (recording finalize, IME restore, etc.) up to timeoutMs. */
  async stopAndWait(serial?: string, all = false, timeoutMs = 4000): Promise<void> {
    this.stop(serial, all);
    const pending = all
      ? [...this.cleanupPendingBySerial.values()]
      : serial?.trim()
        ? [this.cleanupPendingBySerial.get(serial.trim())].filter((p): p is Promise<void> => Boolean(p))
        : [...this.cleanupPendingBySerial.values()];
    if (pending.length === 0) return;
    await Promise.race([
      Promise.allSettled(pending),
      Bun.sleep(Math.max(200, timeoutMs)),
    ]);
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
    const client = new OpenAI({
      apiKey: creds.apiKey,
      baseURL: creds.baseUrl,
      timeout: 15_000,
      maxRetries: 0,
    });
    try {
      const pngUrl = await getTestPngDataUrl();
      const resp = await client.chat.completions.create({
        model: creds.model,
        max_tokens: 16,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Reply OK" },
              { type: "image_url", image_url: { url: pngUrl } },
            ],
          },
        ],
      });
      const reply = extractOpenAiMessageText(resp.choices[0]?.message?.content, " ").trim();
      return {
        ok: true as const,
        vision_ok: true,
        model: creds.model,
        latency_ms: Date.now() - t0,
        reply: reply.slice(0, 80),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = typeof err === "object" && err && "status" in err ? Number((err as { status?: unknown }).status) : 0;
      // Distinguish "text-only model rejects image_url" from broken endpoint/credentials.
      if (status === 400 || status === 422 || /image|vision|multimodal|content/i.test(msg)) {
        try {
          await client.chat.completions.create({
            model: creds.model,
            max_tokens: 8,
            messages: [{ role: "user", content: "Reply OK" }],
          });
          return {
            ok: false as const,
            detail: `接口可连通，但当前模型不支持图片输入（请改用视觉模型）: ${msg}`,
          };
        } catch {
          // fall through to original error
        }
      }
      return { ok: false as const, detail: `模型连通测试失败: ${msg}` };
    }
  }
}
