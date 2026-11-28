import type { Theme } from "vitepress";
import DefaultTheme from "vitepress/theme";
import "./custom.css";

declare global {
  interface Window {
    __phoneAdbDocsConsoleHook?: boolean;
    umami?: {
      track?: (event: string, data?: Record<string, string | number | boolean>) => void;
    };
  }
}

function track(event: string, data?: Record<string, string | number | boolean>) {
  try {
    if (window.umami && typeof window.umami.track === "function") {
      window.umami.track(event, data);
    }
  } catch {
    // ignore analytics errors
  }
}

function currentDocPage(): string {
  return window.location.pathname.replace(/^\/phoneagent\/docs\/?/, "/").replace(/^\/docs\/?/, "/") || "/";
}

function basenameOf(url: string): string {
  try {
    const pathname = new URL(url, window.location.origin).pathname;
    return pathname.split("/").filter(Boolean).pop() || pathname;
  } catch {
    return url.split("/").pop() || url;
  }
}

function setupImageLightbox() {
  let overlay: HTMLDivElement | null = null;
  let stage: HTMLDivElement | null = null;
  let previewImg: HTMLImageElement | null = null;
  let captionEl: HTMLDivElement | null = null;
  let prevOverflow = "";

  const closeLightbox = () => {
    if (!overlay || !overlay.classList.contains("is-open")) return;
    overlay.classList.remove("is-open");
    if (previewImg) previewImg.classList.remove("is-zoomed");
    if (stage) stage.classList.remove("is-zoomed-stage");
    document.body.style.overflow = prevOverflow;
  };

  const ensureLightbox = () => {
    if (overlay && stage && previewImg && captionEl) return;
    overlay = document.createElement("div");
    overlay.className = "vp-img-lightbox";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "图片放大预览");

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "vp-img-lightbox-close";
    closeBtn.setAttribute("aria-label", "关闭大图预览");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", closeLightbox);

    stage = document.createElement("div");
    stage.className = "vp-img-lightbox-stage";

    previewImg = document.createElement("img");
    previewImg.className = "vp-img-lightbox-img";
    previewImg.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!previewImg || !stage) return;
      const zoomed = previewImg.classList.toggle("is-zoomed");
      stage.classList.toggle("is-zoomed-stage", zoomed);
    });

    captionEl = document.createElement("div");
    captionEl.className = "vp-img-lightbox-caption";

    const hintEl = document.createElement("div");
    hintEl.className = "vp-img-lightbox-hint";
    hintEl.textContent = "点击图片切换原寸缩放 · Esc 或点击空白关闭";

    stage.appendChild(previewImg);
    overlay.appendChild(closeBtn);
    overlay.appendChild(stage);
    overlay.appendChild(captionEl);
    overlay.appendChild(hintEl);

    overlay.addEventListener("click", (e) => {
      if (e.target === overlay || e.target === stage) {
        closeLightbox();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeLightbox();
      }
    });

    document.body.appendChild(overlay);
  };

  return (src: string, alt: string) => {
    ensureLightbox();
    if (!overlay || !stage || !previewImg || !captionEl) return;
    previewImg.src = src;
    previewImg.alt = alt;
    previewImg.classList.remove("is-zoomed");
    stage.classList.remove("is-zoomed-stage");
    stage.scrollTop = 0;
    stage.scrollLeft = 0;
    captionEl.textContent = alt;
    captionEl.style.display = alt ? "block" : "none";
    prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    track("docs_image_zoom", {
      page: currentDocPage(),
      image: basenameOf(src),
    });
    requestAnimationFrame(() => {
      overlay?.classList.add("is-open");
    });
  };
}

export default {
  extends: DefaultTheme,
  enhanceApp() {
    if (typeof window === "undefined" || window.__phoneAdbDocsConsoleHook) return;
    window.__phoneAdbDocsConsoleHook = true;
    const openLightbox = setupImageLightbox();

    document.addEventListener("keydown", (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
        track("docs_search_open", { page: currentDocPage(), trigger: "shortcut" });
      }
    });

    document.addEventListener(
      "click",
      (ev) => {
        if (ev.defaultPrevented || ev.button !== 0) return;
        const target = ev.target as Element | null;
        if (!target) return;

        // 1. Search trigger
        const searchBtn = target.closest?.(".VPNavBarSearch button, .DocSearch-Button");
        if (searchBtn) {
          track("docs_search_open", { page: currentDocPage(), trigger: "click" });
          return;
        }

        // 2. Code block copy button
        const copyBtn = target.closest?.('.vp-doc div[class*="language-"] button.copy');
        if (copyBtn) {
          const box = copyBtn.closest('div[class*="language-"]');
          const langFromSpan = box?.querySelector(".lang")?.textContent?.trim() || "";
          const langFromClass = box?.className.match(/\blanguage-([a-z0-9_-]+)/i)?.[1] || "";
          const codeText = box?.querySelector("pre code")?.textContent?.trim() || "";
          const firstLine = codeText.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() || "";
          track("docs_code_copy", {
            page: currentDocPage(),
            lang: langFromSpan || langFromClass || "text",
            snippet: firstLine.slice(0, 60),
          });
          return;
        }

        if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;

        // 3. Doc image click-to-zoom
        const img = target.closest?.(".vp-doc img") as HTMLImageElement | null;
        if (img && !img.classList.contains("no-zoom") && !img.closest("a")) {
          const src = img.currentSrc || img.src;
          if (src) {
            ev.preventDefault();
            openLightbox(src, img.alt || "");
          }
          return;
        }

        const anchor = target.closest?.("a");
        if (!anchor) return;
        const href = anchor.getAttribute("href") || "";

        // 4. Hero CTA clicks
        if (anchor.closest(".VPHero .actions")) {
          track("docs_hero_cta", {
            label: anchor.textContent?.trim() || "",
            href,
          });
        }

        // 5. GitHub repository / Issues clicks
        if (href.includes("github.com/hey-yx/phone-adb-agent")) {
          const location = anchor.closest(".VPHero")
            ? "hero"
            : anchor.closest(".VPNav")
              ? "nav"
              : anchor.closest(".VPFooter")
                ? "footer"
                : "content";
          track("docs_github_click", {
            location,
            target: href.includes("/issues") ? "issues" : "repo",
            page: currentDocPage(),
          });
        }

        // 6. llms.txt / llms-full.txt clicks
        if (href.endsWith("llms.txt") || href.endsWith("llms-full.txt")) {
          track("docs_llms_click", {
            target: href.endsWith("llms-full.txt") ? "llms-full.txt" : "llms.txt",
            page: currentDocPage(),
          });
        }

        if (href === "/docs/go-console" || href === "/go-console" || href.endsWith("/go-console")) {
          ev.preventDefault();
          const pathname = window.location.pathname;
          const targetConsoleUrl = pathname.startsWith("/phoneagent/docs") ? "/phoneagent/" : "/";
          window.location.assign(targetConsoleUrl);
        }
      },
      true,
    );
  },
} satisfies Theme;
