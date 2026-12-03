import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Extracts matching bilingual version sections from CHANGELOG.md for GitHub Releases. */
export function extractChangelogNotes(changelog: string, tagName: string): string {
  const version = tagName.trim().replace(/^v/i, "");
  if (!version) return "";

  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const headingRegex = new RegExp(`^##\\s+\\[${escaped}\\](?:\\s+-.*)?$`);
  const nextSectionRegex = /^(?:##\s+\[|---$)/;

  const lines = changelog.replace(/\r\n/g, "\n").split("\n");
  const sections: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    if (!headingRegex.test(lines[i]!.trim())) continue;
    const bodyLines: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j]!;
      if (nextSectionRegex.test(line.trim())) break;
      bodyLines.push(line);
    }
    const body = bodyLines.join("\n").trim();
    if (body) sections.push(body);
  }

  return sections.join("\n\n---\n\n").trim();
}

if (import.meta.main) {
  const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME ?? "";
  const changelogPath = resolve(process.cwd(), "CHANGELOG.md");
  const raw = readFileSync(changelogPath, "utf8");
  const notes = extractChangelogNotes(raw, tag);
  if (notes) {
    process.stdout.write(`${notes}\n`);
  }
}
