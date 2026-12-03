import { CLOUD_PROVIDER_PRESETS, type DiscoveredModelOption, type ProviderPreset } from "./config";
import { isLoopbackUrl, isValidHttpUrl } from "./utils";

export interface RawDiscoveredModel {
  id: string;
  display_name?: string;
  magpie_label?: string;
  owned_by?: string;
  type?: string;
  state?: string;
  modalities?: { input?: unknown; output?: unknown };
  capabilities?: unknown;
  architecture?: { input_modalities?: unknown };
  details?: { family?: string; families?: unknown };
  reasoning?: boolean;
  pricing?: { prompt?: string | number; completion?: string | number } | null;
  vision?: boolean;
  supports_vision?: boolean;
}

export interface ListeningPortCandidate {
  port: number;
  processName: string;
}

export interface DiscoverPresetsOptions {
  refresh?: boolean;
  selfPort?: number;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  listListeningPorts?: () => Promise<ListeningPortCandidate[]>;
  timeoutMs?: number;
}

export interface EndpointProbeResult {
  ok: boolean;
  base_url: string;
  detected_kind: "ollama" | "lmstudio" | "docker_model_runner" | "openai_compatible";
  requires_api_key: boolean;
  auth_required_unlisted?: boolean;
  models: DiscoveredModelOption[];
  total_models: number;
  detail?: string;
}

const COMMON_LOCAL_AI_PORTS = [
  11434, // Ollama
  1234, // LM Studio
  12434, // Docker Model Runner
  1337, // Jan Local Server
  4891, // GPT4All Local Server
  30000, // SGLang
  8000, // vLLM / Open-AutoGLM / UI-TARS / Lemonade
  8001,
  8002,
  8080, // llama.cpp / LocalAI / MLX / Ramalama
  8081,
  8082,
  9997, // Xinference
  3000, // OneAPI / NewAPI / Open WebUI / TensorZero
  3001,
  4000, // LiteLLM Proxy
  5001, // KoboldCpp
  8317, // CLIProxyAPI
  3425, // Magpie / local proxy
  7860, // Gradio / WebUI
  8888,
  9000,
  9090,
  10000, // Msty
  11435,
  18080,
  18088,
  21001, // FastChat
];

const IGNORED_SYSTEM_PORTS = new Set([7000, 5353, 631, 5432, 3306, 6379, 27017, 4444]);
const IGNORED_PROCESS_PREFIXES = [
  "rapportd",
  "controlce",
  "wechat",
  "qq",
  "qqexdoc",
  "typeless",
  "google",
  "antigravi",
  "language_",
  "dropbox",
  "spotify",
  "com.apple",
  "airplay",
  "postgres",
  "redis",
  "mysqld",
];

const NON_VISION_ID_RE =
  /(^|[/:_-])(embed|embedding|embeddings|bge|rerank|reranker|whisper|tts|asr|moderation|dall-e|sora|flux|stable-diffusion|sdxl)($|[/:_.-])/i;

const VISION_NAME_RE =
  /(^|[/:_.-])(vl|vision|4v|4\.5v|4\.6v|mllama|llava|minicpm-v|minicpm-o|internvl|pixtral|molmo|cogvlm|autoglm|ui-tars|uitars|qvq|omni|multimodal|gpt-4o|gpt-4-turbo|gpt-4\.1|gpt-5|gpt-6|o1|o3|o4|claude-3|claude-4|claude-sonnet|claude-opus|claude-haiku|gemini|gemma-3|gemma3|llama-4|llama4|deepseek-v4|mimo-v2|hy4|qwen4|qwen2\.5vl|qwen3vl)($|[/:_.-])|(?:^|[/:_-])(qwen\d*(?:\.\d+)?-?vl|qwen(?:3\.[5-9]|[4-9])(?:\.\d+)?-(?:flash|plus|max)|glm-4v|glm-4\.5v|glm-4\.6v|deepseek-vl|kimi-vl|yi-vl|step-1[vo])/i;

const OLLAMA_VISION_FAMILIES = new Set([
  "clip",
  "mllama",
  "vision",
  "qwen2vl",
  "qwen25vl",
  "qwen3vl",
  "llava",
  "minicpmv",
  "gemma3",
]);

const CACHE_TTL_MS = 5000;
let cachedPresets: { expiresAt: number; data: ProviderPreset[] } | null = null;

export function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, "");
}

function normalizeOpenAiBaseUrl(originOrBase: string): string {
  const clean = normalizeBaseUrl(originOrBase);
  if (/\/v\d+$/i.test(clean) || /\/compatible-mode\/v\d+$/i.test(clean) || /\/api\/paas\/v\d+$/i.test(clean)) {
    return clean;
  }
  return `${clean}/v1`;
}

function getOriginFromUrl(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl.trim());
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

function isFreePricing(pricing: RawDiscoveredModel["pricing"]): boolean {
  if (!pricing || typeof pricing !== "object") return false;
  const p = pricing.prompt !== undefined ? Number(pricing.prompt) : NaN;
  const c = pricing.completion !== undefined ? Number(pricing.completion) : NaN;
  return p === 0 && (Number.isNaN(c) || c === 0);
}

/** Classifies whether a model entry supports vision/image input based on metadata or name heuristics. */
export function classifyModelVision(
  raw: RawDiscoveredModel,
): "verified" | "inferred" | "unknown" | "non_vision" {
  const id = String(raw.id || "").trim();
  if (!id) return "non_vision";

  const typeLower = typeof raw.type === "string" ? raw.type.toLowerCase() : "";
  if (typeLower === "embeddings" || typeLower === "embedding" || typeLower === "tts" || typeLower === "whisper") {
    return "non_vision";
  }
  if (NON_VISION_ID_RE.test(id)) {
    return "non_vision";
  }

  // 1. Explicit modalities.input / architecture.input_modalities
  const inputModalities = Array.isArray(raw.modalities?.input)
    ? raw.modalities.input
    : Array.isArray(raw.architecture?.input_modalities)
      ? raw.architecture.input_modalities
      : null;
  if (inputModalities) {
    const lower = inputModalities.map((m) => String(m).toLowerCase());
    return lower.some((m) => m === "image" || m === "vision" || m === "multimodal") ? "verified" : "non_vision";
  }

  // 2. Explicit boolean vision flags
  if (raw.vision === true || raw.supports_vision === true) return "verified";
  if (raw.vision === false || raw.supports_vision === false) return "non_vision";

  // 3. Explicit capabilities (array like Ollama ["completion", "vision"] or object { vision: boolean })
  if (Array.isArray(raw.capabilities)) {
    const caps = raw.capabilities.map((c) => String(c).toLowerCase());
    if (caps.includes("vision") || caps.includes("image")) return "verified";
    if (caps.length > 0) return "non_vision";
  } else if (raw.capabilities && typeof raw.capabilities === "object" && "vision" in raw.capabilities) {
    return (raw.capabilities as { vision?: unknown }).vision ? "verified" : "non_vision";
  }

  // 4. LM Studio explicit model type
  if (typeLower === "vlm") return "verified";
  if (typeLower === "llm") return "non_vision";

  // 5. Ollama details.families
  if (Array.isArray(raw.details?.families)) {
    const fams = raw.details.families.map((f) => String(f).toLowerCase().replace(/[^a-z0-9]/g, ""));
    if (fams.some((f) => OLLAMA_VISION_FAMILIES.has(f))) return "verified";
  }

  // 6. Heuristic name matching
  const combinedName = `${id} ${raw.display_name ?? ""}`;
  if (VISION_NAME_RE.test(combinedName)) {
    return "inferred";
  }

  return "unknown";
}

function buildModelOption(
  raw: RawDiscoveredModel,
  confidence: "verified" | "inferred" | "unknown",
): DiscoveredModelOption {
  const displayName = typeof raw.display_name === "string" ? raw.display_name.trim() : "";
  const label = displayName && displayName.toLowerCase() !== raw.id.toLowerCase() ? `${displayName} (${raw.id})` : raw.id;
  return {
    id: raw.id,
    label,
    vision_confidence: confidence,
    ...(typeof raw.reasoning === "boolean" ? { reasoning: raw.reasoning } : {}),
    ...(isFreePricing(raw.pricing) ? { free: true } : {}),
    ...(raw.owned_by ? { owned_by: raw.owned_by } : {}),
  };
}

function scoreModelForPhoneAgent(opt: DiscoveredModelOption, rawState?: string): number {
  let score = 0;
  if (opt.vision_confidence === "verified") score += 1000;
  else if (opt.vision_confidence === "inferred") score += 600;
  else score += 100;

  if (rawState === "loaded") score += 250;

  const idLower = opt.id.toLowerCase();
  if (idLower.startsWith("group/")) score -= 80;
  if (/(autoglm|ui-tars|uitars)/i.test(idLower)) score += 200;
  if (/(flash|mini|lite|turbo|fast|preview-f)/i.test(idLower)) score += 90;
  if (/qwen.*vl|qwen(?:3\.[5-9]|[4-9])/i.test(idLower)) score += 60;
  if (/deepseek-v4/i.test(idLower)) score += 70;
  if (opt.reasoning === false) score += 45;
  if (opt.free) score += 20;
  if (/max|pro|72b|90b|opus/i.test(idLower)) score -= 15;
  return score;
}

function filterAndRankVisionModels(rawModels: RawDiscoveredModel[]): DiscoveredModelOption[] {
  const classified = rawModels
    .filter((m) => m && typeof m.id === "string" && m.id.trim().length > 0)
    .map((m) => ({
      raw: m,
      confidence: classifyModelVision(m),
    }));

  const confirmedOrInferred = classified.filter(
    (c): c is { raw: RawDiscoveredModel; confidence: "verified" | "inferred" } =>
      c.confidence === "verified" || c.confidence === "inferred",
  );

  // If the server exposes verified/inferred vision models, exclude ambiguous unknown ones.
  // If none have modality hints or recognizable VLM names (e.g. a custom local model named "my-agent"),
  // keep the unexcluded candidates as "unknown" so custom deployments are still surfaced.
  const selected =
    confirmedOrInferred.length > 0
      ? confirmedOrInferred
      : classified.filter(
          (c): c is { raw: RawDiscoveredModel; confidence: "unknown" } => c.confidence === "unknown",
        );

  const deduped = new Map<string, { opt: DiscoveredModelOption; score: number }>();
  for (const item of selected) {
    const id = item.raw.id.trim();
    if (deduped.has(id)) continue;
    const opt = buildModelOption({ ...item.raw, id }, item.confidence);
    deduped.set(id, { opt, score: scoreModelForPhoneAgent(opt, item.raw.state) });
  }

  return [...deduped.values()].sort((a, b) => b.score - a.score).map((v) => v.opt);
}

async function fetchJsonWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit = {},
  timeoutMs = 450,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...init.headers,
      },
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

async function probeOllamaOrigin(
  origin: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<EndpointProbeResult | null> {
  const tagsRes = await fetchJsonWithTimeout(fetchImpl, `${origin}/api/tags`, {}, timeoutMs);
  if (!tagsRes.ok || !tagsRes.data || typeof tagsRes.data !== "object") return null;
  const rawList = (tagsRes.data as { models?: unknown }).models;
  if (!Array.isArray(rawList)) return null;

  const entries = rawList
    .filter((m): m is { name?: string; model?: string; details?: RawDiscoveredModel["details"] } =>
      Boolean(m && typeof m === "object"),
    )
    .slice(0, 24);

  const enriched = await Promise.all(
    entries.map(async (entry): Promise<RawDiscoveredModel | null> => {
      const id = String(entry.name || entry.model || "").trim();
      if (!id) return null;
      const showRes = await fetchJsonWithTimeout(
        fetchImpl,
        `${origin}/api/show`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: id }),
        },
        timeoutMs,
      );
      const showData = showRes.ok && showRes.data && typeof showRes.data === "object"
        ? (showRes.data as { capabilities?: unknown; details?: RawDiscoveredModel["details"] })
        : null;
      return {
        id,
        details: showData?.details ?? entry.details,
        capabilities: showData?.capabilities,
        owned_by: "ollama",
      };
    }),
  );

  const valid = enriched.filter((m): m is RawDiscoveredModel => m !== null);
  const models = filterAndRankVisionModels(valid);
  return {
    ok: true,
    base_url: `${origin}/v1`,
    detected_kind: "ollama",
    requires_api_key: false,
    models,
    total_models: valid.length,
  };
}

async function probeLmStudioOrigin(
  origin: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<EndpointProbeResult | null> {
  const res = await fetchJsonWithTimeout(fetchImpl, `${origin}/api/v0/models`, {}, timeoutMs);
  if (!res.ok || !res.data || typeof res.data !== "object") return null;
  const rawList = (res.data as { data?: unknown }).data;
  if (!Array.isArray(rawList)) return null;

  const valid = rawList.filter((m): m is RawDiscoveredModel => Boolean(m && typeof m === "object" && "id" in m));
  const models = filterAndRankVisionModels(valid);
  return {
    ok: true,
    base_url: `${origin}/v1`,
    detected_kind: "lmstudio",
    requires_api_key: false,
    models,
    total_models: valid.length,
  };
}

async function probeDockerModelRunnerOrigin(
  origin: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<EndpointProbeResult | null> {
  for (const basePath of ["/engines/v1", "/engines/llama.cpp/v1"]) {
    const res = await fetchJsonWithTimeout(fetchImpl, `${origin}${basePath}/models`, {}, timeoutMs);
    if (!res.ok || !res.data || typeof res.data !== "object") continue;
    const rawList = (res.data as { data?: unknown }).data;
    if (!Array.isArray(rawList)) continue;
    const valid = rawList.filter((m): m is RawDiscoveredModel => Boolean(m && typeof m === "object" && "id" in m));
    return {
      ok: true,
      base_url: `${origin}${basePath}`,
      detected_kind: "docker_model_runner",
      requires_api_key: false,
      models: filterAndRankVisionModels(valid),
      total_models: valid.length,
    };
  }
  return null;
}

function isOpenAiStyleAuthChallenge(status: number, data: unknown): boolean {
  if (status !== 401 && status !== 403) return false;
  if (!data || typeof data !== "object") return false;
  const serialized = JSON.stringify(data).toLowerCase();
  // Exclude Anthropic-only x-api-key endpoints that do not speak OpenAI Bearer auth
  if (serialized.includes("x-api-key") && !serialized.includes("bearer") && !serialized.includes("authorization")) {
    return false;
  }
  return serialized.includes("error") || serialized.includes("unauthorized") || serialized.includes("api key") || serialized.includes("token");
}

async function probeOpenAiModelsUrl(
  baseUrl: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  apiKeysToTry: string[],
  allowAuthStub = false,
): Promise<EndpointProbeResult | null> {
  const cleanBase = normalizeBaseUrl(baseUrl);
  const modelsUrl = `${cleanBase}/models`;

  let res = await fetchJsonWithTimeout(fetchImpl, modelsUrl, {}, timeoutMs);
  let requiresKey = false;

  if ((res.status === 401 || res.status === 403) && apiKeysToTry.length > 0) {
    for (const key of apiKeysToTry) {
      if (!key) continue;
      const authed = await fetchJsonWithTimeout(
        fetchImpl,
        modelsUrl,
        { headers: { Authorization: `Bearer ${key}` } },
        timeoutMs,
      );
      if (authed.ok) {
        res = authed;
        requiresKey = true;
        break;
      }
    }
  }

  if (!res.ok && allowAuthStub && isOpenAiStyleAuthChallenge(res.status, res.data)) {
    return {
      ok: true,
      base_url: cleanBase,
      detected_kind: "openai_compatible",
      requires_api_key: true,
      auth_required_unlisted: true,
      models: [],
      total_models: 0,
    };
  }

  if (!res.ok || !res.data || typeof res.data !== "object") return null;
  const rawList = (res.data as { data?: unknown }).data;
  if (!Array.isArray(rawList)) return null;

  const valid = rawList.filter((m): m is RawDiscoveredModel => Boolean(m && typeof m === "object" && "id" in m));
  const models = filterAndRankVisionModels(valid);
  return {
    ok: true,
    base_url: cleanBase,
    detected_kind: "openai_compatible",
    requires_api_key: requiresKey,
    models,
    total_models: valid.length,
  };
}

/** Probes a specific OpenAI-compatible or Ollama base URL for available vision models. */
export async function probeModelEndpoint(
  rawBaseUrl: string,
  opts: { apiKey?: string; fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<EndpointProbeResult> {
  const cleanInput = normalizeBaseUrl(rawBaseUrl);
  if (!isValidHttpUrl(cleanInput)) {
    return {
      ok: false,
      base_url: cleanInput,
      detected_kind: "openai_compatible",
      requires_api_key: true,
      models: [],
      total_models: 0,
      detail: "请输入合法的 HTTP/HTTPS Base URL",
    };
  }

  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 2500;
  const origin = getOriginFromUrl(cleanInput);
  const keys = opts.apiKey?.trim() ? [opts.apiKey.trim()] : [];

  if (origin && (cleanInput === origin || cleanInput.endsWith(":11434/v1") || cleanInput.endsWith(":11434"))) {
    const ollama = await probeOllamaOrigin(origin, fetchImpl, timeoutMs);
    if (ollama) return ollama;
  }

  if (origin && (cleanInput.endsWith(":1234/v1") || cleanInput.endsWith(":1234"))) {
    const lms = await probeLmStudioOrigin(origin, fetchImpl, timeoutMs);
    if (lms) return lms;
  }

  if (origin && (cleanInput.endsWith(":12434") || cleanInput.includes("/engines/"))) {
    const dmr = await probeDockerModelRunnerOrigin(origin, fetchImpl, timeoutMs);
    if (dmr) return dmr;
  }

  const normalizedBase = normalizeOpenAiBaseUrl(cleanInput);
  const openAi = await probeOpenAiModelsUrl(normalizedBase, fetchImpl, timeoutMs, keys);
  if (openAi) return openAi;

  if (cleanInput !== normalizedBase) {
    const direct = await probeOpenAiModelsUrl(cleanInput, fetchImpl, timeoutMs, keys);
    if (direct) return direct;
  }

  if (origin) {
    const ollamaFallback = await probeOllamaOrigin(origin, fetchImpl, timeoutMs);
    if (ollamaFallback) return ollamaFallback;
  }

  return {
    ok: false,
    base_url: normalizedBase,
    detected_kind: "openai_compatible",
    requires_api_key: !isLoopbackUrl(normalizedBase),
    models: [],
    total_models: 0,
    detail: "未检测到兼容的 /models 或 Ollama 模型列表接口",
  };
}

export function parseLsofListeningPorts(stdout: string): ListeningPortCandidate[] {
  const byPort = new Map<number, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("COMMAND")) continue;
    const parts = trimmed.split(/\s+/);
    const processName = parts[0] || "";
    const procLower = processName.toLowerCase();
    if (IGNORED_PROCESS_PREFIXES.some((prefix) => procLower.startsWith(prefix))) {
      continue;
    }
    const addrMatch = trimmed.match(/(?:127\.0\.0\.1|0\.0\.0\.0|\[::1\]|localhost|\*):(\d+)\s+\(LISTEN\)/);
    if (!addrMatch) continue;
    const port = Number(addrMatch[1]);
    if (!Number.isInteger(port) || port <= 0 || port > 65535 || IGNORED_SYSTEM_PORTS.has(port)) continue;
    if (!byPort.has(port)) {
      byPort.set(port, processName);
    }
  }
  return [...byPort.entries()].map(([port, processName]) => ({ port, processName }));
}

export function parseSsListeningPorts(stdout: string): ListeningPortCandidate[] {
  const byPort = new Map<number, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("State") || trimmed.startsWith("Netid")) continue;
    const match = trimmed.match(/(?:127\.0\.0\.1|\[::1\]|0\.0\.0\.0|\*|\[::\]):(\d+)\b/);
    if (!match) continue;
    const port = Number(match[1]);
    if (!Number.isInteger(port) || port <= 0 || port > 65535 || IGNORED_SYSTEM_PORTS.has(port)) continue;
    const procMatch = trimmed.match(/users:\(\("([^"]+)"/);
    const processName = procMatch?.[1] || "";
    const procLower = processName.toLowerCase();
    if (procLower && IGNORED_PROCESS_PREFIXES.some((prefix) => procLower.startsWith(prefix))) {
      continue;
    }
    if (!byPort.has(port)) {
      byPort.set(port, processName);
    }
  }
  return [...byPort.entries()].map(([port, processName]) => ({ port, processName }));
}

export function parseNetstatListeningPorts(stdout: string): ListeningPortCandidate[] {
  const byPort = new Map<number, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || !/^TCP\s+/i.test(trimmed)) continue;
    const parts = trimmed.split(/\s+/);
    // Format: TCP 127.0.0.1:11434 0.0.0.0:0 LISTENING 12345
    const localAddr = parts[1] ?? "";
    const state = (parts[3] ?? "").toUpperCase();
    if (state !== "LISTENING") continue;
    const match = /^(?:127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d+)$/.exec(localAddr);
    if (!match) continue;
    const port = Number(match[1]);
    if (!Number.isInteger(port) || port <= 0 || port > 65535 || IGNORED_SYSTEM_PORTS.has(port)) continue;
    if (!byPort.has(port)) {
      byPort.set(port, "");
    }
  }
  return [...byPort.entries()].map(([port, processName]) => ({ port, processName }));
}

async function defaultListListeningPorts(): Promise<ListeningPortCandidate[]> {
  if (process.platform === "win32") {
    try {
      const proc = Bun.spawn(["netstat", "-ano", "-p", "tcp"], {
        stdout: "pipe",
        stderr: "ignore",
      });
      const out = await new Response(proc.stdout).text();
      await proc.exited;
      return parseNetstatListeningPorts(out);
    } catch {
      return [];
    }
  }
  try {
    const proc = Bun.spawn(["lsof", "-nP", "-iTCP", "-sTCP:LISTEN"], {
      stdout: "pipe",
      stderr: "ignore",
    });
    const out = await new Response(proc.stdout).text();
    const exitCode = await proc.exited;
    if (exitCode === 0 || out.trim()) {
      return parseLsofListeningPorts(out);
    }
  } catch {
    // fallback to ss on Linux
  }
  try {
    const proc = Bun.spawn(["ss", "-tlpn"], {
      stdout: "pipe",
      stderr: "ignore",
    });
    const out = await new Response(proc.stdout).text();
    await proc.exited;
    return parseSsListeningPorts(out);
  } catch {
    return [];
  }
}

function inferLocalKindLabel(kind: EndpointProbeResult["detected_kind"], portLabel: string, processHint?: string): string {
  if (kind === "ollama") return "本地 Ollama";
  if (kind === "lmstudio") return "本地 LM Studio";
  if (kind === "docker_model_runner") return "Docker Model Runner";
  const hint = (processHint || "").toLowerCase();
  if (/vllm/.test(hint)) return "本地 vLLM";
  if (/sglang/.test(hint)) return "本地 SGLang";
  if (/llama/.test(hint)) return "本地 llama.cpp";
  if (/mlx/.test(hint)) return "本地 MLX";
  if (/magpie|proxy|litellm|one-?api|new-?api|cliproxy/.test(hint)) return "本地代理";
  if (portLabel === "8000") return "本地 vLLM/推理服务";
  if (portLabel === "30000") return "本地 SGLang";
  if (portLabel === "1337") return "本地 Jan";
  if (portLabel === "4891") return "本地 GPT4All";
  if (portLabel === "9997") return "本地 Xinference";
  if (portLabel === "4000") return "本地 LiteLLM";
  if (portLabel === "3000" || portLabel === "3001") return "本地 OneAPI/网关";
  if (portLabel === "8317") return "本地 CLIProxyAPI";
  if (portLabel === "3425") return "本地代理";
  return "本地视觉服务";
}

function buildLocalPresetFromProbe(
  probe: EndpointProbeResult,
  portLabel: string,
  processHint?: string,
): ProviderPreset | null {
  if (!probe.ok) return null;
  const kindTitle = inferLocalKindLabel(probe.detected_kind, portLabel, processHint);
  const safeIdSuffix = portLabel.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");

  if (probe.auth_required_unlisted) {
    return {
      id: `local_${probe.detected_kind}_${safeIdSuffix}`,
      label: `${kindTitle} :${portLabel} (需填 API Key 后探测模型)`,
      base_url: probe.base_url,
      default_model: "gpt-4o",
      notes: `已探测到本地 OpenAI 兼容网关 ${probe.base_url}，但该服务启用了接口鉴权；请在下方填写 API Key 后点击「探测模型」拉取可用视觉模型列表。`,
      source: "local_service",
      requires_api_key: true,
      detected_kind: probe.detected_kind,
      models: [],
    };
  }

  if (probe.models.length === 0) return null;
  const best = probe.models[0]!;

  const shortDisplay = best.label.includes(" (") ? best.label.split(" (")[0]! : best.id;
  const verifiedCount = probe.models.filter((m) => m.vision_confidence === "verified").length;
  const inferredCount = probe.models.filter((m) => m.vision_confidence === "inferred").length;
  const unknownCount = probe.models.filter((m) => m.vision_confidence === "unknown").length;

  const countText =
    verifiedCount + inferredCount > 0
      ? `自动发现 ${probe.models.length} 个视觉模型`
      : `自动发现 ${probe.models.length} 个候选模型（待确认看图能力）`;

  const keyHint = probe.requires_api_key
    ? "该端口需要配置 API Key。"
    : "本地接口免填 API Key（留空将自动使用本地占位 Key）。";

  const extraModels = probe.models
    .slice(0, 4)
    .map((m) => m.id)
    .join("、");

  const confidenceNote =
    unknownCount > 0 && verifiedCount === 0 && inferredCount === 0
      ? "接口未返回模态标注且模型名未体现视觉标识，请确认该模型支持图片输入。"
      : `已自动过滤纯文本模型；推荐候选：${extraModels}${probe.models.length > 4 ? " 等" : ""}。`;

  return {
    id: `local_${probe.detected_kind}_${safeIdSuffix}`,
    label: `${kindTitle} :${portLabel} · ${shortDisplay} (${countText})`,
    base_url: probe.base_url,
    default_model: best.id,
    notes: `已自动探测 ${probe.base_url}（共 ${probe.total_models} 个模型，可用视觉候选 ${probe.models.length} 个）。${confidenceNote}${keyHint}`,
    source: "local_service",
    requires_api_key: probe.requires_api_key,
    detected_kind: probe.detected_kind,
    models: probe.models,
  };
}

function collectEnvPresets(env: Record<string, string | undefined>): {
  presets: ProviderPreset[];
  localUrls: Array<{ url: string; apiKey: string; labelHint: string }>;
  apiKeys: string[];
} {
  const presets: ProviderPreset[] = [];
  const localUrls: Array<{ url: string; apiKey: string; labelHint: string }> = [];
  const apiKeys = [
    env.VLM_API_KEY,
    env.OPENAI_API_KEY,
    env.DASHSCOPE_API_KEY,
    env.ZHIPU_API_KEY,
    env.BIGMODEL_API_KEY,
  ].filter((k): k is string => Boolean(k && k.trim()));

  const envPairs = [
    {
      id: "env_vlm",
      label: "环境变量 VLM_BASE_URL",
      url: env.VLM_BASE_URL,
      model: env.VLM_MODEL,
      key: env.VLM_API_KEY || env.OPENAI_API_KEY || "",
    },
    {
      id: "env_openai",
      label: "环境变量 OPENAI_BASE_URL",
      url: env.OPENAI_BASE_URL || env.OPENAI_API_BASE,
      model: env.OPENAI_MODEL,
      key: env.OPENAI_API_KEY || "",
    },
    {
      id: "env_ollama",
      label: "环境变量 OLLAMA_HOST",
      url: env.OLLAMA_BASE_URL || env.OLLAMA_HOST,
      model: env.OLLAMA_MODEL,
      key: "",
    },
    {
      id: "env_lmstudio",
      label: "环境变量 LM_STUDIO_URL",
      url: env.LM_STUDIO_URL || env.LMSTUDIO_BASE_URL,
      model: "",
      key: "",
    },
  ];

  for (const item of envPairs) {
    let rawUrl = item.url?.trim() || "";
    if (!rawUrl) continue;
    if (item.id === "env_ollama" && !/^https?:\/\//i.test(rawUrl)) {
      rawUrl = rawUrl.includes(":") ? `http://${rawUrl}` : `http://${rawUrl}:11434`;
    }
    if (!isValidHttpUrl(rawUrl)) continue;
    if (isLoopbackUrl(rawUrl)) {
      localUrls.push({ url: rawUrl, apiKey: item.key, labelHint: item.label });
    } else {
      const baseUrl = normalizeOpenAiBaseUrl(rawUrl);
      const model = item.model?.trim() || "gpt-4o";
      presets.push({
        id: item.id,
        label: `${item.label} · ${model}`,
        base_url: baseUrl,
        default_model: model,
        notes: `来自服务端环境变量配置（${baseUrl}）。`,
        source: "env",
        requires_api_key: !item.key,
        detected_kind: "env",
      });
    }
  }

  return { presets, localUrls, apiKeys };
}

/**
 * Discovers active local vision-capable LLM services (Ollama, LM Studio, local proxies, vLLM, etc.)
 * and environment configurations, then merges them with built-in cloud presets.
 */
export async function discoverPresets(opts: DiscoverPresetsOptions = {}): Promise<ProviderPreset[]> {
  const useCache =
    !opts.fetchImpl && !opts.listListeningPorts && !opts.env && !opts.timeoutMs && !opts.refresh;
  if (useCache && cachedPresets && Date.now() < cachedPresets.expiresAt) {
    return cachedPresets.data;
  }

  const env = opts.env ?? process.env;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 450;
  const listPorts = opts.listListeningPorts ?? defaultListListeningPorts;

  const { presets: envPresets, localUrls, apiKeys } = collectEnvPresets(env);
  const listening = await listPorts();
  const processByPort = new Map<number, string>();
  for (const item of listening) {
    if (opts.selfPort && item.port === opts.selfPort) continue;
    processByPort.set(item.port, item.processName);
  }

  const candidatePorts = new Set<number>(COMMON_LOCAL_AI_PORTS);
  for (const port of processByPort.keys()) {
    candidatePorts.add(port);
  }
  if (opts.selfPort) {
    candidatePorts.delete(opts.selfPort);
  }

  interface ProbeTarget {
    key: string;
    portLabel: string;
    processHint?: string;
    run: () => Promise<EndpointProbeResult | null>;
  }

  const targets = new Map<string, ProbeTarget>();

  // 1. Explicit local env URLs
  for (const item of localUrls) {
    const origin = getOriginFromUrl(item.url);
    if (!origin) continue;
    const u = new URL(origin);
    const portLabel = u.port || (u.protocol === "https:" ? "443" : "80");
    targets.set(normalizeBaseUrl(item.url), {
      key: normalizeBaseUrl(item.url),
      portLabel,
      processHint: item.labelHint,
      run: async () => {
        const res = await probeModelEndpoint(item.url, {
          apiKey: item.apiKey || apiKeys[0],
          fetchImpl,
          timeoutMs,
        });
        return res.ok ? res : null;
      },
    });
  }

  // 2. Local candidate ports
  for (const port of candidatePorts) {
    const origin = `http://127.0.0.1:${port}`;
    const v1Base = `${origin}/v1`;
    if (targets.has(v1Base) || targets.has(origin)) continue;
    const procName = processByPort.get(port) || "";
    targets.set(v1Base, {
      key: v1Base,
      portLabel: String(port),
      processHint: procName,
      run: async () => {
        if (port === 11434 || /ollama/i.test(procName)) {
          const ollama = await probeOllamaOrigin(origin, fetchImpl, timeoutMs);
          if (ollama) return ollama;
        }
        if (port === 1234 || /lms|lm.?studio/i.test(procName)) {
          const lms = await probeLmStudioOrigin(origin, fetchImpl, timeoutMs);
          if (lms) return lms;
        }
        if (port === 12434 || /docker/i.test(procName)) {
          const dmr = await probeDockerModelRunnerOrigin(origin, fetchImpl, timeoutMs);
          if (dmr) return dmr;
        }
        const openAi = await probeOpenAiModelsUrl(v1Base, fetchImpl, timeoutMs, apiKeys, true);
        if (openAi) return openAi;
        if (port !== 11434 && !/ollama/i.test(procName)) {
          const ollama = await probeOllamaOrigin(origin, fetchImpl, timeoutMs);
          if (ollama) return ollama;
        }
        return null;
      },
    });
  }

  const probeResults = await Promise.all(
    [...targets.values()].map(async (target) => {
      const probe = await target.run();
      if (!probe) return null;
      return buildLocalPresetFromProbe(probe, target.portLabel, target.processHint);
    }),
  );

  const localPresets: ProviderPreset[] = [];
  const seenBaseUrls = new Set<string>();
  for (const preset of probeResults) {
    if (!preset) continue;
    const norm = normalizeBaseUrl(preset.base_url);
    if (seenBaseUrls.has(norm)) continue;
    seenBaseUrls.add(norm);
    localPresets.push(preset);
  }

  // Prioritize presets that have verified/inferred vision models, then larger vision model count
  localPresets.sort((a, b) => {
    const aKnown = a.models?.some((m) => m.vision_confidence !== "unknown") ? 1 : 0;
    const bKnown = b.models?.some((m) => m.vision_confidence !== "unknown") ? 1 : 0;
    if (aKnown !== bKnown) return bKnown - aKnown;
    return (b.models?.length ?? 0) - (a.models?.length ?? 0);
  });

  const builtinPresets: ProviderPreset[] = Object.values(CLOUD_PROVIDER_PRESETS).map((preset) => {
    if (preset.id === "qwen" && env.DASHSCOPE_API_KEY) {
      return { ...preset, requires_api_key: false, notes: `${preset.notes}（已检测到 DASHSCOPE_API_KEY 环境变量）` };
    }
    if (preset.id === "zhipu" && (env.ZHIPU_API_KEY || env.BIGMODEL_API_KEY || env.ZHIPUAI_API_KEY)) {
      return { ...preset, requires_api_key: false, notes: `${preset.notes}（已检测到智谱 API Key 环境变量）` };
    }
    if (preset.id === "openai" && env.OPENAI_API_KEY) {
      return { ...preset, requires_api_key: false, notes: `${preset.notes}（已检测到 OPENAI_API_KEY 环境变量）` };
    }
    return { ...preset };
  });

  const combined = [...localPresets, ...envPresets, ...builtinPresets];
  if (useCache) {
    cachedPresets = { expiresAt: Date.now() + CACHE_TTL_MS, data: combined };
  }
  return combined;
}
