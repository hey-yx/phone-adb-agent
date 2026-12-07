import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type HeadConfig } from "vitepress";
import { applyTableLayoutPlugin } from "./table-layout";

const DEFAULT_TITLE = "Phone ADB Agent";
const DEFAULT_DESCRIPTION =
  "基于 ADB + scrcpy 实时投屏 + 视觉大模型 (VLM) 的多设备 Android 手机自动化与实时控制台图文教程";
const GITHUB_REPO_URL = "https://github.com/hey-yx/phone-adb-agent";

function normalizeBase(raw?: string): string {
  const val = (raw || "/docs/").trim();
  const withLeading = val.startsWith("/") ? val : `/${val}`;
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}

function normalizeSiteUrl(raw?: string): string {
  const val = (raw || "https://hey-yx.com/phoneagent/docs/").trim();
  return val.endsWith("/") ? val : `${val}/`;
}

function normalizeAppUrl(raw?: string): string {
  const val = (raw || "https://hey-yx.com/phoneagent").trim();
  return val.replace(/\/+$/, "");
}

const DOCS_BASE = normalizeBase(process.env.DOCS_BASE);
const DOCS_SITE_URL = normalizeSiteUrl(process.env.DOCS_SITE_URL);
const APP_SITE_URL = normalizeAppUrl(process.env.APP_SITE_URL);
const IS_PUBLIC_DOCS = DOCS_BASE !== "/docs/";
const UMAMI_SCRIPT_URL = (process.env.UMAMI_SCRIPT_URL || "https://umami.hey-yx.com/script.js").trim();
const UMAMI_WEBSITE_ID = (process.env.UMAMI_WEBSITE_ID || "21d092b7-110f-47bc-86dc-c19d09631daf").trim();
const DOCS_ORIGIN = new URL(DOCS_SITE_URL).origin;
const OG_IMAGE_URL = `${DOCS_SITE_URL}og-cover.png`;
const LOGO_URL = `${DOCS_SITE_URL}logo.svg`;

interface FaqItem {
  question: string;
  answer: string;
}

function stripMarkdownForSchema(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/:::[^\n]*\n([\s\S]*?):::/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/^[-*+]\s+/gm, "")
    .replace(/^\d+\.\s+/gm, "")
    .replace(/^---$/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractFaqItems(): FaqItem[] {
  try {
    const faqPath = resolve(import.meta.dirname, "../guide/faq.md");
    const raw = readFileSync(faqPath, "utf8").replace(/\r\n/g, "\n");
    const body = raw.startsWith("---\n")
      ? raw.slice(raw.indexOf("\n---\n", 4) + 5)
      : raw;
    const sections = body.split(/\n(?=##\s+\d+\.)/);
    const items: FaqItem[] = [];
    for (const sec of sections) {
      const m = sec.match(/^##\s+\d+\.\s+([^\n]+)\n([\s\S]*)$/);
      if (!m) continue;
      const question = m[1]!.trim();
      const answer = stripMarkdownForSchema(m[2]!);
      if (question && answer) {
        items.push({ question, answer });
      }
    }
    return items;
  } catch {
    return [];
  }
}

const FAQ_ITEMS = extractFaqItems();

function toCanonicalUrl(relativePath: string): string {
  const clean = relativePath
    .replace(/\\/g, "/")
    .replace(/(^|\/)index\.md$/, "")
    .replace(/\.md$/, "")
    .replace(/^\/+/, "");
  return clean ? `${DOCS_SITE_URL}${clean}` : DOCS_SITE_URL;
}

function buildStructuredData(params: {
  relativePath: string;
  title: string;
  description: string;
  canonicalUrl: string;
  lastUpdated?: number;
}): Record<string, unknown> {
  const { relativePath, title, description, canonicalUrl, lastUpdated } = params;
  const isoModified = lastUpdated ? new Date(lastUpdated).toISOString() : undefined;

  if (relativePath === "index.md") {
    return {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "SoftwareApplication",
          name: "Phone ADB Agent",
          applicationCategory: "DeveloperApplication",
          operatingSystem: "macOS, Windows, Linux",
          softwareVersion: "0.4.0",
          description,
          url: IS_PUBLIC_DOCS ? DOCS_SITE_URL : APP_SITE_URL,
          documentation: DOCS_SITE_URL,
          codeRepository: GITHUB_REPO_URL,
          image: OG_IMAGE_URL,
          inLanguage: "zh-CN",
          offers: {
            "@type": "Offer",
            price: "0",
            priceCurrency: "CNY",
          },
          author: {
            "@type": "Person",
            name: "hey-yx",
            email: "meet@hey-yx.com",
            url: "https://github.com/hey-yx",
          },
        },
        {
          "@type": "WebSite",
          name: "Phone ADB Agent 使用教程",
          url: DOCS_SITE_URL,
          inLanguage: "zh-CN",
        },
      ],
    };
  }

  const breadcrumbList = {
    "@type": "BreadcrumbList",
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: "Phone ADB Agent 文档首页",
        item: DOCS_SITE_URL,
      },
      {
        "@type": "ListItem",
        position: 2,
        name: title,
        item: canonicalUrl,
      },
    ],
  };

  if (relativePath === "guide/faq.md" && FAQ_ITEMS.length > 0) {
    return {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "FAQPage",
          name: title,
          description,
          url: canonicalUrl,
          inLanguage: "zh-CN",
          mainEntity: FAQ_ITEMS.map((item) => ({
            "@type": "Question",
            name: item.question,
            acceptedAnswer: {
              "@type": "Answer",
              text: item.answer,
            },
          })),
        },
        breadcrumbList,
      ],
    };
  }

  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "TechArticle",
        headline: title,
        description,
        url: canonicalUrl,
        image: OG_IMAGE_URL,
        inLanguage: "zh-CN",
        ...(isoModified ? { dateModified: isoModified } : {}),
        author: {
          "@type": "Person",
          name: "hey-yx",
          url: "https://github.com/hey-yx",
        },
        publisher: {
          "@type": "Organization",
          name: "Phone ADB Agent",
          logo: {
            "@type": "ImageObject",
            url: LOGO_URL,
          },
        },
        mainEntityOfPage: {
          "@type": "WebPage",
          "@id": canonicalUrl,
        },
      },
      breadcrumbList,
    ],
  };
}

export default defineConfig({
  lang: "zh-CN",
  title: DEFAULT_TITLE,
  description: DEFAULT_DESCRIPTION,
  base: DOCS_BASE,
  cleanUrls: true,
  lastUpdated: true,
  markdown: {
    config(md) {
      applyTableLayoutPlugin(md);
    },
  },
  transformPageData(pageData) {
    if (IS_PUBLIC_DOCS && pageData.relativePath === "index.md" && Array.isArray(pageData.frontmatter?.hero?.actions)) {
      pageData.frontmatter.hero.actions = pageData.frontmatter.hero.actions.filter(
        (act: { link?: string }) => act?.link !== "/go-console",
      );
    }
  },
  sitemap: {
    hostname: DOCS_ORIGIN,
    transformItems: (items) => {
      const basePathNoLeadingSlash = DOCS_BASE.replace(/^\/+/, "");
      return items.map((item) => {
        let rel = item.url.replace(/^https?:\/\/[^/]+/, "").replace(/^\/+/, "");
        if (basePathNoLeadingSlash && rel.startsWith(basePathNoLeadingSlash)) {
          rel = rel.slice(basePathNoLeadingSlash.length);
        }
        rel = rel.replace(/\.html$/, "").replace(/(^|\/)index$/, "");
        return {
          ...item,
          url: rel ? `${DOCS_SITE_URL}${rel}` : DOCS_SITE_URL,
        };
      });
    },
  },
  head: [
    ["link", { rel: "icon", type: "image/svg+xml", href: `${DOCS_BASE}favicon.svg` }],
    ["link", { rel: "icon", type: "image/png", sizes: "32x32", href: `${DOCS_BASE}favicon-32x32.png` }],
    ["link", { rel: "icon", href: `${DOCS_BASE}favicon.ico`, sizes: "any" }],
    ["link", { rel: "apple-touch-icon", sizes: "180x180", href: `${DOCS_BASE}apple-touch-icon.png` }],
    ["link", { rel: "alternate", type: "text/plain", title: "LLMs Index", href: `${DOCS_SITE_URL}llms.txt` }],
    ["meta", { name: "theme-color", content: "#0052d9" }],
    ["meta", { property: "og:site_name", content: DEFAULT_TITLE }],
    ["meta", { property: "og:locale", content: "zh_CN" }],
    ...(IS_PUBLIC_DOCS && UMAMI_WEBSITE_ID
      ? [
          [
            "script",
            {
              defer: "",
              src: UMAMI_SCRIPT_URL,
              "data-website-id": UMAMI_WEBSITE_ID,
              "data-domains": "hey-yx.com,www.hey-yx.com",
            },
          ] as HeadConfig,
        ]
      : []),
  ],
  transformHead: ({ pageData }) => {
    const fm = pageData.frontmatter || {};
    const pageTitle = (typeof fm.title === "string" && fm.title.trim()) || pageData.title || DEFAULT_TITLE;
    const fullTitle =
      pageTitle === DEFAULT_TITLE || pageTitle.startsWith(DEFAULT_TITLE)
        ? pageTitle
        : `${pageTitle} | ${DEFAULT_TITLE}`;
    const pageDescription =
      (typeof fm.description === "string" && fm.description.trim()) ||
      pageData.description ||
      DEFAULT_DESCRIPTION;
    const canonicalUrl = toCanonicalUrl(pageData.relativePath);
    const ogType = pageData.relativePath === "index.md" ? "website" : "article";

    const head: HeadConfig[] = [
      ["link", { rel: "canonical", href: canonicalUrl }],
      ["meta", { property: "og:type", content: ogType }],
      ["meta", { property: "og:title", content: fullTitle }],
      ["meta", { property: "og:description", content: pageDescription }],
      ["meta", { property: "og:url", content: canonicalUrl }],
      ["meta", { property: "og:image", content: OG_IMAGE_URL }],
      ["meta", { property: "og:image:width", content: "1200" }],
      ["meta", { property: "og:image:height", content: "630" }],
      ["meta", { name: "twitter:card", content: "summary_large_image" }],
      ["meta", { name: "twitter:title", content: fullTitle }],
      ["meta", { name: "twitter:description", content: pageDescription }],
      ["meta", { name: "twitter:image", content: OG_IMAGE_URL }],
    ];

    if (typeof fm.keywords === "string" && fm.keywords.trim()) {
      head.push(["meta", { name: "keywords", content: fm.keywords.trim() }]);
    }

    const jsonLd = buildStructuredData({
      relativePath: pageData.relativePath,
      title: pageTitle,
      description: pageDescription,
      canonicalUrl,
      lastUpdated: pageData.lastUpdated,
    });
    head.push(["script", { type: "application/ld+json" }, JSON.stringify(jsonLd)]);

    return head;
  },
  buildEnd: (siteConfig) => {
    const guideSrcDir = resolve(siteConfig.srcDir, "guide");
    const guideOutDir = resolve(siteConfig.outDir, "guide");
    mkdirSync(guideOutDir, { recursive: true });
    for (const file of readdirSync(guideSrcDir)) {
      if (!file.endsWith(".md")) continue;
      const slug = file.replace(/\.md$/, "");
      const raw = readFileSync(resolve(guideSrcDir, file), "utf8").replace(/\r\n/g, "\n");
      let body = raw;
      let description = "";
      if (raw.startsWith("---\n")) {
        const endIdx = raw.indexOf("\n---\n", 4);
        if (endIdx !== -1) {
          const fm = raw.slice(4, endIdx);
          body = raw.slice(endIdx + 5).trimStart();
          const descMatch = fm.match(/^description:\s*(.+)$/m);
          if (descMatch) {
            description = descMatch[1]!.trim().replace(/^['"]|['"]$/g, "");
          }
        }
      }
      const cleanBody = body
        .replace(/\]\(\/images\//g, `](${DOCS_SITE_URL}images/`)
        .replace(/\]\(\/guide\/([a-z0-9-]+)\)/g, `](${DOCS_SITE_URL}guide/$1)`)
        .trim();
      const htmlUrl = `${DOCS_SITE_URL}guide/${slug}`;
      const mirror = [
        `> Canonical URL: ${htmlUrl}`,
        description ? `> Summary: ${description}` : "",
        "",
        cleanBody,
        "",
      ]
        .filter((line, idx, arr) => !(line === "" && arr[idx - 1] === ""))
        .join("\n");
      writeFileSync(resolve(guideOutDir, file), mirror, "utf8");
    }
  },
  themeConfig: {
    logo: "/logo.svg",
    siteTitle: "Phone ADB Agent 使用教程",
    socialLinks: [{ icon: "github", link: GITHUB_REPO_URL }],
    footer: {
      message: `<a href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer">GitHub 仓库</a> · <a href="${GITHUB_REPO_URL}/issues" target="_blank" rel="noopener noreferrer">问题反馈 (Issues)</a> · <a href="${DOCS_BASE}llms.txt" target="_blank" rel="noopener noreferrer">llms.txt</a>`,
      copyright: "Phone ADB Agent · 基于 ADB + scrcpy + 视觉大模型",
    },
    outline: {
      level: [2, 3],
      label: "本页目录",
    },
    docFooter: {
      prev: "上一篇",
      next: "下一篇",
    },
    lastUpdated: {
      text: "最后更新",
    },
    search: {
      provider: "local",
      options: {
        translations: {
          button: {
            buttonText: "搜索文档",
            buttonAriaLabel: "搜索文档",
          },
          modal: {
            noResultsText: "没有找到相关内容",
            resetButtonTitle: "清除搜索条件",
            footer: {
              selectText: "选择",
              navigateText: "切换",
              closeText: "关闭",
            },
          },
        },
      },
    },
    nav: [
      { text: "快速上手", link: "/guide/quickstart" },
      { text: "功能教程", link: "/guide/first-task" },
      { text: "架构与对比", link: "/guide/architecture-comparison" },
      { text: "常见问题", link: "/guide/faq" },
      ...(IS_PUBLIC_DOCS
        ? []
        : [{ text: "返回控制台", link: "/go-console", target: "_self", noIcon: true }]),
    ],
    sidebar: [
      {
        text: "入门指南",
        items: [
          { text: "3 分钟快速上手", link: "/guide/quickstart" },
          { text: "安装与环境准备", link: "/guide/installation" },
          { text: "连接你的手机", link: "/guide/connect-device" },
          { text: "配置 AI 视觉模型", link: "/guide/model-setup" },
        ],
      },
      {
        text: "图文教程",
        items: [
          { text: "控制台与首个任务", link: "/guide/first-task" },
          { text: "循环任务与自动换 IP", link: "/guide/loop-and-ip" },
          { text: "数据采集与导出", link: "/guide/data-collection" },
          { text: "数据中心与统计看板", link: "/guide/data-center" },
          { text: "人设与评论话术库", link: "/guide/personas" },
          { text: "账号资料自动更新", link: "/guide/profile-assets" },
          { text: "AI 一句话写入配置", link: "/guide/ai-config" },
          { text: "多机同屏与应用分身", link: "/guide/multi-device" },
        ],
      },
      {
        text: "架构、安全与排障",
        items: [
          { text: "架构原理与方案对比", link: "/guide/architecture-comparison" },
          { text: "安全护栏与防卡死", link: "/guide/safety" },
          { text: "常见问题与 ROM 排障", link: "/guide/faq" },
        ],
      },
    ],
  },
});
