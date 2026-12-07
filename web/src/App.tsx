import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, isWirelessDeviceSerial } from "./api/client";
import { ConsolePanel } from "./components/ConsolePanel";
import { DetailModal, type ModalState, type SavedTaskDraft } from "./components/DetailModal";
import { DevicesPanel } from "./components/DevicesPanel";
import { HardwareBay } from "./components/HardwareBay";
import { HistoryPanel } from "./components/HistoryPanel";
import { SettingsPanel } from "./components/SettingsPanel";
import { ShellHeader } from "./components/ShellHeader";
import { TemplatesPanel } from "./components/TemplatesPanel";
import { ToastRegion } from "./components/ToastRegion";
import { DEFAULT_PROFILE_UPDATE_PREF, usePreferences } from "./hooks/usePreferences";
import type {
  AgentEvent,
  AgentStateResponse,
  AndroidUserInfo,
  AvatarProviderMeta,
  CollectedPostRecord,
  CollectionTemplateRecord,
  CommentLibraryRecord,
  CommentMode,
  DeviceHistoryRecord,
  DeviceInfo,
  DeviceRunSummary,
  HistorySubTab,
  IpLogRecord,
  LoopMode,
  MdnsServiceInfo,
  NicknameStyleMeta,
  PersonaRecord,
  ProviderPreset,
  RunPerfSummary,
  SavedTaskRecord,
  StreamTelemetryRecord,
  StreamTelemetrySummary,
  SystemCapabilities,
  TabId,
  TaskEventRecord,
  TaskRunRecord,
  TemplatesSubTab,
  ToastItem,
} from "./types";

const TAB_ORDER: TabId[] = ["console", "devices", "templates", "history", "settings"];
const SELECTED_SERIAL_KEY = "phone-adb-agent.selectedSerial.v1";
const WIRELESS_ADDR_KEY = "phone-adb-agent.wirelessAddr.v1";
const PAIR_ADDR_KEY = "phone-adb-agent.pairAddr.v1";

function loadStorageString(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function saveStorageString(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

function devicesEqual(a: DeviceInfo[], b: DeviceInfo[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((d, i) => {
    const o = b[i]!;
    const altA = d.alternate_serials?.join(",") ?? "";
    const altB = o.alternate_serials?.join(",") ?? "";
    return (
      d.serial === o.serial &&
      d.state === o.state &&
      d.model === o.model &&
      d.transport_id === o.transport_id &&
      altA === altB
    );
  });
}

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>("console");
  const [tabEnterDir, setTabEnterDir] = useState<"next" | "prev" | undefined>(undefined);
  const [presets, setPresets] = useState<ProviderPreset[]>([]);
  const [refreshingPresets, setRefreshingPresets] = useState(false);
  const { prefs, setPrefs, updatePref, selectProvider, resetSafetyDefaults, resolvedTheme } = usePreferences(presets);

  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [deviceUsers, setDeviceUsers] = useState<AndroidUserInfo[]>([]);
  const [selectedSerial, setSelectedSerialState] = useState(() => loadStorageString(SELECTED_SERIAL_KEY));
  const [refreshingDevices, setRefreshingDevices] = useState(false);
  const refreshingDevicesInFlightRef = useRef(false);

  const selectDevice = useCallback((serial: string) => {
    setSelectedSerialState(serial);
    saveStorageString(SELECTED_SERIAL_KEY, serial);
  }, []);

  const [capabilities, setCapabilities] = useState<SystemCapabilities | null>(null);
  const [savedTasks, setSavedTasks] = useState<SavedTaskRecord[]>([]);
  const [collectTemplates, setCollectTemplates] = useState<CollectionTemplateRecord[]>([]);
  const [avatarProviders, setAvatarProviders] = useState<AvatarProviderMeta[]>([]);
  const [nicknameStyles, setNicknameStyles] = useState<NicknameStyleMeta[]>([]);
  const [personas, setPersonas] = useState<PersonaRecord[]>([]);
  const [commentLibraries, setCommentLibraries] = useState<CommentLibraryRecord[]>([]);

  const fieldLabelMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const tpl of collectTemplates) {
      for (const f of tpl.fields) {
        if (f.key && f.label && !map[f.key]) {
          map[f.key] = f.label;
        }
      }
    }
    return map;
  }, [collectTemplates]);

  // Agent runtime state
  const [running, setRunning] = useState(false);
  const [waitingConfirm, setWaitingConfirm] = useState(false);
  const [confirmMessage, setConfirmMessage] = useState("");
  const [currentStep, setCurrentStep] = useState(0);
  const [currentRound, setCurrentRound] = useState(0);
  const [currentLoopMode, setCurrentLoopMode] = useState<LoopMode>("once");
  const [currentTargetRounds, setCurrentTargetRounds] = useState(1);
  const [collectedCount, setCollectedCount] = useState(0);
  const [lastElapsedSec, setLastElapsedSec] = useState(0);
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [runsBySerial, setRunsBySerial] = useState<Record<string, DeviceRunSummary>>({});
  const lastEventCountRef = useRef(0);
  const lastCollectedCountRef = useRef(0);
  const lastRunIdRef = useRef<number | null>(null);
  const pollEpochRef = useRef(0);
  const selectedSerialRef = useRef(selectedSerial);
  selectedSerialRef.current = selectedSerial;
  const prevWaitingConfirmBySerialRef = useRef<Record<string, boolean>>({});

  // Devices panel state
  const [wirelessAddr, setWirelessAddrState] = useState(() => loadStorageString(WIRELESS_ADDR_KEY));
  const [pairAddr, setPairAddrState] = useState(() => loadStorageString(PAIR_ADDR_KEY));
  const setWirelessAddr = useCallback((v: string) => {
    setWirelessAddrState(v);
    saveStorageString(WIRELESS_ADDR_KEY, v);
  }, []);
  const setPairAddr = useCallback((v: string) => {
    setPairAddrState(v);
    saveStorageString(PAIR_ADDR_KEY, v);
  }, []);
  const [mdnsServices, setMdnsServices] = useState<MdnsServiceInfo[]>([]);
  const [scanningMdns, setScanningMdns] = useState(false);
  const [mdnsError, setMdnsError] = useState("");

  // Templates & History panel state
  const [templatesSubTab, setTemplatesSubTab] = useState<TemplatesSubTab>("tasks");
  const [historySubTab, setHistorySubTab] = useState<HistorySubTab>("stats");
  const [historyAutoRefresh, setHistoryAutoRefresh] = useState(true);
  const [telemetrySerialFilter, setTelemetrySerialFilter] = useState("");
  const [historyRuns, setHistoryRuns] = useState<TaskRunRecord[]>([]);
  const [collectedPosts, setCollectedPosts] = useState<CollectedPostRecord[]>([]);
  const [deviceHistory, setDeviceHistory] = useState<DeviceHistoryRecord[]>([]);
  const [ipLogs, setIpLogs] = useState<IpLogRecord[]>([]);
  const [telemetrySummary, setTelemetrySummary] = useState<StreamTelemetrySummary | null>(null);
  const [telemetrySamples, setTelemetrySamples] = useState<StreamTelemetryRecord[]>([]);
  const [modal, setModal] = useState<ModalState>(null);
  const telemetrySerialFilterRef = useRef(telemetrySerialFilter);
  telemetrySerialFilterRef.current = telemetrySerialFilter;

  // Toasts
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [ipSyncVersion, setIpSyncVersion] = useState(0);
  const [profilePulseSeq, setProfilePulseSeq] = useState(0);
  const [appliedTemplateId, setAppliedTemplateId] = useState("");
  const toastIdRef = useRef(1);
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null);

  const dismissToast = useCallback((id: number) => {
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setToasts((prev) => prev.filter((t) => t.id !== id));
      return;
    }
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, closing: true } : t)));
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 180);
  }, []);

  const notify = useCallback(
    (message: string, type: ToastItem["type"] = "info", durationMs?: number) => {
      const id = toastIdRef.current++;
      setToasts((prev) => [...prev, { id, message, type }]);
      const delay = durationMs ?? (type === "error" ? 7000 : 4200);
      setTimeout(() => dismissToast(id), delay);
    },
    [dismissToast],
  );

  const refreshDevices = useCallback(async (opts?: { silent?: boolean }) => {
    if (opts?.silent && refreshingDevicesInFlightRef.current) return;
    refreshingDevicesInFlightRef.current = true;
    if (!opts?.silent) setRefreshingDevices(true);
    try {
      const data = await api<{ devices?: DeviceInfo[] }>("/api/devices");
      const devs = data.devices || [];
      setDevices((prevDevs) => (devicesEqual(prevDevs, devs) ? prevDevs : devs));

      const prev = selectedSerialRef.current;
      const onlineDevs = devs.filter((d) => d.state === "device");
      let nextSerial = "";
      let disconnectNotice = "";

      if (!devs.length) {
        if (prev) {
          disconnectNotice = `设备 ${prev} 已断开连接`;
        }
      } else {
        const target = prev || loadStorageString(SELECTED_SERIAL_KEY);
        const exact = target ? devs.find((d) => d.serial === target) : undefined;
        const alias = !exact && target ? devs.find((d) => d.alternate_serials?.includes(target)) : undefined;
        if (exact && exact.state !== "disconnected") {
          nextSerial = exact.serial;
        } else if (alias && alias.state !== "disconnected") {
          nextSerial = alias.serial;
        } else {
          const preferred =
            onlineDevs.find((d) => !isWirelessDeviceSerial(d.serial)) ??
            onlineDevs[0] ??
            devs.find((d) => d.state !== "disconnected");
          if (preferred) {
            nextSerial = preferred.serial;
            if (prev && prev !== preferred.serial) {
              disconnectNotice = `设备 ${prev} 已离线或断开，已切换到 ${preferred.serial}`;
            }
          } else if (prev) {
            disconnectNotice = `设备 ${prev} 已断开连接`;
          }
        }
      }

      if (nextSerial !== prev) {
        selectedSerialRef.current = nextSerial;
        setSelectedSerialState(nextSerial);
      }
      saveStorageString(SELECTED_SERIAL_KEY, nextSerial);
      if (disconnectNotice) {
        notify(disconnectNotice, "info");
      }
    } catch (err) {
      if (!opts?.silent) {
        notify(`刷新设备失败: ${(err as Error).message}`, "error");
      }
    } finally {
      refreshingDevicesInFlightRef.current = false;
      if (!opts?.silent) setRefreshingDevices(false);
    }
  }, [notify]);

  const loadSavedTaskOptions = useCallback(async () => {
    try {
      const [tasksRes, collectRes, metaRes] = await Promise.all([
        api<{ tasks?: SavedTaskRecord[] }>("/api/tasks/saved"),
        api<{ templates?: CollectionTemplateRecord[] }>("/api/collect-templates"),
        api<{ avatar_providers?: AvatarProviderMeta[]; nickname_styles?: NicknameStyleMeta[] }>(
          "/api/profile-assets/meta",
        ),
      ]);
      setSavedTasks(tasksRes.tasks || []);
      setAvatarProviders(metaRes.avatar_providers || []);
      setNicknameStyles(metaRes.nickname_styles || []);
      const nextCollect = collectRes.templates || [];
      setCollectTemplates(nextCollect);
      setPrefs((prev) => {
        if (!prev.collectTemplateId) return prev;
        const stillExists = nextCollect.some((t) => String(t.id) === prev.collectTemplateId);
        return stillExists ? prev : { ...prev, collectTemplateId: "" };
      });
    } catch {
      // ignore
    }
  }, [setPrefs]);

  const loadPersonasAndLibraries = useCallback(async () => {
    try {
      const [pRes, lRes] = await Promise.all([
        api<{ personas?: PersonaRecord[] }>("/api/personas"),
        api<{ libraries?: CommentLibraryRecord[] }>("/api/comment-libraries"),
      ]);
      const nextPersonas = pRes.personas || [];
      const nextLibs = lRes.libraries || [];
      setPersonas(nextPersonas);
      setCommentLibraries(nextLibs);
      setPrefs((prev) => {
        const personaValid = !prev.personaId || nextPersonas.some((p) => String(p.id) === prev.personaId);
        const libraryValid = !prev.libraryId || nextLibs.some((l) => String(l.id) === prev.libraryId);
        if (personaValid && libraryValid) return prev;
        return {
          ...prev,
          personaId: personaValid ? prev.personaId : "",
          libraryId: libraryValid ? prev.libraryId : "",
        };
      });
    } catch {
      // ignore
    }
  }, [setPrefs]);

  const loadCollectedData = useCallback(async () => {
    try {
      const res = await api<{ posts?: CollectedPostRecord[] }>("/api/collected");
      setCollectedPosts(res.posts || []);
    } catch {
      // ignore
    }
  }, []);

  const scanMdns = useCallback(async () => {
    setScanningMdns(true);
    setMdnsError("");
    try {
      const data = await api<{ services?: MdnsServiceInfo[] }>("/api/devices/mdns");
      setMdnsServices(data.services || []);
    } catch (err) {
      setMdnsError((err as Error).message);
    } finally {
      setScanningMdns(false);
    }
  }, []);

  const loadHistoryData = useCallback(
    async (opts?: { silent?: boolean; telemetrySerial?: string }) => {
      const telSerial =
        opts?.telemetrySerial !== undefined ? opts.telemetrySerial : telemetrySerialFilterRef.current;
      const telQuery = telSerial ? `?serial=${encodeURIComponent(telSerial)}` : "";
      try {
        const [savedRes, runsRes, collectedRes, devsRes, ipsRes, telRes] = await Promise.all([
          api<{ tasks?: SavedTaskRecord[] }>("/api/tasks/saved"),
          api<{ runs?: TaskRunRecord[] }>("/api/history/runs"),
          api<{ posts?: CollectedPostRecord[] }>("/api/collected"),
          api<{ devices?: DeviceHistoryRecord[] }>("/api/history/devices"),
          api<{ logs?: IpLogRecord[] }>("/api/history/ips"),
          api<{ summary?: StreamTelemetrySummary; samples?: StreamTelemetryRecord[] }>(
            `/api/history/telemetry${telQuery}`,
          ),
        ]);
        setSavedTasks(savedRes.tasks || []);
        setHistoryRuns(runsRes.runs || []);
        setCollectedPosts(collectedRes.posts || []);
        setDeviceHistory(devsRes.devices || []);
        setIpLogs(ipsRes.logs || []);
        setTelemetrySummary(telRes.summary ?? null);
        setTelemetrySamples(telRes.samples || []);
      } catch (err) {
        if (!opts?.silent) {
          notify(`加载历史记录失败: ${(err as Error).message}`, "error");
        }
      }
    },
    [notify],
  );

  useEffect(() => {
    if (activeTab !== "history" || !historyAutoRefresh) return;
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void loadHistoryData({ silent: true });
    }, 4000);
    return () => clearInterval(timer);
  }, [activeTab, historyAutoRefresh, loadHistoryData]);

  const switchTab = useCallback(
    (tab: TabId) => {
      setActiveTab((prev) => {
        if (tab !== prev) {
          setTabEnterDir(TAB_ORDER.indexOf(tab) >= TAB_ORDER.indexOf(prev) ? "next" : "prev");
        }
        return tab;
      });
      if (tab === "devices") {
        void refreshDevices({ silent: true });
        void scanMdns();
      } else if (tab === "templates") {
        void loadSavedTaskOptions();
        void loadPersonasAndLibraries();
      } else if (tab === "history") {
        void loadHistoryData();
        void loadCollectedData();
      }
    },
    [refreshDevices, scanMdns, loadSavedTaskOptions, loadPersonasAndLibraries, loadCollectedData, loadHistoryData],
  );

  const pollAgentStateOnce = useCallback(async () => {
    const epoch = pollEpochRef.current;
    const serial = selectedSerialRef.current;
    try {
      const serialParam = serial ? `&serial=${encodeURIComponent(serial)}` : "";
      const st = await api<AgentStateResponse>(`/api/agent/state?since=${lastEventCountRef.current}${serialParam}`, {
        signal: AbortSignal.timeout(8000),
      });
      if (epoch !== pollEpochRef.current || serial !== selectedSerialRef.current) return;
      if (st.runs_by_serial) {
        const nextRuns = st.runs_by_serial;
        const prevWaitingMap = prevWaitingConfirmBySerialRef.current;
        for (const [devSerial, summary] of Object.entries(nextRuns)) {
          if (summary.waiting_confirm && !prevWaitingMap[devSerial] && devSerial !== serial) {
            notify(`设备 ${devSerial} 已暂停（需要确认或已息屏），请处理后继续`, "info", 7000);
          }
        }
        const updatedWaitingMap: Record<string, boolean> = {};
        for (const [devSerial, summary] of Object.entries(nextRuns)) {
          updatedWaitingMap[devSerial] = Boolean(summary.waiting_confirm);
        }
        prevWaitingConfirmBySerialRef.current = updatedWaitingMap;
        setRunsBySerial((prev) => {
          const prevKeys = Object.keys(prev);
          const nextKeys = Object.keys(nextRuns);
          if (
            prevKeys.length === nextKeys.length &&
            nextKeys.every((k) => {
              const a = prev[k];
              const b = nextRuns[k];
              return (
                a &&
                b &&
                a.running === b.running &&
                a.waiting_confirm === b.waiting_confirm &&
                a.run_id === b.run_id &&
                a.current_round === b.current_round &&
                a.total_steps === b.total_steps
              );
            })
          ) {
            return prev;
          }
          return nextRuns;
        });
      }

      const nextRunId = typeof st.run_id === "number" ? st.run_id : null;
      if (nextRunId !== null && lastRunIdRef.current !== null && nextRunId !== lastRunIdRef.current) {
        lastRunIdRef.current = nextRunId;
        lastEventCountRef.current = 0;
        setCurrentStep(0);
        setLastElapsedSec(0);
        setEvents([]);
        /* 下一个轮询周期会补齐 */
        return;
      }
      if (nextRunId !== null) {
        lastRunIdRef.current = nextRunId;
      }

      setRunning(Boolean(st.running));
      setWaitingConfirm(Boolean(st.waiting_confirm));
      setConfirmMessage(st.confirm_message || "");

      if (st.running) {
        if (st.loop_mode) setCurrentLoopMode(st.loop_mode);
        if (typeof st.current_round === "number" && st.current_round > 0) setCurrentRound(st.current_round);
        if (typeof st.target_rounds === "number") setCurrentTargetRounds(st.target_rounds);
      }
      if (typeof st.total_steps === "number") {
        setCurrentStep((prev) => Math.max(prev, st.total_steps));
      }
      if (typeof st.collected_count === "number") {
        const nextCollected = st.collected_count;
        if (nextCollected !== lastCollectedCountRef.current && nextCollected > 0) {
          void loadCollectedData();
        }
        lastCollectedCountRef.current = nextCollected;
        setCollectedCount(nextCollected);
      }

      const incoming = st.events || [];
      const eventsOffset = typeof st.events_offset === "number" ? st.events_offset : 0;
      const totalEvents = typeof st.total_events === "number" ? st.total_events : eventsOffset + incoming.length;

      if (totalEvents < lastEventCountRef.current) {
        lastEventCountRef.current = 0;
        setCurrentStep(0);
        setLastElapsedSec(0);
        setEvents([]);
        if (totalEvents > 0) {
          /* 下一个轮询周期会补齐 */
        }
        return;
      }

      if (lastEventCountRef.current < eventsOffset) {
        lastEventCountRef.current = eventsOffset;
      }

      if (incoming.length > 0) {
        let maxStep = 0;
        let maxRound = 0;
        let latestElapsed: number | undefined;
        const seqBase = Math.max(lastEventCountRef.current, eventsOffset);
        const stamped = incoming.map((ev, idx) => {
          if (typeof ev.step === "number" && ev.step > maxStep) maxStep = ev.step;
          if (typeof ev.round === "number" && ev.round > maxRound) maxRound = ev.round;
          if (typeof ev.elapsed_sec === "number") latestElapsed = ev.elapsed_sec;
          return { ...ev, _seq: seqBase + idx };
        });
        if (maxStep > 0) setCurrentStep((prev) => Math.max(prev, maxStep));
        if (maxRound > 0) setCurrentRound((prev) => Math.max(prev, maxRound));
        if (latestElapsed !== undefined) setLastElapsedSec(latestElapsed);

        setEvents((prev) => {
          const merged = [...prev, ...stamped];
          return merged.length > 1000 ? merged.slice(merged.length - 1000) : merged;
        });
        for (const ev of incoming) {
          if (ev.type === "confirm_required" && ev.message.includes("息屏")) {
            notify(
              serial ? `设备 ${serial} 已息屏，任务已暂停：请手动亮屏后在控制台继续` : ev.message,
              "error",
              8000,
            );
          }
        }
        lastEventCountRef.current = totalEvents;
      }
    } catch {
      // ignore transient poll error
    }
  }, [notify, loadCollectedData]);

  const pollInFlightRef = useRef(false);
  const pollAgentState = useCallback(async () => {
    // 串行化轮询：避免重叠响应乱序导致事件重复/重置，请求带超时防止挂死后永久不同步
    if (pollInFlightRef.current) return;
    pollInFlightRef.current = true;
    try {
      await pollAgentStateOnce();
    } finally {
      pollInFlightRef.current = false;
    }
  }, [pollAgentStateOnce]);

  const loadPresets = useCallback(
    async (opts?: { refresh?: boolean; notifyResult?: boolean }) => {
      if (opts?.refresh) setRefreshingPresets(true);
      try {
        const url = opts?.refresh ? "/api/presets?refresh=1" : "/api/presets";
        const list = await api<ProviderPreset[]>(url);
        setPresets(list);
        if (opts?.notifyResult) {
          const localCount = list.filter((p) => p.source === "local_service").length;
          const totalModels = list
            .filter((p) => p.source === "local_service")
            .reduce((acc, p) => acc + (p.models?.length ?? 0), 0);
          if (localCount > 0) {
            notify(`已探测到 ${localCount} 个本地模型服务，共 ${totalModels} 个可用视觉候选模型`, "success");
          } else {
            notify("未探测到本地运行中的视觉模型服务，当前显示云端预设", "info");
          }
        }
      } catch (err) {
        notify(`加载模型预设失败: ${(err as Error).message}`, "error");
      } finally {
        if (opts?.refresh) setRefreshingPresets(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    void loadPresets();

    void (async () => {
      try {
        const cap = await api<SystemCapabilities>("/api/system/capabilities");
        setCapabilities(cap);
      } catch {
        // ignore
      }
    })();

    void loadSavedTaskOptions();
    void loadPersonasAndLibraries();
    void loadCollectedData();
    void refreshDevices();
  }, [loadPresets, loadSavedTaskOptions, loadPersonasAndLibraries, loadCollectedData, refreshDevices]);

  useEffect(() => {
    void pollAgentState();

    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void pollAgentState();
    }, 650);
    const devTimer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void refreshDevices({ silent: true });
    }, 3000);
    const onVis = () => {
      if (!document.hidden) {
        void pollAgentState();
        void refreshDevices({ silent: true });
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(timer);
      clearInterval(devTimer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [pollAgentState, refreshDevices]);

  useEffect(() => {
    pollEpochRef.current += 1;
    lastRunIdRef.current = null;
    lastEventCountRef.current = 0;
    lastCollectedCountRef.current = 0;
    setRunning(false);
    setWaitingConfirm(false);
    setConfirmMessage("");
    setCurrentStep(0);
    setCurrentRound(0);
    setCollectedCount(0);
    setLastElapsedSec(0);
    setEvents([]);
    void pollAgentState();
  }, [selectedSerial, pollAgentState]);

  useEffect(() => {
    if (!selectedSerial) {
      setDeviceUsers([]);
      return;
    }
    let cancelled = false;
    void api<{ users?: AndroidUserInfo[] }>(`/api/devices/${encodeURIComponent(selectedSerial)}/users`)
      .then((res) => {
        if (!cancelled) setDeviceUsers(res.users || []);
      })
      .catch(() => {
        if (!cancelled) setDeviceUsers([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSerial]);

  const buildStartPayload = (serial: string) => {
    const task = prefs.taskInput.trim();
    if (!task) return null;
    const model = prefs.model.trim();
    const baseUrl = prefs.baseUrl.trim();
    if (!model || !/^https?:\/\/\S+$/i.test(baseUrl)) {
      notify("请先在「模型与安全策略」中填写有效的模型名称与 Base URL", "error");
      switchTab("settings");
      return null;
    }
    const loopMode = prefs.loopMode;
    const targetRounds = Math.min(100000, Math.max(1, Math.round(Number(prefs.targetRounds) || 10)));
      const validCollectTemplateId =
        prefs.collectTemplateId &&
        (collectTemplates.length === 0 || collectTemplates.some((t) => String(t.id) === prefs.collectTemplateId))
          ? Number(prefs.collectTemplateId)
          : null;
      const validPersonaId =
        prefs.personaId && (personas.length === 0 || personas.some((p) => String(p.id) === prefs.personaId))
          ? Number(prefs.personaId)
          : null;
      const validLibraryId =
        prefs.commentMode !== "ai_only" &&
        prefs.libraryId &&
        (commentLibraries.length === 0 || commentLibraries.some((l) => String(l.id) === prefs.libraryId))
          ? Number(prefs.libraryId)
          : null;

      return {
        serial,
        task,
        api_key: prefs.apiKey.trim(),
        base_url: baseUrl,
        model,
        max_steps: Math.min(1000, Math.max(1, Math.round(Number(prefs.maxSteps) || 300))),
        max_duration_sec: Math.min(86400, Math.max(0, Number(prefs.maxDuration) || 0)),
        max_same_screen: Math.min(50, Math.max(0, Math.round(Number(prefs.maxSameScreen) || 0))),
        step_delay_sec: Math.min(10, Math.max(0.2, Number(prefs.stepDelay) || 0.4)),
        confirm_sensitive_actions: prefs.confirmSensitive,
        loop_mode: loopMode,
        target_rounds: loopMode === "count" ? targetRounds : loopMode === "infinite" ? 0 : 1,
        round_delay_sec: Math.min(3600, Math.max(0, Number(prefs.roundDelay) || 0)),
        rotate_ip_every: Math.min(10000, Math.max(0, Math.round(Number(prefs.rotateIpEvery) || 0))),
        use_scrcpy: prefs.useScrcpy,
        use_ui_tree: prefs.useUiTree,
        vlm_max_side: Math.min(1920, Math.max(480, Math.round(Number(prefs.vlmMaxSide) || 896))),
        app_user_id: prefs.appUserId.trim() !== "" ? Number(prefs.appUserId) : null,
        memory_enabled: prefs.memoryEnabled,
        hybrid_mode: prefs.hybridMode,
        auto_push_comment_image: prefs.autoPushCommentImage,
        account_id: prefs.memoryEnabled ? (prefs.accountId.trim() || null) : null,
        reasoning_effort: prefs.reasoningEffort,
        ...(validCollectTemplateId ? { collect_template_id: validCollectTemplateId } : {}),
        ...(prefs.collectFields.length ? { collect_fields: prefs.collectFields } : {}),
        ...(prefs.profileUpdate.enabled ? { profile_update: prefs.profileUpdate } : {}),
        ...(validPersonaId || validLibraryId || prefs.promoIntent.trim()
          ? {
              persona_id: validPersonaId,
              library_id: validLibraryId,
              comment_mode: prefs.commentMode,
              promo_intent: prefs.promoIntent.trim(),
            }
          : {}),
      };
  };

  const selectConsolePersona = useCallback(
    (personaIdRaw: string) => {
      if (!personaIdRaw) {
        setPrefs((prev) => ({ ...prev, personaId: "" }));
        return;
      }
      const persona = personas.find((p) => String(p.id) === personaIdRaw);
      if (!persona) {
        updatePref("personaId", personaIdRaw);
        return;
      }
      const boundLib =
        (persona.default_library_id
          ? commentLibraries.find((l) => l.id === persona.default_library_id)
          : undefined) ?? commentLibraries.find((l) => l.persona_id === persona.id);
      setPrefs((prev) => {
        const prevPersona = personas.find((p) => String(p.id) === prev.personaId);
        const shouldReplaceIntent =
          !prev.promoIntent.trim() || (prevPersona && prev.promoIntent.trim() === prevPersona.default_intent.trim());
        return {
          ...prev,
          personaId: String(persona.id),
          commentMode: persona.default_comment_mode,
          libraryId: boundLib ? String(boundLib.id) : "",
          promoIntent: shouldReplaceIntent ? persona.default_intent : prev.promoIntent,
        };
      });
    },
    [personas, commentLibraries, setPrefs, updatePref],
  );

  const startAgent = async () => {
    if (!selectedSerial) {
      notify("请先连接并选择一台手机设备", "error");
      switchTab("devices");
      return;
    }
    const payload = buildStartPayload(selectedSerial);
    if (!payload) return;

    try {
      const started = await api<{ run_id?: number }>("/api/agent/start", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      pollEpochRef.current += 1;
      lastRunIdRef.current = typeof started.run_id === "number" ? started.run_id : null;
      lastEventCountRef.current = 0;
      lastCollectedCountRef.current = 0;
      setCurrentStep(0);
      setCurrentRound(1);
      setCollectedCount(0);
      setRunning(true);
      setCurrentLoopMode(payload.loop_mode);
      setCurrentTargetRounds(payload.target_rounds);
      setLastElapsedSec(0);
      setEvents([]);
      void pollAgentState();
    } catch (err) {
      notify(`启动失败: ${(err as Error).message}`, "error");
    }
  };

  const startAllOnlineAgents = async () => {
    const idleOnline = devices.filter((d) => d.state === "device" && !runsBySerial[d.serial]?.running);
    if (!idleOnline.length) {
      notify("没有空闲的在线设备可下发任务", "info");
      return;
    }
    const basePayload = buildStartPayload(idleOnline[0]!.serial);
    if (!basePayload) return;

    const results = await Promise.allSettled(
      idleOnline.map((d) =>
        api<{ run_id?: number }>("/api/agent/start", {
          method: "POST",
          body: JSON.stringify({ ...basePayload, serial: d.serial }),
        }),
      ),
    );
    const okCount = results.filter((r) => r.status === "fulfilled").length;
    const failCount = results.length - okCount;
    if (okCount > 0) {
      notify(
        failCount > 0
          ? `已在 ${okCount} 台设备启动任务（${failCount} 台失败）`
          : `已同步在 ${okCount} 台设备启动任务`,
        failCount > 0 ? "info" : "success",
      );
      void pollAgentState();
    } else {
      const firstErr = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
      notify(`批量启动失败: ${firstErr?.reason instanceof Error ? firstErr.reason.message : "未知错误"}`, "error");
    }
  };

  const stopAgent = async (serialOverride?: string) => {
    const target = serialOverride ?? (selectedSerial || undefined);
    try {
      await api("/api/agent/stop", {
        method: "POST",
        body: JSON.stringify({ serial: target }),
      });
      notify("已发送紧急停止请求", "info");
    } catch (err) {
      notify(`停止请求失败: ${(err as Error).message}`, "error");
    }
  };

  const stopAllAgents = async () => {
    try {
      await api("/api/agent/stop", {
        method: "POST",
        body: JSON.stringify({ all: true }),
      });
      notify("已向全部运行中的设备发送停止请求", "info");
      void pollAgentState();
    } catch (err) {
      notify(`全部停止失败: ${(err as Error).message}`, "error");
    }
  };

  const confirmAction = async (approved: boolean, serialOverride?: string) => {
    const target = serialOverride ?? (selectedSerial || undefined);
    try {
      await api("/api/agent/confirm", {
        method: "POST",
        body: JSON.stringify({ approved, serial: target }),
      });
    } catch (err) {
      notify(`确认操作失败: ${(err as Error).message}`, "error");
    }
  };

  const saveTaskTemplate = (onEmptyError: (msg: string) => void) => {
    const task = prefs.taskInput.trim();
    if (!task) {
      onEmptyError("请先填写任务内容再保存");
      return;
    }
    setModal({
      kind: "create-template",
      draft: {
        name: task.replace(/\s+/g, " ").slice(0, 18),
        task,
        loop_mode: prefs.loopMode,
        target_rounds: Number(prefs.targetRounds || 10),
        round_delay_sec: Number(prefs.roundDelay || 2),
        rotate_ip_every: Number(prefs.rotateIpEvery || 0),
        max_steps: prefs.maxSteps.trim() !== "" ? Math.min(1000, Math.max(1, Math.round(Number(prefs.maxSteps) || 300))) : null,
        max_duration_sec: null,
        use_scrcpy: prefs.useScrcpy,
        use_ui_tree: prefs.useUiTree,
        persona_id: prefs.personaId ? Number(prefs.personaId) : null,
        library_id: prefs.libraryId ? Number(prefs.libraryId) : null,
        comment_mode:
          prefs.personaId || prefs.libraryId || prefs.promoIntent.trim() ? prefs.commentMode : null,
        promo_intent: prefs.promoIntent.trim(),
        collect_template_id: prefs.collectTemplateId ? Number(prefs.collectTemplateId) : null,
        collect_fields: prefs.collectFields,
        profile_update: prefs.profileUpdate.enabled ? prefs.profileUpdate : null,
      },
    });
  };

  const createSavedTask = async (input: SavedTaskDraft): Promise<SavedTaskRecord | null> => {
    try {
      const res = await api<{ task: SavedTaskRecord }>("/api/tasks/saved", {
        method: "POST",
        body: JSON.stringify(input),
      });
      setModal(null);
      notify(`已保存常用任务模板：${res.task.name}`, "success");
      await loadSavedTaskOptions();
      await loadHistoryData();
      return res.task;
    } catch (err) {
      notify(`保存失败: ${(err as Error).message}`, "error");
      return null;
    }
  };

  const applySavedTask = (t: SavedTaskRecord) => {
    setPrefs((prev) => ({
      ...prev,
      taskInput: t.task,
      loopMode: t.loop_mode || "once",
      targetRounds: String(t.target_rounds || 10),
      roundDelay: String(t.round_delay_sec ?? 2),
      rotateIpEvery: String(t.rotate_ip_every ?? 0),
      maxSteps: typeof t.max_steps === "number" && t.max_steps > 0 ? String(t.max_steps) : prev.maxSteps,
      maxDuration:
        typeof t.max_duration_sec === "number" && t.max_duration_sec >= 0
          ? String(t.max_duration_sec)
          : prev.maxDuration,
      useScrcpy:
        t.use_scrcpy !== null && t.use_scrcpy !== undefined ? Boolean(t.use_scrcpy) : prev.useScrcpy,
      useUiTree:
        t.use_ui_tree !== null && t.use_ui_tree !== undefined ? Boolean(t.use_ui_tree) : prev.useUiTree,
      personaId:
        t.persona_id && (personas.length === 0 || personas.some((p) => p.id === t.persona_id))
          ? String(t.persona_id)
          : "",
      libraryId:
        t.library_id && (commentLibraries.length === 0 || commentLibraries.some((l) => l.id === t.library_id))
          ? String(t.library_id)
          : "",
      commentMode: (t.comment_mode as CommentMode | null) || prev.commentMode,
      promoIntent: t.promo_intent ?? "",
      collectTemplateId:
        t.collect_template_id &&
        (collectTemplates.length === 0 || collectTemplates.some((tpl) => tpl.id === t.collect_template_id))
          ? String(t.collect_template_id)
          : "",
      collectFields: Array.isArray(t.collect_fields) ? t.collect_fields : [],
      profileUpdate: t.profile_update?.enabled
        ? { ...DEFAULT_PROFILE_UPDATE_PREF, ...t.profile_update }
        : { ...prev.profileUpdate, enabled: false },
    }));
    if (t.profile_update?.enabled && (t.profile_update.update_avatar || t.profile_update.update_nickname)) {
      setProfilePulseSeq((n) => n + 1);
    }
    setAppliedTemplateId(String(t.id));
    switchTab("console");
  };

  const updateSavedTask = async (id: number, input: SavedTaskDraft): Promise<SavedTaskRecord | null> => {
    try {
      const res = await api<{ task: SavedTaskRecord }>(`/api/tasks/saved/${id}`, {
        method: "PUT",
        body: JSON.stringify(input),
      });
      const updated = res.task;
      setModal((prev) => (prev?.kind === "template" && prev.template.id === id ? { kind: "template", template: updated } : prev));
      await loadSavedTaskOptions();
      await loadHistoryData();
      notify(`已更新任务模板：${updated.name}`, "success");
      return updated;
    } catch (err) {
      notify(`更新模板失败: ${(err as Error).message}`, "error");
      return null;
    }
  };

  const reuseTaskRun = (r: TaskRunRecord) => {
    setPrefs((prev) => ({
      ...prev,
      taskInput: r.task,
      loopMode: r.loop_mode || "once",
      targetRounds: String(r.target_rounds || 10),
      roundDelay: typeof r.round_delay_sec === "number" ? String(r.round_delay_sec) : prev.roundDelay,
      rotateIpEvery: typeof r.rotate_ip_every === "number" ? String(r.rotate_ip_every) : prev.rotateIpEvery,
      personaId:
        r.persona_id && (personas.length === 0 || personas.some((p) => p.id === r.persona_id))
          ? String(r.persona_id)
          : "",
      libraryId:
        r.library_id && (commentLibraries.length === 0 || commentLibraries.some((l) => l.id === r.library_id))
          ? String(r.library_id)
          : "",
      commentMode:
        r.comment_mode === "ai_only" || r.comment_mode === "library_only" || r.comment_mode === "hybrid"
          ? r.comment_mode
          : prev.commentMode,
      promoIntent: r.promo_intent ?? "",
      collectTemplateId:
        r.collect_template_id &&
        (collectTemplates.length === 0 || collectTemplates.some((tpl) => tpl.id === r.collect_template_id))
          ? String(r.collect_template_id)
          : "",
      collectFields: Array.isArray(r.collect_fields) ? r.collect_fields : [],
    }));
    switchTab("console");
  };

  const focusApiKeySetting = () => {
    switchTab("settings");
    setTimeout(() => apiKeyInputRef.current?.focus(), 40);
  };

  const fillWirelessFromDevice = (d: DeviceHistoryRecord) => {
    if (d.address) setWirelessAddr(d.address);
    if (d.pair_address) setPairAddr(d.pair_address);
    switchTab("devices");
  };

  const viewRunDetail = async (runId: number) => {
    try {
      const data = await api<{
        run: TaskRunRecord;
        events: TaskEventRecord[];
        events_total?: number;
        events_truncated?: boolean;
        perf_summary?: RunPerfSummary;
        collected_posts?: CollectedPostRecord[];
      }>(`/api/history/runs/${runId}`);
      setModal({
        kind: "run",
        run: data.run,
        events: data.events || [],
        eventsTotal: data.events_total,
        eventsTruncated: data.events_truncated,
        perfSummary: data.perf_summary,
        collectedPosts: data.collected_posts || [],
      });
    } catch (err) {
      notify(`加载轨迹失败: ${(err as Error).message}`, "error");
    }
  };

  return (
    <>
      <ShellHeader
        activeTab={activeTab}
        onSwitchTab={switchTab}
        devices={devices}
        selectedSerial={selectedSerial}
        onSelectDevice={selectDevice}
        onRefreshDevices={() => void refreshDevices()}
        refreshingDevices={refreshingDevices}
        runsBySerial={runsBySerial}
        themeMode={prefs.themeMode}
        resolvedTheme={resolvedTheme}
        onChangeThemeMode={(mode) => updatePref("themeMode", mode)}
      />

      <main className="bx-studio">
        <HardwareBay
          selectedSerial={selectedSerial}
          devices={devices}
          useScrcpy={prefs.useScrcpy}
          scrcpyAvailable={capabilities?.available ?? true}
          previewMaxSize={prefs.previewMaxSize}
          previewMaxFps={prefs.previewMaxFps}
          previewBitrate={prefs.previewBitrate}
          showTelemetry={prefs.showTelemetry}
          onChangePreviewMaxSize={(v) => updatePref("previewMaxSize", v)}
          onChangePreviewMaxFps={(v) => updatePref("previewMaxFps", v)}
          onChangePreviewBitrate={(v) => updatePref("previewBitrate", v)}
          onToggleTelemetry={() => updatePref("showTelemetry", !prefs.showTelemetry)}
          running={running}
          ipSyncVersion={ipSyncVersion}
          onSwitchTab={switchTab}
          onNotify={notify}
          onDeviceDisconnected={() => void refreshDevices({ silent: true })}
        />

        <div className="workspace">
          <ConsolePanel
            visible={activeTab === "console"}
            enterDir={tabEnterDir}
            prefs={prefs}
            updatePref={updatePref}
            hasEnvApiKey={Boolean(capabilities?.has_env_api_key)}
            hasSelectedDevice={Boolean(selectedSerial)}
            selectedSerial={selectedSerial}
            devices={devices}
            deviceUsers={deviceUsers}
            runsBySerial={runsBySerial}
            onSelectDevice={selectDevice}
            savedTasks={savedTasks}
            collectTemplates={collectTemplates}
            avatarProviders={avatarProviders}
            nicknameStyles={nicknameStyles}
            personas={personas}
            libraries={commentLibraries}
            onSelectPersona={selectConsolePersona}
            onManageCollectTemplates={() => {
              setTemplatesSubTab("collect");
              switchTab("templates");
            }}
            onManageProfileAssets={() => {
              setTemplatesSubTab("profile");
              switchTab("templates");
            }}
            running={running}
            waitingConfirm={waitingConfirm}
            confirmMessage={confirmMessage}
            currentStep={currentStep}
            currentRound={currentRound}
            currentLoopMode={currentLoopMode}
            currentTargetRounds={currentTargetRounds}
            collectedCount={collectedCount}
            lastElapsedSec={lastElapsedSec}
            events={events}
            onStartAgent={startAgent}
            onStartAllAgents={startAllOnlineAgents}
            onStopAgent={stopAgent}
            onStopAllAgents={stopAllAgents}
            onConfirmAction={confirmAction}
            onSaveTemplate={saveTaskTemplate}
            onApplyTemplate={applySavedTask}
            onManageTemplates={() => {
              setTemplatesSubTab("tasks");
              switchTab("templates");
            }}
            onManagePersonas={() => {
              setTemplatesSubTab("personas");
              switchTab("templates");
            }}
            onOpenCollected={() => {
              setHistorySubTab("collected");
              void loadCollectedData();
              switchTab("history");
            }}
            onClearLogs={() => setEvents([])}
            onSwitchTab={switchTab}
            onFocusApiKey={focusApiKeySetting}
            profilePulseSeq={profilePulseSeq}
            appliedTemplateId={appliedTemplateId}
          />

          <TemplatesPanel
            visible={activeTab === "templates"}
            enterDir={tabEnterDir}
            subTab={templatesSubTab}
            onChangeSubTab={setTemplatesSubTab}
            savedTasks={savedTasks}
            collectTemplates={collectTemplates}
            avatarProviders={avatarProviders}
            nicknameStyles={nicknameStyles}
            personas={personas}
            libraries={commentLibraries}
            activePersonaId={prefs.personaId}
            activeLibraryId={prefs.libraryId}
            apiKey={prefs.apiKey}
            baseUrl={prefs.baseUrl}
            model={prefs.model}
            onRefresh={loadSavedTaskOptions}
            onRefreshPersonas={loadPersonasAndLibraries}
            onApplyPersona={(p) => {
              selectConsolePersona(String(p.id));
              notify(`已选用人物风格「${p.name}」`, "success");
            }}
            onApplyLibrary={(lib) => {
              setPrefs((prev) => ({
                ...prev,
                libraryId: String(lib.id),
                commentMode: prev.commentMode === "ai_only" ? "hybrid" : prev.commentMode,
              }));
              notify(`已在控制台选用内容库「${lib.name}」`, "success");
            }}
            onSwitchTab={switchTab}
            onCreateTaskTemplate={() =>
              setModal({
                kind: "create-template",
                draft: {
                  name: "",
                  task: "",
                  loop_mode: "once",
                  target_rounds: 1,
                  round_delay_sec: 2,
                  rotate_ip_every: 0,
                  max_steps: null,
                  max_duration_sec: null,
                  collect_template_id: null,
                  collect_fields: [],
                },
              })
            }
            onApplyTemplate={applySavedTask}
            onOpenTemplateDetail={(tpl) => setModal({ kind: "template", template: tpl, editing: false })}
            onEditTemplate={(tpl) => setModal({ kind: "template", template: tpl, editing: true })}
            onDeleteSavedTask={async (id) => {
              try {
                await api(`/api/tasks/saved/${id}`, { method: "DELETE" });
                await loadSavedTaskOptions();
              } catch (err) {
                notify(`删除失败: ${(err as Error).message}`, "error");
              }
            }}
            onNotify={notify}
          />

          <DevicesPanel
            visible={activeTab === "devices"}
            enterDir={tabEnterDir}
            devices={devices}
            selectedSerial={selectedSerial}
            onSelectDevice={selectDevice}
            onSwitchTab={switchTab}
            onRefreshDevices={refreshDevices}
            onStopDevice={(serial) => stopAgent(serial)}
            onConfirmDevice={(serial, approved) => confirmAction(approved, serial)}
            onNotify={notify}
            wirelessAddr={wirelessAddr}
            setWirelessAddr={setWirelessAddr}
            pairAddr={pairAddr}
            setPairAddr={setPairAddr}
            mdnsServices={mdnsServices}
            scanningMdns={scanningMdns}
            mdnsError={mdnsError}
            onScanMdns={scanMdns}
            runsBySerial={runsBySerial}
          />

          <SettingsPanel
            visible={activeTab === "settings"}
            enterDir={tabEnterDir}
            presets={presets}
            refreshingPresets={refreshingPresets}
            onRefreshPresets={() => void loadPresets({ refresh: true, notifyResult: true })}
            prefs={prefs}
            resolvedTheme={resolvedTheme}
            updatePref={updatePref}
            onSelectProvider={selectProvider}
            onResetSafetyDefaults={resetSafetyDefaults}
            capabilities={capabilities}
            apiKeyInputRef={apiKeyInputRef}
            onSwitchTab={switchTab}
            onNotify={notify}
          />

          <HistoryPanel
            visible={activeTab === "history"}
            enterDir={tabEnterDir}
            subTab={historySubTab}
            onChangeSubTab={setHistorySubTab}
            runs={historyRuns}
            collectedPosts={collectedPosts}
            fieldLabelMap={fieldLabelMap}
            deviceHistory={deviceHistory}
            ipLogs={ipLogs}
            telemetrySummary={telemetrySummary}
            telemetrySamples={telemetrySamples}
            autoRefresh={historyAutoRefresh}
            onToggleAutoRefresh={() => setHistoryAutoRefresh((v) => !v)}
            telemetrySerialFilter={telemetrySerialFilter}
            onChangeTelemetrySerialFilter={(serial) => {
              setTelemetrySerialFilter(serial);
              telemetrySerialFilterRef.current = serial;
              void loadHistoryData({ telemetrySerial: serial });
            }}
            onRefreshHistory={loadHistoryData}
            onRefreshCollected={loadCollectedData}
            onSwitchTab={switchTab}
            onReuseRun={reuseTaskRun}
            onDeleteTaskRun={async (id) => {
              try {
                await api(`/api/history/runs/${id}`, { method: "DELETE" });
                setModal(null);
                await loadHistoryData();
              } catch (err) {
                notify(`删除记录失败: ${(err as Error).message}`, "error");
              }
            }}
            onOpenCollectedDetail={(post) => setModal({ kind: "collected", post })}
            onDeleteCollectedPost={async (id) => {
              try {
                await api(`/api/collected/${id}`, { method: "DELETE" });
                await loadCollectedData();
              } catch (err) {
                notify(`删除采集记录失败: ${(err as Error).message}`, "error");
              }
            }}
            onClearCollectedPosts={async () => {
              try {
                await api("/api/collected", { method: "DELETE" });
                await loadCollectedData();
              } catch (err) {
                notify(`清空采集记录失败: ${(err as Error).message}`, "error");
              }
            }}
            onClearHistoryRuns={async () => {
              try {
                await api("/api/history/runs", { method: "DELETE" });
                setModal(null);
                await loadHistoryData();
              } catch (err) {
                notify(`清空失败: ${(err as Error).message}`, "error");
              }
            }}
            onDeleteDeviceHistory={async (id) => {
              try {
                await api(`/api/history/devices/${id}`, { method: "DELETE" });
                await loadHistoryData();
              } catch (err) {
                notify(`删除设备记录失败: ${(err as Error).message}`, "error");
              }
            }}
            onClearIpLogs={async () => {
              try {
                await api("/api/history/ips", { method: "DELETE" });
                setIpSyncVersion((v) => v + 1);
                await loadHistoryData();
              } catch (err) {
                notify(`清空失败: ${(err as Error).message}`, "error");
              }
            }}
            onClearTelemetry={async () => {
              try {
                await api("/api/history/telemetry", { method: "DELETE" });
                await loadHistoryData();
              } catch (err) {
                notify(`清空监控日志失败: ${(err as Error).message}`, "error");
              }
            }}
            onViewRunDetail={viewRunDetail}
            onOpenDeviceDetail={(d) => setModal({ kind: "device", device: d })}
            onOpenIpDetail={(l) => setModal({ kind: "ip", log: l })}
            onFillWirelessFromDevice={fillWirelessFromDevice}
            onNotify={notify}
          />
        </div>
      </main>

      <DetailModal
        modal={modal}
        personas={personas}
        libraries={commentLibraries}
        collectTemplates={collectTemplates}
        avatarProviders={avatarProviders}
        nicknameStyles={nicknameStyles}
        fieldLabelMap={fieldLabelMap}
        onClose={() => setModal(null)}
        onApplyTemplate={applySavedTask}
        onCreateSavedTask={createSavedTask}
        onUpdateSavedTask={updateSavedTask}
        onFillWirelessFromDevice={fillWirelessFromDevice}
      />

      <ToastRegion toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}
