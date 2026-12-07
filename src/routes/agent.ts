import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Elysia, t } from "elysia";
import sharp from "sharp";

import { resolveCommentReferenceImage } from "../agent";
import type { AgentManager } from "../agent-manager";

const profileUpdateSchema = t.Optional(
  t.Union([
    t.Null(),
    t.Object({
      enabled: t.Boolean(),
      update_avatar: t.Optional(t.Boolean()),
      update_nickname: t.Optional(t.Boolean()),
      avatar_mode: t.Optional(t.Union([t.Literal("pool"), t.Literal("api")])),
      avatar_provider: t.Optional(t.String()),
      avatar_custom_url: t.Optional(t.String()),
      avatar_custom_json_path: t.Optional(t.String()),
      avatar_group: t.Optional(t.String()),
      nickname_mode: t.Optional(t.Union([t.Literal("pool"), t.Literal("generate"), t.Literal("custom_api")])),
      nickname_style: t.Optional(t.String()),
      nickname_custom_url: t.Optional(t.String()),
      nickname_custom_json_path: t.Optional(t.String()),
      cleanup_avatar: t.Optional(t.Boolean()),
    }),
  ]),
);

export function createAgentRoutes(agentManager: AgentManager) {
  return new Elysia()
    .post(
      "/api/agent/start",
      async ({ body, set }) => {
        const res = await agentManager.start(body);
        if (!res.ok) {
          set.status = res.status;
          return { detail: res.detail };
        }
        return { status: "started", run_id: res.run_id };
      },
      {
        body: t.Object({
          serial: t.String(),
          task: t.String(),
          api_key: t.String(),
          base_url: t.String(),
          model: t.String(),
          max_steps: t.Number({ minimum: 1, maximum: 1000, default: 300 }),
          max_duration_sec: t.Number({ minimum: 0, maximum: 86400, default: 3600 }),
          max_same_screen: t.Number({ minimum: 0, maximum: 50, default: 4 }),
          max_consecutive_errors: t.Optional(t.Number({ minimum: 1, maximum: 20 })),
          max_repeat_actions: t.Optional(t.Number({ minimum: 0, maximum: 50 })),
          step_delay_sec: t.Number({ minimum: 0.2, maximum: 10, default: 1.0 }),
          confirm_sensitive_actions: t.Boolean({ default: true }),
          loop_mode: t.Optional(t.Union([t.Literal("once"), t.Literal("count"), t.Literal("infinite")])),
          target_rounds: t.Optional(t.Number({ minimum: 0, maximum: 100000 })),
          round_delay_sec: t.Optional(t.Number({ minimum: 0, maximum: 3600 })),
          rotate_ip_every: t.Optional(t.Number({ minimum: 0, maximum: 10000 })),
          use_scrcpy: t.Optional(t.Boolean()),
          use_ui_tree: t.Optional(t.Boolean()),
          vlm_max_side: t.Optional(t.Number({ minimum: 480, maximum: 1920 })),
          app_user_id: t.Optional(t.Union([t.Number({ minimum: 0, maximum: 99999 }), t.Null()])),
          memory_enabled: t.Optional(t.Boolean()),
          hybrid_mode: t.Optional(t.Boolean()),
          auto_push_comment_image: t.Optional(t.Boolean()),
          account_id: t.Optional(t.Union([t.String({ maxLength: 64 }), t.Null()])),
          reasoning_effort: t.Optional(
            t.Union([t.Literal(""), t.Literal("none"), t.Literal("low"), t.Literal("medium"), t.Literal("high")]),
          ),
          persona_id: t.Optional(t.Union([t.Number({ minimum: 1 }), t.Null()])),
          library_id: t.Optional(t.Union([t.Number({ minimum: 1 }), t.Null()])),
          comment_mode: t.Optional(
            t.Union([t.Literal(""), t.Literal("ai_only"), t.Literal("library_only"), t.Literal("hybrid")]),
          ),
          promo_intent: t.Optional(t.String()),
          collect_template_id: t.Optional(t.Union([t.Number({ minimum: 1 }), t.Null()])),
          collect_fields: t.Optional(
            t.Array(t.Union([t.String(), t.Object({ key: t.String(), label: t.String() })])),
          ),
          profile_update: profileUpdateSchema,
        }),
      },
    )
    .post(
      "/api/agent/stop",
      ({ body }) => {
        agentManager.stop(body?.serial, body?.all);
        return { status: "stop_requested" };
      },
      {
        body: t.Optional(
          t.Object({
            serial: t.Optional(t.String()),
            all: t.Optional(t.Boolean()),
          }),
        ),
      },
    )
    .post(
      "/api/agent/confirm",
      ({ body }) => {
        agentManager.confirm(body.approved, body.serial);
        return { status: "ok" };
      },
      {
        body: t.Object({
          approved: t.Boolean(),
          serial: t.Optional(t.String()),
        }),
      },
    )
    .get("/api/agent/state", ({ query }) => {
      return agentManager.getState(query.since, query.serial);
    })
    .post(
      "/api/agent/test-model",
      async ({ body, set }) => {
        const res = await agentManager.testModel(body);
        if (!res.ok) {
          set.status = 400;
          return { detail: res.detail };
        }
        return res;
      },
      {
        body: t.Object({
          api_key: t.String(),
          base_url: t.String(),
          model: t.String(),
        }),
      },
    )
    .get("/api/comment-image", () => {
      const info = resolveCommentReferenceImage();
      if (!info) return { exists: false, size: 0, updated_at: null };
      const st = statSync(info.path);
      return {
        exists: true,
        size: st.size,
        updated_at: st.mtime.toISOString(),
        url: `/api/comment-image/file?t=${Math.floor(st.mtimeMs)}`,
      };
    })
    .get("/api/comment-image/file", ({ set }) => {
      const info = resolveCommentReferenceImage();
      if (!info) {
        set.status = 404;
        return { detail: "尚未配置评论固定配图" };
      }
      const ext = info.path.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
      set.headers["Content-Type"] = ext;
      set.headers["Cache-Control"] = "no-store";
      return readFileSync(info.path);
    })
    .post(
      "/api/comment-image",
      async ({ body, set }) => {
        try {
          const trimmed = body.data_url.trim();
          if (trimmed.length > 10 * 1024 * 1024) {
            throw new Error("图片大小超过限制（最大约 7.5MB）");
          }
          const m = /^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/.exec(trimmed);
          const rawBuf = Buffer.from(m ? m[1]! : trimmed, "base64");
          if (rawBuf.length < 32) {
            throw new Error("图片数据过小或损坏");
          }
          const pngBuf = await sharp(rawBuf).png().toBuffer();
          const targetPath = resolve(process.cwd(), "data/comment-image.png");
          mkdirSync(dirname(targetPath), { recursive: true });
          writeFileSync(targetPath, pngBuf);
          const st = statSync(targetPath);
          return {
            exists: true,
            size: st.size,
            updated_at: st.mtime.toISOString(),
            url: `/api/comment-image/file?t=${Math.floor(st.mtimeMs)}`,
          };
        } catch (err) {
          set.status = 400;
          return { detail: err instanceof Error ? err.message : String(err) };
        }
      },
      {
        body: t.Object({
          data_url: t.String(),
        }),
      },
    )
    .delete("/api/comment-image", () => {
      for (const ext of ["png", "jpg", "jpeg"]) {
        const p = resolve(process.cwd(), `data/comment-image.${ext}`);
        if (existsSync(p)) {
          unlinkSync(p);
        }
      }
      return { exists: false };
    });
}
