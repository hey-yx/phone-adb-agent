# 更新日志

本项目的所有重要变更都将记录在此文件中。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本 (SemVer)](https://semver.org/lang/zh-CN/)。

## [0.4.0] - 2026-12-07

本次版本聚焦于**帖子防重跨账号记忆、混合模式与评论宏加速、多机实时同屏直控与同步群控**，以及 **火山方舟预设与自动打标签发布流**。

### 新增

- **帖子防重（跨账号评论去重记忆）**
  - 新增 `src/memory.ts` 与 `agent_memories` 数据表，支持自动提取帖子/视频标题、作者与包名指纹，按设备与 `account_id` 独立隔离记忆；支持自动识别当前账号 ID、手动绑定及未绑定记录一键批量归集（`POST /api/memories/bind`）。
  - 控制台新增 `帖子防重` 弹窗配置，数据中心新增 **帖子防重** 子页（`web/src/components/HistoryPanel.tsx`）并同步更新文档与截图。
- **混合模式、评论宏回放与相册参考图定位**
  - 新增 `src/hybrid.ts`，支持列表页关键词规则预筛与控件树健康时的纯文字请求，减少视觉 Token 消耗。
  - 新增 `src/comment-macro.ts` 评论宏录制与控件树回放，以及 `src/image-locate.ts` 基于缩略图互相关的纯算法相册定位，降低重复交互的延迟与模型调用开销。
- **多机实时同屏直控与同步群控**
  - 升级 `web/src/components/MultiDeviceWall.tsx`，支持在同屏墙卡片上直接点击、拖拽滑动、长按、滚轮翻页，提供返回/桌面/多任务/唤醒屏幕快捷按键及多机 **同步群控** 模式。
- **模型预设与发布流程增强**
  - 新增 **火山方舟（豆包 Doubao）** 预设（`doubao-seed-1.6-flash`）、智谱 `glm-4.6v-flash`（免费）等模型更新与参考单价/测速延迟显示，服务商 Key 独立保存。
  - 新增 `.githooks/`（`post-commit` / `pre-push`）与 `scripts/auto-tag.sh`，固化提交自动打标签与推送附带标签流程（`AGENTS.md`）。

### 优化与修复

- **人设专属话术库与采集去重**
  - 升级人设与专属评论话术库管理，支持 **1:1 交替 / 纯 AI 实时创作 / 严格使用内容库** 三种策略；单帖多屏评论采集自动合并去重，并支持按时间/步数指令自动返回桌面停止。
- **内置文档与测试**
  - 更新 `docs/guide/` 相关章节与截图，新增 `tests/comment-macro.test.ts`、`tests/hybrid.test.ts`、`tests/image-locate.test.ts` 及 `agent_memories` 相关回归测试。

## [0.3.0] - 2026-12-03

本次版本聚焦于**数据中心 ECharts 统计看板、任务执行 MP4 录屏与触控轨迹回放、UI 偏好服务端持久化**，以及 **Agent 跨步记忆、控件树直采与通用自检纠错**。

### 新增

- **数据中心与 ECharts 统计看板**
  - 将原「历史记录」升级为 **数据中心**（`web/src/components/HistoryPanel.tsx`、`web/src/components/StatsPanel.tsx`、`web/src/components/EChart.tsx`），新增 **数据统计** 子页，支持近 7 / 30 / 90 天任务成功率、平均耗时/步数、投屏与模型流量、调用成功率及输入/输出 Token 趋势可视化与按设备明细表（`src/db.ts` `usage_daily`、`GET/DELETE /api/stats/usage`）。
- **任务屏幕录像与触控轨迹回放**
  - 新增 `RunRecorder`（`src/run-recorder.ts`）与详情弹窗内置播放器 `RunReplayPlayer`（`web/src/components/RunReplayPlayer.tsx`），在执行期间同步录制 `scrcpy` MP4 视频并采集高精度触控手势与步骤时间轴（`run_<id>.mp4` / `run_<id>.trace.json`），支持 `0.5x ~ 2.0x` 倍速播放、触控轨迹红圈与连线叠加、手势节点跳转及自动保留最近 20 条视频录像。
  - 新增 `GET /api/history/runs/:id/trace` 与支持 HTTP `Range` 分片播放的 `GET /api/history/runs/:id/video`（`src/routes/history.ts`）。
- **UI 偏好与配置服务端持久化**
  - 新增 `GET /api/preferences` 与 `PUT /api/preferences`（`src/index.ts`、`src/db.ts`、`web/src/hooks/usePreferences.ts`），将模型配置与界面偏好写入 SQLite 持久化，跨刷新/重启保留。
- **AI 一句话写入配置指南与测试任务种子集**
  - 新增文档 [让 AI 一句话写入模板与配置](docs/guide/ai-config.md) 与 [数据中心与统计看板](docs/guide/data-center.md)，并新增完整测试任务种子集 `test-tasks.seed.json` 与 `bun run seed:test-tasks` 脚本。

### 优化与修复

- **信息架构与界面精简**
  - 顶部主导航收拢为「控制台 / 设备管理 / 模板与资产 / 数据中心 / 模型设置」（`web/src/components/ShellHeader.tsx`），「人设话术」「采集限制」「任务模板」「资料素材」统一归入 **模板与资产**；同步更新全套 1600px 压缩优化后的新版界面截图与 VitePress 表格布局插件（`docs/.vitepress/table-layout.ts`）。
- **Agent 跨步记忆、自检与控件树直采**
  - 新增跨步 `memory` 工作记忆、通用页面作用域自检与纠错原则、`type` 动作支持 `element_id`/坐标聚焦与 `submit: true` 一键提交、`collect` 控件树直采与多屏评论增量去重，以及 2 步/3 步 ping-pong 循环检测（`src/agent.ts`、`src/safety.ts`）。
  - 优化 `scrcpy` 滑动曲线（缓动 + 弧线微扰 + 抬手停顿抑制惯性飞页）并按滑动距离动态计算耗时。
- **模型预设与 DashScope 思考参数适配**
  - 阿里云百炼预设升级为 `qwen3.8-flash`、`qwen3.7-flash`、`qwen3.7-plus`、`qwen4-max`，并新增 `isDashScopeEndpoint` / `buildReasoningRequestParams` 自动映射 `enable_thinking` 与 `thinking_budget`（`src/config.ts`、`src/agent.ts`）。

## [0.2.0] - 2026-11-28

本次版本聚焦于**人设与评论内容库、账号资料自动更新（头像/昵称池）、自定义采集限制、Agent 控机稳定性优化**以及**内置 VitePress 使用文档站**。

### 新增

- **人设风格与评论内容库**
  - 新增人设管理与评论内容库（`src/personas.ts`、`src/routes/personas.ts`、`web/src/components/PersonasPanel.tsx`），支持批量导入评论、纯 AI / 混合 / 仅库内评论模式及已发评论去重追踪。
- **账号资料自动更新（资料素材库）**
  - 新增头像池与昵称池（`src/profile-assets.ts`、`src/routes/profile-assets.ts`、`web/src/components/ProfileAssetsPanel.tsx`）：支持 DiceBear 离线插画 / Picsum 实拍 / RoboHash / 自定义 API 与本地上传，推机前自动转为 512px 去 EXIF JPEG 并做哈希抖动、推送至手机相册首位。
  - 支持 8 种抖音/小红书风格昵称离线生成、AI 按主题起名、外部 API 及轮换计数，并在任务启动前自动注入目标头像与昵称。
- **自定义采集限制模板**
  - 新增采集限制模板（`src/routes/collect-templates.ts`、`web/src/components/CollectFieldsEditor.tsx`）：支持英文 key + 中文显示名字段定义、键值详情格式化阅读与 CSV/JSON 导出。
- **本地模型发现、环境预检与外部种子注入**
  - 新增本地 VLM 端口自动探测与连通性探针（`src/local-presets.ts`）、跨平台环境预检 `bun run doctor`（`src/preflight.ts`）以及外部 `seed.json` 幂等注入（`src/seed.ts`、`src/seed-cli.ts`、`seed.example.json`）。
- **内置 VitePress 文档站与 SEO/GEO 资源**
  - 新增完整使用教程站点（`docs/`）与 `/docs/` 路由托管、全新界面截图、`og-cover.png` 及 `llms.txt` / `llms-full.txt` 自动生成脚本（`scripts/generate-docs-seo.ts`）。

### 优化与修复

- **Agent 稳定性与控机体验**
  - 修复启用控件树时「截图先拍、控件树后到」导致的画面与控件树不同步及误触问题（`src/agent.ts`）。
  - 增加 VLM 空响应 / 缺失 `action` JSON 的 `reasoning_content` 兜底与原地快速重试，避免无谓的整步报错与重抓开销。
  - `type` 动作新增 `clear: true` 一键清空并输入能力（`src/adb/controller.ts`、`src/agent.ts`），减少改名/改搜索词时的长按全选弯路。
  - 优化点击位置红圈回显、连续点击纠偏警告及 `scrcpy` 多级回退链路（`src/scrcpy-stream.ts`）。
- **界面布局调整**
  - 将「采集数据」从历史记录页迁入「任务模板 → 采集数据」（紧邻「采集限制」右侧），并更新对应文档与截图。
  - 移除任务模板弹窗中的「自动换 IP」选项，简化模板配置表单（`web/src/components/DetailModal.tsx`）。

## [0.1.0] - 2026-11-26

**Phone ADB Agent** 首个发布版本 —— 基于 **ADB + scrcpy + 视觉大模型 (VLM)** 的多设备 Android 手机自动化与实时控制台（TypeScript + Elysia + React + Vite + Bun）。

### 新增

- **低延迟实时投屏与原生触控**：基于 `scrcpy-server` 二进制协议直连，浏览器端优先使用 WebCodecs（H.264 / H.265）硬件解码，不支持时自动回退到 MJPEG 流或 `adb screencap`。
- **多设备管理与同屏监控**：支持 USB 与无线 ADB 连接（6 位配对码、mDNS 自动发现与同机去重），支持多设备并发任务与 540p / 15fps 同屏监控墙。
- **VLM 视觉 + 控件树混合定位**：支持「UIAutomator 控件树 + 视觉」混合模式与「纯视觉归一化坐标」极速模式，支持多开 / 工作资料分身（`--user <id>`）。
- **OpenAI 兼容多模型接入**：内置本地代理、阿里云百炼、智谱 AI 等预设，支持连通性测试、`reasoning_effort` 调节与 VLM 并发限流。
- **循环任务、IP 轮换与结构化采集**：支持单次 / 指定轮次 / 无限循环模式、周期性网络 / 飞行模式 IP 轮换、`collect` 采集入库及 CSV / JSON 导出。
- **防卡死与敏感操作安全护栏**：支持最大步数、超时、同屏卡死、重复动作与连续错误熔断，高风险操作人工确认，OEM ROM 适配与一键安装 `ADBKeyBoard`。

---

# Changelog

All notable changes to this project will be documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.0] - 2026-12-07

This release introduces **cross-account post deduplication memory, hybrid rule-based acceleration & comment macro replay, direct multi-device wall control with sync group actions**, and **Volcengine Doubao presets with auto-tagging release hooks**.

### Added

- **Cross-Account Post Deduplication Memory**
  - Added `src/memory.ts` and the `agent_memories` table to extract post/video title, author, and package fingerprints, isolated by device and `account_id` with automatic UI profile ID extraction, manual binding, and bulk migration (`POST /api/memories/bind`).
  - Added the post-dedup configuration modal in the Console and the **Memories** sub-tab in the Data Center (`web/src/components/HistoryPanel.tsx`), along with updated docs and screenshots.
- **Hybrid Mode, Comment Macro Replay & Album Image Locator**
  - Added `src/hybrid.ts` for keyword pre-filtering on feed/search lists and text-only UI-tree requests when the tree is healthy, reducing vision token usage.
  - Added `src/comment-macro.ts` for recording and replaying comment UI workflows via the UI tree, and `src/image-locate.ts` for algorithmic album thumbnail matching.
- **Direct Multi-Device Wall Control & Sync Group Actions**
  - Upgraded `web/src/components/MultiDeviceWall.tsx` with direct tap, swipe, long-press, scroll wheel, quick system keys (Back/Home/Recents/Wake), and **Sync Group Control** across selected devices.
- **Model Presets & Automated Tagging Workflow**
  - Added **Volcengine Ark (Doubao)** preset (`doubao-seed-1.6-flash`), updated Zhipu `glm-4.6v-flash` (free), per-provider API key storage, reference price badges, and latency indicators.
  - Added `.githooks/` (`post-commit` / `pre-push`) and `scripts/auto-tag.sh` for automatic patch tagging and tag pushing (`AGENTS.md`).

### Changed & Fixed

- **Persona-Dedicated Comment Libraries & Collection Dedup**
  - Upgraded persona and dedicated comment library management with **1:1 alternating / Pure AI / Strict library** strategies, cross-screen single-post comment merging, and time/step-limited auto-return-home stop directives.
- **Documentation & Tests**
  - Updated `docs/guide/` pages and screenshots, and added `tests/comment-macro.test.ts`, `tests/hybrid.test.ts`, `tests/image-locate.test.ts`, and `agent_memories` regression tests.

## [0.3.0] - 2026-12-03

This release introduces the **Data Center ECharts Analytics Dashboard, Task Screen Recording & Touch Trajectory Replay, Server-Side UI Preferences Persistence**, and **Agent Cross-Step Memory & Self-Check Safeguards**.

### Added

- **Data Center & ECharts Analytics Dashboard**
  - Upgraded History into the **Data Center** (`web/src/components/HistoryPanel.tsx`, `web/src/components/StatsPanel.tsx`, `web/src/components/EChart.tsx`) with a **Stats** sub-tab showing 7/30/90-day run success rate, average duration/steps, scrcpy stream traffic, VLM call success rate, and input/output token trends (`usage_daily` in `src/db.ts`, `GET/DELETE /api/stats/usage`).
- **Task Screen Recording & Touch Trajectory Replay**
  - Added `RunRecorder` (`src/run-recorder.ts`) and `RunReplayPlayer` (`web/src/components/RunReplayPlayer.tsx`) to capture `scrcpy` MP4 video alongside synchronized touch gesture trajectories and step timelines (`run_<id>.mp4` / `run_<id>.trace.json`), supporting `0.5x–2.0x` playback, trajectory overlay toggle, gesture-chip seeking, and automatic retention of the newest 20 MP4 recordings.
  - Added `GET /api/history/runs/:id/trace` and HTTP `Range`-capable `GET /api/history/runs/:id/video` routes (`src/routes/history.ts`).
- **Server-Side UI Preferences Persistence**
  - Added `GET/PUT /api/preferences` (`src/index.ts`, `src/db.ts`, `web/src/hooks/usePreferences.ts`) to persist UI preferences and model settings in SQLite.
- **AI Config Docs & QA Seed Suite**
  - Added `docs/guide/ai-config.md` and `docs/guide/data-center.md`, plus `test-tasks.seed.json` and the `bun run seed:test-tasks` script.

### Changed & Fixed

- **UI Navigation & Documentation Polish**
  - Consolidated top-level navigation into Console, Devices, Templates & Assets, Data Center, and Model Settings (`web/src/components/ShellHeader.tsx`), updated compressed UI screenshots, and added `docs/.vitepress/table-layout.ts`.
- **Agent Execution Intelligence & Loop Safeguards**
  - Added cross-step working `memory`, general page-scope self-check rules, one-step `type` focus + `submit: true`, UI-tree direct extraction for `collect` with multi-screen comment deduplication, and 2-step/3-step ping-pong loop detection (`src/agent.ts`, `src/safety.ts`).
  - Improved `scrcpy` swipe easing/arc/dwell physics to reduce fling overshoot.
- **Model Presets & DashScope Reasoning Adapter**
  - Updated Alibaba Cloud DashScope presets (`qwen3.8-flash`, `qwen3.7-flash`, `qwen3.7-plus`, `qwen4-max`) and mapped unified `reasoningEffort` to DashScope `enable_thinking` / `thinking_budget` (`src/config.ts`, `src/agent.ts`).

## [0.2.0] - 2026-11-28

This release introduces **Personas & Comment Libraries, Profile Assets Auto-Update (Avatar/Nickname Pools), Custom Collection Schemas, Agent Execution Stability Fixes**, and an **integrated VitePress documentation site**.

### Added

- **Personas & Comment Libraries**
  - Added persona management and comment libraries (`src/personas.ts`, `src/routes/personas.ts`, `web/src/components/PersonasPanel.tsx`) with bulk import, AI-only / hybrid / library-only comment modes, and posted-comment deduplication.
- **Profile Assets Auto-Update**
  - Added avatar and nickname pools (`src/profile-assets.ts`, `src/routes/profile-assets.ts`, `web/src/components/ProfileAssetsPanel.tsx`) supporting DiceBear offline avatars, Picsum, RoboHash, custom APIs, and local uploads, converted to 512px EXIF-stripped JPEGs with hash jitter and pushed to the top of the device gallery.
  - Added 8-style offline nickname generation, AI-assisted naming, custom APIs, rotation counters, and automatic pre-run profile injection.
- **Custom Collection Schemas**
  - Added collection schema templates (`src/routes/collect-templates.ts`, `web/src/components/CollectFieldsEditor.tsx`) with English keys, Chinese display labels, key-value detail views, and CSV/JSON export.
- **Local VLM Discovery, Preflight & External Seeding**
  - Added local VLM port scanning and endpoint probing (`src/local-presets.ts`), cross-platform environment preflight `bun run doctor` (`src/preflight.ts`), and idempotent external `seed.json` injection (`src/seed.ts`, `src/seed-cli.ts`, `seed.example.json`).
- **Built-in VitePress Docs & SEO/GEO**
  - Added a complete documentation site (`docs/`) served at `/docs/`, updated UI screenshots, `og-cover.png`, and `llms.txt` / `llms-full.txt` generation (`scripts/generate-docs-seo.ts`).

### Changed & Fixed

- **Agent Reliability & Control**
  - Fixed screenshot vs. UI-tree frame desynchronization by capturing the screenshot after `dumpUiHierarchyXml` settles (`src/agent.ts`).
  - Added `reasoning_content` fallback and fast in-place retry for empty or non-JSON VLM responses, avoiding full-step retries.
  - Added `clear: true` support to the `type` action (`src/adb/controller.ts`, `src/agent.ts`) for one-step input replacement.
  - Improved tap-location reticle feedback, repeated-tap warnings, and `scrcpy` fallback chains (`src/scrcpy-stream.ts`).
- **UI Refinements**
  - Moved "Collected Data" from History into **Templates → Collected Data** (next to Collection Schemas) and updated docs and screenshots accordingly.
  - Removed the "Auto-rotate IP" input from the Task Template modal (`web/src/components/DetailModal.tsx`).

## [0.1.0] - 2026-11-26

Initial release of **Phone ADB Agent** — a multi-device Android automation and real-time control console built with TypeScript, Elysia, React, Vite, and Bun.

### Added

- **Low-Latency Live Mirroring & Native Touch Control**: Direct `scrcpy-server` binary protocol, WebCodecs (H.264 / H.265) hardware decoding with MJPEG / `adb screencap` fallback.
- **Multi-Device Management & Live Wall**: USB & wireless ADB (6-digit pairing, mDNS discovery, deduplication), concurrent tasks, and a 540p / 15fps Multi-Device Wall.
- **Hybrid VLM Vision + UI Tree Grounding**: Hybrid UIAutomator + vision mode, pure-vision coordinate mode, and Android multi-user / work profile (`--user <id>`) support.
- **OpenAI-Compatible Multi-Model Support**: Built-in presets (local proxies, DashScope, Zhipu AI), connectivity tests, `reasoning_effort`, and VLM concurrency limiting.
- **Loop Execution, IP Rotation & Structured Collection**: Single/fixed/infinite loops, periodic IP rotation, `collect` persistence in SQLite, and CSV / JSON export.
- **Safety Guardrails & OEM Compatibility**: Step/timeout/stall/repeat/error circuit breakers, semantic confirmation for high-risk actions, OEM ROM detection, and one-click `ADBKeyBoard` setup.
