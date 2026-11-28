<div align="center">
  <img src="docs/public/logo.svg" alt="Phone ADB Agent Logo" width="88" height="88" />
  <h1>Phone ADB Agent</h1>
  <p>基于 <strong>ADB + scrcpy + 视觉大模型 (VLM)</strong> 的多设备 Android 手机自动化与实时控制台，使用 <strong>TypeScript + Elysia + React + Vite + Bun</strong> 构建。</p>
  <p>
    <a href="https://hey-yx.com/phoneagent/docs/">在线文档</a> ·
    <a href="https://github.com/hey-yx/phone-adb-agent">GitHub 仓库</a> ·
    <a href="https://github.com/hey-yx/phone-adb-agent/issues">问题反馈 (Issues)</a> ·
    <a href="LICENSE">授权说明</a>
  </p>
</div>

## 核心特性

- 🖥️ **实时投屏与触控**：基于 `scrcpy-server` 协议 + WebCodecs 硬解渲染（自动回退 MJPEG / `adb screencap`），支持浏览器点击、滑动、息屏唤醒与实时帧率遥测。
- 📱 **多设备并发与同屏墙**：支持 USB 与无线配对 / mDNS 自动发现、同机传输去重，支持多台手机并行任务与 540p 低带宽同屏监控。
- 🧭 **混合视觉定位**：支持「控件树 (`UIAutomator`) + 视觉」与「纯视觉极速」双模式，支持按应用名直达拉起及多开/工作资料分身（`--user`）。
- 🔌 **本地模型探测与多接口兼容**：自动发现本机 Ollama / LM Studio / vLLM / OneAPI 等视觉服务，同时内置阿里云百炼、智谱 AI 与 OpenAI 兼容预设。
- 💬 **人设与评论内容库**：支持配置人物背景、口吻准则与引导意图，提供 `hybrid` / `ai_only` / `library_only` 三种策略、批量导入与使用次数轮换。
- 🖼️ **账号资料自动更新（资料素材库）**：内置 4 种头像源（DiceBear 本地离线 / Picsum 实拍 / RoboHash 猫咪 / 自定义 API）与本地多图上传，推机前自动转为 512px 去 EXIF JPEG 并施加文件哈希抖动、ADB 推入主/分身相册首位并在任务后清理；昵称池支持离线生成、AI 按主题起名、外部 API 与批量导入，覆盖 8 种抖音/小红书风格与使用次数轮换。
- 🗂️ **循环调度、IP 轮换与结构化采集**：支持单次 / 指定轮次 / 无限循环与定时切换网络 IP；支持自定义采集字段模板（英文键名 + 中文标签），结果落库 SQLite 并支持 CSV / JSON 导出。
- 🛡️ **防卡死与安全护栏**：内置步数/时长/同屏指纹/重复动作熔断，支付、删除、密码输入等高风险操作自动暂停等待人工确认。
- 🔧 **ROM 兼容与中文输入**：自动检测常见安卓厂商触控权限限制，支持一键安装启用 `ADBKeyBoard`。

## 环境要求

- **运行时**：[Bun](https://bun.sh/)（内置 `bun:sqlite` 与构建测试工具）
- **必需工具**（启动时自动自检，缺项会打印当前系统的安装命令并拦截启动）：`adb`、`scrcpy`（含 `scrcpy-server`）、`ffmpeg`
  - **macOS**：`brew install android-platform-tools scrcpy ffmpeg`
  - **Windows**：推荐 Scoop `scoop install adb scrcpy ffmpeg`（或 Winget `winget install Google.PlatformTools Genymobile.scrcpy Gyan.FFmpeg`，安装后重开终端）
  - **Linux (Ubuntu/Debian)**：`sudo apt update && sudo apt install -y adb scrcpy ffmpeg`（Arch：`sudo pacman -S android-tools scrcpy ffmpeg`；Fedora：`sudo dnf install -y android-tools scrcpy ffmpeg`）
- **手机端**：开启「USB 调试」或「无线调试」；中文输入可在 Web UI「设备管理」中一键检测并安装启用 `ADBKeyBoard`

## 快速开始

```bash
git clone https://github.com/hey-yx/phone-adb-agent.git
cd phone-adb-agent
bun install
bun run dev
```

`bun run dev` 会自动完成环境依赖自检，并在同一终端同时拉起 **后端服务 (`8765`)** 与 **前端 Vite 开发服务 (`5173`)**，新环境无需先手动构建前端。

启动后在浏览器打开：

- Web 控制台（热更新）：`http://127.0.0.1:5173`（自动代理 `/api`、`/ws` 与 `/docs` 到 `8765`）
- 如需单端口生产模式（自动构建前端与图文教程）：

```bash
bun run start
# 启动后访问 http://127.0.0.1:8765 与 http://127.0.0.1:8765/docs/
```

如需独立热更新预览 VitePress 图文教程（端口 `5174`）：

```bash
bun run dev:docs
```

## 初次使用：按自身业务配置初始数据（Seed）

系统首次启动初始化 SQLite 数据库时，会自动检测项目根目录的 `seed.json`（或 `data/seed.json`，亦可通过环境变量 `PHONE_AGENT_SEED` 指定路径），并将其中的 **人物风格（人设）、评论内容库、采集字段模板、常用任务模板** 自动注入数据库：

- **检测到 `seed.json`**：优先使用你配置的业务数据进行首次注入。
- **未检测到 `seed.json`**：自动注入一组通用的默认示例数据，开箱即可体验完整流程。
- **不会覆盖现有数据**：默认初始化只在对应表为空且尚未完成初始化标记时执行一次；后续也可在 Web UI 的「人设与评论库」「任务与采集模板」面板随时修改。

### 按自己业务定制的步骤

1. 复制模板文件创建本地配置文件（`seed.json` 已加入 `.gitignore`，不会提交到 Git 仓库）：

```bash
cp seed.example.json seed.json
```

2. 根据你的业务编辑 `seed.json`：
   - `personas`：定义你需要的账号人设（名称、风格标签、角色背景、语言口吻、评论准则、默认引导意图、默认评论策略 `hybrid` / `ai_only` / `library_only` 及 `default_library_name`）。
   - `comment_libraries`：为对应人设或通用场景配置评论素材库与条目（支持 `scene_tag` 场景标签与 `weight` 权重 1–10）。
   - `collection_templates`：定义结构化采集字段模板（`key` 为英文属性名，`label` 为中文展示名）。
   - `saved_tasks`：预置常用任务模板，并可通过 `persona_name`、`library_name`、`collect_template_name` 按名称自动关联绑定。

3. 启动服务即可自动完成首次注入；如果数据库已经初始化过，想把新增配置按名称增量补充进去（已存在的同名配置会自动跳过，不会覆盖），可以随时执行：

```bash
bun run seed
# 或指定自定义的种子文件 / 数据库路径
bun run seed -- --file ./my-business-seed.json --db data/phone-agent.db
```

## 常用脚本

| 命令 | 说明 |
| --- | --- |
| `bun run dev` | 自检环境依赖并同时启动后端 (`8765`) 与前端 Vite HMR (`5173`)，新环境开箱即用 |
| `bun run dev:server` | 仅热重载启动 Elysia 后端服务（默认端口 `8765`，托管 `web/dist` 与 `docs/.vitepress/dist`） |
| `bun run dev:web` | 仅启动前端 Vite 开发服务器（端口 `5173`） |
| `bun run dev:docs` | 启动 VitePress 图文教程开发服务器（端口 `5174`） |
| `bun run doctor` | 检查 `adb`、`scrcpy`、`scrcpy-server`、`ffmpeg` 是否安装就绪 |
| `bun run build:web` | 构建 React + TypeScript 前端产物到 `web/dist` |
| `bun run build:docs` | 生成 SEO/GEO 元数据并构建 VitePress 图文教程到 `docs/.vitepress/dist` |
| `bun run build:docs:public` | 以 `/phoneagent/docs/` 公网子路径构建面向 SEO/GEO 发布的图文教程 |
| `bun run build` | 一键构建前端控制台与图文教程文档 |
| `bun run start` | 自动执行 `build` 并以单端口生产模式启动服务（`8765`） |
| `bun run seed` | 读取 `seed.json`（或 `--file` 参数）按名称幂等增量注入初始数据到数据库 |
| `bun test` | 运行单元测试 |
| `bun run typecheck` | 执行后端与前端 TypeScript 类型检查 |

## 环境变量

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `DASHSCOPE_API_KEY` / `OPENAI_API_KEY` | 服务端默认视觉模型 API Key（配置后前端 Key 栏可留空） | 无 |
| `VLM_BASE_URL` / `VLM_MODEL` / `VLM_API_KEY` | 服务端默认视觉模型接口地址、模型名与密钥 | 无 |
| `PHONE_AGENT_DB` | SQLite 数据库文件路径 | `data/phone-agent.db` |
| `PHONE_AGENT_SEED` | 自定义初始种子 JSON 文件路径（设为 `off` / `none` 可禁用外部种子文件） | 自动探测 `seed.json` 或 `data/seed.json` |
| `ADB_PATH` | 自定义 `adb` 可执行文件路径 | 自动探测系统 PATH 与常见 SDK 路径 |
| `SCRCPY_SERVER_PATH` | 自定义 `scrcpy-server` 二进制/JAR 路径 | 自动探测系统路径 |
| `ALLOW_MISSING_TOOLS` | 设为 `1` 时跳过启动期 `adb`/`scrcpy`/`ffmpeg` 强校验（仅建议调试用） | 未启用 |
| `PORT` | 后端服务监听端口 | `8765` |
| `VLM_MAX_CONCURRENT` | 多设备并发时的 VLM 请求最大并发数（1–16） | `3` |

## 项目结构

```text
phone-adb-agent/
├── seed.example.json         # 初次使用业务配置 Seed 模板（复制为 seed.json 后自动检测注入）
├── docs/                     # VitePress 图文教程源码、SVG 原理图与标注 UI 截图
├── src/
│   ├── index.ts              # Elysia 服务入口与静态资源托管
│   ├── preflight.ts          # 启动期 adb / scrcpy / ffmpeg 依赖自检
│   ├── config.ts             # 云端模型提供商预设
│   ├── local-presets.ts      # 本地视觉模型服务自动探测与接口校验
│   ├── personas.ts           # 人物风格（人设）、评论内容库与提示词构建
│   ├── profile-assets.ts     # 头像生成/去 EXIF 哈希抖动、抖音/小红书昵称引擎与代理探测
│   ├── seed.ts               # 外部 seed.json 检测、解析与校验
│   ├── seed-cli.ts           # bun run seed 增量注入命令行工具
│   ├── agent.ts              # PhoneAgentRunner 核心视觉-动作循环
│   ├── agent-manager.ts      # 多设备任务调度、资料自动注入与 VLM 并发限流
│   ├── safety.ts             # 感知指纹、死循环检测与语义敏感拦截
│   ├── scrcpy-stream.ts      # scrcpy 会话管理、视频流转发与控制注入
│   ├── scrcpy-protocol.ts    # scrcpy 二进制协议编解码与 SPS 解析
│   ├── ui-tree.ts            # UIAutomator XML 解析与控件树精简
│   ├── db.ts                 # SQLite 持久化（设备、任务、人设、资料池、模板、采集、遥测）
│   ├── adb/                  # ADB 控制、无线配对/mDNS、输入法、网络/IP、OEM 适配
│   ├── android/              # UiDumper.java 与 ui-dumper.jar
│   └── routes/               # /api/devices、/api/agent、/api/personas、/api/profile-assets 等路由
├── web/                      # React 19 + Vite 前端控制台
│   └── src/
│       ├── components/       # 控制台、设备管理、人设、模板、资料素材库、通用弹窗、同屏墙等
│       ├── hooks/            # 偏好设置持久化（含明暗主题）与交互动效 Hooks
│       └── utils/            # 浏览器端 WebCodecs 视频解码器
└── tests/
    ├── core.test.ts          # 核心单元测试与回归测试套件
    └── profile-assets.test.ts # 头像预处理、代理探测与昵称引擎测试
```

## 授权说明

本项目源码公开仅供个人学习与非商业技术研究参考，未采用 MIT 等宽松开源协议。**如需用于商业用途或进行二次开发/衍生修改，请提前联系作者并取得书面同意**（详见 [LICENSE](LICENSE)）：

- GitHub 仓库：[https://github.com/hey-yx/phone-adb-agent](https://github.com/hey-yx/phone-adb-agent)
- 问题反馈：[GitHub Issues](https://github.com/hey-yx/phone-adb-agent/issues)
- 联系邮箱：`meet@hey-yx.com`
