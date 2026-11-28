import { Elysia, t } from "elysia";

import { normalizeCollectFieldSpecs } from "../agent";
import type { AppDatabase } from "../db";
import { parsePositiveIntId } from "../utils";

const collectFieldItemSchema = t.Union([
  t.String(),
  t.Object({
    key: t.String(),
    label: t.String(),
  }),
]);

const collectTemplateBodySchema = t.Object({
  name: t.String(),
  description: t.Optional(t.String()),
  fields: t.Array(collectFieldItemSchema),
});

export function createCollectTemplateRoutes(db: AppDatabase) {
  return new Elysia()
    .get("/api/collect-templates", () => ({
      templates: db.listCollectionTemplates(),
    }))
    .post(
      "/api/collect-templates",
      ({ body, set }) => {
        if (!body.name.trim()) {
          set.status = 400;
          return { detail: "采集模板名称不能为空" };
        }
        const fields = normalizeCollectFieldSpecs(body.fields);
        if (fields.length === 0) {
          set.status = 400;
          return { detail: "请至少配置一个采集字段（英文属性名）" };
        }
        const template = db.createCollectionTemplate({
          name: body.name,
          description: body.description,
          fields,
        });
        return { template };
      },
      { body: collectTemplateBodySchema },
    )
    .put(
      "/api/collect-templates/:id",
      ({ params, body, set }) => {
        const id = parsePositiveIntId(params.id);
        if (id === null) {
          set.status = 400;
          return { detail: "无效的采集模板 ID" };
        }
        if (!body.name.trim()) {
          set.status = 400;
          return { detail: "采集模板名称不能为空" };
        }
        const fields = normalizeCollectFieldSpecs(body.fields);
        if (fields.length === 0) {
          set.status = 400;
          return { detail: "请至少配置一个采集字段（英文属性名）" };
        }
        const updated = db.updateCollectionTemplate(id, {
          name: body.name,
          description: body.description,
          fields,
        });
        if (!updated) {
          set.status = 404;
          return { detail: "未找到该采集模板" };
        }
        return { template: updated };
      },
      { body: collectTemplateBodySchema },
    )
    .delete("/api/collect-templates/:id", ({ params, set }) => {
      const id = parsePositiveIntId(params.id);
      if (id === null) {
        set.status = 400;
        return { detail: "无效的采集模板 ID" };
      }
      if (!db.deleteCollectionTemplate(id)) {
        set.status = 404;
        return { detail: "未找到该采集模板" };
      }
      return { status: "deleted" };
    })
    .post("/api/collect-templates/seed-defaults", () => {
      const summary = db.seedDefaultCollectionTemplates();
      return {
        ...summary,
        templates: db.listCollectionTemplates(),
      };
    });
}
