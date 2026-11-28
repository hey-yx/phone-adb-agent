import { Elysia, t } from "elysia";

import type { AppDatabase } from "../db";
import { parseBulkCommentLines } from "../personas";
import { parsePositiveIntId } from "../utils";

const commentModeSchema = t.Union([t.Literal("ai_only"), t.Literal("library_only"), t.Literal("hybrid")]);

const personaBodySchema = t.Object({
  name: t.String(),
  role_tag: t.Optional(t.String()),
  description: t.Optional(t.String()),
  tone_style: t.Optional(t.String()),
  comment_rules: t.Optional(t.String()),
  default_intent: t.Optional(t.String()),
  default_comment_mode: t.Optional(commentModeSchema),
  default_library_id: t.Optional(t.Union([t.Number({ minimum: 1 }), t.Null()])),
});

const libraryBodySchema = t.Object({
  name: t.String(),
  description: t.Optional(t.String()),
  persona_id: t.Optional(t.Union([t.Number({ minimum: 1 }), t.Null()])),
});

export function createPersonasRoutes(db: AppDatabase) {
  return new Elysia()
    .get("/api/personas", () => ({
      personas: db.listPersonas(),
    }))
    .post(
      "/api/personas",
      ({ body, set }) => {
        if (!body.name.trim()) {
          set.status = 400;
          return { detail: "人物风格名称不能为空" };
        }
        const persona = db.createPersona(body);
        return { persona };
      },
      { body: personaBodySchema },
    )
    .put(
      "/api/personas/:id",
      ({ params, body, set }) => {
        const id = parsePositiveIntId(params.id);
        if (id === null) {
          set.status = 400;
          return { detail: "无效的人物风格 ID" };
        }
        if (!body.name.trim()) {
          set.status = 400;
          return { detail: "人物风格名称不能为空" };
        }
        const updated = db.updatePersona(id, body);
        if (!updated) {
          set.status = 404;
          return { detail: "未找到该人物风格" };
        }
        return { persona: updated };
      },
      { body: personaBodySchema },
    )
    .delete("/api/personas/:id", ({ params, set }) => {
      const id = parsePositiveIntId(params.id);
      if (id === null) {
        set.status = 400;
        return { detail: "无效的人物风格 ID" };
      }
      if (!db.deletePersona(id)) {
        set.status = 404;
        return { detail: "未找到该人物风格" };
      }
      return { status: "deleted" };
    })
    .post("/api/personas/seed-defaults", () => {
      const summary = db.seedDefaultPersonas();
      return {
        ...summary,
        personas: db.listPersonas(),
        libraries: db.listCommentLibraries(),
      };
    })
    .get("/api/comment-libraries", () => ({
      libraries: db.listCommentLibraries(),
    }))
    .post(
      "/api/comment-libraries",
      ({ body, set }) => {
        if (!body.name.trim()) {
          set.status = 400;
          return { detail: "内容库名称不能为空" };
        }
        if (body.persona_id !== undefined && body.persona_id !== null && !db.getPersona(body.persona_id)) {
          set.status = 400;
          return { detail: "关联的人物风格不存在" };
        }
        const library = db.createCommentLibrary(body);
        return { library };
      },
      { body: libraryBodySchema },
    )
    .put(
      "/api/comment-libraries/:id",
      ({ params, body, set }) => {
        const id = parsePositiveIntId(params.id);
        if (id === null) {
          set.status = 400;
          return { detail: "无效的内容库 ID" };
        }
        if (!body.name.trim()) {
          set.status = 400;
          return { detail: "内容库名称不能为空" };
        }
        if (body.persona_id !== undefined && body.persona_id !== null && !db.getPersona(body.persona_id)) {
          set.status = 400;
          return { detail: "关联的人物风格不存在" };
        }
        const updated = db.updateCommentLibrary(id, body);
        if (!updated) {
          set.status = 404;
          return { detail: "未找到该内容库" };
        }
        return { library: updated };
      },
      { body: libraryBodySchema },
    )
    .delete("/api/comment-libraries/:id", ({ params, set }) => {
      const id = parsePositiveIntId(params.id);
      if (id === null) {
        set.status = 400;
        return { detail: "无效的内容库 ID" };
      }
      if (!db.deleteCommentLibrary(id)) {
        set.status = 404;
        return { detail: "未找到该内容库" };
      }
      return { status: "deleted" };
    })
    .get("/api/comment-libraries/:id/items", ({ params, set }) => {
      const id = parsePositiveIntId(params.id);
      if (id === null) {
        set.status = 400;
        return { detail: "无效的内容库 ID" };
      }
      const library = db.getCommentLibrary(id);
      if (!library) {
        set.status = 404;
        return { detail: "未找到该内容库" };
      }
      return {
        library,
        items: db.listCommentItems(id),
      };
    })
    .post(
      "/api/comment-libraries/:id/items",
      ({ params, body, set }) => {
        const id = parsePositiveIntId(params.id);
        if (id === null) {
          set.status = 400;
          return { detail: "无效的内容库 ID" };
        }
        if (!db.getCommentLibrary(id)) {
          set.status = 404;
          return { detail: "未找到该内容库" };
        }

        if (typeof body.bulk_text === "string" && body.bulk_text.trim()) {
          const parsed = parseBulkCommentLines(body.bulk_text, body.scene_tag ?? "");
          if (parsed.length === 0) {
            set.status = 400;
            return { detail: "未解析出有效的评论条目" };
          }
          const created = db.createCommentItemsBulk(id, parsed);
          return { items: created, created_count: created.length };
        }

        if (Array.isArray(body.items) && body.items.length > 0) {
          const created = db.createCommentItemsBulk(id, body.items);
          if (created.length === 0) {
            set.status = 400;
            return { detail: "请提供至少一条非空评论内容" };
          }
          return { items: created, created_count: created.length };
        }

        const content = (body.content ?? "").trim();
        if (!content) {
          set.status = 400;
          return { detail: "评论内容不能为空" };
        }
        const item = db.createCommentItem({
          library_id: id,
          content,
          scene_tag: body.scene_tag,
          weight: body.weight,
          enabled: body.enabled,
        });
        return { items: [item], created_count: 1 };
      },
      {
        body: t.Object({
          content: t.Optional(t.String()),
          scene_tag: t.Optional(t.String()),
          weight: t.Optional(t.Number({ minimum: 1, maximum: 10 })),
          enabled: t.Optional(t.Boolean()),
          bulk_text: t.Optional(t.String()),
          items: t.Optional(
            t.Array(
              t.Object({
                content: t.String(),
                scene_tag: t.Optional(t.String()),
                weight: t.Optional(t.Number({ minimum: 1, maximum: 10 })),
                enabled: t.Optional(t.Boolean()),
              }),
            ),
          ),
        }),
      },
    )
    .post("/api/comment-libraries/:id/items/reset-usage", ({ params, set }) => {
      const id = parsePositiveIntId(params.id);
      if (id === null) {
        set.status = 400;
        return { detail: "无效的内容库 ID" };
      }
      if (!db.getCommentLibrary(id)) {
        set.status = 404;
        return { detail: "未找到该内容库" };
      }
      db.resetLibraryUsage(id);
      return { status: "ok", items: db.listCommentItems(id) };
    })
    .put(
      "/api/comment-items/:id",
      ({ params, body, set }) => {
        const id = parsePositiveIntId(params.id);
        if (id === null) {
          set.status = 400;
          return { detail: "无效的条目 ID" };
        }
        if (body.content !== undefined && !body.content.trim()) {
          set.status = 400;
          return { detail: "评论内容不能为空" };
        }
        const updated = db.updateCommentItem(id, body);
        if (!updated) {
          set.status = 404;
          return { detail: "未找到该评论条目" };
        }
        return { item: updated };
      },
      {
        body: t.Object({
          content: t.Optional(t.String()),
          scene_tag: t.Optional(t.String()),
          weight: t.Optional(t.Number({ minimum: 1, maximum: 10 })),
          enabled: t.Optional(t.Boolean()),
        }),
      },
    )
    .delete("/api/comment-items/:id", ({ params, set }) => {
      const id = parsePositiveIntId(params.id);
      if (id === null) {
        set.status = 400;
        return { detail: "无效的条目 ID" };
      }
      if (!db.deleteCommentItem(id)) {
        set.status = 404;
        return { detail: "未找到该评论条目" };
      }
      return { status: "deleted" };
    });
}
