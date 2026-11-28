# 更新日志

本项目的所有重要变更都将记录在此文件中。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本 (SemVer)](https://semver.org/lang/zh-CN/)。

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
