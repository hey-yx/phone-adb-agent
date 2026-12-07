import { existsSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { Elysia, t } from "elysia";

import { ADBController, ADBError } from "./adb";
import { AgentManager } from "./agent-manager";
import { AppDatabase } from "./db";
import { discoverPresets, probeModelEndpoint } from "./local-presets";
import { runStartupPreflight } from "./preflight";
import { createAgentRoutes } from "./routes/agent";
import { createCollectTemplateRoutes } from "./routes/collect-templates";
import { createDeviceRoutes } from "./routes/devices";
import { createHistoryRoutes } from "./routes/history";
import { createPersonasRoutes } from "./routes/personas";
import { createProfileAssetsRoutes, ensureDefaultProfileAssets } from "./routes/profile-assets";
import { ScrcpyStreamManager } from "./scrcpy-stream";

const WEB_DIST_DIR = resolve(import.meta.dir, "../web/dist");
const DOCS_DIST_DIR = resolve(import.meta.dir, "../docs/.vitepress/dist");

const ROOT_ICON_CONTENT_TYPES: Record<string, string> = {
  "/favicon.svg": "image/svg+xml; charset=utf-8",
  "/favicon.ico": "image/x-icon",
  "/favicon-32x32.png": "image/png",
  "/apple-touch-icon.png": "image/png",
  "/logo.svg": "image/svg+xml; charset=utf-8",
  "/og-cover.png": "image/png",
};

const DOCS_EXT_CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".woff2": "font/woff2",
};

function serveFrontendAsset(pathname: string): Response | null {
  if (!existsSync(WEB_DIST_DIR)) return null;
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const fullPath = resolve(WEB_DIST_DIR, rel);
  if (fullPath !== WEB_DIST_DIR && !fullPath.startsWith(WEB_DIST_DIR + sep)) {
    return null;
  }
  if (!existsSync(fullPath)) return null;
  const headers: Record<string, string> = {
    "Cache-Control": rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache",
  };
  const explicitContentType = ROOT_ICON_CONTENT_TYPES[pathname];
  if (explicitContentType) {
    headers["Content-Type"] = explicitContentType;
  }
  return new Response(Bun.file(fullPath), { headers });
}

function serveDocsAsset(pathname: string): Response | null {
  if (!existsSync(DOCS_DIST_DIR)) return null;
  const stripped = pathname.replace(/^\/docs\/?/, "").replace(/\/+$/, "");
  const candidates = stripped
    ? [stripped, `${stripped}/index.html`, `${stripped}.html`]
    : ["index.html"];

  for (const rel of candidates) {
    const fullPath = resolve(DOCS_DIST_DIR, rel);
    if (fullPath !== DOCS_DIST_DIR && !fullPath.startsWith(DOCS_DIST_DIR + sep)) {
      continue;
    }
    if (!existsSync(fullPath)) continue;
    try {
      if (statSync(fullPath).isDirectory()) continue;
    } catch {
      continue;
    }
    const isImmutable = rel.startsWith("assets/");
    const extMatch = rel.match(/(\.[a-z0-9]+)$/i);
    const ext = extMatch ? extMatch[1]!.toLowerCase() : "";
    const headers: Record<string, string> = {
      "Cache-Control": isImmutable ? "public, max-age=31536000, immutable" : "no-cache",
    };
    const contentType = DOCS_EXT_CONTENT_TYPES[ext];
    if (contentType) {
      headers["Content-Type"] = contentType;
    }
    return new Response(Bun.file(fullPath), { headers });
  }
  return null;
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
    .get("/favicon.svg", ({ set }) => {
      const res = serveFrontendAsset("/favicon.svg");
      if (res) return res;
      set.status = 404;
      return { detail: "静态资源不存在" };
    })
    .get("/favicon.ico", ({ set }) => {
      const res = serveFrontendAsset("/favicon.ico");
      if (res) return res;
      set.status = 404;
      return { detail: "静态资源不存在" };
    })
    .get("/favicon-32x32.png", ({ set }) => {
      const res = serveFrontendAsset("/favicon-32x32.png");
      if (res) return res;
      set.status = 404;
      return { detail: "静态资源不存在" };
    })
    .get("/apple-touch-icon.png", ({ set }) => {
      const res = serveFrontendAsset("/apple-touch-icon.png");
      if (res) return res;
      set.status = 404;
      return { detail: "静态资源不存在" };
    })
    .get("/logo.svg", ({ set }) => {
      const res = serveFrontendAsset("/logo.svg");
      if (res) return res;
      set.status = 404;
      return { detail: "静态资源不存在" };
    })
    .get("/og-cover.png", ({ set }) => {
      const res = serveFrontendAsset("/og-cover.png");
      if (res) return res;
      set.status = 404;
      return { detail: "静态资源不存在" };
    })
    .get("/docs/go-console", ({ redirect }) => redirect("/", 302))
    .get("/docs", ({ request, redirect, set }) => {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/docs") {
        return redirect("/docs/", 302);
      }
      const res = serveDocsAsset("/docs/");
      if (res) return res;
      set.status = 503;
      return { detail: "教程文档尚未构建，请先运行 bun run build:docs" };
    })
    .get("/docs/", ({ set }) => {
      const res = serveDocsAsset("/docs/");
      if (res) return res;
      set.status = 503;
      return { detail: "教程文档尚未构建，请先运行 bun run build:docs" };
    })
    .get("/docs/*", ({ params, set }) => {
      const res = serveDocsAsset(`/docs/${params["*"] ?? ""}`);
      if (res) return res;
      const notFound = serveDocsAsset("/docs/404.html");
      set.status = 404;
      if (notFound) {
        return new Response(notFound.body, {
          status: 404,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
      return { detail: "文档页面不存在" };
    })
    .get("/api/presets", ({ query, request }) => {
      const refresh = query.refresh === "1" || query.refresh === "true";
      let selfPort: number | undefined;
      try {
        const p = Number(new URL(request.url).port);
        if (Number.isInteger(p) && p > 0) selfPort = p;
      } catch {
        // ignore
      }
      return discoverPresets({ refresh, selfPort });
    })
    .post(
      "/api/presets/probe",
      async ({ body, set }) => {
        const res = await probeModelEndpoint(body.base_url, {
          apiKey: body.api_key,
          timeoutMs: 3500,
        });
        if (!res.ok) {
          set.status = 400;
          return { detail: res.detail || "探测接口失败" };
        }
        return res;
      },
      {
        body: t.Object({
          base_url: t.String(),
          api_key: t.Optional(t.String()),
        }),
      },
    )
    .get("/api/system/capabilities", async () => ({
      ...(await scrcpy.getStatus()),
      has_env_api_key: Boolean(
        process.env.VLM_API_KEY ||
          process.env.DASHSCOPE_API_KEY ||
          process.env.OPENAI_API_KEY ||
          process.env.ZHIPU_API_KEY ||
          process.env.BIGMODEL_API_KEY ||
          process.env.ZHIPUAI_API_KEY,
      ),
    }))
    .get("/api/preferences", () => ({
      preferences: db.getUiPreferences(),
    }))
    .put(
      "/api/preferences",
      ({ body }) => ({
        ok: true,
        preferences: db.saveUiPreferences(body.preferences),
      }),
      {
        body: t.Object({
          preferences: t.Record(t.String(), t.Unknown()),
        }),
      },
    )
    .use(createDeviceRoutes(adb, db, scrcpy, agentManager))
    .use(createAgentRoutes(agentManager))
    .use(createHistoryRoutes(db))
    .use(createCollectTemplateRoutes(db))
    .use(createPersonasRoutes(db))
    .use(createProfileAssetsRoutes(db))
    .onStop(async () => {
      await agentManager.stopAndWait(undefined, true, 4000);
      await scrcpy.dispose();
    });
}

const defaultDbPath =
  process.env.PHONE_AGENT_DB ||
  (process.env.NODE_ENV === "test" || process.argv.some((a) => a === "test" || a.includes(".test."))
    ? ":memory:"
    : "data/phone-agent.db");

const defaultDb = new AppDatabase(defaultDbPath);
export const app = createApp(defaultDb);

if (import.meta.main) {
  if (process.env.SKIP_STARTUP_PREFLIGHT !== "1") {
    await runStartupPreflight({ exitOnMissing: true });
  }
  const initAssets = await ensureDefaultProfileAssets(defaultDb);
  if (initAssets.avatarsAdded > 0 || initAssets.nicknamesAdded > 0) {
    console.log(
      `[profile-assets] Initialized empty pools: avatars=${initAssets.avatarsAdded}, nicknames=${initAssets.nicknamesAdded}`,
    );
  }
  const listenHost = (process.env.HOST || "127.0.0.1").trim() || "127.0.0.1";
  const listenPort = Number(process.env.PORT || 8765) || 8765;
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
  app.listen({ hostname: listenHost, port: listenPort });
  console.log(`Phone ADB Agent (Elysia + Bun) running at http://${listenHost}:${app.server?.port ?? listenPort}`);
}
