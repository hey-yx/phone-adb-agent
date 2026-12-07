export interface DiscoveredModelOption {
  id: string;
  label: string;
  vision_confidence: "verified" | "inferred" | "unknown";
  reasoning?: boolean;
  free?: boolean;
  price_label?: string;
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
    default_model: "qwen3.8-flash",
    notes: "默认推荐 Qwen3.8-Flash（原生多模态，极速低价）；需要更强复杂视觉推理可选 Qwen3.7-Plus 或 Qwen4-Max。",
    source: "builtin",
    requires_api_key: true,
    detected_kind: "cloud",
    models: [
      { id: "qwen3.8-flash", label: "Qwen3.8-Flash", vision_confidence: "verified", reasoning: false, price_label: "¥0.8/2.7 /M" },
      { id: "qwen3.7-plus", label: "Qwen3.7-Plus", vision_confidence: "verified", price_label: "¥1.0/10 /M" },
      { id: "qwen4-max", label: "Qwen4-Max", vision_confidence: "verified", price_label: "¥10/30 /M" },
    ],
  },
  zhipu: {
    id: "zhipu",
    label: "智谱 AI (GLM-4V)",
    base_url: "https://open.bigmodel.cn/api/paas/v4",
    default_model: "glm-4.6v-flash",
    notes: "中文 App 生态理解较好；GLM-4.6V-Flash 官方永久免费。",
    source: "builtin",
    requires_api_key: true,
    detected_kind: "cloud",
    models: [
      { id: "glm-4.6v-flash", label: "GLM-4.6V-Flash", vision_confidence: "verified", free: true, price_label: "免费" },
      { id: "glm-5v-turbo", label: "GLM-5V-Turbo", vision_confidence: "verified", price_label: "¥5/22 /M" },
      { id: "glm-4.6v", label: "GLM-4.6V", vision_confidence: "verified", price_label: "¥1/3 /M" },
    ],
  },
  volcengine: {
    id: "volcengine",
    label: "火山方舟 (豆包 Doubao)",
    base_url: "https://ark.cn-beijing.volces.com/api/v3",
    default_model: "doubao-seed-1.6-flash",
    notes: "字节豆包极速轻量视觉模型，低延迟低价；如使用自定义推理接入点，可将模型 ID 替换为 ep- 开头的 Endpoint ID。",
    source: "builtin",
    requires_api_key: true,
    detected_kind: "cloud",
    models: [
      { id: "doubao-seed-1.6-flash", label: "Doubao-Seed-1.6-Flash", vision_confidence: "verified", reasoning: false, price_label: "¥0.8/1.5 /M" },
    ],
  },
  openai: {
    id: "openai",
    label: "OpenAI / 自定义兼容接口",
    base_url: "https://api.openai.com/v1",
    default_model: "gpt-5-mini",
    notes: "支持任何 OpenAI 兼容视觉接口（OpenAI、Gemini 兼容端点、OneAPI/NewAPI、Ollama、LM Studio、vLLM），可直接在下方修改 Base URL 或点击「探测模型」。",
    source: "builtin",
    requires_api_key: true,
    detected_kind: "cloud",
    models: [
      { id: "gpt-5-mini", label: "GPT-5-mini", vision_confidence: "verified", reasoning: false, price_label: "$0.25/2 /M" },
      { id: "gpt-5-nano", label: "GPT-5-nano", vision_confidence: "verified", reasoning: false, price_label: "$0.05/0.4 /M" },
      { id: "gpt-5", label: "GPT-5", vision_confidence: "verified", price_label: "$1.25/10 /M" },
    ],
  },
};
