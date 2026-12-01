import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  FileText,
  Mic,
  Monitor,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import type {
  HelperProbeReport,
  HelperSourcesSnapshot,
  Locale,
  MeetingPreset,
} from "../shared/types";

type SourceWindowInfo = HelperSourcesSnapshot["windows"][number];
import { translate } from "../shared/i18n";
import type { Project } from "./host";
import type { RpcClient } from "./rpc-client";

const MEETING_APP_HINTS = [
  "com.tencent.meeting",
  "wemeet",
  "腾讯会议",
  "zoom",
  "teams",
  "feishu",
  "lark",
  "dingtalk",
  "webex",
  "voov",
  "classin",
];

function isMeetingAppWindow(w: SourceWindowInfo): boolean {
  const hay = `${w.bundleId} ${w.ownerName} ${w.title}`.toLowerCase();
  return MEETING_APP_HINTS.some((hint) => hay.includes(hint));
}

export interface SourceSelectionConfig {
  title: string;
  presetId: string;
  projectCwd: string;
  captureMode: "window" | "mic_only" | "imported";
  windowId?: number;
  bundleId?: string;
  windowTitle?: string;
  micEnabled: boolean;
  keepAudio: boolean;
  locale: string;
}

export function SourceSetupModal({
  open,
  mode = "create",
  locale,
  rpc,
  presets,
  projects,
  defaultPresetId,
  defaultCwd,
  initialTitle,
  initialCaptureMode = "window",
  initialWindowTitle,
  initialMicEnabled = true,
  initialKeepAudio = false,
  onClose,
  onStart,
}: {
  open: boolean;
  mode?: "create" | "switch";
  locale: Locale;
  rpc: RpcClient;
  presets: MeetingPreset[];
  projects: Project[];
  defaultPresetId: string;
  defaultCwd: string;
  initialTitle?: string;
  initialCaptureMode?: "window" | "mic_only" | "imported";
  initialWindowTitle?: string;
  initialMicEnabled?: boolean;
  initialKeepAudio?: boolean;
  onClose: () => void;
  onStart: (config: SourceSelectionConfig) => Promise<void>;
}) {
  const l = (en: string, zh: string) => translate(locale, en, zh);
  const isSwitch = mode === "switch";

  const [title, setTitle] = useState(initialTitle ?? "");
  const [presetId, setPresetId] = useState(defaultPresetId || "lab-meeting");
  const [projectCwd, setProjectCwd] = useState(
    defaultCwd || projects[0]?.cwd || "/tmp",
  );
  const workspaceOptions = useMemo(
    () =>
      projects.length > 0
        ? projects
        : [{ cwd: projectCwd || "/tmp", name: l("Default Workspace", "默认工作区") }],
    [projects, projectCwd, locale],
  );
  const [captureMode, setCaptureMode] = useState<"window" | "mic_only" | "imported">(
    initialCaptureMode,
  );
  const [windowId, setWindowId] = useState<number | undefined>();
  const [windowQuery, setWindowQuery] = useState("");
  const [micEnabled, setMicEnabled] = useState(initialMicEnabled);
  const [keepAudio, setKeepAudio] = useState(initialKeepAudio);
  const [sttLocale, setSttLocale] = useState("zh-CN");
  const [probe, setProbe] = useState<HelperProbeReport | null>(null);
  const [sources, setSources] = useState<HelperSourcesSnapshot | null>(null);
  const [loadingSources, setLoadingSources] = useState(false);
  const [requestingPerm, setRequestingPerm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function refreshProbe() {
    setLoadingSources(true);
    setErr(null);
    try {
      const [p, s] = await Promise.all([
        rpc.call<HelperProbeReport>("helper/probe"),
        rpc.call<HelperSourcesSnapshot>("helper/sources"),
      ]);
      setProbe(p);
      setSources(s);
      setWindowId((prev) => {
        if (prev && s.windows.some((w) => w.windowId === prev)) return prev;
        if (initialWindowTitle) {
          const matched = s.windows.find(
            (w) =>
              w.title === initialWindowTitle ||
              initialWindowTitle.includes(w.ownerName),
          );
          if (matched) return matched.windowId;
        }
        return s.windows[0]?.windowId;
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingSources(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    setTitle(initialTitle ?? "");
    setPresetId(defaultPresetId || "lab-meeting");
    setProjectCwd(defaultCwd || projects[0]?.cwd || "/tmp");
    setCaptureMode(initialCaptureMode);
    setMicEnabled(initialMicEnabled);
    setKeepAudio(initialKeepAudio);
    setWindowQuery("");
    setErr(null);
    void refreshProbe();
  }, [
    open,
    defaultPresetId,
    defaultCwd,
    initialTitle,
    initialCaptureMode,
    initialMicEnabled,
    initialKeepAudio,
  ]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const allWindows = sources?.windows ?? [];
  const filteredWindows = useMemo(() => {
    const q = windowQuery.trim().toLowerCase();
    if (!q) return allWindows;
    return allWindows.filter((w) =>
      `${w.ownerName} ${w.title} ${w.bundleId}`.toLowerCase().includes(q),
    );
  }, [allWindows, windowQuery]);

  const selectedWindow = useMemo(
    () => allWindows.find((w) => w.windowId === windowId),
    [allWindows, windowId],
  );

  const screenAuthorized = Boolean(
    sources?.screenRecordingAuthorized ?? probe?.screenRecordingAuthorized,
  );
  const micAuthorized = Boolean(probe?.microphoneAuthorized);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal-card wide"
        role="dialog"
        aria-modal="true"
        aria-label={
          isSwitch
            ? l("Pick or Switch Target Window", "选择或切换会议窗口")
            : l("Configure Capture Source & Start", "选择会议窗口与旁听配置")
        }
      >
        <div className="dialog-in">
          <div className="dialog-head">
            <div>
              <h2>
                {isSwitch
                  ? l("Pick or Switch Target Window", "选择或切换会议窗口")
                  : l("Select Target App / Window", "选择要旁听的会议窗口与音源")}
              </h2>
              <p className="small muted" style={{ marginTop: 2 }}>
                {l(
                  "Choose the presentation or meeting window (e.g. Tencent Meeting, Keynote, Preview, Safari) — agents observe silently without joining the call.",
                  "选择要旁路捕获的桌面窗口（如腾讯会议、Keynote、Preview、Safari 等）—— Agent 只读旁听，不入会发言。",
                )}
              </p>
            </div>
            <button type="button" onClick={onClose} aria-label={l("Close", "关闭")}>
              <X size={16} />
            </button>
          </div>

          <div className={`perm-banner${screenAuthorized ? "" : " warn"}`}>
            <div style={{ display: "grid", gap: 4 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                {screenAuthorized ? (
                  <CheckCircle2 size={16} />
                ) : (
                  <ShieldAlert size={16} />
                )}
                <strong>
                  {screenAuthorized
                    ? l("Screen Recording Authorized", "屏幕录制权限已就绪")
                    : l("Window capture requires macOS Screen Recording", "窗口截图/系统音频需要 macOS「屏幕录制」权限")}
                </strong>
              </div>
              <div className="small muted" style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <span>
                  {l("Screen", "录屏")}:{" "}
                  <b>{screenAuthorized ? l("Allowed", "已授权") : l("Not Allowed", "未授权")}</b>
                </span>
                <span>
                  {l("Mic", "麦克风")}:{" "}
                  <b>{micAuthorized ? l("Allowed", "已授权") : l("Check System", "需授权")}</b>
                </span>
                {probe && (
                  <span>
                    SpeechAnalyzer:{" "}
                    <b>{probe.speechAnalyzerSupported ? l("Ready", "支持") : "macOS 26+"}</b>
                  </span>
                )}
              </div>
            </div>

            <div className="tools" style={{ margin: 0 }}>
              <button
                type="button"
                disabled={loadingSources}
                onClick={() => refreshProbe()}
              >
                <RefreshCw size={14} />
                {loadingSources ? l("Scanning…", "扫描中…") : l("Refresh Windows", "刷新窗口")}
              </button>
              {!screenAuthorized && (
                <button
                  type="button"
                  className="primary"
                  disabled={requestingPerm}
                  onClick={async () => {
                    setRequestingPerm(true);
                    try {
                      await rpc.call("helper/request-permissions", {
                        mic: true,
                        speech: true,
                        openScreenSettings: true,
                      });
                      await refreshProbe();
                    } finally {
                      setRequestingPerm(false);
                    }
                  }}
                >
                  <ExternalLink size={14} />
                  {requestingPerm
                    ? l("Opening…", "正在打开…")
                    : l("Authorize / Open Settings", "去授予录屏权限")}
                </button>
              )}
            </div>
          </div>

          <div className="source-mode-row">
            <button
              type="button"
              className={`source-mode-tab${captureMode === "window" ? " chosen" : ""}`}
              onClick={() => setCaptureMode("window")}
            >
              <Monitor size={17} />
              <div>
                <div>{l("App / Window", "应用 / 会议窗口")}</div>
                <div className="small muted">{l("Capture slides & app audio", "自动截 PPT + 系统音频")}</div>
              </div>
            </button>
            <button
              type="button"
              className={`source-mode-tab${captureMode === "mic_only" ? " chosen" : ""}`}
              onClick={() => setCaptureMode("mic_only")}
            >
              <Mic size={17} />
              <div>
                <div>{l("Microphone Only", "仅本地麦克风")}</div>
                <div className="small muted">{l("Offline / ambient speech", "离线旁听 · 可随时导入图")}</div>
              </div>
            </button>
            {!isSwitch && (
              <button
                type="button"
                className={`source-mode-tab${captureMode === "imported" ? " chosen" : ""}`}
                onClick={() => setCaptureMode("imported")}
              >
                <FileText size={17} />
                <div>
                  <div>{l("Offline Import", "会后离线导入")}</div>
                  <div className="small muted">{l("Upload transcript / slides", "仅创建档案卡片")}</div>
                </div>
              </button>
            )}
          </div>

          {!isSwitch && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12 }}>
              <label className="form-field" style={{ margin: 0 }}>
                <span>{l("Meeting Topic (optional)", "会议主题（可选）")}</span>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={l("Auto-filled from window / transcript if blank", "留空将根据窗口或内容自动提炼")}
                />
              </label>

              <label className="form-field" style={{ margin: 0 }}>
                <span>{l("Meeting Mode Preset", "会议形式预设")}</span>
                <select value={presetId} onChange={(e) => setPresetId(e.target.value)}>
                  {presets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label[locale]}
                    </option>
                  ))}
                </select>
              </label>

              <label className="form-field" style={{ margin: 0 }}>
                <span>{l("Project Workspace", "归档项目工作区")}</span>
                <select value={projectCwd} onChange={(e) => setProjectCwd(e.target.value)}>
                  {workspaceOptions.map((p) => (
                    <option key={p.cwd} value={p.cwd}>
                      {p.name} ({p.cwd})
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          {captureMode === "window" && (
            <div style={{ marginTop: 14 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                <strong className="small">
                  {l("Visible Apps & Windows", "当前检测到的应用与窗口")} ({allWindows.length})
                </strong>
                {selectedWindow && (
                  <span className="tag">
                    <Monitor size={12} />
                    {l("Selected", "已选")}: {selectedWindow.ownerName} · {selectedWindow.width}×{selectedWindow.height}
                  </span>
                )}
              </div>

              <label className="search" style={{ marginTop: 8 }}>
                <Search size={15} />
                <input
                  aria-label={l("Filter apps or windows", "筛选应用或窗口")}
                  placeholder={l(
                    "Filter by app name or bundle (e.g. 腾讯会议, Preview, Safari, Keynote)…",
                    "按应用名称或窗口筛选（如：腾讯会议、Preview、Safari、Keynote）…",
                  )}
                  value={windowQuery}
                  onChange={(e) => setWindowQuery(e.target.value)}
                />
              </label>

              <div className="source-window-list">
                {filteredWindows.length === 0 ? (
                  <div className="panel" style={{ padding: 14 }}>
                    <div style={{ fontWeight: 700 }}>
                      {loadingSources
                        ? l("Scanning open application windows…", "正在扫描打开的应用窗口…")
                        : l("No matching windows found", "暂未检测到匹配的可见窗口")}
                    </div>
                    <p className="small muted" style={{ marginTop: 4 }}>
                      {l(
                        "Make sure Tencent Meeting or your slide window is open and not minimized, then click Refresh Windows.",
                        "请确认腾讯会议或讲稿窗口已打开且未最小化，然后点击上方「刷新窗口」。若仍无法截取画面，请授予屏幕录制权限后刷新。",
                      )}
                    </p>
                  </div>
                ) : (
                  filteredWindows.map((w) => {
                    const selected = selectedWindow?.windowId === w.windowId;
                    const recommended = isMeetingAppWindow(w);
                    return (
                      <button
                        key={w.windowId}
                        type="button"
                        className={`source-window-item${selected ? " chosen" : ""}`}
                        onClick={() => setWindowId(w.windowId)}
                      >
                        <div className="source-win-main">
                          <div className="source-win-title">
                            <span>{w.ownerName || w.title}</span>
                            {recommended && (
                              <span className="status live">
                                {l("Meeting App", "会议应用")}
                              </span>
                            )}
                            {selected && (
                              <span className="tag">{l("Selected", "当前选中")}</span>
                            )}
                          </div>
                          <div className="source-win-sub">
                            {w.title}
                            {w.bundleId ? ` · ${w.bundleId}` : ""}
                          </div>
                        </div>
                        <div className="source-win-meta">
                          {w.width}×{w.height} · #{w.windowId}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {!screenAuthorized && selectedWindow && (
                <div className="small muted" style={{ marginTop: 8 }}>
                  {l(
                    "Window detected! To capture frames & app audio from this window, enable MuseionHelper in System Settings → Privacy & Security → Screen Recording.",
                    "已锁定目标窗口。点击「授予录屏权限」并在系统设置 → 隐私与安全性 → 屏幕录制中勾选 MuseionHelper，即可采集该窗口画面与音频。",
                  )}
                </div>
              )}
            </div>
          )}

          <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "center", marginTop: 14 }}>
            <label className="check">
              <input
                type="checkbox"
                checked={micEnabled}
                onChange={(e) => setMicEnabled(e.target.checked)}
              />
              {l("Enable Local Mic", "同时开启本地麦克风")}
            </label>

            <label className="check">
              <input
                type="checkbox"
                checked={keepAudio}
                onChange={(e) => setKeepAudio(e.target.checked)}
              />
              {l("Keep Raw Audio Segments (m4a)", "保留分段原始录音（m4a）")}
            </label>

            {!isSwitch && (
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 650 }}>
                <span className="small">{l("Speech Locale", "转写语言")}:</span>
                <select
                  value={sttLocale}
                  onChange={(e) => setSttLocale(e.target.value)}
                  style={{ padding: "4px 8px", borderRadius: 8, border: "1.4px solid var(--edge, var(--line))", background: "var(--card)" }}
                >
                  <option value="zh-CN">中文 (zh-CN)</option>
                  <option value="en-US">English (en-US)</option>
                </select>
              </label>
            )}
          </div>

          {err && (
            <div className="panel" style={{ padding: 10, marginTop: 10, background: "var(--peach)", color: "var(--blue-ink)" }}>
              {err}
            </div>
          )}

          <div className="dialog-foot">
            <button type="button" onClick={onClose}>
              {l("Cancel", "取消")}
            </button>
            {captureMode === "window" && !selectedWindow && (
              <button
                type="button"
                onClick={() => setCaptureMode("mic_only")}
              >
                <Mic size={15} />
                {l("Use Mic Only Instead", "改用仅麦克风")}
              </button>
            )}
            <button
              type="button"
              className="primary"
              disabled={busy || (captureMode === "window" && !selectedWindow)}
              onClick={async () => {
                setBusy(true);
                setErr(null);
                try {
                  await onStart({
                    title: title.trim(),
                    presetId,
                    projectCwd: projectCwd || projects[0]?.cwd || "/tmp",
                    captureMode,
                    ...(captureMode === "window" && selectedWindow
                      ? {
                          windowId: selectedWindow.windowId,
                          bundleId: selectedWindow.bundleId || undefined,
                          windowTitle:
                            selectedWindow.ownerName &&
                            !selectedWindow.title.startsWith(selectedWindow.ownerName)
                              ? `${selectedWindow.ownerName} · ${selectedWindow.title}`
                              : selectedWindow.title,
                        }
                      : {}),
                    micEnabled,
                    keepAudio,
                    locale: sttLocale,
                  });
                  onClose();
                } catch (e) {
                  setErr(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Sparkles size={16} />
              {busy
                ? l("Starting…", "正在启动…")
                : isSwitch
                  ? l("Apply Window / Source", "应用窗口并开始捕获")
                  : l("Start Listening", "确认开启旁听")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
