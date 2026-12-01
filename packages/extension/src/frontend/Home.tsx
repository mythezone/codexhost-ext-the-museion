import { useState } from "react";
import {
  Check,
  FileText,
  Layers,
  Mic,
  Monitor,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { Locale, MeetingCard, MeetingPreset } from "../shared/types";
import { translate } from "../shared/i18n";
import { workspaceKey, type Project } from "./host";
import { MuseionIcon } from "./MuseionIcon";

export function Home({
  locale,
  cards,
  presets,
  projects,
  cwd,
  setCwd,
  heroArtUrl,
  busy,
  onQuickStart,
  onOpenSetup,
  onOpenPresets,
  onOpenMeeting,
  onOpenReport,
  onConfirmTitle,
  onConfirmAttendees,
  onDeleteMeeting,
}: {
  locale: Locale;
  cards: MeetingCard[];
  presets: MeetingPreset[];
  projects: Project[];
  cwd: string;
  setCwd: (cwd: string) => void;
  heroArtUrl?: string;
  busy: boolean;
  onQuickStart: (title: string, presetId: string) => void;
  onOpenSetup: (initialTitle?: string, initialPreset?: string) => void;
  onOpenPresets: () => void;
  onOpenMeeting: (id: string) => void;
  onOpenReport: (id: string) => void;
  onConfirmTitle: (id: string) => void;
  onConfirmAttendees: (id: string) => void;
  onDeleteMeeting: (id: string) => void;
}) {
  const l = (en: string, zh: string) => translate(locale, en, zh);
  const [quickTitle, setQuickTitle] = useState("");
  const [quickPreset, setQuickPreset] = useState(presets[0]?.id ?? "lab-meeting");
  const [filter, setFilter] = useState("all");
  const [q, setQ] = useState("");

  const visible = cards.filter((c) => {
    if (cwd && workspaceKey(c.projectCwd) !== workspaceKey(cwd)) return false;
    if (filter === "live" && !["live", "frozen"].includes(c.status)) return false;
    if (filter === "completed" && c.status !== "completed") return false;
    if (filter === "processing" && c.status !== "processing") return false;
    if (q.trim()) {
      const hay = [
        c.title.value,
        c.presetLabel[locale],
        c.projectLabel,
        ...c.attendees.value,
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q.trim().toLowerCase())) return false;
    }
    return true;
  });

  const liveCount = cards.filter((c) => c.status === "live" || c.status === "frozen").length;
  const totalPages = cards.reduce((sum, c) => sum + c.pageCount, 0);

  return (
    <main className="hub">
      <section className="hero">
        <div className="hero-intro">
          <h1>{l("The Museion", "缪斯殿")}</h1>
          <p>
            {l(
              "Silent meeting scribe, slide index & CodexHost notes",
              "无感旁路会议纪要 · 零模型换页截图 · 多席位洞见",
            )}
          </p>
        </div>
        {heroArtUrl && <img className="hero-art" src={heroArtUrl} alt="" />}
        <div className="hero-stats">
          <div>
            <strong>{cards.length}</strong>
            <span>{l("Meetings", "场次")}</span>
          </div>
          <div>
            <strong>{liveCount}</strong>
            <span>{l("Live", "旁听中")}</span>
          </div>
          <div>
            <strong>{totalPages}</strong>
            <span>{l("Slide Pages", "截图子页")}</span>
          </div>
        </div>
      </section>

      <form
        className="quick-convene"
        onSubmit={(e) => {
          e.preventDefault();
          onQuickStart(quickTitle.trim(), quickPreset);
          setQuickTitle("");
        }}
      >
        <input
          aria-label={l("Meeting title or opening note", "会议主题或开场备注")}
          placeholder={l(
            "Enter optional topic & press Enter to start listening, or pick a window…",
            "输入可选会议主题，回车直接开启旁听（或点击右侧选窗配置）…",
          )}
          value={quickTitle}
          onChange={(e) => setQuickTitle(e.target.value)}
        />
        <select
          aria-label={l("Preset", "会议预设")}
          value={quickPreset}
          onChange={(e) => setQuickPreset(e.target.value)}
        >
          {presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label[locale]}
            </option>
          ))}
        </select>
        <button className="primary" type="submit" disabled={busy}>
          <Sparkles size={16} />
          {l("Start Listening", "开始旁听")}
        </button>
      </form>

      <div className="tools hub-tools">
        <select
          aria-label={l("Project filter", "项目筛选")}
          value={
            projects.find((p) => workspaceKey(p.cwd) === workspaceKey(cwd))
              ?.cwd || ""
          }
          onChange={(e) => setCwd(e.target.value)}
        >
          <option value="">{l("All projects", "全部项目")}</option>
          {projects.map((p) => (
            <option key={p.cwd} value={p.cwd}>
              {p.name} · {p.cwd}
            </option>
          ))}
        </select>
        <button onClick={onOpenPresets}>
          <SlidersHorizontal size={16} />
          {l("Presets", "预设模板")}
        </button>
        <button
          className="primary"
          onClick={() => onOpenSetup(quickTitle.trim(), quickPreset)}
        >
          <Plus size={16} />
          {l("Configure Capture", "选窗 / 音源配置")}
        </button>
      </div>

      <div className="controls">
        <div className="filters">
          {[
            ["all", l("All", "全部")],
            ["live", l("Live", "进行中")],
            ["processing", l("Summarizing", "整理中")],
            ["completed", l("Completed", "已完成")],
          ].map(([key, label]) => (
            <button
              key={key}
              aria-pressed={filter === key}
              className={filter === key ? "chosen" : ""}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="search">
          <Search size={16} />
          <input
            aria-label={l("Search meetings", "搜索会议卡片")}
            placeholder={l("Search title, attendees, preset…", "搜索主题、参会人或预设…")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
      </div>

      {visible.length === 0 ? (
        <div className="empty">
          {heroArtUrl ? (
            <img className="empty-art" src={heroArtUrl} alt="" />
          ) : (
            <MuseionIcon size={64} />
          )}
          <div>
            <h3>{l("No meetings recorded yet", "尚无会议档案")}</h3>
            <p className="muted">
              {l(
                "Choose a meeting window or microphone source to capture slides, live speech, and CodexHost notes without joining the call.",
                "点击上方「开始旁听」或「选窗 / 音源配置」，即可在不入会的情况下同步记录 PPT、转写与多席位笔记。",
              )}
            </p>
            <button className="primary" onClick={() => onOpenSetup("", quickPreset)}>
              <Plus size={16} />
              {l("New Meeting Card", "新建会议卡片")}
            </button>
          </div>
        </div>
      ) : (
        <div className="card-grid">
          {visible.map((c) => (
            <article className="topic-card" key={c.id}>
              <div className="card-badge-box">
                <MuseionIcon size={44} />
              </div>

              <div className="card-copy">
                <div className="card-heading">
                  <span className={`status ${c.status}`}>
                    {c.status === "live"
                      ? l("Live", "旁听中")
                      : c.status === "frozen"
                        ? l("Frozen", "已冻结")
                        : c.status === "processing"
                          ? l("Summarizing", "整理中")
                          : l("Completed", "已完成")}
                  </span>
                  <h2>
                    <button
                      type="button"
                      className={`card-title-btn${!c.title.confirmed ? " draft-underline" : ""}`}
                      onClick={() => onOpenMeeting(c.id)}
                    >
                      {c.title.value}
                    </button>
                  </h2>
                  {!c.title.confirmed && (
                    <button
                      type="button"
                      className="draft-chip"
                      title={l("Click to lock auto-extracted title", "点击确认锁定自动抽取的主题")}
                      onClick={() => onConfirmTitle(c.id)}
                    >
                      <Check size={12} />
                      {l("Draft · Confirm", "草稿 · 点击确认")}
                    </button>
                  )}
                </div>

                <div className="card-tags">
                  <span className="tag">{c.presetLabel[locale]}</span>
                  <span className="tag">
                    {c.captureMode === "window" ? (
                      <>
                        <Monitor size={12} /> {c.sourceWindowTitle || l("Window", "窗口旁路")}
                      </>
                    ) : c.captureMode === "mic_only" ? (
                      <>
                        <Mic size={12} /> {l("Mic Only", "仅麦克风")}
                      </>
                    ) : (
                      <>
                        <FileText size={12} /> {l("Imported", "离线导入")}
                      </>
                    )}
                  </span>
                  <span className="tag">{c.projectLabel}</span>
                  {c.attendees.value.length > 0 && (
                    <span
                      className={`tag${!c.attendees.confirmed ? " draft-underline" : ""}`}
                      onClick={() => {
                        if (!c.attendees.confirmed) onConfirmAttendees(c.id);
                      }}
                    >
                      {c.attendees.confirmed
                        ? c.attendees.value.join(", ")
                        : `${l("Heard", "听到")}: ${c.attendees.value.join(", ")}`}
                    </span>
                  )}
                </div>

                <div className="activity">{c.latestActivity}</div>
              </div>

              <div className="statline">
                <span>
                  <Layers size={15} />
                  <b>{c.chapterCount}</b> {l("Chapters", "章节")}
                </span>
                <span>
                  <Monitor size={15} />
                  <b>{c.pageCount}</b> {l("Pages", "子页")} / <b>{c.visitCount}</b> {l("Visits", "时段")}
                </span>
              </div>

              <div className="card-actions">
                <button className="primary" onClick={() => onOpenMeeting(c.id)}>
                  {l("Open", "进入工作台")}
                </button>
                {c.hasReport && (
                  <button onClick={() => onOpenReport(c.id)}>
                    <FileText size={14} />
                    {l("Report", "总报告")}
                  </button>
                )}
                <button
                  className="danger"
                  title={l("Delete meeting", "删除会议")}
                  onClick={() => onDeleteMeeting(c.id)}
                >
                  <Trash2 size={14} />
                </button>
                <div className="card-date">
                  {new Date(c.startedAt).toLocaleString(locale === "zh-CN" ? "zh-CN" : "en-US", {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </main>
  );
}
