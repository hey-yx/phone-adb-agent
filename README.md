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

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/public/images/screenshots/ui-console.png" alt="Phone ADB Agent 控制台" />
      <br />
      <sub>控制台：实时投屏触控 · 自然语言指令 · 轨迹审计</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/public/images/screenshots/ui-data-stats.png" alt="Phone ADB Agent 数据中心" />
      <br />
      <sub>数据中心：成功率与流量看板 · 录屏轨迹回放 · 数据导出</sub>
    </td>
  </tr>
</table>

## 核心特性

- **实时投屏与触控**：`scrcpy-server` 直连 + WebCodecs 硬解渲染（自动回退 MJPEG / `adb screencap`），支持浏览器内点击、滑动、息屏唤醒与帧率遥测。
- **多设备并发与同屏墙**：支持 USB 与无线配对 / mDNS 自动发现、同机去重、多机并行任务与 540p 同屏监控墙。
- **混合视觉定位与智能控机**：支持「控件树 (`UIAutomator`) + 视觉」与「纯视觉」双模式，具备跨步任务记忆、控件树直采与多屏评论增量去重、页面作用域自检，以及按应用名拉起与多开分身（`--user`）。
- **数据中心与录屏回放**：统一提供任务成功率、投屏流量与模型 Token 趋势（ECharts 看板）、任务执行 MP4 录像与触控轨迹叠加回放（0.5x–2.0x 倍速）、结构化采集导出（CSV / JSON）及设备/IP/画面诊断。
- **多模型兼容与配置持久化**：自动探测本地 Ollama / LM Studio / vLLM 等服务，内置阿里云百炼（含 `enable_thinking` 适配）、智谱 AI 与 OpenAI 兼容预设；界面偏好与配置持久化至本地 SQLite。
- **人设、资料池与 AI 写配置**：内置人设与评论话术库、账号头像/昵称自动更新（去 EXIF + 哈希抖动推机），支持 `seed.json` 与让 AI 助手按大白话需求直接写入全套模板配置。
- **防卡死与安全护栏**：步数/时长/同屏指纹/ping-pong 重复动作熔断、高风险操作人工确认、OEM 适配与一键 `ADBKeyBoard`。

## 快速开始

### 1. 环境依赖

需提前安装 [Bun](https://bun.sh/)，以及 `adb`、`scrcpy`、`ffmpeg`（用于投屏辅助与任务录屏封装，启动时会自动自检）：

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

> 详细安装、模型配置、数据中心回放、业务种子数据（`seed.json` / AI 一句话写入配置）与环境变量说明，请查阅 [在线文档](https://hey-yx.com/phoneagent/docs/)（本地运行后也可直接访问 `/docs/`）。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `bun run dev` | 自检依赖并同时启动后端 (`8765`) 与前端 Vite (`5173`) |
| `bun run start` | 构建前端与文档并以单端口生产模式启动 (`8765`) |
| `bun run doctor` | 检查 `adb`、`scrcpy`、`ffmpeg` 环境依赖 |
| `bun run seed` | 读取 `seed.json` 按名称增量注入人设、话术库、采集限制与任务模板到数据库（可让 AI 助手按大白话需求直接生成并写入） |
| `bun run seed:test-tasks` | 导入内置测试任务与采集模板合集（`test-tasks.seed.json`）用于回归验证 |
| `bun test` / `bun run typecheck` | 运行单元测试与 TypeScript 类型检查 |

## 授权说明

本项目源码公开仅供个人学习与非商业技术研究参考，未采用 MIT 等宽松开源协议。**如需用于商业用途或进行二次开发/衍生修改，请提前联系作者并取得书面同意**（详见 [LICENSE](LICENSE)）：

- GitHub 仓库：[https://github.com/hey-yx/phone-adb-agent](https://github.com/hey-yx/phone-adb-agent)
- 问题反馈：[GitHub Issues](https://github.com/hey-yx/phone-adb-agent/issues)
- 联系邮箱：`meet@hey-yx.com`
