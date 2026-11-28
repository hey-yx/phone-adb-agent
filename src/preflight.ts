import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export interface ToolCheckItem {
  id: "adb" | "scrcpy" | "scrcpy-server" | "ffmpeg";
  label: string;
  ok: boolean;
  path: string;
  version: string;
  detail?: string;
}

export interface PreflightReport {
  ok: boolean;
  platform: NodeJS.Platform;
  tools: ToolCheckItem[];
  missing: Array<ToolCheckItem["id"]>;
}

function findFirstExisting(candidates: Array<string | null | undefined>): string {
  for (const c of candidates) {
    if (!c) continue;
    try {
      if (existsSync(c)) return c;
    } catch {
      // ignore invalid path
    }
  }
  return "";
}

function safeRealpath(filePath: string): string {
  if (!filePath) return "";
  try {
    return realpathSync(filePath);
  } catch {
    return filePath;
  }
}

function getWinLocalAppData(): string {
  return process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
}

function getWinProgramFiles(): string[] {
  return [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter((v): v is string => Boolean(v));
}

/** Resolves `scrcpy` binary path across macOS, Linux, and Windows. */
export function resolveScrcpyPath(platform: NodeJS.Platform = process.platform): string {
  const fromPath = Bun.which("scrcpy");
  if (fromPath && existsSync(fromPath)) return fromPath;

  if (platform === "darwin") {
    return findFirstExisting(["/opt/homebrew/bin/scrcpy", "/usr/local/bin/scrcpy"]);
  }
  if (platform === "win32") {
    const home = homedir();
    const localAppData = getWinLocalAppData();
    return findFirstExisting([
      join(home, "scoop", "shims", "scrcpy.exe"),
      join(home, "scoop", "apps", "scrcpy", "current", "scrcpy.exe"),
      join(localAppData, "Microsoft", "WinGet", "Links", "scrcpy.exe"),
      "C:\\ProgramData\\chocolatey\\bin\\scrcpy.exe",
      ...getWinProgramFiles().map((p) => join(p, "scrcpy", "scrcpy.exe")),
    ]);
  }
  return findFirstExisting(["/usr/bin/scrcpy", "/usr/local/bin/scrcpy", "/snap/bin/scrcpy"]);
}

/** Builds ordered candidate paths for `scrcpy-server` across macOS, Linux, and Windows. */
export function resolveScrcpyServerCandidates(
  scrcpyPath: string,
  platform: NodeJS.Platform = process.platform,
  envServerPath: string | undefined = process.env.SCRCPY_SERVER_PATH,
): string[] {
  const candidates: string[] = [];
  const push = (p?: string) => {
    if (p && !candidates.includes(p)) candidates.push(p);
  };

  push(envServerPath?.trim());

  if (scrcpyPath) {
    const rawDir = dirname(scrcpyPath);
    const realPath = safeRealpath(scrcpyPath);
    const realDir = dirname(realPath);

    // Windows zip/Scoop/Winget/Chocolatey bundles scrcpy-server right next to scrcpy.exe
    for (const dir of [rawDir, realDir]) {
      push(join(dir, "scrcpy-server"));
      push(join(dir, "scrcpy-server.jar"));
      // Unix/Homebrew/Linux layout: <prefix>/bin/scrcpy -> <prefix>/share/scrcpy/scrcpy-server
      push(resolve(dir, "..", "share", "scrcpy", "scrcpy-server"));
    }

    // Windows Scoop shim points to <home>/scoop/shims/scrcpy.exe while real app lives in scoop/apps/scrcpy/current
    if (platform === "win32") {
      const home = homedir();
      push(join(home, "scoop", "apps", "scrcpy", "current", "scrcpy-server"));
      push(join(home, "scoop", "apps", "scrcpy", "current", "scrcpy-server.jar"));
    }
  }

  if (platform === "darwin") {
    push("/opt/homebrew/opt/scrcpy/share/scrcpy/scrcpy-server");
    push("/opt/homebrew/share/scrcpy/scrcpy-server");
    push("/usr/local/opt/scrcpy/share/scrcpy/scrcpy-server");
    push("/usr/local/share/scrcpy/scrcpy-server");
  } else if (platform === "linux") {
    push("/usr/share/scrcpy/scrcpy-server");
    push("/usr/local/share/scrcpy/scrcpy-server");
    push("/snap/scrcpy/current/usr/local/share/scrcpy/scrcpy-server");
    push("/snap/scrcpy/current/usr/share/scrcpy/scrcpy-server");
  } else if (platform === "win32") {
    const home = homedir();
    push(join(home, "scoop", "apps", "scrcpy", "current", "scrcpy-server"));
    for (const pf of getWinProgramFiles()) {
      push(join(pf, "scrcpy", "scrcpy-server"));
    }
  }

  return candidates;
}

/** Resolves `scrcpy` and `scrcpy-server` together across macOS, Linux, and Windows. */
export function resolveScrcpyBinaries(platform: NodeJS.Platform = process.platform): {
  scrcpyPath: string;
  serverPath: string;
} {
  const scrcpyPath = resolveScrcpyPath(platform);
  const serverPath = findFirstExisting(resolveScrcpyServerCandidates(scrcpyPath, platform));
  return { scrcpyPath, serverPath };
}

/** Resolves `ffmpeg` binary path across macOS, Linux, and Windows. */
export function resolveFfmpegPath(platform: NodeJS.Platform = process.platform): string {
  const fromPath = Bun.which("ffmpeg");
  if (fromPath && existsSync(fromPath)) return fromPath;

  if (platform === "darwin") {
    return findFirstExisting(["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"]);
  }
  if (platform === "win32") {
    const home = homedir();
    const localAppData = getWinLocalAppData();
    return findFirstExisting([
      join(home, "scoop", "shims", "ffmpeg.exe"),
      join(localAppData, "Microsoft", "WinGet", "Links", "ffmpeg.exe"),
      "C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe",
      ...getWinProgramFiles().map((p) => join(p, "ffmpeg", "bin", "ffmpeg.exe")),
    ]);
  }
  return findFirstExisting(["/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/snap/bin/ffmpeg"]);
}

/** Resolves `adb` binary path across macOS, Linux, and Windows, falling back to `"adb"`. */
export function resolveAdbPath(platform: NodeJS.Platform = process.platform): string {
  const envAdb = process.env.ADB_PATH?.trim();
  if (envAdb && existsSync(envAdb)) return envAdb;

  const fromPath = Bun.which("adb");
  if (fromPath && existsSync(fromPath)) return fromPath;

  const home = homedir();
  const scrcpyPath = resolveScrcpyPath(platform);
  const scrcpySiblingAdb = scrcpyPath
    ? [
        join(dirname(scrcpyPath), platform === "win32" ? "adb.exe" : "adb"),
        join(dirname(safeRealpath(scrcpyPath)), platform === "win32" ? "adb.exe" : "adb"),
      ]
    : [];

  if (platform === "darwin") {
    return (
      findFirstExisting([
        "/opt/homebrew/bin/adb",
        "/usr/local/bin/adb",
        join(home, "Library", "Android", "sdk", "platform-tools", "adb"),
        ...scrcpySiblingAdb,
      ]) || "adb"
    );
  }
  if (platform === "win32") {
    const localAppData = getWinLocalAppData();
    return (
      findFirstExisting([
        ...scrcpySiblingAdb,
        join(localAppData, "Android", "Sdk", "platform-tools", "adb.exe"),
        join(home, "scoop", "shims", "adb.exe"),
        join(localAppData, "Microsoft", "WinGet", "Links", "adb.exe"),
        "C:\\ProgramData\\chocolatey\\bin\\adb.exe",
      ]) || "adb"
    );
  }
  return (
    findFirstExisting([
      "/usr/bin/adb",
      "/usr/local/bin/adb",
      join(home, "Android", "Sdk", "platform-tools", "adb"),
      ...scrcpySiblingAdb,
    ]) || "adb"
  );
}

async function runVersionCmd(binPath: string, args: string[], timeoutMs = 4000): Promise<string> {
  if (!binPath) return "";
  try {
    const proc = Bun.spawn([binPath, ...args], { stdout: "pipe", stderr: "pipe" });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, timeoutMs);
    try {
      const [out, err] = await Promise.all([
        new Response(proc.stdout as ReadableStream).text(),
        new Response(proc.stderr as ReadableStream).text(),
        proc.exited,
      ]);
      return `${out}\n${err}`.trim();
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return "";
  }
}

/** Checks required runtime tools (`adb`, `scrcpy`, `scrcpy-server`, `ffmpeg`). */
export async function checkSystemDependencies(platform: NodeJS.Platform = process.platform): Promise<PreflightReport> {
  const adbPath = resolveAdbPath(platform);
  const { scrcpyPath, serverPath } = resolveScrcpyBinaries(platform);
  const ffmpegPath = resolveFfmpegPath(platform);

  const [adbOut, scrcpyOut, ffmpegOut] = await Promise.all([
    runVersionCmd(adbPath, ["version"]),
    scrcpyPath ? runVersionCmd(scrcpyPath, ["--version"]) : Promise.resolve(""),
    ffmpegPath ? runVersionCmd(ffmpegPath, ["-version"]) : Promise.resolve(""),
  ]);

  const adbVersionMatch = /Android Debug Bridge version\s+([0-9.]+)/i.exec(adbOut);
  const adbOk = Boolean(adbVersionMatch?.[1]);
  const scrcpyVersionMatch = /scrcpy\s+([0-9]+\.[0-9]+(?:\.[0-9]+)?)/i.exec(scrcpyOut);
  const scrcpyOk = Boolean(scrcpyPath && scrcpyVersionMatch?.[1]);
  const serverOk = Boolean(serverPath && existsSync(serverPath));
  const ffmpegVersionMatch = /ffmpeg version\s+([^\s]+)/i.exec(ffmpegOut);
  const ffmpegOk = Boolean(ffmpegPath && ffmpegVersionMatch?.[1]);

  const tools: ToolCheckItem[] = [
    {
      id: "adb",
      label: "ADB (Android Platform Tools)",
      ok: adbOk,
      path: adbOk ? adbPath : "",
      version: adbVersionMatch?.[1] ?? "",
      detail: adbOk ? undefined : "未检测到可用的 adb 命令，请安装 Android Platform Tools 并加入 PATH（或设置 ADB_PATH）",
    },
    {
      id: "scrcpy",
      label: "scrcpy",
      ok: scrcpyOk,
      path: scrcpyPath,
      version: scrcpyVersionMatch?.[1] ?? "",
      detail: scrcpyOk ? undefined : "未检测到 scrcpy，缺少它将无法提供高帧率实时投屏与原生触控",
    },
    {
      id: "scrcpy-server",
      label: "scrcpy-server",
      ok: serverOk,
      path: serverPath,
      version: scrcpyVersionMatch?.[1] ?? "",
      detail: serverOk
        ? undefined
        : "未定位到 scrcpy-server 文件（通常随 scrcpy 一同安装，也可通过环境变量 SCRCPY_SERVER_PATH 手动指定）",
    },
    {
      id: "ffmpeg",
      label: "ffmpeg",
      ok: ffmpegOk,
      path: ffmpegPath,
      version: ffmpegVersionMatch?.[1] ?? "",
      detail: ffmpegOk ? undefined : "未检测到 ffmpeg，缺少它将无法将 scrcpy 视频流抽帧供 VLM 看图与 MJPEG 回退",
    },
  ];

  const missing = tools.filter((t) => !t.ok).map((t) => t.id);
  return {
    ok: missing.length === 0,
    platform,
    tools,
    missing,
  };
}

export function formatPreflightReport(
  report: PreflightReport,
  platform: NodeJS.Platform = report.platform,
): string {
  const lines: string[] = [];
  lines.push("Phone ADB Agent 运行环境自检：");
  for (const tool of report.tools) {
    const tag = tool.ok ? "[OK]     " : "[MISSING]";
    const ver = tool.version ? ` v${tool.version}` : "";
    const loc = tool.path ? ` (${tool.path})` : "";
    lines.push(`  ${tag} ${tool.id.padEnd(14)}${ver}${loc}`);
    if (!tool.ok && tool.detail) {
      lines.push(`            -> ${tool.detail}`);
    }
  }

  if (!report.ok) {
    lines.push("");
    lines.push("缺少必需系统依赖，请先按当前系统执行安装后重新启动：");
    if (platform === "darwin") {
      lines.push("  macOS (Homebrew):");
      lines.push("    brew install android-platform-tools scrcpy ffmpeg");
    } else if (platform === "win32") {
      lines.push("  Windows (Scoop 推荐，自动配置 PATH):");
      lines.push("    scoop install adb scrcpy ffmpeg");
      lines.push("  或 Windows (Winget，安装后请重开终端):");
      lines.push("    winget install Google.PlatformTools Genymobile.scrcpy Gyan.FFmpeg");
    } else {
      lines.push("  Ubuntu / Debian:");
      lines.push("    sudo apt update && sudo apt install -y adb scrcpy ffmpeg");
      lines.push("  Arch Linux:");
      lines.push("    sudo pacman -S android-tools scrcpy ffmpeg");
      lines.push("  Fedora:");
      lines.push("    sudo dnf install -y android-tools scrcpy ffmpeg");
    }
    lines.push("");
    lines.push("如确认仅做无头/接口调试需临时跳过校验，可设置环境变量 ALLOW_MISSING_TOOLS=1 后重试。");
  }

  return lines.join("\n");
}

export async function runStartupPreflight(opts: { exitOnMissing?: boolean } = {}): Promise<PreflightReport> {
  const report = await checkSystemDependencies();
  const allowMissing =
    process.env.ALLOW_MISSING_TOOLS === "1" ||
    process.env.ALLOW_MISSING_TOOLS?.toLowerCase() === "true";

  if (report.ok) {
    const summary = report.tools
      .filter((t) => t.id !== "scrcpy-server")
      .map((t) => `${t.id} ${t.version}`)
      .join(" | ");
    console.log(`[preflight] 环境依赖就绪: ${summary}`);
    return report;
  }

  console.error(`\n${formatPreflightReport(report)}\n`);
  if (opts.exitOnMissing && !allowMissing) {
    process.exit(1);
  }
  return report;
}

if (import.meta.main) {
  const report = await checkSystemDependencies();
  console.log(formatPreflightReport(report));
  process.exit(report.ok ? 0 : 1);
}
