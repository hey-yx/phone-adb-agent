import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import sharp from "sharp";

import { AppDatabase } from "../src/db";
import { createApp } from "../src/index";
import { ensureDefaultProfileAssets } from "../src/routes/profile-assets";
import {
  AVATAR_PROVIDERS,
  buildOfflineFallbackAvatarSvg,
  buildProfileUpdatePromptSuffix,
  computeUmamiPastelHex,
  fetchAvatarBuffer,
  fetchNicknameFromCustomApi,
  generateNicknames,
  NICKNAME_STYLES,
  type NicknameStyleId,
  normalizeAvatarJpeg,
  normalizeAvatarProvider,
  normalizeProfileUpdateConfig,
  parseMacOsScutilProxy,
} from "../src/profile-assets";

describe("profile-assets nickname generator & avatar pipeline", () => {
  test("generateNicknames produces unique natural nicknames across all 8 styles", () => {
    const styleIds: NicknameStyleId[] = NICKNAME_STYLES.map((s) => s.id);
    expect(styleIds).toEqual([
      "mixed",
      "xhs_daily",
      "xhs_sweet",
      "xhs_blogger",
      "xhs_en_cn",
      "douyin_funny",
      "douyin_real",
      "douyin_city",
    ]);

    for (const style of styleIds) {
      const items = generateNicknames(style, 10);
      expect(items.length).toBe(10);
      const unique = new Set(items.map((i) => i.nickname));
      expect(unique.size).toBe(10);
      for (const item of items) {
        expect(item.nickname.length).toBeGreaterThanOrEqual(2);
        expect(item.nickname.length).toBeLessThanOrEqual(16);
      }
    }

    const excluded = new Set(["桃桃乌龙", "橘子汽水", "今天也要早睡"]);
    const filtered = generateNicknames("xhs_sweet", 12, excluded);
    for (const item of filtered) {
      expect(excluded.has(item.nickname)).toBe(false);
    }
  });

  test("buildOfflineFallbackAvatarSvg rasterizes cleanly to 512x512 JPEG and jitter changes hash", async () => {
    const svg = buildOfflineFallbackAvatarSvg("umami-test-seed");
    expect(svg.startsWith("<svg")).toBe(true);

    const rawBuf = Buffer.from(svg, "utf8");
    const normA = await normalizeAvatarJpeg(rawBuf, { jitter: true });
    const normB = await normalizeAvatarJpeg(rawBuf, { jitter: true });
    const metaA = await sharp(normA).metadata();
    const metaB = await sharp(normB).metadata();

    expect(metaA.format).toBe("jpeg");
    expect(metaA.width).toBe(512);
    expect(metaA.height).toBe(512);
    expect(metaB.width).toBe(512);
    expect(metaB.height).toBe(512);

    const hashes = new Set<string>();
    for (let i = 0; i < 6; i++) {
      const j = await normalizeAvatarJpeg(rawBuf, { jitter: true });
      hashes.add(createHash("sha256").update(j).digest("hex"));
    }
    expect(hashes.size).toBeGreaterThan(1);
  });

  test("fetchAvatarBuffer generates Umami DiceBear locally offline and falls back for network providers", async () => {
    const samplePng = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 80, g: 140, b: 220 } },
    })
      .png()
      .toBuffer();

    let lastRequestedUrl = "";
    const okFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      lastRequestedUrl = url;
      if (url.includes("custom-json")) {
        return new Response(JSON.stringify({ data: { avatar_url: "https://cdn.example.com/a.png" } }), {
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(new Uint8Array(samplePng), {
        headers: { "content-type": "image/png" },
      });
    }) as typeof fetch;

    const failingFetch = (async () => {
      throw new Error("Network down");
    }) as unknown as typeof fetch;

    // Local DiceBear provider (Umami Lorelei) succeeds offline with pastel backgrounds
    const localDicebearIds = AVATAR_PROVIDERS.filter((p) => !p.requires_network).map((p) => p.id);
    expect(localDicebearIds).toEqual(["dicebear_lorelei"]);
    expect(normalizeAvatarProvider("dicebear_mixed")).toBe("dicebear_lorelei");
    expect(normalizeAvatarProvider("dicebear_thumbs")).toBe("dicebear_lorelei");
    for (const pid of localDicebearIds) {
      const seed = `test-${pid}`;
      const res = await fetchAvatarBuffer(pid, { seed, fetchImpl: failingFetch });
      expect(res.usedFallback).toBe(false);
      const svgText = res.buffer.toString("utf8");
      expect(svgText).toContain("<svg");
      expect(svgText).toContain(computeUmamiPastelHex(seed));
      const jpg = await normalizeAvatarJpeg(res.buffer, { jitter: false });
      const meta = await sharp(jpg).metadata();
      expect(meta.format).toBe("jpeg");
      expect(meta.width).toBe(512);
      expect(meta.height).toBe(512);
    }

    const customRes = await fetchAvatarBuffer("custom_api", {
      customUrl: "https://example.com/custom-json",
      customJsonPath: "data.avatar_url",
      fetchImpl: okFetch,
    });
    expect(customRes.usedFallback).toBe(false);
    expect(lastRequestedUrl).toBe("https://cdn.example.com/a.png");

    const fallbackRes = await fetchAvatarBuffer("picsum", { seed: "offline-test", fetchImpl: failingFetch });
    expect(fallbackRes.usedFallback).toBe(true);
    expect(fallbackRes.buffer.toString("utf8")).toContain("<svg");
  });

  test("parseMacOsScutilProxy parses enabled and disabled proxy configurations", () => {
    const enabledOut = `
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
}`;
    expect(parseMacOsScutilProxy(enabledOut)).toBe("http://127.0.0.1:7897");

    const disabledOut = `
<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
  SOCKSEnable : 0
}`;
    expect(parseMacOsScutilProxy(disabledOut)).toBe("");
  });

  test("fetchNicknameFromCustomApi parses JSON path and plain text", async () => {
    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("plain")) {
        return new Response("周三的冰美式\n第二行", { headers: { "content-type": "text/plain" } });
      }
      return new Response(JSON.stringify({ payload: { nick: "桃桃乌龙" } }), {
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    expect(await fetchNicknameFromCustomApi("https://example.com/api/nick", "payload.nick", { fetchImpl: mockFetch })).toBe(
      "桃桃乌龙",
    );
    expect(await fetchNicknameFromCustomApi("https://example.com/plain", undefined, { fetchImpl: mockFetch })).toBe(
      "周三的冰美式",
    );
  });

  test("buildProfileUpdatePromptSuffix formats avatar + nickname guidance", () => {
    const suffix = buildProfileUpdatePromptSuffix({
      avatarPushed: true,
      targetNickname: "今天也要早睡",
    });
    expect(suffix).toContain("最新第 1 张");
    expect(suffix).toContain("今天也要早睡");
    expect(suffix).toContain("type");
  });

  test("normalizeProfileUpdateConfig validates and normalizes fields", () => {
    expect(normalizeProfileUpdateConfig(null)).toBeNull();
    const norm = normalizeProfileUpdateConfig({
      enabled: true,
      avatar_mode: "api",
      avatar_provider: "dicebear_notionists",
      nickname_mode: "generate",
      nickname_style: "douyin_funny",
    });
    expect(norm).not.toBeNull();
    expect(norm!.enabled).toBe(true);
    expect(norm!.avatar_provider).toBe("dicebear_lorelei");
    expect(norm!.nickname_style).toBe("douyin_funny");
    expect(norm!.cleanup_avatar).toBe(true);
  });
});

describe("AppDatabase & HTTP routes for profile assets and profile update templates", () => {
  test("seeds built-in profile update tasks and default nicknames, and supports pool CRUD + routes", async () => {
    const db = new AppDatabase(":memory:");
    const app = createApp(db);

    try {
      const savedTasks = db.listSavedTasks();
      const xhsTask = savedTasks.find((t) => t.name === "示例：自动更新小红书昵称与头像");
      const dyTask = savedTasks.find((t) => t.name === "示例：自动更新抖音昵称与头像");
      expect(xhsTask).toBeDefined();
      expect(xhsTask!.profile_update?.enabled).toBe(true);
      expect(xhsTask!.profile_update?.nickname_style).toBe("xhs_daily");
      expect(dyTask).toBeDefined();
      expect(dyTask!.profile_update?.enabled).toBe(true);
      expect(dyTask!.profile_update?.avatar_provider).toBe("picsum");

      expect(db.listProfileAvatars().length).toBe(0);
      expect(db.listProfileNicknames().length).toBe(0);

      // Startup auto-init populates empty pools with default generator/provider and is idempotent
      const firstInit = await ensureDefaultProfileAssets(db, { avatarCount: 3, nicknameCount: 12 });
      expect(firstInit.avatarsAdded).toBe(3);
      expect(firstInit.nicknamesAdded).toBe(12);
      expect(db.listProfileAvatars().length).toBe(3);
      expect(db.listProfileNicknames().length).toBe(12);

      const secondInit = await ensureDefaultProfileAssets(db, { avatarCount: 3, nicknameCount: 12 });
      expect(secondInit.avatarsAdded).toBe(0);
      expect(secondInit.nicknamesAdded).toBe(0);

      // Clear before testing individual routes
      db.clearProfileAvatars();
      expect(db.listProfileAvatars().length).toBe(0);

      // Meta endpoint
      const metaRes = await app.handle(new Request("http://localhost/api/profile-assets/meta"));
      expect(metaRes.status).toBe(200);
      const metaJson = (await metaRes.json()) as {
        avatar_providers: typeof AVATAR_PROVIDERS;
        nickname_styles: typeof NICKNAME_STYLES;
      };
      expect(metaJson.avatar_providers.length).toBe(AVATAR_PROVIDERS.length);
      expect(metaJson.nickname_styles.length).toBe(NICKNAME_STYLES.length);

      const netRes = await app.handle(new Request("http://localhost/api/profile-assets/network-status"));
      expect(netRes.status).toBe(200);
      const netJson = (await netRes.json()) as { detected: boolean; proxy_url: string; source: string };
      expect(typeof netJson.detected).toBe("boolean");
      expect(typeof netJson.proxy_url).toBe("string");
      expect(["env", "macos_system", "none"]).toContain(netJson.source);

      for (const providerId of ["dicebear_lorelei", "picsum", "robohash_cats", "custom_api"] as const) {
        const previewRes = await app.handle(
          new Request(`http://localhost/api/profile-assets/providers/${providerId}/preview`),
        );
        expect(previewRes.status).toBe(200);
        expect(previewRes.headers.get("content-type")).toContain("image/svg+xml");
        const svgText = await previewRes.text();
        expect(svgText).toContain("<svg");
      }

      // Generate & bulk import nicknames via API
      const genRes = await app.handle(
        new Request("http://localhost/api/profile-assets/nicknames/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ style: "douyin_city", count: 5 }),
        }),
      );
      expect(genRes.status).toBe(200);
      const genJson = (await genRes.json()) as { added: number };
      expect(genJson.added).toBe(5);

      const bulkRes = await app.handle(
        new Request("http://localhost/api/profile-assets/nicknames/bulk", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: "测试昵称一号\n测试昵称二号\n测试昵称一号", style: "xhs_daily" }),
        }),
      );
      expect(bulkRes.status).toBe(200);
      const bulkJson = (await bulkRes.json()) as { added: number };
      expect(bulkJson.added).toBe(2);

      // Least-used nickname picker
      const pickedNick = db.pickNextProfileNickname("xhs_daily");
      expect(pickedNick).not.toBeNull();
      db.markProfileNicknameUsed(pickedNick!.id, "test-serial");
      const updatedNick = db.getProfileNickname(pickedNick!.id);
      expect(updatedNick!.use_count).toBe(1);
      expect(updatedNick!.last_used_serial).toBe("test-serial");

      // Upload avatar via API, serve file, and delete cleanly
      const pngBuf = await sharp({
        create: { width: 128, height: 128, channels: 3, background: { r: 210, g: 120, b: 140 } },
      })
        .png()
        .toBuffer();
      const dataUrl = `data:image/png;base64,${pngBuf.toString("base64")}`;

      const uploadRes = await app.handle(
        new Request("http://localhost/api/profile-assets/avatars/upload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            group_name: "test-group",
            items: [{ data_url: dataUrl, label: "unit-test-avatar" }],
          }),
        }),
      );
      expect(uploadRes.status).toBe(200);
      const uploadJson = (await uploadRes.json()) as { added: number; avatars: Array<{ id: number }> };
      expect(uploadJson.added).toBe(1);
      const avId = uploadJson.avatars[0]!.id;

      const fileRes = await app.handle(new Request(`http://localhost/api/profile-assets/avatars/${avId}/file`));
      expect(fileRes.status).toBe(200);
      expect(fileRes.headers.get("content-type")).toBe("image/jpeg");

      const pickedAv = db.pickNextProfileAvatar("test-group");
      expect(pickedAv?.id).toBe(avId);
      db.markProfileAvatarUsed(avId, "serial-abc");
      expect(db.getProfileAvatar(avId)!.use_count).toBe(1);

      const delRes = await app.handle(
        new Request(`http://localhost/api/profile-assets/avatars/${avId}`, { method: "DELETE" }),
      );
      expect(delRes.status).toBe(200);

      // Saved task with profile_update roundtrip via HTTP
      const createTplRes = await app.handle(
        new Request("http://localhost/api/tasks/saved", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "自定义资料模板",
            task: "打开小红书修改昵称和头像",
            profile_update: {
              enabled: true,
              update_avatar: true,
              update_nickname: true,
              avatar_mode: "api",
              avatar_provider: "dicebear_lorelei",
              nickname_mode: "generate",
              nickname_style: "xhs_sweet",
              cleanup_avatar: true,
            },
          }),
        }),
      );
      expect(createTplRes.status).toBe(200);
      const createdTplJson = (await createTplRes.json()) as {
        task: { id: number; profile_update: { avatar_provider: string; nickname_style: string } | null };
      };
      expect(createdTplJson.task.profile_update?.avatar_provider).toBe("dicebear_lorelei");
      expect(createdTplJson.task.profile_update?.nickname_style).toBe("xhs_sweet");

      // One-click clear routes: avatars (DB + file) & nicknames (style-filtered + full)
      const uploadAgainRes = await app.handle(
        new Request("http://localhost/api/profile-assets/avatars/upload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: [{ data_url: dataUrl, label: "clear-test" }],
          }),
        }),
      );
      expect(uploadAgainRes.status).toBe(200);
      const uploadedList = db.listProfileAvatars();
      expect(uploadedList.length).toBe(1);
      const { existsSync } = await import("node:fs");
      const { resolveAvatarFilePath } = await import("../src/profile-assets");
      const savedFilePath = resolveAvatarFilePath(uploadedList[0]!.filename)!;
      expect(existsSync(savedFilePath)).toBe(true);

      const clearAvatarsRes = await app.handle(
        new Request("http://localhost/api/profile-assets/avatars", { method: "DELETE" }),
      );
      expect(clearAvatarsRes.status).toBe(200);
      const clearAvatarsJson = (await clearAvatarsRes.json()) as { deleted: number };
      expect(clearAvatarsJson.deleted).toBe(1);
      expect(db.listProfileAvatars().length).toBe(0);
      expect(existsSync(savedFilePath)).toBe(false);

      const beforeClearCity = db.listProfileNicknames("douyin_city").length;
      expect(beforeClearCity).toBeGreaterThan(0);
      const clearStyleRes = await app.handle(
        new Request("http://localhost/api/profile-assets/nicknames?style=douyin_city", { method: "DELETE" }),
      );
      expect(clearStyleRes.status).toBe(200);
      const clearStyleJson = (await clearStyleRes.json()) as { deleted: number };
      expect(clearStyleJson.deleted).toBe(beforeClearCity);
      expect(db.listProfileNicknames("douyin_city").length).toBe(0);
      expect(db.listProfileNicknames().length).toBeGreaterThan(0);

      const clearAllNickRes = await app.handle(
        new Request("http://localhost/api/profile-assets/nicknames", { method: "DELETE" }),
      );
      expect(clearAllNickRes.status).toBe(200);
      expect(db.listProfileNicknames().length).toBe(0);

      // Network provider validation & schema max limits
      const badCustomFetchRes = await app.handle(
        new Request("http://localhost/api/profile-assets/avatars/fetch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: "custom_api",
            count: 24,
            custom_url: "not-a-valid-http-url",
          }),
        }),
      );
      expect(badCustomFetchRes.status).toBe(400);

      const overLimitNickApiRes = await app.handle(
        new Request("http://localhost/api/profile-assets/nicknames/fetch-api", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: "http://127.0.0.1:9/unreachable-nick",
            count: 30,
          }),
        }),
      );
      expect(overLimitNickApiRes.status).toBe(422);

      const overLimitAiRes = await app.handle(
        new Request("http://localhost/api/profile-assets/nicknames/generate-ai", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            api_key: "test",
            base_url: "http://127.0.0.1:11434/v1",
            model: "test-model",
            count: 60,
          }),
        }),
      );
      expect(overLimitAiRes.status).toBe(422);

      // Replacement-style refresh preserves manual uploads/imports and replaces previous generated items
      const manualUploadRes = await app.handle(
        new Request("http://localhost/api/profile-assets/avatars/upload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: [{ data_url: dataUrl, label: "manual-keep" }],
          }),
        }),
      );
      expect(manualUploadRes.status).toBe(200);

      const fetchBatch1Res = await app.handle(
        new Request("http://localhost/api/profile-assets/avatars/fetch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: "dicebear_lorelei", count: 2 }),
        }),
      );
      expect(fetchBatch1Res.status).toBe(200);
      expect(db.listProfileAvatars().length).toBe(3);

      const prevGeneratedIds = db
        .listProfileAvatars()
        .filter((a) => a.source === "dicebear_lorelei")
        .map((a) => a.id);

      const fetchBatch2Res = await app.handle(
        new Request("http://localhost/api/profile-assets/avatars/fetch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: "dicebear_micah", count: 2 }),
        }),
      );
      expect(fetchBatch2Res.status).toBe(200);
      const afterAvatarRefresh = db.listProfileAvatars();
      expect(afterAvatarRefresh.length).toBe(3);
      expect(afterAvatarRefresh.filter((a) => a.source === "upload").length).toBe(1);
      const nextGenerated = afterAvatarRefresh.filter((a) => a.source === "dicebear_lorelei");
      expect(nextGenerated.length).toBe(2);
      expect(nextGenerated.map((a) => a.id)).not.toEqual(prevGeneratedIds);

      const manualNickRes = await app.handle(
        new Request("http://localhost/api/profile-assets/nicknames/bulk", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: "手动保留昵称", style: "mixed" }),
        }),
      );
      expect(manualNickRes.status).toBe(200);

      const genNick1Res = await app.handle(
        new Request("http://localhost/api/profile-assets/nicknames/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ style: "xhs_sweet", count: 4 }),
        }),
      );
      expect(genNick1Res.status).toBe(200);
      expect(db.listProfileNicknames().length).toBe(5);

      const genNick2Res = await app.handle(
        new Request("http://localhost/api/profile-assets/nicknames/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ style: "douyin_funny", count: 3 }),
        }),
      );
      expect(genNick2Res.status).toBe(200);
      const afterNickRefresh = db.listProfileNicknames();
      expect(afterNickRefresh.length).toBe(4);
      expect(afterNickRefresh.filter((n) => n.source === "manual").length).toBe(1);
      expect(afterNickRefresh.filter((n) => n.style === "douyin_funny").length).toBe(3);
      expect(afterNickRefresh.filter((n) => n.style === "xhs_sweet").length).toBe(0);
    } finally {
      for (const av of db.listProfileAvatars()) {
        db.deleteProfileAvatar(av.id);
      }
      await app.stop(true).catch(() => {});
      db.db.close();
    }
  });
});
