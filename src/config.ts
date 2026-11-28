export interface DiscoveredModelOption {
  id: string;
  label: string;
  vision_confidence: "verified" | "inferred" | "unknown";
  reasoning?: boolean;
  free?: boolean;
  owned_by?: string;
}

export interface ProviderPreset {
  id: string;
  label: string;
  base_url: string;
  default_model: string;
  notes: string;
  source?: "local_service" | "env" | "builtin";
  requires_api_key?: boolean;
  detected_kind?: string;
  models?: DiscoveredModelOption[];
}

export const CLOUD_PROVIDER_PRESETS: Record<string, ProviderPreset> = {
  qwen: {
    id: "qwen",
    label: "阿里云百炼 Qwen-VL",
    base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    default_model: "qwen-vl-max",
    notes: "qwen-max 为纯文本模型无法直接看图；手机自动化请使用 qwen-vl-max / qwen-vl-plus / qwen3-vl-plus。",
    source: "builtin",
    requires_api_key: true,
    detected_kind: "cloud",
    models: [
      { id: "qwen-vl-max", label: "Qwen-VL-Max", vision_confidence: "verified" },
      { id: "qwen-vl-plus", label: "Qwen-VL-Plus", vision_confidence: "verified" },
      { id: "qwen3-vl-plus", label: "Qwen3-VL-Plus", vision_confidence: "verified" },
    ],
  },
  zhipu: {
    id: "zhipu",
    label: "智谱 AI (GLM-4V / AutoGLM)",
    base_url: "https://open.bigmodel.cn/api/paas/v4",
    default_model: "glm-4v-plus",
    notes: "中文 App 生态理解较好，也可对接本地部署的 Open-AutoGLM / autoglm-phone。",
    source: "builtin",
    requires_api_key: true,
    detected_kind: "cloud",
    models: [
      { id: "glm-4v-plus", label: "GLM-4V-Plus", vision_confidence: "verified" },
      { id: "glm-4v-flash", label: "GLM-4V-Flash", vision_confidence: "verified" },
      { id: "autoglm-phone", label: "AutoGLM-Phone", vision_confidence: "verified" },
    ],
  },
  openai: {
    id: "openai",
    label: "OpenAI / 自定义兼容接口",
    base_url: "https://api.openai.com/v1",
    default_model: "gpt-4o",
    notes: "支持任何 OpenAI 兼容视觉接口（GPT-4o、vLLM、Ollama、OneAPI、LM Studio，或本地部署的 Open-AutoGLM / Qwen-VL）。",
    source: "builtin",
    requires_api_key: true,
    detected_kind: "cloud",
    models: [
      { id: "gpt-4o", label: "GPT-4o", vision_confidence: "verified" },
      { id: "gpt-4o-mini", label: "GPT-4o-mini", vision_confidence: "verified" },
      { id: "gpt-4.1", label: "GPT-4.1", vision_confidence: "verified" },
    ],
  },
};

export const PROVIDER_PRESETS: Record<string, ProviderPreset> = CLOUD_PROVIDER_PRESETS;
