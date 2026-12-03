---
title: 安装与环境准备
description: 在 macOS、Windows 和 Linux 上安装 Bun、Android adb、scrcpy 与 ffmpeg，克隆并启动 Phone ADB Agent 服务，配置 API Key 与数据库环境变量。
keywords: Phone ADB Agent 安装, Bun, android-platform-tools, scrcpy, ffmpeg, 环境变量
---

# 安装与环境准备

::: info 核心结论
运行 **Phone ADB Agent** 需要 **Bun**、**Android `adb`**（必需），以及强烈推荐安装的 **`scrcpy` + `ffmpeg`**（用于浏览器低延迟实时投屏；缺失时自动降级为定时截图）。启动时内置 `doctor` 自检会自动提示当前系统的安装命令。
:::

在运行 **Phone ADB Agent** 之前，需要在电脑上准备好以下基础环境。

## 基础环境清单

| 组件 | 是否必需 | 说明 |
| --- | --- | --- |
| **Bun** | 必需 | 项目运行时与打包工具（自带 SQLite 数据库支持） |
| **Android `adb`** | 必需 | Android Platform Tools，用于连接手机并执行点击/输入 |
| **`scrcpy` + `ffmpeg`** | 强烈推荐 | 用于浏览器高帧率低延迟实时投屏；未安装时会自动降级为定时截图 |

---

## 1. 安装运行时与工具

### macOS（使用 Homebrew）

```bash
# 1. 安装 Bun
curl -fsSL https://bun.sh/install | bash

# 2. 安装 adb、scrcpy 与 ffmpeg
brew install android-platform-tools scrcpy ffmpeg
```

### Windows / Linux

- **Bun**：参考 [bun.sh](https://bun.sh/) 官方安装命令。
- **ADB**：下载 Google 官方 [SDK Platform Tools](https://developer.android.com/tools/releases/platform-tools) 并把解压目录加入系统环境变量 `PATH`。
- **scrcpy & ffmpeg**：从 GitHub Releases 下载并加入 `PATH`。

在终端验证命令是否可用：

```bash
bun --version
adb version
scrcpy --version
ffmpeg -version
```

---

## 2. 启动项目

从 [GitHub 仓库](https://github.com/hey-yx/phone-adb-agent) 克隆代码并在项目根目录执行：

```bash
# 克隆仓库
git clone https://github.com/hey-yx/phone-adb-agent.git
cd phone-adb-agent

# 安装依赖
bun install

# 一键环境自检 + 启动后端 (8765) 与前端热更新开发服务 (5173)
bun run dev
```

启动成功后，在浏览器打开：

- **Web 控制台（热更新）**：`http://127.0.0.1:5173`（自动代理 `/api`、`/ws` 与 `/docs` 到 `8765`）
- 如需单端口生产模式（自动构建前端与图文教程）：

```bash
bun run start
# 启动后访问 http://127.0.0.1:8765 与 http://127.0.0.1:8765/docs/
```

::: tip 常用辅助命令
- 单独检查本机 `adb` / `scrcpy` / `ffmpeg` 是否就绪：`bun run doctor`
- 按自己的业务初始化或增量补充人设、话术库、采集限制与任务模板：`cp seed.example.json seed.json && bun run seed`（也可以直接用大白话让 AI 编程助手生成 `seed.json` 并一键导入，详见 [让 AI 一句话写入模板与配置](/guide/ai-config)）
:::

---

## 3. 可选环境变量

如果你想在启动服务前预先配置好模型 Key，而不想每次在网页里手填，可以设置以下环境变量：

| 变量名 | 用途 | 默认值 |
| --- | --- | --- |
| `DASHSCOPE_API_KEY` / `OPENAI_API_KEY` | 服务端默认视觉模型 API Key | 无 |
| `VLM_MAX_CONCURRENT` | 多设备同时运行时的最大并发请求数（1–16） | `3` |
| `PHONE_AGENT_DB` | SQLite 数据库保存路径 | `data/phone-agent.db` |
| `PHONE_AGENT_SEED` | 自定义业务初始种子 JSON 文件路径（设为 `off` 禁用） | 自动探测 `seed.json` |
