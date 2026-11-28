import { runStartupPreflight } from "../src/preflight";

const backendPort = Number(process.env.PORT || 8765) || 8765;

await runStartupPreflight({ exitOnMissing: true });

console.log("[dev] 正在同时启动后端服务 (Elysia) 与前端开发服务 (Vite HMR)...");
console.log(`[dev] 浏览器访问（推荐，热更新）: http://127.0.0.1:5173`);
console.log(`[dev] 后端 API 地址:             http://127.0.0.1:${backendPort}\n`);

const bunBin = process.execPath;
const children: Bun.Subprocess[] = [];
let shuttingDown = false;

function stopAll(exitCode = 0): void {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    try {
      child.kill();
    } catch {
      // ignore
    }
  }
  setTimeout(() => process.exit(exitCode), 150);
}

process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));

const backend = Bun.spawn([bunBin, "--watch", "run", "src/index.ts"], {
  stdout: "inherit",
  stderr: "inherit",
  stdin: "inherit",
  env: {
    ...process.env,
    SKIP_STARTUP_PREFLIGHT: "1",
    PORT: String(backendPort),
  },
});
children.push(backend);

const frontend = Bun.spawn([bunBin, "x", "vite", "--config", "web/vite.config.ts"], {
  stdout: "inherit",
  stderr: "inherit",
  stdin: "inherit",
  env: {
    ...process.env,
  },
});
children.push(frontend);

const firstExit = await Promise.race([
  backend.exited.then((code) => ({ name: "backend", code })),
  frontend.exited.then((code) => ({ name: "frontend", code })),
]);

if (!shuttingDown) {
  console.error(`[dev] ${firstExit.name} 进程已退出 (code=${firstExit.code})，正在停止其余服务...`);
  stopAll(firstExit.code === 0 ? 0 : 1);
}
