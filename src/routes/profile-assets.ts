import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Elysia, t } from "elysia";

import type { AppDatabase } from "../db";
import {
  AVATAR_PROVIDERS,
  type AvatarProviderId,
  detectSystemProxy,
  fetchAvatarBuffer,
  fetchNicknameFromCustomApi,
  generateNicknames,
  generateNicknamesWithAI,
  getAvatarProviderPreviewSvg,
  NICKNAME_STYLES,
  normalizeAvatarJpeg,
  normalizeAvatarProvider,
  normalizeNicknameStyle,
  resolveAvatarFilePath,
  writeAvatarFile,
} from "../profile-assets";
import { parsePositiveIntId } from "../utils";

const DEFAULT_DICEBEAR_SEED_PROVIDERS: Array<{ provider: AvatarProviderId; label: string }> = [
  { provider: "dicebear_lorelei", label: "DiceBear·Umami 1" },
  { provider: "dicebear_lorelei", label: "DiceBear·Umami 2" },
  { provider: "dicebear_lorelei", label: "DiceBear·Umami 3" },
  { provider: "dicebear_lorelei", label: "DiceBear·Umami 4" },
  { provider: "dicebear_lorelei", label: "DiceBear·Umami 5" },
  { provider: "dicebear_lorelei", label: "DiceBear·Umami 6" },
];

export const DEFAULT_INIT_AVATAR_COUNT = 30;
export const DEFAULT_INIT_NICKNAME_COUNT = 64;

interface DefaultProfileAssetsBundle {
  avatars?: Array<{
    filename: string;
    source?: string;
    group_name?: string;
    label?: string;
    enabled?: number;
  }>;
  nicknames?: Array<{
    nickname: string;
    style?: string;
    source?: string;
    enabled?: number;
  }>;
}

function loadDefaultProfileAssetsBundle(): {
  dir: string;
  bundle: DefaultProfileAssetsBundle | null;
} {
  const dir = resolve(process.cwd(), "assets/default-profile-assets");
  const jsonPath = resolve(dir, "defaults.json");
  if (!existsSync(jsonPath)) {
    return { dir, bundle: null };
  }
  try {
    const raw = readFileSync(jsonPath, "utf-8");
    return { dir, bundle: JSON.parse(raw) as DefaultProfileAssetsBundle };
  } catch {
    return { dir, bundle: null };
  }
}

export async function ensureDefaultProfileAssets(
  db: AppDatabase,
  opts: { avatarCount?: number; nicknameCount?: number } = {},
): Promise<{ avatarsAdded: number; nicknamesAdded: number }> {
  let avatarsAdded = 0;
  let nicknamesAdded = 0;
  const { dir: defaultsDir, bundle } = loadDefaultProfileAssetsBundle();

  if (db.listProfileAvatars().length === 0) {
    const targetCount = Math.max(1, Math.round(opts.avatarCount ?? DEFAULT_INIT_AVATAR_COUNT));
    const presetAvatars = (bundle?.avatars ?? []).slice(0, targetCount);

    for (const item of presetAvatars) {
      const srcPath = resolve(defaultsDir, "avatars", item.filename);
      if (!existsSync(srcPath)) continue;
      const buf = readFileSync(srcPath);
      writeAvatarFile(item.filename, buf);
      db.createProfileAvatar({
        filename: item.filename,
        source: item.source || "dicebear_lorelei",
        group_name: item.group_name || "",
        label: item.label || "",
        enabled: item.enabled !== 0,
      });
      avatarsAdded++;
    }

    if (avatarsAdded < targetCount) {
      const provider: AvatarProviderId = "dicebear_lorelei";
      const remaining = targetCount - avatarsAdded;
      for (let i = 0; i < remaining; i++) {
        const seed = `${provider}-init-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`;
        const fetched = await fetchAvatarBuffer(provider, { seed });
        const jpgBuf = await normalizeAvatarJpeg(fetched.buffer, { jitter: false });
        const filename = `av_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}.jpg`;
        writeAvatarFile(filename, jpgBuf);
        db.createProfileAvatar({
          filename,
          source: provider,
          group_name: "",
          label: `db:lorelei #${i + 1}`,
        });
        avatarsAdded++;
      }
    }
  }

  if (db.listProfileNicknames().length === 0) {
    const targetCount = Math.max(1, Math.round(opts.nicknameCount ?? DEFAULT_INIT_NICKNAME_COUNT));
    const presetNicknames = (bundle?.nicknames ?? []).slice(0, targetCount);

    if (presetNicknames.length > 0) {
      const res = db.createProfileNicknamesBulk(
        presetNicknames.map((n) => ({
          nickname: n.nickname,
          style: n.style || "mixed",
          source: n.source || "generator",
          enabled: n.enabled !== 0,
        })),
      );
      nicknamesAdded = res.added;
    }

    if (nicknamesAdded === 0) {
      const generated = generateNicknames("mixed", targetCount);
      const res = db.createProfileNicknamesBulk(
        generated.map((g) => ({
          nickname: g.nickname,
          style: g.style,
          source: "generator",
        })),
      );
      nicknamesAdded = res.added;
    }
  }

  return { avatarsAdded, nicknamesAdded };
}

export function createProfileAssetsRoutes(db: AppDatabase) {
  return new Elysia()
    .get("/api/profile-assets/meta", () => ({
      avatar_providers: AVATAR_PROVIDERS,
      nickname_styles: NICKNAME_STYLES,
    }))
    .get("/api/profile-assets/providers/:id/preview", ({ params, set }) => {
      const id = params.id.trim();
      if (!AVATAR_PROVIDERS.some((p) => p.id === id)) {
        set.status = 400;
        return { detail: "无效的头像源 ID" };
      }
      const svg = getAvatarProviderPreviewSvg(id as AvatarProviderId);
      return new Response(svg, {
        headers: {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "public, max-age=86400",
        },
      });
    })
    .get("/api/profile-assets/network-status", ({ query }) => {
      const refresh = query.refresh === "1" || query.refresh === "true";
      return detectSystemProxy({ refresh });
    })
    .get("/api/profile-assets/avatars", ({ query }) => {
      const groupName = typeof query.group === "string" ? query.group : undefined;
      return {
        avatars: db.listProfileAvatars(groupName),
      };
    })
    .get("/api/profile-assets/avatars/:id/file", ({ params, set }) => {
      const id = parsePositiveIntId(params.id);
      if (id === null) {
        set.status = 400;
        return { detail: "无效的头像 ID" };
      }
      const record = db.getProfileAvatar(id);
      if (!record) {
        set.status = 404;
        return { detail: "未找到该头像记录" };
      }
      const filePath = resolveAvatarFilePath(record.filename);
      if (!filePath || !existsSync(filePath)) {
        set.status = 404;
        return { detail: "头像文件不存在" };
      }
      return new Response(Bun.file(filePath), {
        headers: {
          "Content-Type": "image/jpeg",
          "Cache-Control": "public, max-age=86400",
        },
      });
    })
    .post(
      "/api/profile-assets/avatars/fetch",
      async ({ body, set }) => {
        const provider = normalizeAvatarProvider(body.provider);
        const providerMeta = AVATAR_PROVIDERS.find((p) => p.id === provider);
        const requiresNetwork = providerMeta?.requires_network ?? false;
        const maxAllowed = requiresNetwork ? 24 : 256;
        const count = Math.min(maxAllowed, Math.max(1, Math.round(body.count ?? (requiresNetwork ? 24 : 32))));
        const groupName = (body.group_name ?? "").trim();
        const customUrl = (body.custom_url ?? "").trim();
        const customJsonPath = (body.custom_json_path ?? "").trim();

        if (provider === "custom_api" && !/^https?:\/\/\S+$/i.test(customUrl)) {
          set.status = 400;
          return { detail: "自定义头像 API 地址无效，请填写 http/https 链接" };
        }

        const created: ReturnType<AppDatabase["createProfileAvatar"]>[] = [];
        let fallbackCount = 0;
        const errors: string[] = [];

        if (!requiresNetwork) {
          for (let i = 0; i < count; i++) {
            try {
              const seed = `${provider}-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`;
              const fetched = await fetchAvatarBuffer(provider, {
                seed,
                customUrl,
                customJsonPath,
              });
              const jpgBuf = await normalizeAvatarJpeg(fetched.buffer, { jitter: false });
              const filename = `av_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`;
              writeAvatarFile(filename, jpgBuf);
              created.push(
                db.createProfileAvatar({
                  filename,
                  source: provider,
                  group_name: groupName,
                  label: provider === "dicebear_lorelei" ? `Umami #${i + 1}` : `${provider} #${i + 1}`,
                }),
              );
            } catch (err) {
              errors.push(err instanceof Error ? err.message : String(err));
            }
          }
        } else {
          let nextIdx = 0;
          let consecutiveFailures = 0;
          let abortedEarly = false;
          const workerCount = Math.min(4, count);

          const worker = async () => {
            while (!abortedEarly) {
              const i = nextIdx++;
              if (i >= count) break;
              try {
                const seed = `${provider}-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`;
                const fetched = await fetchAvatarBuffer(provider, {
                  seed,
                  customUrl,
                  customJsonPath,
                });
                if (fetched.usedFallback) {
                  fallbackCount++;
                  consecutiveFailures++;
                  if (consecutiveFailures >= 2) abortedEarly = true;
                } else {
                  consecutiveFailures = 0;
                }
                const jpgBuf = await normalizeAvatarJpeg(fetched.buffer, { jitter: false });
                const filename = `av_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}.jpg`;
                writeAvatarFile(filename, jpgBuf);
                created.push(
                  db.createProfileAvatar({
                    filename,
                    source: fetched.usedFallback ? `${provider}:fallback` : provider,
                    group_name: groupName,
                    label: `${provider} #${i + 1}`,
                  }),
                );
              } catch (err) {
                errors.push(err instanceof Error ? err.message : String(err));
                consecutiveFailures++;
                if (consecutiveFailures >= 2) abortedEarly = true;
              }
            }
          };

          await Promise.all(Array.from({ length: workerCount }, () => worker()));

          if (created.length === 0) {
            set.status = 400;
            return { detail: errors[0] || "拉取头像失败" };
          }

          if (!body.append) {
            db.clearGeneratedProfileAvatars(created.map((c) => c.id));
          }

          return {
            added: created.length,
            fallback_count: fallbackCount,
            aborted_early: abortedEarly,
            avatars: created,
          };
        }

        if (created.length === 0) {
          set.status = 400;
          return { detail: errors[0] || "拉取头像失败" };
        }

        if (!body.append) {
          db.clearGeneratedProfileAvatars(created.map((c) => c.id));
        }

        return {
          added: created.length,
          fallback_count: fallbackCount,
          aborted_early: false,
          avatars: created,
        };
      },
      {
        body: t.Object({
          provider: t.Optional(t.String()),
          count: t.Optional(t.Number({ minimum: 1, maximum: 256 })),
          group_name: t.Optional(t.String()),
          custom_url: t.Optional(t.String()),
          custom_json_path: t.Optional(t.String()),
          append: t.Optional(t.Boolean()),
        }),
      },
    )
    .post(
      "/api/profile-assets/avatars/upload",
      async ({ body, set }) => {
        const groupName = (body.group_name ?? "").trim();
        const created = [];
        const errors: string[] = [];

        for (const item of body.items.slice(0, 30)) {
          try {
            const trimmedUrl = item.data_url.trim();
            if (trimmedUrl.length > 10 * 1024 * 1024) {
              throw new Error("单张图片大小超过限制（最大约 7.5MB）");
            }
            const m = /^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/.exec(trimmedUrl);
            const base64 = m ? m[1]! : trimmedUrl;
            const rawBuf = Buffer.from(base64, "base64");
            if (rawBuf.length < 32) {
              throw new Error("图片数据过小或损坏");
            }
            if (rawBuf.length > 8 * 1024 * 1024) {
              throw new Error("图片解码后体积超过 8MB 上限");
            }
            const jpgBuf = await normalizeAvatarJpeg(rawBuf, { jitter: false });
            const filename = `av_up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`;
            writeAvatarFile(filename, jpgBuf);
            const record = db.createProfileAvatar({
              filename,
              source: "upload",
              group_name: groupName,
              label: (item.label ?? "").trim() || "本地上传",
            });
            created.push(record);
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
          }
        }

        if (created.length === 0) {
          set.status = 400;
          return { detail: errors[0] || "未解析到有效图片文件" };
        }

        return {
          added: created.length,
          avatars: created,
        };
      },
      {
        body: t.Object({
          group_name: t.Optional(t.String()),
          items: t.Array(
            t.Object({
              data_url: t.String(),
              label: t.Optional(t.String()),
            }),
          ),
        }),
      },
    )
    .post("/api/profile-assets/avatars/seed-defaults", async () => {
      const created = [];
      let fallbackCount = 0;
      for (let i = 0; i < DEFAULT_DICEBEAR_SEED_PROVIDERS.length; i++) {
        const spec = DEFAULT_DICEBEAR_SEED_PROVIDERS[i]!;
        const seed = `dicebear-seed-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
        const fetched = await fetchAvatarBuffer(spec.provider, { seed });
        if (fetched.usedFallback) fallbackCount++;
        const jpgBuf = await normalizeAvatarJpeg(fetched.buffer, { jitter: false });
        const filename = `av_umami_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}.jpg`;
        writeAvatarFile(filename, jpgBuf);
        created.push(
          db.createProfileAvatar({
            filename,
            source: fetched.usedFallback ? `${spec.provider}:fallback` : spec.provider,
            group_name: "umami",
            label: spec.label,
          }),
        );
      }
      return {
        added: created.length,
        fallback_count: fallbackCount,
        avatars: created,
      };
    })
    .post("/api/profile-assets/avatars/reset-usage", () => {
      db.resetProfileAvatarUsage();
      return { status: "reset" };
    })
    .delete("/api/profile-assets/avatars", ({ query }) => {
      const usedOnly = query.used_only === "1" || query.used_only === "true";
      const deleted = db.clearProfileAvatars(usedOnly);
      return { status: "cleared", deleted };
    })
    .delete("/api/profile-assets/avatars/:id", ({ params, set }) => {
      const id = parsePositiveIntId(params.id);
      if (id === null) {
        set.status = 400;
        return { detail: "无效的头像 ID" };
      }
      if (!db.deleteProfileAvatar(id)) {
        set.status = 404;
        return { detail: "未找到该头像" };
      }
      return { status: "deleted" };
    })
    .get("/api/profile-assets/nicknames", ({ query }) => {
      const style = typeof query.style === "string" ? query.style : undefined;
      return {
        nicknames: db.listProfileNicknames(style),
      };
    })
    .post(
      "/api/profile-assets/nicknames/generate",
      ({ body }) => {
        const style = normalizeNicknameStyle(body.style, "mixed");
        const count = Math.min(256, Math.max(1, Math.round(body.count ?? 64)));
        const allExisting = db.listProfileNicknames();
        const existing = new Set(allExisting.map((n) => n.nickname));
        let generated = generateNicknames(style, count, existing);
        if (!body.append && generated.length === 0) {
          const manualExisting = new Set(allExisting.filter((n) => n.source === "manual").map((n) => n.nickname));
          generated = generateNicknames(style, count, manualExisting);
        }
        const items = generated.map((g) => ({
          nickname: g.nickname,
          style: g.style,
          source: "generator",
        }));
        if (body.append) {
          return db.createProfileNicknamesBulk(items);
        }
        if (items.length === 0) {
          return { added: 0, items: [] };
        }
        return db.replaceGeneratedProfileNicknames(items);
      },
      {
        body: t.Object({
          style: t.Optional(t.String()),
          count: t.Optional(t.Number({ minimum: 1, maximum: 256 })),
          append: t.Optional(t.Boolean()),
        }),
      },
    )
    .post(
      "/api/profile-assets/nicknames/generate-ai",
      async ({ body, set }) => {
        const style = normalizeNicknameStyle(body.style, "mixed");
        const count = Math.min(50, Math.max(1, Math.round(body.count ?? 50)));
        const persona = body.persona_id ? db.getPersona(body.persona_id) : null;
        const personaHint = persona ? `${persona.name}：${persona.description}` : undefined;
        const existing = db.listProfileNicknames().map((n) => n.nickname);
        try {
          const names = await generateNicknamesWithAI({
            apiKey: body.api_key,
            baseUrl: body.base_url,
            model: body.model,
            style,
            count,
            topic: body.topic,
            personaHint,
            existing,
          });
          if (names.length === 0) {
            set.status = 400;
            return { detail: "AI 未返回有效昵称，请重试" };
          }
          const items = names.map((nickname) => ({
            nickname,
            style,
            source: "ai",
          }));
          return body.append ? db.createProfileNicknamesBulk(items) : db.replaceGeneratedProfileNicknames(items);
        } catch (err) {
          set.status = 400;
          return { detail: `AI 生成昵称失败: ${err instanceof Error ? err.message : String(err)}` };
        }
      },
      {
        body: t.Object({
          api_key: t.String(),
          base_url: t.String(),
          model: t.String(),
          style: t.Optional(t.String()),
          count: t.Optional(t.Number({ minimum: 1, maximum: 50 })),
          topic: t.Optional(t.String()),
          persona_id: t.Optional(t.Union([t.Number({ minimum: 1 }), t.Null()])),
          append: t.Optional(t.Boolean()),
        }),
      },
    )
    .post(
      "/api/profile-assets/nicknames/fetch-api",
      async ({ body, set }) => {
        const style = normalizeNicknameStyle(body.style, "mixed");
        const count = Math.min(24, Math.max(1, Math.round(body.count ?? 24)));
        const jsonPath = (body.json_path ?? "").trim();
        const collected = new Set<string>();
        const errors: string[] = [];
        let nextIdx = 0;
        let consecutiveFailures = 0;
        let abortedEarly = false;
        const workerCount = Math.min(4, count);

        const worker = async () => {
          while (!abortedEarly) {
            const i = nextIdx++;
            if (i >= count) break;
            try {
              const name = await fetchNicknameFromCustomApi(body.url, jsonPath);
              consecutiveFailures = 0;
              if (name) collected.add(name);
            } catch (err) {
              errors.push(err instanceof Error ? err.message : String(err));
              consecutiveFailures++;
              if (consecutiveFailures >= 2) abortedEarly = true;
            }
          }
        };

        await Promise.all(Array.from({ length: workerCount }, () => worker()));

        if (collected.size === 0) {
          set.status = 400;
          return { detail: errors[0] || "从自定义名称 API 拉取失败" };
        }
        const items = [...collected].map((nickname) => ({
          nickname,
          style,
          source: "custom_api",
        }));
        const res = body.append ? db.createProfileNicknamesBulk(items) : db.replaceGeneratedProfileNicknames(items);
        return {
          ...res,
          aborted_early: abortedEarly,
        };
      },
      {
        body: t.Object({
          url: t.String(),
          json_path: t.Optional(t.String()),
          style: t.Optional(t.String()),
          count: t.Optional(t.Number({ minimum: 1, maximum: 24 })),
          append: t.Optional(t.Boolean()),
        }),
      },
    )
    .post(
      "/api/profile-assets/nicknames/bulk",
      ({ body, set }) => {
        const style = normalizeNicknameStyle(body.style, "mixed");
        const lines = body.text
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter((s) => s.length >= 2 && s.length <= 24);
        if (lines.length === 0) {
          set.status = 400;
          return { detail: "请至少输入一个有效昵称（每行一个，2~24字）" };
        }
        return db.createProfileNicknamesBulk(
          lines.map((nickname) => ({
            nickname,
            style,
            source: "manual",
          })),
        );
      },
      {
        body: t.Object({
          text: t.String(),
          style: t.Optional(t.String()),
        }),
      },
    )
    .post("/api/profile-assets/nicknames/reset-usage", () => {
      db.resetProfileNicknameUsage();
      return { status: "reset" };
    })
    .delete("/api/profile-assets/nicknames", ({ query }) => {
      const style = typeof query.style === "string" ? query.style.trim() : undefined;
      const usedOnly = query.used_only === "1" || query.used_only === "true";
      const deleted = db.clearProfileNicknames({ style, usedOnly });
      return { status: "cleared", deleted };
    })
    .delete("/api/profile-assets/nicknames/:id", ({ params, set }) => {
      const id = parsePositiveIntId(params.id);
      if (id === null) {
        set.status = 400;
        return { detail: "无效的昵称 ID" };
      }
      if (!db.deleteProfileNickname(id)) {
        set.status = 404;
        return { detail: "未找到该昵称" };
      }
      return { status: "deleted" };
    });
}
