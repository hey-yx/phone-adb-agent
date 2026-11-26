export interface ProviderPreset {
  id: string;
  label: string;
  base_url: string;
  default_model: string;
  notes: string;
}

export const PROVIDER_PRESETS: Record<string, ProviderPreset> = {
  local_proxy: {
    id: "local_proxy",
    label: "本地代理 3425 · DeepSeek-V4.1-Flash (极速推荐)",
    base_url: "http://127.0.0.1:3425/v1",
    default_model: "wb-proxy/deepseek-v4.1-flash",
    notes: "本地代理实测对比：wb-proxy/hy4-preview-f (~1.8s)、wb-proxy/deepseek-v4.1-flash (~2.1s) 显著快于 qwen3.8-flash (~9.5s)。API Key 填任意非空字符即可。",
  },
  qwen: {
    id: "qwen",
    label: "阿里云百炼 Qwen-VL",
    base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    default_model: "qwen-vl-max",
    notes: "qwen-max 为纯文本模型无法直接看图；手机自动化请使用 qwen-vl-max / qwen-vl-plus / qwen3-vl-plus。",
  },
  zhipu: {
    id: "zhipu",
    label: "智谱 AI (GLM-4V / AutoGLM)",
    base_url: "https://open.bigmodel.cn/api/paas/v4",
    default_model: "glm-4v-plus",
    notes: "中文 App 生态理解较好，也可对接本地部署的 Open-AutoGLM / autoglm-phone。",
  },
  openai: {
    id: "openai",
    label: "OpenAI / 兼容接口 (vLLM / Ollama / 本地模型)",
    base_url: "https://api.openai.com/v1",
    default_model: "gpt-4o",
    notes: "支持任何 OpenAI 兼容视觉接口（GPT-4o、vLLM、Ollama、OneAPI，或本地部署的 Open-AutoGLM / Qwen2.5-VL）。",
  },
};
