import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT_DIR = resolve(import.meta.dir, "..");
const DOCS_DIR = resolve(ROOT_DIR, "docs");
const GUIDE_DIR = resolve(DOCS_DIR, "guide");
const PUBLIC_DIR = resolve(DOCS_DIR, "public");

const GITHUB_REPO_URL = "https://github.com/hey-yx/phone-adb-agent";

function normalizeDocsSiteUrl(raw?: string): string {
  const val = (raw || "https://hey-yx.com/phoneagent/docs/").trim();
  return val.endsWith("/") ? val : `${val}/`;
}

function normalizeAppSiteUrl(raw?: string): string {
  const val = (raw || "https://hey-yx.com/phoneagent").trim();
  return val.replace(/\/+$/, "");
}

interface GuideEntry {
  slug: string;
  group: string;
}

const GUIDE_GROUPS: GuideEntry[] = [
  { slug: "quickstart", group: "入门指南" },
  { slug: "installation", group: "入门指南" },
  { slug: "connect-device", group: "入门指南" },
  { slug: "model-setup", group: "入门指南" },
  { slug: "first-task", group: "核心功能教程" },
  { slug: "loop-and-ip", group: "核心功能教程" },
  { slug: "data-collection", group: "核心功能教程" },
  { slug: "personas", group: "核心功能教程" },
  { slug: "profile-assets", group: "核心功能教程" },
  { slug: "multi-device", group: "核心功能教程" },
  { slug: "architecture-comparison", group: "架构对比与排障" },
  { slug: "safety", group: "架构对比与排障" },
  { slug: "faq", group: "架构对比与排障" },
];

interface ParsedMarkdown {
  title: string;
  description: string;
  body: string;
}

function parseFrontmatterAndBody(raw: string): ParsedMarkdown {
  let body = raw.replace(/\r\n/g, "\n");
  let title = "";
  let description = "";

  if (body.startsWith("---\n")) {
    const endIdx = body.indexOf("\n---\n", 4);
    if (endIdx !== -1) {
      const fm = body.slice(4, endIdx);
      body = body.slice(endIdx + 5).trimStart();
      for (const line of fm.split("\n")) {
        const titleMatch = line.match(/^title:\s*(.+)$/);
        if (titleMatch) {
          title = titleMatch[1]!.trim().replace(/^['"]|['"]$/g, "");
        }
        const descMatch = line.match(/^description:\s*(.+)$/);
        if (descMatch) {
          description = descMatch[1]!.trim().replace(/^['"]|['"]$/g, "");
        }
      }
    }
  }

  if (!title) {
    const h1 = body.match(/^#\s+(.+)$/m);
    if (h1) title = h1[1]!.trim();
  }

  return { title, description, body: body.trim() };
}

function normalizeMarkdownForLlms(markdown: string, docsSiteUrl: string): string {
  // Rewrite site-relative image & guide links to canonical absolute URLs
  return markdown
    .replace(/\]\(\/images\//g, `](${docsSiteUrl}images/`)
    .replace(/\]\(\/guide\/([a-z0-9-]+)\)/g, `](${docsSiteUrl}guide/$1)`)
    .trim();
}

function buildRobotsTxt(docsSiteUrl: string): string {
  const lines = [
    "# Phone ADB Agent Documentation - Search & AI Crawler Policy",
    "# Full index for LLM/GEO retrieval:",
    `# llms.txt: ${docsSiteUrl}llms.txt`,
    `# llms-full.txt: ${docsSiteUrl}llms-full.txt`,
    "",
    "User-agent: *",
    "Allow: /",
    "",
    "# Search engines",
    "User-agent: Googlebot",
    "Allow: /",
    "",
    "User-agent: Bingbot",
    "Allow: /",
    "",
    "User-agent: Baiduspider",
    "Allow: /",
    "",
    "# AI search & citation bots",
    "User-agent: OAI-SearchBot",
    "Allow: /",
    "",
    "User-agent: GPTBot",
    "Allow: /",
    "",
    "User-agent: ChatGPT-User",
    "Allow: /",
    "",
    "User-agent: PerplexityBot",
    "Allow: /",
    "",
    "User-agent: Claude-SearchBot",
    "Allow: /",
    "",
    "User-agent: ClaudeBot",
    "Allow: /",
    "",
    "User-agent: Applebot",
    "Allow: /",
    "",
    "User-agent: Bytespider",
    "Allow: /",
    "",
    `Sitemap: ${docsSiteUrl}sitemap.xml`,
    "",
  ];
  return lines.join("\n");
}

function main() {
  const docsSiteUrl = normalizeDocsSiteUrl(process.env.DOCS_SITE_URL);
  const appSiteUrl = normalizeAppSiteUrl(process.env.APP_SITE_URL);

  mkdirSync(PUBLIC_DIR, { recursive: true });

  const parsedGuides: Array<GuideEntry & ParsedMarkdown & { htmlUrl: string; mdUrl: string }> = [];

  for (const entry of GUIDE_GROUPS) {
    const filePath = resolve(GUIDE_DIR, `${entry.slug}.md`);
    const raw = readFileSync(filePath, "utf8");
    const parsed = parseFrontmatterAndBody(raw);
    const cleanBody = normalizeMarkdownForLlms(parsed.body, docsSiteUrl);
    const htmlUrl = `${docsSiteUrl}guide/${entry.slug}`;
    const mdUrl = `${docsSiteUrl}guide/${entry.slug}.md`;

    parsedGuides.push({
      ...entry,
      ...parsed,
      body: cleanBody,
      htmlUrl,
      mdUrl,
    });
  }

  // 1. Write robots.txt
  writeFileSync(resolve(PUBLIC_DIR, "robots.txt"), buildRobotsTxt(docsSiteUrl), "utf8");

  // 2. Write llms.txt
  const llmsLines: string[] = [
    "# Phone ADB Agent",
    "",
    "> 基于 ADB + scrcpy 实时投屏 + 视觉大模型 (VLM) 的多设备 Android 手机自动化与实时控制台，使用 TypeScript + Elysia + React + Vite + Bun 构建。支持自然语言控屏、混合视觉定位（UIAutomator XML + 视觉）、多机同屏墙、应用分身、飞行模式换 IP、结构化数据采集、账号头像昵称自动更新与高风险安全拦截。",
    "",
    "- 在线文档首页: " + docsSiteUrl,
    "- 完整文档语料 (llms-full.txt): " + `${docsSiteUrl}llms-full.txt`,
    "- GitHub 仓库: " + GITHUB_REPO_URL,
    "- 支持平台: macOS, Windows, Linux (控制端) / Android (USB 调试或无线调试)",
    "- 核心技术栈: TypeScript, Bun, Elysia, React 19, Vite, scrcpy-server, WebCodecs, ADB, SQLite",
    "",
  ];

  const groupOrder = ["入门指南", "核心功能教程", "架构对比与排障"];
  for (const groupName of groupOrder) {
    llmsLines.push(`## ${groupName}`, "");
    for (const g of parsedGuides.filter((item) => item.group === groupName)) {
      const desc = g.description ? `: ${g.description}` : "";
      llmsLines.push(`- [${g.title}](${g.htmlUrl}) ([Markdown](${g.mdUrl}))${desc}`);
    }
    llmsLines.push("");
  }

  writeFileSync(resolve(PUBLIC_DIR, "llms.txt"), llmsLines.join("\n"), "utf8");

  // 3. Write llms-full.txt
  const fullSections: string[] = [
    "# Phone ADB Agent — 完整技术文档语料",
    "",
    `> 在线文档: ${docsSiteUrl}`,
    `> GitHub 仓库: ${GITHUB_REPO_URL}`,
    "",
    "Phone ADB Agent 是一款基于 ADB + scrcpy + 视觉大模型 (VLM) 的多设备 Android 手机自动化与实时控制台。无需编写脆弱的坐标脚本，使用自然语言即可驱动手机执行导航、检索、结构化数据采集、人设互动与账号头像昵称自动更新；内置 WebCodecs 实时投屏（5–180ms 取帧）、多机同屏墙、应用分身路由（--user）、飞行模式自动换 IP、本地 Ollama/LM Studio/vLLM 探测与高风险操作暂停确认。",
    "",
  ];

  for (const g of parsedGuides) {
    fullSections.push("---", "", `<!-- Source: ${g.htmlUrl} -->`, `<!-- Markdown: ${g.mdUrl} -->`, "", g.body, "");
  }

  writeFileSync(resolve(PUBLIC_DIR, "llms-full.txt"), fullSections.join("\n"), "utf8");

  console.log(
    `Generated robots.txt, llms.txt, llms-full.txt, and ${parsedGuides.length} Markdown mirrors for ${docsSiteUrl}`,
  );
}

main();
