import { useEffect, useState } from "react";
import { RefreshCw, ShieldCheck, X } from "lucide-react";
import type {
  CaptureMode,
  HelperProbeReport,
  HelperSourcesSnapshot,
  Locale,
  MeetingPreset,
} from "../shared/types";
import { translate } from "../shared/i18n";
import type { Project } from "./host";
import type { RpcClient } from "./rpc-client";

export function SourceSetupModal({
  open,
  locale,
  rpc,
  presets,
  projects,
  defaultPresetId,
  defaultCwd,
  initialTitle,
  onClose,
  onStart,
}: {
  open: boolean;
  locale: Locale;
  rpc: RpcClient;
  presets: MeetingPreset[];
  projects: Project[];
  defaultPresetId: string;
  defaultCwd: string;
  initialTitle: string;
  onClose: () => void;
  onStart: (config: {
    title: string;
    presetId: string;
    projectCwd: string;
    captureMode: CaptureMode;
    windowId?: number;
    windowTitle?: string;
    micEnabled: boolean;
    keepAudio: boolean;
    locale: string;
  }) => void;
}) {
  const l = (en: string, zh: string) => translate(locale, en, zh);
  const [probe, setProbe] = useState<HelperProbeReport | null>(null);
  const [sources, setSources] = useState<HelperSourcesSnapshot | null>(null);
  const [loading, setLoading] = useState(false);

  const [title, setTitle] = useState(initialTitle);
  const [presetId, setPresetId] = useState(defaultPresetId);
  const [projectCwd, setProjectCwd] = useState(defaultCwd || projects[0]?.cwd || "");
  const [captureMode, setCaptureMode] = useState<CaptureMode>("window");
  const [selectedWindowId, setSelectedWindowId] = useState<number | undefined>();
  const [micEnabled, setMicEnabled] = useState(false);
  const [keepAudio, setKeepAudio] = useState(false);
  const [sttLocale, setSttLocale] = useState("zh-CN");

  async function refreshProbe() {
    setLoading(true);
    try {
      const p = await rpc.call<HelperProbeReport>("helper/probe");
      setProbe(p);
      if (p.available) {
        const s = await rpc.call<HelperSourcesSnapshot>("helper/sources");
        setSources(s);
        if (s.windows.length > 0 && !selectedWindowId) {
          const meetingWin =
            s.windows.find((w) =>
              /腾讯会议|wemeet|zoom|teams|feishu|lark|meet|keynote|powerpoint|preview/i.test(
                w.ownerName + " " + w.title,
              ),
            ) ?? s.windows[0];
          setSelectedWindowId(meetingWin?.windowId);
        }
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open) {
      setTitle(initialTitle);
      setPresetId(defaultPresetId);
      if (defaultCwd) setProjectCwd(defaultCwd);
      else if (!projectCwd && projects[0]) setProjectCwd(projects[0].cwd);
      void refreshProbe();
    }
  }, [open]);

  if (!open) return null;

  const selectedWindow = sources?.windows.find((w) => w.windowId === selectedWindowId);

  return (
    <dialog open className="wide" onClose={onClose}>
      <div className="dialog-in">
        <div className="dialog-head">
          <h2>{l("Pre-Meeting Capture & Preset Setup", "会前采集源与预设配置")}</h2>
          <button type="button" onClick={onClose} aria-label={l("Close", "关闭")}>
            <X size={16} />
          </button>
        </div>

        <div className="panel" style={{ padding: 12, marginBottom: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <ShieldCheck size={16} />
              <strong>{l("Native Helper", "本机采集助手")}</strong>
              {probe ? (
                probe.available ? (
                  <>
                    <span className="tag">macOS {probe.osVersion}</span>
                    <span className={`status ${probe.screenRecordingAuthorized ? "completed" : "processing"}`}>
                      {l("Screen", "录屏")}: {probe.screenRecordingAuthorized ? "✓" : l("Not Granted", "未授权")}
                    </span>
                    <span className={`status ${probe.speechAuthorized ? "completed" : "processing"}`}>
                      {l("Speech", "语音")}: {probe.speechAuthorized ? "✓" : l("Pending", "待授权")}
                    </span>
                    <span className={`status ${probe.speechAnalyzerSupported ? "completed" : "frozen"}`}>
                      SpeechAnalyzer: {probe.speechAnalyzerSupported ? "On-device ✓" : "Fallback"}
                    </span>
                  </>
                ) : (
                  <span className="status processing">{probe.error || l("Not installed", "未安装")}</span>
                )
              ) : (
                <span className="muted small">{l("Probing…", "探测中…")}</span>
              )}
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              {probe?.available && (!probe.screenRecordingAuthorized || !probe.speechAuthorized) && (
                <button
                  type="button"
                  onClick={async () => {
                    await rpc.call("helper/request-permissions", {
                      mic: micEnabled,
                      speech: true,
                    });
                    await refreshProbe();
                  }}
                >
                  {l("Grant Permissions", "请求系统授权")}
                </button>
              )}
              <button type="button" disabled={loading} onClick={refreshProbe}>
                <RefreshCw size={14} />
                {l("Refresh", "刷新")}
              </button>
            </div>
          </div>
        </div>

        <div className="form-field">
          <label>{l("Meeting Title (leave blank to auto-draft from opening slide & speech)", "会议主题（留空则由首页 OCR 与开场语音自动抽取草稿）")}</label>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={l("Optional — e.g. Weekly Group Meeting", "可选，例如：课题组周会")}
          />
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <div className="form-field">
            <label>{l("Meeting Preset", "会议类型预设")}</label>
            <select value={presetId} onChange={(e) => setPresetId(e.target.value)}>
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label[locale]} — {p.description[locale].slice(0, 42)}
                </option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label>{l("Workspace Project", "所属工作区项目")}</label>
            <select value={projectCwd} onChange={(e) => setProjectCwd(e.target.value)}>
              {projects.map((p) => (
                <option key={p.cwd} value={p.cwd}>
                  {p.name} ({p.cwd})
                </option>
              ))}
              {!projects.length && <option value="/tmp">/tmp</option>}
            </select>
          </div>
        </div>

        <div className="form-field">
          <label>{l("Capture Mode", "采集模式")}</label>
          <div className="tools">
            {[
              ["window", l("Window + App Audio (Passive)", "指定窗口 + 应用音频（旁路无感）")],
              ["mic_only", l("Microphone Only (Offline / In-person)", "仅麦克风（线下讨论 / 无画面）")],
              ["imported", l("Manual / Offline Import", "仅建卡（手动上传截图或转写）")],
            ].map(([mode, text]) => (
              <button
                key={mode}
                type="button"
                className={captureMode === mode ? "primary" : ""}
                onClick={() => setCaptureMode(mode as CaptureMode)}
              >
                {text}
              </button>
            ))}
          </div>
        </div>

        {captureMode === "window" && (
          <div className="form-field">
            <label>{l("Authorized Window (never expands to full screen)", "选择授权窗口（绝不自动扩裁至全屏）")}</label>
            {sources && sources.windows.length > 0 ? (
              <select
                value={selectedWindowId ?? ""}
                onChange={(e) => setSelectedWindowId(Number(e.target.value) || undefined)}
              >
                {sources.windows.map((w) => (
                  <option key={w.windowId} value={w.windowId}>
                    [{w.ownerName}] {w.title} ({w.width}×{w.height})
                  </option>
                ))}
              </select>
            ) : (
              <p className="muted small">
                {l(
                  "No authorized capture windows detected yet. Grant Screen Recording permission or switch to Mic Only / Manual Import.",
                  "暂未获取到可用窗口列表。请先点击上方「请求系统授权」并刷新，或切换为「仅麦克风 / 手动导入」。",
                )}
              </p>
            )}
          </div>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 8 }}>
          <div>
            <label className="check">
              <input
                type="checkbox"
                checked={micEnabled}
                onChange={(e) => setMicEnabled(e.target.checked)}
              />
              {l("Enable local microphone track (default off)", "开启本机麦克风独立音轨（默认关闭）")}
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={keepAudio}
                onChange={(e) => setKeepAudio(e.target.checked)}
              />
              {l("Save 30s FLAC audio segments locally (default off)", "在本地保留 30 秒分段 FLAC 录音（默认关闭）")}
            </label>
          </div>
          <div className="form-field" style={{ margin: 0 }}>
            <label>{l("STT Language", "语音转写语种")}</label>
            <select value={sttLocale} onChange={(e) => setSttLocale(e.target.value)}>
              <option value="zh-CN">中文 + 英文术语 (zh-CN)</option>
              <option value="en-US">English (en-US)</option>
            </select>
          </div>
        </div>

        <div className="dialog-foot">
          <button type="button" onClick={onClose}>
            {l("Cancel", "取消")}
          </button>
          <button
            type="button"
            className="primary"
            onClick={() =>
              onStart({
                title: title.trim(),
                presetId,
                projectCwd: projectCwd || projects[0]?.cwd || "/tmp",
                captureMode,
                windowId: captureMode === "window" ? selectedWindowId : undefined,
                windowTitle: selectedWindow
                  ? `${selectedWindow.ownerName} · ${selectedWindow.title}`
                  : undefined,
                micEnabled: captureMode === "mic_only" ? true : micEnabled,
                keepAudio,
                locale: sttLocale,
              })
            }
          >
            {l("Create & Begin", "创建卡片并开始")}
          </button>
        </div>
      </div>
    </dialog>
  );
}
