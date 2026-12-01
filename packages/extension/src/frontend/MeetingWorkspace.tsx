import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Camera,
  Check,
  Copy,
  ExternalLink,
  FilePlus2,
  FileText,
  FolderPlus,
  Mic,
  MicOff,
  Monitor,
  PauseCircle,
  PlayCircle,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import type {
  AgentArtifact,
  Locale,
  MeetingDetail,
  PageVisit,
  SlidePage,
  TranscriptSegment,
} from "../shared/types";
import { translate } from "../shared/i18n";
import type { RpcClient } from "./rpc-client";
import { SourceSetupModal } from "./SourceSetupModal";

function formatClock(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function renderAlignedText(seg: TranscriptSegment) {
  if (!seg.alignedTerms?.length) return seg.rawText;
  const parts: { text: string; title?: string }[] = [];
  let cursor = 0;
  const sorted = [...seg.alignedTerms]
    .map((t) => ({
      ...t,
      idx: seg.rawText.indexOf(t.rawSpan),
    }))
    .filter((t) => t.idx >= 0)
    .sort((a, b) => a.idx - b.idx);

  for (const hit of sorted) {
    if (hit.idx < cursor) continue;
    if (hit.idx > cursor) {
      parts.push({ text: seg.rawText.slice(cursor, hit.idx) });
    }
    parts.push({
      text: hit.canonical,
      title: `原转写: ${hit.rawSpan} (${hit.source}, ${(hit.confidence * 100).toFixed(0)}%)`,
    });
    cursor = hit.idx + hit.rawSpan.length;
  }
  if (cursor < seg.rawText.length) {
    parts.push({ text: seg.rawText.slice(cursor) });
  }
  return (
    <>
      {parts.map((part, i) =>
        part.title ? (
          <mark key={i} className="ws-term-mark" title={part.title}>
            {part.text}
          </mark>
        ) : (
          <Fragment key={i}>{part.text}</Fragment>
        ),
      )}
    </>
  );
}

function SlideThumbCard({
  rpc,
  meetingId,
  page,
  visitCount,
  selected,
  onClick,
}: {
  rpc: RpcClient;
  meetingId: string;
  page: SlidePage;
  visitCount: number;
  selected: boolean;
  onClick: () => void;
}) {
  const [src, setSrc] = useState<string>("");
  useEffect(() => {
    let alive = true;
    void rpc
      .loadThumbDataUrl(meetingId, page.id)
      .then((u) => {
        if (alive) setSrc(u);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [rpc, meetingId, page.id]);

  return (
    <button
      type="button"
      className={`ws-slide-thumb${selected ? " selected" : ""}`}
      onClick={onClick}
    >
      {src ? (
        <img className="ws-thumb-img" src={src} alt={`P${page.pageNumber}`} />
      ) : (
        <div className="ws-thumb-img" />
      )}
      <div className="ws-thumb-meta">
        <div className="ws-thumb-title">
          P{String(page.pageNumber).padStart(2, "0")} · {page.ocrTitle || page.sceneKind}
        </div>
        <div className="ws-thumb-badges">
          <span>{formatClock(page.createdMs)}</span>
          {visitCount > 1 && <span>×{visitCount}</span>}
          {page.starred && <span>★</span>}
          {page.manual && <span>M</span>}
        </div>
      </div>
    </button>
  );
}

export function MeetingWorkspace({
  locale,
  rpc,
  detail,
  selectedPageId,
  setSelectedPageId,
  onBack,
  onOpenReport,
  onRefresh,
  onJumpToPageNumber,
}: {
  locale: Locale;
  rpc: RpcClient;
  detail: MeetingDetail;
  selectedPageId: string | null;
  setSelectedPageId: (id: string | null) => void;
  onBack: () => void;
  onOpenReport: () => void;
  onRefresh: () => Promise<void>;
  onJumpToPageNumber: (num: number) => void;
}) {
  const l = (en: string, zh: string) => translate(locale, en, zh);
  const { card, preset, chapters, pages, visits, transcripts, artifacts, qaMessages, runs } =
    detail;

  const activePage = useMemo(() => {
    if (selectedPageId) {
      const hit = pages.find((p) => p.id === selectedPageId);
      if (hit) return hit;
    }
    return pages[pages.length - 1] ?? null;
  }, [pages, selectedPageId]);

  const visitsForActivePage = useMemo(
    () => (activePage ? visits.filter((v) => v.pageId === activePage.id) : []),
    [visits, activePage],
  );
  const [selectedVisitId, setSelectedVisitId] = useState<string | null>(null);
  const activeVisit: PageVisit | null = useMemo(() => {
    if (selectedVisitId) {
      const hit = visitsForActivePage.find((v) => v.id === selectedVisitId);
      if (hit) return hit;
    }
    return visitsForActivePage[visitsForActivePage.length - 1] ?? null;
  }, [visitsForActivePage, selectedVisitId]);

  const [fullImgUrl, setFullImgUrl] = useState<string>("");
  useEffect(() => {
    if (!activePage) {
      setFullImgUrl("");
      return;
    }
    let alive = true;
    void rpc
      .loadFullSlideDataUrl(card.id, activePage.id)
      .then((u) => {
        if (alive) setFullImgUrl(u);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [rpc, card.id, activePage?.id]);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleInput, setTitleInput] = useState(card.title.value);
  useEffect(() => {
    setTitleInput(card.title.value);
  }, [card.title.value]);

  const [qaScope, setQaScope] = useState<"page" | "chapter" | "meeting">(
    activePage ? "page" : "meeting",
  );
  const [qaInput, setQaInput] = useState("");
  const [asking, setAsking] = useState(false);
  const [manualText, setManualText] = useState("");
  const [showManualInput, setShowManualInput] = useState(false);
  const [switchSourceOpen, setSwitchSourceOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const pageTranscripts = useMemo(() => {
    if (!activeVisit) {
      // Show latest 25 segments if no visit matched
      return transcripts.slice(-25);
    }
    return transcripts.filter(
      (t) =>
        t.t0Ms >= activeVisit.startedMs - 1500 &&
        (activeVisit.endedMs === undefined || t.t0Ms <= activeVisit.endedMs + 1500),
    );
  }, [transcripts, activeVisit]);

  const pageArtifacts = useMemo(() => {
    return artifacts.filter((a) => {
      if (a.status === "dismissed" || a.kind === "nudge") return false;
      if (activePage) return a.pageId === activePage.id || (!a.pageId && a.chapterId === activePage.firstChapterId);
      return true;
    });
  }, [artifacts, activePage]);

  const visitCountsByPage = useMemo(() => {
    const map = new Map<string, number>();
    for (const v of visits) {
      if (v.pageId) map.set(v.pageId, (map.get(v.pageId) ?? 0) + 1);
    }
    return map;
  }, [visits]);

  async function runCmd(method: string, params: Record<string, unknown> = {}) {
    await rpc.call(method, { meetingId: card.id, ...params });
    await onRefresh();
  }

  async function submitQuestion() {
    const q = qaInput.trim();
    if (!q || asking) return;
    setAsking(true);
    setQaInput("");
    try {
      const scopeId =
        qaScope === "page"
          ? activePage?.id
          : qaScope === "chapter"
            ? activeVisit?.chapterId ?? chapters[chapters.length - 1]?.id
            : undefined;
      await rpc.call("meetings/ask", {
        meetingId: card.id,
        scope: qaScope,
        scopeId,
        question: q,
      });
      await onRefresh();
    } finally {
      setAsking(false);
    }
  }

  function renderCitations(text: string) {
    const parts = text.split(/(\[P\d{1,3}\])/g);
    return parts.map((part, idx) => {
      const m = /^\[P(\d{1,3})\]$/.exec(part);
      if (!m) return <Fragment key={idx}>{part}</Fragment>;
      const num = Number(m[1]);
      return (
        <button
          key={idx}
          type="button"
          className="cite-btn"
          onClick={() => onJumpToPageNumber(num)}
        >
          P{String(num).padStart(2, "0")}
        </button>
      );
    });
  }

  const isLiveOrFrozen = card.status === "live" || card.status === "frozen";

  return (
    <main className="ws-shell">
      <div className="ws-topbar">
        <div className="ws-title-group">
          <button type="button" onClick={onBack}>
            <ArrowLeft size={16} />
            {l("Hub", "广场")}
          </button>
          <span className={`status ${card.status}`}>
            {card.status === "live"
              ? l("Live", "旁听中")
              : card.status === "frozen"
                ? l("Frozen", "冻结中")
                : card.status === "processing"
                  ? l("Summarizing", "整理中")
                  : l("Completed", "已完成")}
          </span>
          {editingTitle ? (
            <form
              style={{ display: "flex", gap: 6 }}
              onSubmit={async (e) => {
                e.preventDefault();
                await runCmd("meetings/update-metadata", {
                  title: titleInput,
                  confirmTitle: true,
                });
                setEditingTitle(false);
              }}
            >
              <input
                value={titleInput}
                onChange={(e) => setTitleInput(e.target.value)}
                autoFocus
              />
              <button type="submit" className="primary">
                <Check size={14} />
              </button>
            </form>
          ) : (
            <h2
              className={!card.title.confirmed ? "draft-underline" : ""}
              onClick={() => setEditingTitle(true)}
              title={l("Click to edit & confirm title", "点击修改或确认会议主题")}
              style={{ cursor: "pointer" }}
            >
              {card.title.value}
            </h2>
          )}
          <span className="tag">{preset.label[locale]}</span>
          <span className="tag">
            {card.captureMode === "window" ? (
              <>
                <Monitor size={12} /> {card.sourceWindowTitle || l("No window bound", "未指定窗口")}
              </>
            ) : card.captureMode === "mic_only" ? (
              <>
                <Mic size={12} /> {l("Mic Only", "仅麦克风")}
              </>
            ) : (
              <>
                <FileText size={12} /> {l("Imported", "离线导入")}
              </>
            )}
          </span>
          {card.sourceStatus === "interrupted" && (
            <span className="status processing">
              {l("Source Interrupted", "画面中断")}
            </span>
          )}
        </div>

        <div className="tools" style={{ margin: 0 }}>
          {detail.audioSegments.length > 0 && (
            <button
              type="button"
              className="danger"
              onClick={() => runCmd("meetings/delete-audio")}
              title={l("Delete raw audio segments only (keeps notes)", "仅删除原始录音，保留笔记与截图")}
            >
              <Trash2 size={14} />
              {l("Delete Audio", "仅删录音")} ({detail.audioSegments.length})
            </button>
          )}
          <button type="button" onClick={onOpenReport}>
            <FileText size={15} />
            {detail.report ? l("View Report", "阅读总报告") : l("Export / Preview", "预览导出")}
          </button>
        </div>
      </div>

      {card.sourceStatus === "interrupted" && card.sourceStatusReason && (
        <div className="perm-banner warn" style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <ShieldAlert size={16} />
            <strong>{l("Capture Notice", "旁路捕获提示")}:</strong>
            <span className="small">{card.sourceStatusReason}</span>
          </div>
          <div className="tools" style={{ margin: 0 }}>
            <button type="button" onClick={() => setSwitchSourceOpen(true)}>
              <Monitor size={14} />
              {l("Switch Window", "切换窗口")}
            </button>
            <button
              type="button"
              className="primary"
              onClick={() =>
                rpc.call("helper/request-permissions", {
                  mic: true,
                  speech: true,
                  openScreenSettings: true,
                })
              }
            >
              <ExternalLink size={14} />
              {l("Open Screen Settings", "打开录屏权限设置")}
            </button>
          </div>
        </div>
      )}

      {detail.activeNudge && (
        <div className="ws-nudge-banner">
          <div>
            <strong>{detail.activeNudge.roleName} · </strong>
            <span>{detail.activeNudge.body}</span>
          </div>
          <div className="tools" style={{ margin: 0 }}>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(detail.activeNudge!.body).catch(() => {});
              }}
            >
              <Copy size={13} />
              {l("Copy", "复制")}
            </button>
            <button
              type="button"
              onClick={() =>
                runCmd("meetings/update-artifact", {
                  artifactId: detail.activeNudge!.id,
                  status: "pinned",
                })
              }
            >
              {l("Pin", "钉住")}
            </button>
            <button
              type="button"
              onClick={() =>
                runCmd("meetings/update-artifact", {
                  artifactId: detail.activeNudge!.id,
                  status: "dismissed",
                })
              }
            >
              {l("Dismiss", "忽略")}
            </button>
          </div>
        </div>
      )}

      <div className="ws-grid">
        {/* LEFT: Chapters & Slide Thumbnails */}
        <aside className="ws-col ws-rail">
          <div className="ws-rail-head">
            <h3>{l("Chapters & Slides", "章节与子页")}</h3>
            <button
              type="button"
              style={{ minHeight: 28, padding: "2px 8px", fontSize: ".78rem" }}
              onClick={() => runCmd("meetings/split-chapter")}
            >
              <FolderPlus size={13} />
              {l("Split", "分章")}
            </button>
          </div>

          <div className="ws-rail-list">
            {chapters.map((ch) => {
              const chVisits = visits.filter((v) => v.chapterId === ch.id);
              const seenPageIds: string[] = [];
              for (const v of chVisits) {
                if (v.pageId && !seenPageIds.includes(v.pageId)) {
                  seenPageIds.push(v.pageId);
                }
              }
              const chPages = seenPageIds
                .map((pid) => pages.find((p) => p.id === pid))
                .filter((p): p is SlidePage => Boolean(p));

              return (
                <div key={ch.id} className="ws-chapter">
                  <div className="ws-chapter-head">
                    <span>
                      {ch.index}. {ch.title}
                    </span>
                    <span className="muted small">{formatClock(ch.startedMs)}</span>
                  </div>
                  {chPages.map((p) => (
                    <SlideThumbCard
                      key={p.id}
                      rpc={rpc}
                      meetingId={card.id}
                      page={p}
                      visitCount={visitCountsByPage.get(p.id) ?? 1}
                      selected={activePage?.id === p.id}
                      onClick={() => {
                        setSelectedPageId(p.id);
                        setSelectedVisitId(null);
                      }}
                    />
                  ))}
                  {chPages.length === 0 && (
                    <div className="small muted" style={{ padding: "4px 6px" }}>
                      {l("No slides in chapter yet", "本章节暂无截图子页")}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </aside>

        {/* CENTER: Control Bar, Slide, Visits, Transcripts, Notes */}
        <section className="ws-col ws-center">
          <div className="ws-control-bar">
            <button
              type="button"
              onClick={() => setSwitchSourceOpen(true)}
              title={l("Pick or switch target window", "选择或切换旁路窗口")}
            >
              <Monitor size={14} />
              {l("Window", "选窗口")}
            </button>
            <button
              type="button"
              onClick={() => runCmd("meetings/capture-now", { forceNewPage: false })}
              title="⌥⇧S"
            >
              <Camera size={14} />
              {l("Capture", "截页")}
            </button>
            <button type="button" onClick={() => runCmd("meetings/split-chapter")} title="⌥⇧C">
              <FolderPlus size={14} />
              {l("Chapter", "分章")}
            </button>
            <button
              type="button"
              className={card.frozen ? "active-pill" : ""}
              onClick={() => runCmd("meetings/toggle-freeze")}
              title="⌥⇧F"
            >
              {card.frozen ? <PlayCircle size={14} /> : <PauseCircle size={14} />}
              {card.frozen ? l("Resume", "恢复检测") : l("Freeze", "冻结截图")}
            </button>
            {activePage && (
              <button
                type="button"
                className={activePage.starred ? "active-pill" : ""}
                onClick={() => runCmd("meetings/star-page", { pageId: activePage.id })}
                title="⌥⇧Q"
              >
                <Star size={14} />
                {activePage.starred ? l("Starred", "已标星") : l("Star", "标星")}
              </button>
            )}
            <button
              type="button"
              onClick={() => runCmd("meetings/undo-auto-page")}
              title="⌥⇧Z"
            >
              <Undo2 size={14} />
              {l("Undo Auto", "撤自动页")}
            </button>
            <button
              type="button"
              className={card.micEnabled ? "active-pill" : ""}
              onClick={() => runCmd("meetings/toggle-mic")}
            >
              {card.micEnabled ? <Mic size={14} /> : <MicOff size={14} />}
              {card.micEnabled ? l("Mic On", "麦开") : l("Mic Off", "麦关")}
            </button>
            <button type="button" onClick={() => fileRef.current?.click()}>
              <Upload size={14} />
              {l("Add Image", "导入图")}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                const buf = await file.arrayBuffer();
                const bytes = new Uint8Array(buf);
                let b64 = "";
                for (let i = 0; i < bytes.length; i += 8192) {
                  b64 += String.fromCharCode(...bytes.subarray(i, i + 8192));
                }
                const ext = file.name.endsWith(".jpg") || file.name.endsWith(".jpeg")
                  ? ".jpg"
                  : file.name.endsWith(".webp")
                    ? ".webp"
                    : ".png";
                await runCmd("meetings/import-slide", {
                  imageBase64: btoa(b64),
                  ext,
                  ocrTitle: file.name.replace(/\.[^.]+$/, ""),
                });
              }}
            />
            <button type="button" onClick={() => setShowManualInput(!showManualInput)}>
              <FilePlus2 size={14} />
              {l("Add Speech", "补转写")}
            </button>
            {isLiveOrFrozen ? (
              <button
                type="button"
                className="danger"
                onClick={() => runCmd("meetings/stop-capture", { generateReport: true })}
              >
                <Square size={14} />
                {l("Stop & Summarize", "停会出纪要")}
              </button>
            ) : (
              <button
                type="button"
                className="primary"
                onClick={() => runCmd("meetings/generate-report")}
              >
                <Sparkles size={14} />
                {l("Summarize", "生成总报告")}
              </button>
            )}
          </div>

          {showManualInput && (
            <form
              className="panel"
              style={{ padding: 10, display: "flex", gap: 8 }}
              onSubmit={async (e) => {
                e.preventDefault();
                if (!manualText.trim()) return;
                await runCmd("meetings/import-transcript", { text: manualText.trim() });
                setManualText("");
                setShowManualInput(false);
              }}
            >
              <input
                style={{ flex: 1, padding: "6px 10px", borderRadius: 8, border: "1px solid var(--line)" }}
                value={manualText}
                onChange={(e) => setManualText(e.target.value)}
                placeholder={l("Paste or type spoken notes for current page…", "输入或粘贴一段演讲文本，自动触发对齐与书记总结…")}
              />
              <button type="submit" className="primary">
                {l("Add", "提交")}
              </button>
            </form>
          )}

          {/* Slide Image & Visit Switcher */}
          <div className="ws-slide-stage">
            {activePage ? (
              <>
                {fullImgUrl ? (
                  <img src={fullImgUrl} alt={`P${activePage.pageNumber}`} />
                ) : (
                  <div className="muted" style={{ padding: 48 }}>
                    {l("Loading slide image…", "正在加载原图…")}
                  </div>
                )}
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
                  <div className="tools" style={{ margin: 0 }}>
                    <span className="tag">
                      P{String(activePage.pageNumber).padStart(2, "0")}
                    </span>
                    <span className="tag">{activePage.sceneKind}</span>
                    {activePage.parentPageId && (
                      <span className="tag">{l("Progressive", "渐进更新")}</span>
                    )}
                    {activePage.ocrTitle && <strong>{activePage.ocrTitle}</strong>}
                  </div>
                  <span className="small muted">
                    {activePage.width > 0 ? `${activePage.width}×${activePage.height}` : ""}
                  </span>
                </div>
                {visitsForActivePage.length > 0 && (
                  <div className="ws-visit-tabs">
                    {visitsForActivePage.map((v, idx) => {
                      const ch = chapters.find((c) => c.id === v.chapterId);
                      return (
                        <button
                          key={v.id}
                          type="button"
                          className={activeVisit?.id === v.id ? "primary" : ""}
                          onClick={() => setSelectedVisitId(v.id)}
                        >
                          {l("Visit", "展示")} {idx + 1} · {ch?.title || "Ch"} ({formatClock(v.startedMs)})
                        </button>
                      );
                    })}
                  </div>
                )}
              </>
            ) : (
              <div className="muted" style={{ padding: 42 }}>
                {card.captureMode === "mic_only"
                  ? l("Microphone-only mode (no screen frames). Speak or add notes directly.", "当前为「仅麦克风」无画面模式，转写与笔记将按时间与章节记录。")
                  : l("Waiting for the first stable slide frame, or click Capture / Add Image.", "等待首个稳定画面落页，或点击上方「截页 / 导入图」。")}
              </div>
            )}
          </div>

          {/* Transcripts Block */}
          <div className="ws-block">
            <h3>
              <span>{l("Transcript (Aligned Terms Highlighted)", "实时转写（OCR 术语自动对齐高亮）")}</span>
              <span className="small muted">{pageTranscripts.length} {l("segments", "段")}</span>
            </h3>
            {pageTranscripts.length === 0 ? (
              <p className="muted small">
                {l("No speech segments recorded in this window yet.", "当前时段暂无语音转写记录。")}
              </p>
            ) : (
              pageTranscripts.map((seg) => (
                <div
                  key={seg.id}
                  className={`ws-transcript-line${seg.isFinal ? "" : " partial"}`}
                >
                  <span className="ws-track-badge">
                    {seg.track === "local_mic"
                      ? l("Mic", "本机话筒")
                      : seg.track === "imported"
                        ? l("Import", "导入")
                        : l("Speaker", "会议侧")}
                  </span>
                  <span className="small muted" style={{ marginRight: 6 }}>
                    {formatClock(seg.t0Ms)}
                  </span>
                  <span>{renderAlignedText(seg)}</span>
                </div>
              ))
            )}
          </div>

          {/* Structured Notes / Terms / Questions */}
          <div className="ws-block">
            <h3>
              <span>{l("Notes, Terms & Questions", "本页笔记 / 术语 / 疑问")}</span>
            </h3>
            {pageArtifacts.length === 0 ? (
              <p className="muted small">
                {l("Agents will populate structured notes once speech lands, or trigger a role on the right.", "当讲者针对本页发言落盘后，Fast 书记将自动提炼要点；也可在右侧点击任意席位立即触发。")}
              </p>
            ) : (
              pageArtifacts.map((art: AgentArtifact) => (
                <div key={art.id} className={`ws-artifact ${art.kind}`}>
                  <div className="ws-artifact-head">
                    <span>
                      <strong>{art.roleName}</strong> · {art.kind} · <em>{art.sourceType}</em>
                    </span>
                    <button
                      type="button"
                      style={{ minHeight: 22, padding: "1px 7px", fontSize: ".74rem" }}
                      onClick={() =>
                        runCmd("meetings/update-artifact", {
                          artifactId: art.id,
                          status: "dismissed",
                        })
                      }
                    >
                      {l("Dismiss", "收起")}
                    </button>
                  </div>
                  {art.title && <div style={{ fontWeight: 760 }}>{art.title}</div>}
                  <div style={{ whiteSpace: "pre-wrap" }}>{renderCitations(art.body)}</div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* RIGHT: Multi-Agent Seats & Quick Ask */}
        <aside className="ws-col ws-right">
          <div>
            <h3 style={{ marginBottom: 8 }}>{l("Museion Seats", "缪斯殿席位")}</h3>
            <div style={{ display: "grid", gap: 8 }}>
              {preset.roles.map((role) => {
                const latestRun = runs.find((r) => r.roleId === role.id);
                return (
                  <div key={role.id} className="ws-seat-card">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                      <strong>{role.name[locale]}</strong>
                      <span className="tag">
                        {role.modelProfile === "fast"
                          ? l("Fast", "快模型")
                          : l("Reasoning", "强推理")}
                      </span>
                    </div>
                    <div className="small muted">
                      {latestRun
                        ? `${latestRun.status} · ${latestRun.stepSummary || ""}`
                        : l("Standby", "待命")}
                    </div>
                    <button
                      type="button"
                      style={{ minHeight: 28, fontSize: ".78rem", justifySelf: "start" }}
                      onClick={() =>
                        runCmd("meetings/trigger-role", {
                          roleId: role.id,
                          pageId: activePage?.id,
                        })
                      }
                    >
                      <Sparkles size={13} />
                      {l("Run on Page", "针对当前页触发")}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="ws-qa-box">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3>{l("Quick Ask", "随时溯源追问")}</h3>
              <select
                value={qaScope}
                onChange={(e) => setQaScope(e.target.value as "page" | "chapter" | "meeting")}
                style={{ padding: "3px 7px", borderRadius: 7, border: "1px solid var(--line)" }}
              >
                <option value="page">{l("Current Page", "当前子页")}</option>
                <option value="chapter">{l("Current Chapter", "本章节")}</option>
                <option value="meeting">{l("Full Meeting", "全场会议")}</option>
              </select>
            </div>
            <textarea
              value={qaInput}
              onChange={(e) => setQaInput(e.target.value)}
              placeholder={l(
                "Ask about this slide, formula, or earlier claims…",
                "基于会议内容快速提问（例如：前面提到的消融实验基线是什么？）",
              )}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  void submitQuestion();
                }
              }}
            />
            <button
              type="button"
              className="primary"
              disabled={asking || !qaInput.trim()}
              onClick={submitQuestion}
            >
              <Send size={14} />
              {l("Ask (Instant Search + Agent)", "检索并追问")}
            </button>

            {qaMessages.map((qa) => (
              <div key={qa.id} className="ws-qa-item">
                <div style={{ fontWeight: 760, marginBottom: 4 }}>Q: {qa.question}</div>
                {qa.preRetrieval.length > 0 && (
                  <div className="ws-qa-hits">
                    {qa.preRetrieval.map((hit, i) => (
                      <button
                        key={i}
                        type="button"
                        className="cite-btn"
                        title={hit.snippet}
                        onClick={() => {
                          if (hit.pageNumber > 0) onJumpToPageNumber(hit.pageNumber);
                        }}
                      >
                        {hit.pageNumber > 0 ? `P${String(hit.pageNumber).padStart(2, "0")}` : l("Speech", "转写")}
                      </button>
                    ))}
                  </div>
                )}
                <div style={{ marginTop: 6, whiteSpace: "pre-wrap" }}>
                  {qa.status === "completed" && qa.answer
                    ? renderCitations(qa.answer)
                    : qa.status === "failed"
                      ? `Failed: ${qa.error || "error"}`
                      : l("Synthesizing grounded answer…", "正在基于命中证据整理回答…")}
                </div>
              </div>
            ))}
          </div>
        </aside>
      </div>

      <SourceSetupModal
        open={switchSourceOpen}
        mode="switch"
        locale={locale}
        rpc={rpc}
        presets={[preset]}
        projects={[{ cwd: card.projectCwd, name: card.projectLabel }]}
        defaultPresetId={preset.id}
        defaultCwd={card.projectCwd}
        initialCaptureMode={card.captureMode === "mic_only" ? "mic_only" : "window"}
        initialWindowTitle={card.sourceWindowTitle}
        initialMicEnabled={card.micEnabled}
        initialKeepAudio={card.keepAudio}
        onClose={() => setSwitchSourceOpen(false)}
        onStart={async (cfg) => {
          const cap = await rpc.call<{ started: boolean; error?: string }>(
            "meetings/start-capture",
            {
              meetingId: card.id,
              captureMode: cfg.captureMode === "mic_only" ? "mic_only" : "window",
              ...(cfg.windowId != null ? { windowId: cfg.windowId } : {}),
              ...(cfg.bundleId ? { bundleId: cfg.bundleId } : {}),
              ...(cfg.windowTitle ? { sourceWindowTitle: cfg.windowTitle } : {}),
              micEnabled: cfg.micEnabled,
              keepAudio: cfg.keepAudio,
            },
          );
          if (!cap.started && cap.error) {
            throw new Error(cap.error);
          }
          await onRefresh();
        }}
      />
    </main>
  );
}
