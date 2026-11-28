import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";

const ROOT_DIR = resolve(import.meta.dir, "..");
const WEB_PUBLIC_DIR = resolve(ROOT_DIR, "web/public");
const DOCS_PUBLIC_DIR = resolve(ROOT_DIR, "docs/public");

function buildPngIco(entries: Array<{ size: number; png: Buffer }>): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = 1 (ICO)
  header.writeUInt16LE(entries.length, 4);

  const dirSize = 16 * entries.length;
  let offset = 6 + dirSize;
  const dirBuffers: Buffer[] = [];
  const dataBuffers: Buffer[] = [];

  for (const entry of entries) {
    const dir = Buffer.alloc(16);
    const dim = entry.size >= 256 ? 0 : entry.size;
    dir.writeUInt8(dim, 0); // width
    dir.writeUInt8(dim, 1); // height
    dir.writeUInt8(0, 2); // color palette
    dir.writeUInt8(0, 3); // reserved
    dir.writeUInt16LE(1, 4); // color planes
    dir.writeUInt16LE(32, 6); // bits per pixel
    dir.writeUInt32LE(entry.png.length, 8); // bytes in resource
    dir.writeUInt32LE(offset, 12); // offset
    dirBuffers.push(dir);
    dataBuffers.push(entry.png);
    offset += entry.png.length;
  }

  return Buffer.concat([header, ...dirBuffers, ...dataBuffers]);
}

function buildOgCoverSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" fill="none">
  <defs>
    <linearGradient id="ogBg" x1="0" y1="0" x2="1200" y2="630" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#0d1117" />
      <stop offset="55%" stop-color="#161616" />
      <stop offset="100%" stop-color="#0b1c3d" />
    </linearGradient>
    <radialGradient id="ogGlowBlue" cx="76%" cy="50%" r="48%">
      <stop offset="0%" stop-color="#0052d9" stop-opacity="0.42" />
      <stop offset="60%" stop-color="#4589ff" stop-opacity="0.12" />
      <stop offset="100%" stop-color="#0d1117" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="tileGrad" x1="0" y1="0" x2="96" y2="96" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#0b63f6" />
      <stop offset="55%" stop-color="#0052d9" />
      <stop offset="100%" stop-color="#002a7c" />
    </linearGradient>
    <linearGradient id="screenGrad" x1="0" y1="0" x2="210" y2="390" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#131e33" />
      <stop offset="100%" stop-color="#090f1a" />
    </linearGradient>
  </defs>

  <!-- Architectural Carbon dark base -->
  <rect width="1200" height="630" fill="url(#ogBg)" />
  <rect width="1200" height="630" fill="url(#ogGlowBlue)" />

  <!-- Subtle architectural blueprint grid -->
  <g stroke="#78a9ff" stroke-opacity="0.07" stroke-width="1">
    <line x1="80" y1="0" x2="80" y2="630" />
    <line x1="240" y1="0" x2="240" y2="630" />
    <line x1="400" y1="0" x2="400" y2="630" />
    <line x1="560" y1="0" x2="560" y2="630" />
    <line x1="720" y1="0" x2="720" y2="630" />
    <line x1="880" y1="0" x2="880" y2="630" />
    <line x1="1040" y1="0" x2="1040" y2="630" />
    <line x1="0" y1="90" x2="1200" y2="90" />
    <line x1="0" y1="210" x2="1200" y2="210" />
    <line x1="0" y1="330" x2="1200" y2="330" />
    <line x1="0" y1="450" x2="1200" y2="450" />
    <line x1="0" y1="570" x2="1200" y2="570" />
  </g>

  <!-- Outer hairline border -->
  <rect x="28" y="28" width="1144" height="574" stroke="#ffffff" stroke-opacity="0.09" stroke-width="1.5" />
  <rect x="28" y="28" width="160" height="3" fill="#0052d9" />

  <!-- Left Column: Brand Mark + Title + Badges -->
  <g transform="translate(88, 126)">
    <!-- Brand Mark Tile (96x96) -->
    <rect x="0" y="0" width="96" height="96" rx="18" fill="url(#tileGrad)" />
    <rect x="1.5" y="1.5" width="93" height="93" rx="16.5" stroke="#ffffff" stroke-opacity="0.18" stroke-width="2" />
    <rect x="28" y="16" width="40" height="64" rx="6" fill="#ffffff" />
    <rect x="32.5" y="22.5" width="31" height="47" rx="3" fill="#0f172a" />
    <g stroke="#78a9ff" stroke-width="3" stroke-linecap="square">
      <path d="M37 33 V27.5 H42.5" />
      <path d="M53.5 27.5 H59 V33" />
      <path d="M37 57 V62.5 H42.5" />
      <path d="M53.5 62.5 H59 V57" />
    </g>
    <circle cx="48" cy="46" r="8" stroke="#4589ff" stroke-width="2.5" />
    <circle cx="48" cy="46" r="3.8" fill="#ffffff" />

    <!-- Kicker -->
    <text x="120" y="38" fill="#78a9ff" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="16" font-weight="600" letter-spacing="2">OPEN VISUAL AUTOMATION</text>
    <text x="120" y="72" fill="#c6c6c6" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="22" font-weight="500">hey-yx.com/phoneagent</text>
  </g>

  <!-- Main Heading -->
  <text x="88" y="302" fill="#f4f4f4" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="60" font-weight="700" letter-spacing="-1">Phone ADB Agent</text>
  <text x="88" y="356" fill="#a8b3cf" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="28" font-weight="400">Android Visual Automation Console</text>
  <text x="88" y="396" fill="#7c879d" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="18">TypeScript · Elysia · React · Vite · Bun · SQLite</text>

  <!-- 3 Carbon Sharp Pill Badges -->
  <g transform="translate(88, 444)" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="17" font-weight="600">
    <rect x="0" y="0" width="164" height="44" fill="#0052d9" />
    <text x="82" y="28" fill="#ffffff" text-anchor="middle">ADB + scrcpy</text>

    <rect x="180" y="0" width="154" height="44" fill="#1e293b" stroke="#4589ff" stroke-width="1.5" />
    <text x="257" y="28" fill="#78a9ff" text-anchor="middle">Vision LLM</text>

    <rect x="350" y="0" width="174" height="44" fill="#1e293b" stroke="#393939" stroke-width="1.5" />
    <text x="437" y="28" fill="#e2e8f0" text-anchor="middle">Multi-Device</text>
  </g>

  <!-- Right Column: Stylized Wireframe Device & VLM Telemetry -->
  <g transform="translate(770, 96)">
    <!-- Secondary Ghost Frame -->
    <rect x="74" y="-14" width="218" height="410" rx="22" stroke="#4589ff" stroke-opacity="0.28" stroke-width="2" />

    <!-- Main Device Frame -->
    <rect x="34" y="12" width="234" height="422" rx="26" fill="#1b2436" stroke="#78a9ff" stroke-opacity="0.65" stroke-width="2.5" />
    <rect x="48" y="34" width="206" height="370" rx="12" fill="url(#screenGrad)" stroke="#2d3b55" stroke-width="1.5" />

    <!-- Speaker & Home Bar -->
    <rect x="122" y="20" width="58" height="5" rx="2.5" fill="#475569" />
    <rect x="116" y="416" width="70" height="5" rx="2.5" fill="#475569" />

    <!-- Screen Grid Inside Wireframe -->
    <g stroke="#4589ff" stroke-opacity="0.14" stroke-width="1">
      <line x1="48" y1="120" x2="254" y2="120" />
      <line x1="48" y1="218" x2="254" y2="218" />
      <line x1="48" y1="316" x2="254" y2="316" />
      <line x1="151" y1="34" x2="151" y2="404" />
    </g>

    <!-- Mock UI Cards Inside Phone -->
    <rect x="66" y="56" width="170" height="44" rx="4" fill="#18243a" stroke="#334155" stroke-width="1" />
    <rect x="78" y="70" width="94" height="8" rx="2" fill="#4589ff" fill-opacity="0.7" />
    <rect x="78" y="84" width="60" height="6" rx="2" fill="#64748b" />

    <!-- VLM Scan Brackets -->
    <g stroke="#78a9ff" stroke-width="4.5" stroke-linecap="square">
      <path d="M84 164 V142 H106" />
      <path d="M196 142 H218 V164" />
      <path d="M84 274 V296 H106" />
      <path d="M196 296 H218 V274" />
    </g>

    <!-- Target Reticle -->
    <circle cx="151" cy="219" r="38" stroke="#4589ff" stroke-opacity="0.5" stroke-width="2" />
    <circle cx="151" cy="219" r="22" stroke="#78a9ff" stroke-width="3" />
    <line x1="151" y1="170" x2="151" y2="184" stroke="#78a9ff" stroke-width="2.5" />
    <line x1="151" y1="254" x2="151" y2="268" stroke="#78a9ff" stroke-width="2.5" />
    <line x1="102" y1="219" x2="116" y2="219" stroke="#78a9ff" stroke-width="2.5" />
    <line x1="186" y1="219" x2="200" y2="219" stroke="#78a9ff" stroke-width="2.5" />
    <circle cx="151" cy="219" r="7.5" fill="#ffffff" />

    <!-- Telemetry Floating Chips -->
    <g font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="14" font-weight="600">
      <rect x="-64" y="78" width="168" height="36" fill="#0f172a" stroke="#0052d9" stroke-width="1.5" />
      <circle cx="-46" cy="96" r="4.5" fill="#22c55e" />
      <text x="-32" y="101" fill="#e2e8f0">5-180ms scrcpy</text>

      <rect x="208" y="304" width="144" height="36" fill="#0f172a" stroke="#4589ff" stroke-width="1.5" />
      <text x="280" y="327" fill="#78a9ff" text-anchor="middle">WebCodecs</text>

      <rect x="-46" y="348" width="148" height="36" fill="#0f172a" stroke="#393939" stroke-width="1.5" />
      <text x="28" y="371" fill="#f4f4f4" text-anchor="middle">Safety Guard</text>
    </g>
  </g>
</svg>`;
}

async function main() {
  mkdirSync(WEB_PUBLIC_DIR, { recursive: true });
  mkdirSync(DOCS_PUBLIC_DIR, { recursive: true });

  const faviconSvg = readFileSync(resolve(WEB_PUBLIC_DIR, "favicon.svg"));
  const logoSvg = readFileSync(resolve(WEB_PUBLIC_DIR, "logo.svg"));
  const ogCoverSvg = Buffer.from(buildOgCoverSvg(), "utf8");

  const [png16, png32, appleTouch180, ogCoverPng] = await Promise.all([
    sharp(faviconSvg, { density: 300 }).resize(16, 16).png().toBuffer(),
    sharp(faviconSvg, { density: 300 }).resize(32, 32).png().toBuffer(),
    sharp(logoSvg, { density: 300 }).resize(180, 180).png().toBuffer(),
    sharp(ogCoverSvg, { density: 144 }).resize(1200, 630).png().toBuffer(),
  ]);

  const icoBuffer = buildPngIco([
    { size: 16, png: png16 },
    { size: 32, png: png32 },
  ]);

  writeFileSync(resolve(WEB_PUBLIC_DIR, "favicon-32x32.png"), png32);
  writeFileSync(resolve(WEB_PUBLIC_DIR, "favicon.ico"), icoBuffer);
  writeFileSync(resolve(WEB_PUBLIC_DIR, "apple-touch-icon.png"), appleTouch180);
  writeFileSync(resolve(WEB_PUBLIC_DIR, "og-cover.png"), ogCoverPng);

  const sharedFiles = [
    "logo.svg",
    "favicon.svg",
    "favicon.ico",
    "favicon-32x32.png",
    "apple-touch-icon.png",
    "og-cover.png",
  ];

  for (const filename of sharedFiles) {
    copyFileSync(resolve(WEB_PUBLIC_DIR, filename), resolve(DOCS_PUBLIC_DIR, filename));
  }

  console.log(`Generated and synced ${sharedFiles.length} icon & OG assets to web/public and docs/public.`);
}

main().catch((err) => {
  console.error("Failed to generate icons:", err);
  process.exit(1);
});
