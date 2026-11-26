# Phone ADB Agent

基于 **ADB + scrcpy + 视觉大模型 (VLM)** 的多设备 Android 手机自动化与实时控制台，使用 **TypeScript + Elysia + React + Vite + Bun** 构建。

## 核心特性

1. **低延迟实时投屏与原生触控**
   - 基于 `scrcpy-server` 协议直连，浏览器端优先使用 **WebCodecs (H.264 / H.265)** 硬件解码直通渲染，不支持时自动回退到 MJPEG 流或 `adb screencap`。
   - 支持在浏览器中直接点击、长按、拖拽滑动、息屏点击唤醒及系统按键控制，并实时采集帧率、码流与解码遥测。

2. **多设备管理与同屏监控**
   - 支持 USB 与无线 ADB 连接：支持 6 位配对码无线配对、mDNS (`_adb-tls-connect` / `_adb._tcp`) 自动发现，以及 USB/无线同机多传输自动去重。
   - 支持多台设备并发运行任务，提供「多机实时同屏监控」墙（副屏 540p / 15fps 低带宽缩略流），可随时切换主控设备或单独审批/停止。

3. **VLM 视觉 + 控件树混合定位**
   - 支持「控件树 + 视觉」混合模式（通过 `UIAutomator` / `ui-dumper.jar` 提取结构化控件与编号，点击更稳定）以及「纯视觉极速模式」（直接输出 0–1000 归一化坐标，适合游戏、Canvas、复杂 WebView）。
   - 支持按应用名或包名直达拉起 App，并支持 Android 多开 / 工作资料分身（`--user <id>`）。

4. **OpenAI 兼容多模型接入**
   - 内置常用预设：本地代理、阿里云百炼（`qwen-vl-max` / `qwen-vl-plus` / `qwen3-vl-plus`）、智谱 AI（`glm-4v-plus` / `Open-AutoGLM`）及任意 OpenAI 兼容视觉接口（GPT-4o、vLLM、Ollama、OneAPI 等）。
   - 支持连通性测试、`reasoning_effort` 调节与服务端 VLM 并发限流。

5. **循环任务、IP 轮换与结构化采集**
   - 支持单次、指定轮次、无限循环三种执行模式，可配置轮间等待与每 N 轮自动切换网络/飞行模式轮换公网 IP（含 IP 变更日志）。
   - 提供通用 `collect` 采集动作，支持自定义字段并将结果持久化到 SQLite，可在「采集数据」面板检索并以 **CSV / JSON** 导出。
   - 支持保存常用任务模板、查看历史运行轨迹与每步耗时（截图 / 控件树 / VLM / 执行）。

6. **防卡死与敏感操作安全护栏**
   - 多重熔断保护：最大步数上限、最长运行时间、感知指纹同屏卡死检测、连续重复动作检测、连续错误熔断与一键紧急停止。
   - 语义安全拦截：针对支付、转账、删除、卸载、密码/验证码输入等高风险操作自动暂停并弹窗请求人工确认或接管。

7. **多品牌兼容性自检与中文输入**
   - 自动识别 Xiaomi / OPPO / vivo / Huawei / Samsung / Google 等厂商 ROM 与触控权限状态，给出对应排障提示。
   - 支持一键检测、推送安装并启用 [ADBKeyBoard](https://github.com/senzhk/ADBKeyBoard) 以支持中文及 Unicode 文本输入。

## 环境要求

- **运行时**：[Bun](https://bun.sh/)（内置 `bun:sqlite` 与构建测试工具）
- **必需工具**：Android Platform Tools（`adb` 已加入 `PATH`），手机端开启「USB 调试」或「无线调试」
- **推荐工具**（用于高帧率低延迟实时流与原生控制注入）：`scrcpy` 与 `ffmpeg`
  - 未检测到 `scrcpy` / `ffmpeg` 时，系统会自动回退为 `adb screencap` 定时截图模式
- **中文输入（可选）**：可在 Web UI「设备管理」中一键检测并自动安装启用 `ADBKeyBoard`

## 快速开始

```bash
bun install
bun run build:web
bun run dev
```

服务启动后在浏览器打开：`http://127.0.0.1:8765`

若需同时开启前端 Vite HMR 热更新开发：

```bash
# 终端 1：启动后端服务 (8765)
bun run dev

# 终端 2：启动前端 Vite 开发服务器 (5173，代理 /api 与 /ws 到 8765)
bun run dev:web
```

## 常用脚本

| 命令 | 说明 |
| --- | --- |
| `bun run dev` | 热重载启动 Elysia 后端服务（默认端口 `8765`，托管 `web/dist`） |
| `bun run dev:web` | 启动前端 Vite 开发服务器（端口 `5173`） |
| `bun run build:web` | 构建 React + TypeScript 前端产物到 `web/dist` |
| `bun run start` | 自动执行 `build:web` 并以生产模式启动服务 |
| `bun test` | 运行单元测试 |
| `bun run typecheck` | 执行后端与前端 TypeScript 类型检查 |

## 环境变量

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `DASHSCOPE_API_KEY` / `OPENAI_API_KEY` | 服务端默认视觉模型 API Key（配置后前端 Key 栏可留空） | 无 |
| `PHONE_AGENT_DB` | SQLite 数据库文件路径 | `data/phone-agent.db` |
| `SCRCPY_SERVER_PATH` | 自定义 `scrcpy-server` 二进制/JAR 路径 | 自动探测系统路径 |
| `VLM_MAX_CONCURRENT` | 多设备并发时的 VLM 请求最大并发数（1–16） | `3` |

## 项目结构

```text
phone-adb-agent/
├── src/
│   ├── index.ts              # Elysia 服务入口与静态资源托管
│   ├── config.ts             # 模型提供商预设
│   ├── agent.ts              # PhoneAgentRunner 核心视觉-动作循环
│   ├── agent-manager.ts      # 多设备任务调度与 VLM 并发限流
│   ├── safety.ts             # 感知指纹、死循环检测与语义敏感拦截
│   ├── scrcpy-stream.ts      # scrcpy 会话管理、视频流转发与控制注入
│   ├── scrcpy-protocol.ts    # scrcpy 二进制协议编解码与 SPS 解析
│   ├── ui-tree.ts            # UIAutomator XML 解析与控件树精简
│   ├── db.ts                 # SQLite 持久化（设备、任务、轨迹、采集、遥测）
│   ├── adb/                  # ADB 控制、无线配对/mDNS、输入法、网络/IP、OEM 适配
│   ├── android/              # UiDumper.java 与 ui-dumper.jar
│   └── routes/               # /api/devices、/api/agent、/api/history 等路由与 WS
├── web/                      # React 19 + Vite 前端控制台
│   └── src/
│       ├── components/       # 控制台、设备管理、模型安全、历史模板、采集数据、同屏墙
│       ├── hooks/            # 偏好设置持久化与交互动效 Hooks
│       └── utils/            # 浏览器端 WebCodecs 视频解码器
└── tests/
    └── core.test.ts          # 单元测试与回归测试套件
```

## 授权说明

本项目源码公开仅供个人学习与非商业技术研究参考，未采用 MIT 等宽松开源协议。**如需用于商业用途或进行二次开发/衍生修改，请提前联系作者并取得书面同意**（详见 [LICENSE](LICENSE)）：

- 联系邮箱：`meet@hey-yx.com`

