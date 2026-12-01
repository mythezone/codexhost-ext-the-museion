import { useMemo } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { ArrowLeft, Download, Printer, Sparkles } from "lucide-react";
import type { Locale, MeetingDetail } from "../shared/types";
import { translate } from "../shared/i18n";

export function ReportReader({
  locale,
  detail,
  markdown,
  onBackToWorkspace,
  onJumpToPageNumber,
  onDownloadMarkdown,
  onDownloadHtml,
  onRegenerate,
}: {
  locale: Locale;
  detail: MeetingDetail;
  markdown: string;
  onBackToWorkspace: () => void;
  onJumpToPageNumber: (pageNumber: number) => void;
  onDownloadMarkdown: () => void;
  onDownloadHtml: () => void;
  onRegenerate: () => void;
}) {
  const l = (en: string, zh: string) => translate(locale, en, zh);

  const html = useMemo(() => {
    const raw = String(marked.parse(markdown || ""));
    const withCitations = raw.replace(
      /\[P(\d{1,3})\]/g,
      (_m, num) => `<button type="button" class="cite-btn" data-jump-page="${Number(num)}">P${String(num).padStart(2, "0")}</button>`,
    );
    return DOMPurify.sanitize(withCitations, {
      ADD_ATTR: ["data-jump-page", "type"],
    });
  }, [markdown]);

  return (
    <main className="report-shell">
      <div className="ws-topbar" style={{ marginBottom: 14 }}>
        <div className="ws-title-group">
          <button type="button" onClick={onBackToWorkspace}>
            <ArrowLeft size={16} />
            {l("Back to Workspace", "返回工作台")}
          </button>
          <h2>{detail.card.title.value}</h2>
          <span className="tag">{detail.preset.label[locale]}</span>
        </div>
        <div className="tools" style={{ margin: 0 }}>
          <button type="button" onClick={onRegenerate}>
            <Sparkles size={15} />
            {l("Regenerate", "重新总结")}
          </button>
          <button type="button" onClick={onDownloadMarkdown}>
            <Download size={15} />
            Markdown
          </button>
          <button type="button" onClick={onDownloadHtml}>
            <Download size={15} />
            HTML
          </button>
          <button type="button" className="primary" onClick={() => window.print()}>
            <Printer size={15} />
            {l("Print / PDF", "打印 / 导出 PDF")}
          </button>
        </div>
      </div>

      <article
        className="report-card prose"
        onClick={(e) => {
          const target = (e.target as Element)?.closest<HTMLElement>("[data-jump-page]");
          if (target) {
            const num = Number(target.dataset.jumpPage);
            if (Number.isFinite(num) && num > 0) onJumpToPageNumber(num);
          }
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </main>
  );
}
