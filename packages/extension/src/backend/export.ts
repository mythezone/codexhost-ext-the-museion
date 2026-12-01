import { marked } from "marked";
import type { MeetingDetail } from "../shared/types.ts";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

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
  const rendered = String(marked.parse(md));
  const title = escapeHtml(detail.card.title.value);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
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
