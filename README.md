<div align="center">
  <img src="docs/public/logo.svg" alt="Phone ADB Agent Logo" width="88" height="88" />
  <h1>Phone ADB Agent</h1>
  <p>基于 <strong>ADB + scrcpy + 视觉大模型 (VLM)</strong> 的多设备 Android 手机自动化与实时控制台，使用 <strong>TypeScript + Elysia + React + Vite + Bun</strong> 构建。</p>
  <p>
    <a href="https://hey-yx.com/phoneagent/docs/">在线文档</a> ·
    <a href="CHANGELOG.md">更新日志</a> ·
    <a href="https://github.com/hey-yx/phone-adb-agent/releases">版本发布</a> ·
    <a href="https://github.com/hey-yx/phone-adb-agent/issues">问题反馈</a> ·
    <a href="LICENSE">授权说明</a>
  </p>
</div>

## 核心特性

- **实时投屏与触控**：`scrcpy-server` 直连 + WebCodecs 硬解渲染（自动回退 MJPEG / `adb screencap`），支持浏览器内点击、滑动、息屏唤醒与帧率遥测。
- **多设备并发与同屏墙**：支持 USB 与无线配对 / mDNS 自动发现、同机去重、多机并行任务与 540p 同屏监控墙。
- **混合视觉定位**：支持「控件树 (`UIAutomator`) + 视觉」与「纯视觉」双模式，支持按应用名拉起及多开/工作资料分身（`--user`）。
- **多模型兼容**：自动探测本地 Ollama / LM Studio / vLLM 等服务，同时内置阿里云百炼、智谱 AI 与 OpenAI 兼容接口预设。
- **人设、资料池与采集**：内置人设与评论内容库、账号头像/昵称自动更新（去 EXIF + 哈希抖动推机），以及自定义采集字段模板与 CSV / JSON 导出。
- **防卡死与安全护栏**：内置步数/时长/同屏指纹/重复动作熔断、高风险操作人工确认、OEM 适配与一键 `ADBKeyBoard`。

## 快速开始

### 1. 环境依赖

需提前安装 [Bun](https://bun.sh/)，以及 `adb`、`scrcpy`、`ffmpeg`（启动时会自动自检）：

- **macOS**：`brew install android-platform-tools scrcpy ffmpeg`
- **Windows**：`scoop install adb scrcpy ffmpeg`（或 `winget install Google.PlatformTools Genymobile.scrcpy Gyan.FFmpeg`）
- **Linux (Ubuntu/Debian)**：`sudo apt update && sudo apt install -y adb scrcpy ffmpeg`

手机端开启「USB 调试」或「无线调试」即可。

### 2. 启动运行

```bash
git clone https://github.com/hey-yx/phone-adb-agent.git
cd phone-adb-agent
bun install
bun run dev
```

打开 `http://127.0.0.1:5173` 进入 Web 控制台（热更新开发模式）；生产单端口模式请运行 `bun run start`（访问 `http://127.0.0.1:8765` 与 `/docs/`）。

> 详细安装、模型配置、业务种子数据（`seed.json`）与环境变量说明，请查阅 [在线文档](https://hey-yx.com/phoneagent/docs/)（本地运行后也可直接访问 `/docs/`）。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `bun run dev` | 自检依赖并同时启动后端 (`8765`) 与前端 Vite (`5173`) |
| `bun run start` | 构建前端与文档并以单端口生产模式启动 (`8765`) |
| `bun run doctor` | 检查 `adb`、`scrcpy`、`ffmpeg` 环境依赖 |
| `bun run seed` | 读取 `seed.json` 按名称增量注入初始数据到数据库 |
| `bun test` / `bun run typecheck` | 运行单元测试与 TypeScript 类型检查 |

## 授权说明

本项目源码公开仅供个人学习与非商业技术研究参考，未采用 MIT 等宽松开源协议。**如需用于商业用途或进行二次开发/衍生修改，请提前联系作者并取得书面同意**（详见 [LICENSE](LICENSE)）：

- GitHub 仓库：[https://github.com/hey-yx/phone-adb-agent](https://github.com/hey-yx/phone-adb-agent)
- 问题反馈：[GitHub Issues](https://github.com/hey-yx/phone-adb-agent/issues)
- 联系邮箱：`meet@hey-yx.com`
