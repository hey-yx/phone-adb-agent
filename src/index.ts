import { existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import { Elysia } from "elysia";

import { ADBController, ADBError } from "./adb";
import { AgentManager } from "./agent-manager";
import { PROVIDER_PRESETS } from "./config";
import { AppDatabase } from "./db";
import { createAgentRoutes } from "./routes/agent";
import { createDeviceRoutes } from "./routes/devices";
import { createHistoryRoutes } from "./routes/history";
import { ScrcpyStreamManager } from "./scrcpy-stream";

const WEB_DIST_DIR = resolve(import.meta.dir, "../web/dist");

function serveFrontendAsset(pathname: string): Response | null {
  if (!existsSync(WEB_DIST_DIR)) return null;
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const fullPath = resolve(WEB_DIST_DIR, rel);
  if (fullPath !== WEB_DIST_DIR && !fullPath.startsWith(WEB_DIST_DIR + sep)) {
    return null;
  }
  if (!existsSync(fullPath)) return null;
  return new Response(Bun.file(fullPath), {
    headers: {
      "Cache-Control": rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    },
  });
}

export function createApp(db: AppDatabase, adb = new ADBController()) {
  db.closeStaleRuns();
  const scrcpy = new ScrcpyStreamManager(adb);
  const agentManager = new AgentManager(db, adb, scrcpy);

  return new Elysia()
    .onError(({ error, code, set }) => {
      if (error instanceof ADBError) {
        set.status = 400;
        return { detail: error.message };
      }
      if (code === "NOT_FOUND") {
        set.status = 404;
        return { detail: "接口不存在" };
      }
      const msg = error instanceof Error ? error.message : String(error);
      return { detail: msg };
    })
    .get("/", ({ set }) => {
      const built = serveFrontendAsset("/");
      if (built) return built;
      set.status = 503;
      return { detail: "前端尚未构建，请先运行 bun run build:web" };
    })
    .get("/assets/*", ({ params, set }) => {
      const res = serveFrontendAsset(`/assets/${params["*"] ?? ""}`);
      if (res) return res;
      set.status = 404;
      return { detail: "静态资源不存在" };
    })
    .get("/api/presets", () => Object.values(PROVIDER_PRESETS))
    .get("/api/system/capabilities", async () => ({
      ...(await scrcpy.getStatus()),
      has_env_api_key: Boolean(process.env.DASHSCOPE_API_KEY || process.env.OPENAI_API_KEY),
    }))
    .use(createDeviceRoutes(adb, db, scrcpy, agentManager))
    .use(createAgentRoutes(agentManager))
    .use(createHistoryRoutes(db))
    .onStop(async () => {
      agentManager.stop(undefined, true);
      await scrcpy.dispose();
    });
}

const defaultDbPath =
  process.env.PHONE_AGENT_DB ||
  (process.env.NODE_ENV === "test" || process.argv.some((a) => a === "test" || a.includes(".test."))
    ? ":memory:"
    : "data/phone-agent.db");

export const app = createApp(new AppDatabase(defaultDbPath));

if (import.meta.main) {
  let shuttingDown = false;
  const handleShutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    void app
      .stop(true)
      .catch(() => {})
      .finally(() => {
        process.exit(0);
      });
  };
  process.on("SIGINT", handleShutdown);
  process.on("SIGTERM", handleShutdown);
  app.listen(8765);
  console.log(`Phone ADB Agent (Elysia + Bun) running at http://127.0.0.1:${app.server?.port ?? 8765}`);
}
