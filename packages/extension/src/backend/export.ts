import { Marked, Renderer } from "marked";
import type { MeetingDetail } from "../shared/types.ts";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#([0-9]+);?/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&(colon|tab|newline|amp|lt|gt|quot|apos);/gi, (_, name: string) => {
      switch (name.toLowerCase()) {
        case "colon":
          return ":";
        case "tab":
          return "\t";
        case "newline":
          return "\n";
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        default:
          return "";
      }
    });
}

function normalizeUrlCandidate(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const decoded = decodeHtmlEntities(trimmed);
  // Strip ASCII control characters and whitespace often used to smuggle javascript:
  const cleaned = decoded.replace(/[\u0000-\u0020\u007f]+/g, "");
  return cleaned || null;
}

export function sanitizeLinkHref(raw: unknown): string | null {
  const cleaned = normalizeUrlCandidate(raw);
  if (!cleaned) return null;
  if (cleaned.startsWith("//")) return null;
  if (cleaned.startsWith("#")) return cleaned;
  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(cleaned);
  if (!schemeMatch) return null;
  try {
    const parsed = new URL(cleaned);
    if (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "mailto:"
    ) {
      return cleaned;
    }
    return null;
  } catch {
    return null;
  }
}

const SAFE_RASTER_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/i;

export function sanitizeImageSrc(raw: unknown): string | null {
  const cleaned = normalizeUrlCandidate(raw);
  if (!cleaned) return null;
  if (SAFE_RASTER_DATA_IMAGE_RE.test(cleaned)) return cleaned;
  try {
    const parsed = new URL(cleaned);
    return parsed.protocol === "https:" ? cleaned : null;
  } catch {
    return null;
  }
}

const ALLOWED_TAGS = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "br",
  "hr",
  "blockquote",
  "pre",
  "code",
  "ul",
  "ol",
  "li",
  "strong",
  "em",
  "del",
  "a",
  "img",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "input",
]);

const VOID_TAGS = new Set(["br", "hr", "img", "input"]);

const STRIP_DANGEROUS_BLOCK_RE =
  /<\s*(script|style|iframe|object|embed|svg|math|noscript|template|textarea|title|xmp)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;

const ATTR_RE =
  /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function parseTagAttributes(rawAttrs: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const m of rawAttrs.matchAll(ATTR_RE)) {
    const name = m[1].toLowerCase();
    const rawVal = m[2] ?? m[3] ?? m[4] ?? "";
    if (!attrs.has(name)) {
      attrs.set(name, decodeHtmlEntities(rawVal));
    }
  }
  return attrs;
}

export function sanitizeExportedHtml(html: string): string {
  let clean = html;
  let previous: string;
  do {
    previous = clean;
    clean = clean.replace(STRIP_DANGEROUS_BLOCK_RE, "");
  } while (clean !== previous);

  clean = clean.replace(/<!--[\s\S]*?-->/g, "");

  return clean.replace(/<[^>]*>?/g, (tagToken) => {
    const parsed = /^<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)\b([\s\S]*?)(\/?)\s*>$/.exec(
      tagToken,
    );
    if (!parsed) return "";
    const [, closingSlash, rawName, rawAttrs] = parsed;
    const tag = rawName.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) return "";

    if (closingSlash === "/") {
      return VOID_TAGS.has(tag) ? "" : `</${tag}>`;
    }

    const attrs = parseTagAttributes(rawAttrs);
    if (tag === "br" || tag === "hr") {
      return `<${tag} />`;
    }

    if (tag === "input") {
      if ((attrs.get("type") ?? "").toLowerCase() !== "checkbox") return "";
      const checked = attrs.has("checked") ? " checked" : "";
      return `<input type="checkbox" disabled${checked} />`;
    }

    if (tag === "img") {
      const safeSrc = sanitizeImageSrc(attrs.get("src"));
      if (!safeSrc) return "";
      const out: string[] = [`src="${escapeHtml(safeSrc)}"`];
      if (attrs.has("alt")) out.push(`alt="${escapeHtml(attrs.get("alt")!)}"`);
      if (attrs.has("title")) out.push(`title="${escapeHtml(attrs.get("title")!)}"`);
      return `<img ${out.join(" ")} />`;
    }

    if (tag === "a") {
      const safeHref = sanitizeLinkHref(attrs.get("href"));
      if (!safeHref) return "<a>";
      const out: string[] = [`href="${escapeHtml(safeHref)}"`];
      if (attrs.has("title")) out.push(`title="${escapeHtml(attrs.get("title")!)}"`);
      out.push('rel="noopener noreferrer"');
      return `<a ${out.join(" ")}>`;
    }

    if (tag === "code") {
      const cls = attrs.get("class")?.trim() ?? "";
      if (/^language-[A-Za-z0-9_+-]{1,32}$/.test(cls)) {
        return `<code class="${cls}">`;
      }
      return "<code>";
    }

    if (tag === "th" || tag === "td") {
      const align = (attrs.get("align") ?? "").toLowerCase();
      if (
        align === "left" ||
        align === "center" ||
        align === "right" ||
        align === "justify"
      ) {
        return `<${tag} align="${align}">`;
      }
      return `<${tag}>`;
    }

    if (tag === "ol") {
      const start = (attrs.get("start") ?? "").trim();
      if (/^\d{1,6}$/.test(start)) {
        return `<ol start="${start}">`;
      }
      return "<ol>";
    }

    return `<${tag}>`;
  });
}

function createSafeMarkdownRenderer(): Marked {
  const renderer = new Renderer();
  renderer.html = ({ text }) => {
    return /^<\s*br\s*\/?\s*>$/i.test(text.trim()) ? "<br />" : "";
  };
  renderer.link = function ({ href, title, tokens }) {
    const label = this.parser.parseInline(tokens);
    const safeHref = sanitizeLinkHref(href);
    if (!safeHref) return label;
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
    return `<a href="${escapeHtml(safeHref)}"${titleAttr} rel="noopener noreferrer">${label}</a>`;
  };
  renderer.image = function ({ href, title, text, tokens }) {
    const alt = tokens
      ? this.parser.parseInline(tokens, this.parser.textRenderer)
      : text;
    const safeSrc = sanitizeImageSrc(href);
    if (!safeSrc) return escapeHtml(alt);
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
    return `<img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(alt)}"${titleAttr} />`;
  };
  renderer.code = ({ text, lang, escaped }) => {
    const cleanLang = (lang || "")
      .trim()
      .match(/^[A-Za-z0-9_+-]{1,32}$/)?.[0];
    const normalized = text.replace(/\n$/, "") + "\n";
    const body = escaped ? normalized : escapeHtml(normalized);
    return cleanLang
      ? `<pre><code class="language-${cleanLang}">${body}</code></pre>\n`
      : `<pre><code>${body}</code></pre>\n`;
  };
  renderer.checkbox = ({ checked }) => {
    return `<input type="checkbox" disabled${checked ? " checked" : ""} />`;
  };

  return new Marked({ renderer });
}

const safeMarkdown = createSafeMarkdownRenderer();

const REPORT_CSP =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data: https:; object-src 'none'; base-uri 'none'; form-action 'none';";

export function buildMarkdownReport(detail: MeetingDetail): string {
  const body = detail.report?.markdown?.trim();
  if (body) return body;

  const lines: string[] = [
    `# ${detail.card.title.value}`,
    "",
    `- **预设模式**：${detail.preset.label["zh-CN"]} (${detail.preset.label.en})`,
    `- **采集时间**：${detail.card.startedAt}${detail.card.endedAt ? ` → ${detail.card.endedAt}` : ""}`,
    `- **参会人候选**：${detail.card.attendees.value.join("、") || "未标注"}`,
    "",
  ];

  for (const ch of detail.chapters) {
    lines.push(`## 第 ${ch.index} 章 · ${ch.title}`);
    if (ch.speaker.value) lines.push(`> 讲者：${ch.speaker.value}`);
    if (ch.summary) lines.push("", ch.summary);

    const chVisits = detail.visits.filter((v) => v.chapterId === ch.id);
    const seen = new Set<string>();
    for (const v of chVisits) {
      if (!v.pageId || seen.has(v.pageId)) continue;
      seen.add(v.pageId);
      const p = detail.pages.find((x) => x.id === v.pageId);
      if (!p) continue;
      lines.push("", `### [P${String(p.pageNumber).padStart(2, "0")}] ${p.ocrTitle || "Slide"}`);
      const notes = detail.artifacts.filter((a) => a.pageId === p.id && a.status !== "dismissed");
      for (const n of notes) {
        lines.push(`- **[${n.roleName}]** ${n.body}`);
      }
      const segs = detail.transcripts.filter(
        (t) => t.isFinal && t.t0Ms >= v.startedMs && (v.endedMs === undefined || t.t0Ms < v.endedMs),
      );
      if (segs.length > 0) {
        lines.push("", "**转写实录**：" + segs.map((s) => s.rawText).join(" "));
      }
    }
    lines.push("");
  }

  return lines.join("\n");
}

export function buildStandaloneHtmlReport(detail: MeetingDetail): string {
  const md = buildMarkdownReport(detail);
  const parsed = String(safeMarkdown.parse(md));
  const rendered = sanitizeExportedHtml(parsed);
  const title = escapeHtml(detail.card.title.value);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="${REPORT_CSP}" />
<title>${title} · The Museion</title>
<style>
  body {
    margin: 0;
    padding: 40px 24px 72px;
    background: #ffffff;
    color: #10254c;
    font-family: ui-rounded, "SF Pro Rounded", "Avenir Next", -apple-system, "PingFang SC", system-ui, sans-serif;
    line-height: 1.65;
  }
  main {
    max-width: 860px;
    margin: 0 auto;
    border: 1.5px solid #10254c;
    border-radius: 14px;
    padding: 36px 40px;
    background: #ffffff;
  }
  h1 { font-size: 2rem; margin-top: 0; border-bottom: 2px solid #10254c; padding-bottom: 12px; }
  h2 { margin-top: 2em; color: #1356ed; }
  blockquote { border-left: 3px solid #1356ed; margin: 12px 0; padding: 6px 14px; background: #eaf3ff; border-radius: 6px; }
  table { width: 100%; border-collapse: collapse; margin: 16px 0; }
  th, td { border: 1px solid #c7d4e7; padding: 8px 12px; text-align: left; }
  th { background: #f3f7fe; }
  code { background: #f3f7fe; padding: 2px 6px; border-radius: 5px; }
  @media print {
    body { padding: 0; }
    main { border: none; padding: 0; max-width: none; }
  }
</style>
</head>
<body>
  <main>${rendered}</main>
</body>
</html>`;
}
