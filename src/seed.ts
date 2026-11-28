import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { type CollectFieldSpec, normalizeCollectFieldSpecs } from "./agent";
import {
  type CommentLibrarySeedSpec,
  type CommentMode,
  normalizeCommentMode,
  type PersonaSeedSpec,
} from "./personas";
import { normalizeProfileUpdateConfig, type ProfileUpdateConfig } from "./profile-assets";

export interface CollectionTemplateSeedSpec {
  name: string;
  description: string;
  fields: CollectFieldSpec[];
}

export interface SavedTaskSeedSpec {
  name: string;
  task: string;
  loop_mode?: "once" | "count" | "infinite";
  target_rounds?: number;
  round_delay_sec?: number;
  rotate_ip_every?: number;
  max_steps?: number | null;
  max_duration_sec?: number | null;
  use_scrcpy?: boolean | null;
  use_ui_tree?: boolean | null;
  persona_name?: string;
  library_name?: string;
  comment_mode?: CommentMode | null;
  promo_intent?: string;
  collect_template_name?: string;
  collect_fields?: Array<CollectFieldSpec | string>;
  profile_update?: ProfileUpdateConfig | null;
}

export interface SeedConfigFile {
  personas?: Array<
    Partial<PersonaSeedSpec> & {
      name?: string;
      default_library_name?: string;
    }
  >;
  comment_libraries?: Array<{
    name?: string;
    description?: string;
    personaName?: string;
    persona_name?: string;
    items?: Array<{
      content?: string;
      scene_tag?: string;
      weight?: number;
    }>;
  }>;
  collection_templates?: Array<{
    name?: string;
    description?: string;
    fields?: Array<CollectFieldSpec | string>;
  }>;
  saved_tasks?: Array<Partial<SavedTaskSeedSpec>>;
}

export interface NormalizedSeedConfig {
  personas?: PersonaSeedSpec[];
  comment_libraries?: CommentLibrarySeedSpec[];
  collection_templates?: CollectionTemplateSeedSpec[];
  saved_tasks?: SavedTaskSeedSpec[];
}

export interface LoadedSeedResult {
  source: string | null;
  config: NormalizedSeedConfig | null;
}

const DISABLED_SEED_VALUES = new Set(["none", "off", "false", "0"]);

export function resolveSeedFilePath(explicitPath?: string | null, dbPath?: string): string | null {
  if (explicitPath === null) return null;
  if (typeof explicitPath === "string") {
    const trimmed = explicitPath.trim();
    if (!trimmed || DISABLED_SEED_VALUES.has(trimmed.toLowerCase())) return null;
    const resolved = resolve(trimmed);
    if (existsSync(resolved)) return resolved;
    console.warn(`[seed] Seed file not found: ${resolved}`);
    return null;
  }

  // Keep in-memory DBs (unit tests) isolated from any repo-local seed.json unless seedPath is explicitly supplied
  if (dbPath === ":memory:") {
    return null;
  }

  const envSeed = process.env.PHONE_AGENT_SEED?.trim();
  if (envSeed) {
    if (DISABLED_SEED_VALUES.has(envSeed.toLowerCase())) return null;
    const resolvedEnv = resolve(envSeed);
    if (existsSync(resolvedEnv)) return resolvedEnv;
    console.warn(`[seed] PHONE_AGENT_SEED file not found: ${resolvedEnv}`);
    return null;
  }

  const candidates = [resolve(process.cwd(), "seed.json"), resolve(process.cwd(), "data/seed.json")];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function normalizeLoopMode(raw: unknown): "once" | "count" | "infinite" {
  if (raw === "once" || raw === "count" || raw === "infinite") return raw;
  return "once";
}

function normalizePositiveNumberOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : null;
}

function normalizePersonas(raw: SeedConfigFile["personas"]): PersonaSeedSpec[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: PersonaSeedSpec[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (!name) continue;
    const defaultLib =
      typeof entry.defaultLibraryName === "string"
        ? entry.defaultLibraryName.trim()
        : typeof entry.default_library_name === "string"
          ? entry.default_library_name.trim()
          : "";
    out.push({
      name,
      role_tag: typeof entry.role_tag === "string" ? entry.role_tag.trim() : "",
      description: typeof entry.description === "string" ? entry.description.trim() : "",
      tone_style: typeof entry.tone_style === "string" ? entry.tone_style.trim() : "",
      comment_rules: typeof entry.comment_rules === "string" ? entry.comment_rules.trim() : "",
      default_intent: typeof entry.default_intent === "string" ? entry.default_intent.trim() : "",
      default_comment_mode: normalizeCommentMode(entry.default_comment_mode, "hybrid"),
      ...(defaultLib ? { defaultLibraryName: defaultLib } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function normalizeLibraries(raw: SeedConfigFile["comment_libraries"]): CommentLibrarySeedSpec[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CommentLibrarySeedSpec[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (!name) continue;
    const personaName =
      typeof entry.personaName === "string"
        ? entry.personaName.trim()
        : typeof entry.persona_name === "string"
          ? entry.persona_name.trim()
          : "";
    const items = Array.isArray(entry.items)
      ? entry.items
          .map((item) => {
            if (!item || typeof item !== "object") return null;
            const content = typeof item.content === "string" ? item.content.trim() : "";
            if (!content) return null;
            const sceneTag = typeof item.scene_tag === "string" ? item.scene_tag.trim() : "";
            const rawWeight = Number(item.weight);
            const weight = Number.isFinite(rawWeight) ? Math.min(10, Math.max(1, Math.round(rawWeight))) : 1;
            return { content, scene_tag: sceneTag, weight };
          })
          .filter((x): x is { content: string; scene_tag: string; weight: number } => x !== null)
      : [];
    out.push({
      name,
      description: typeof entry.description === "string" ? entry.description.trim() : "",
      ...(personaName ? { personaName } : {}),
      items,
    });
  }
  return out.length > 0 ? out : undefined;
}

function normalizeCollectionTemplates(
  raw: SeedConfigFile["collection_templates"],
): CollectionTemplateSeedSpec[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CollectionTemplateSeedSpec[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (!name) continue;
    const fields = normalizeCollectFieldSpecs(entry.fields);
    if (fields.length === 0) continue;
    out.push({
      name,
      description: typeof entry.description === "string" ? entry.description.trim() : "",
      fields,
    });
  }
  return out.length > 0 ? out : undefined;
}

function normalizeSavedTasks(raw: SeedConfigFile["saved_tasks"]): SavedTaskSeedSpec[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SavedTaskSeedSpec[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    const task = typeof entry.task === "string" ? entry.task.trim() : "";
    if (!name || !task) continue;
    const loopMode = normalizeLoopMode(entry.loop_mode);
    const rawRounds = Number(entry.target_rounds);
    const targetRounds =
      Number.isFinite(rawRounds) && rawRounds >= 1
        ? Math.round(rawRounds)
        : loopMode === "count"
          ? 5
          : 1;
    const rawDelay = Number(entry.round_delay_sec);
    const roundDelaySec = Number.isFinite(rawDelay) && rawDelay >= 0 ? rawDelay : 2;
    const rawRotate = Number(entry.rotate_ip_every);
    const rotateIpEvery = Number.isFinite(rawRotate) && rawRotate >= 0 ? Math.round(rawRotate) : 0;

    out.push({
      name,
      task,
      loop_mode: loopMode,
      target_rounds: targetRounds,
      round_delay_sec: roundDelaySec,
      rotate_ip_every: rotateIpEvery,
      max_steps: normalizePositiveNumberOrNull(entry.max_steps),
      max_duration_sec: normalizePositiveNumberOrNull(entry.max_duration_sec),
      use_scrcpy: typeof entry.use_scrcpy === "boolean" ? entry.use_scrcpy : null,
      use_ui_tree: typeof entry.use_ui_tree === "boolean" ? entry.use_ui_tree : null,
      persona_name: typeof entry.persona_name === "string" ? entry.persona_name.trim() : "",
      library_name: typeof entry.library_name === "string" ? entry.library_name.trim() : "",
      comment_mode:
        entry.comment_mode === "ai_only" ||
        entry.comment_mode === "library_only" ||
        entry.comment_mode === "hybrid"
          ? entry.comment_mode
          : null,
      promo_intent: typeof entry.promo_intent === "string" ? entry.promo_intent.trim() : "",
      collect_template_name:
        typeof entry.collect_template_name === "string" ? entry.collect_template_name.trim() : "",
      collect_fields: normalizeCollectFieldSpecs(entry.collect_fields),
      profile_update: normalizeProfileUpdateConfig(entry.profile_update),
    });
  }
  return out.length > 0 ? out : undefined;
}

export function loadSeedConfig(explicitPath?: string | null, dbPath?: string): LoadedSeedResult {
  const source = resolveSeedFilePath(explicitPath, dbPath);
  if (!source) {
    return { source: null, config: null };
  }

  try {
    const rawText = readFileSync(source, "utf8");
    const parsed = JSON.parse(rawText) as SeedConfigFile;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      console.warn(`[seed] Failed to load seed file ${source}: top-level JSON must be an object`);
      return { source: null, config: null };
    }
    const config: NormalizedSeedConfig = {
      personas: normalizePersonas(parsed.personas),
      comment_libraries: normalizeLibraries(parsed.comment_libraries),
      collection_templates: normalizeCollectionTemplates(parsed.collection_templates),
      saved_tasks: normalizeSavedTasks(parsed.saved_tasks),
    };
    return { source, config };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[seed] Failed to load seed file ${source}: ${msg}`);
    return { source: null, config: null };
  }
}
