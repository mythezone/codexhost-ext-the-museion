import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { X } from "lucide-react";
import type { MeetingCard, MeetingDetail, MeetingPreset } from "../shared/types";
import { resolveLocale, translate } from "../shared/i18n";
import { listenAppearance, type Destination, type HostApi, type Project, type Surface } from "./host";
import { RpcClient, saveTextFile, watchEvents } from "./rpc-client";
import { MuseionIcon } from "./MuseionIcon";
import { Home } from "./Home";
import { SourceSetupModal, type SourceSelectionConfig } from "./SourceSetupModal";
import { PresetEditorModal } from "./PresetEditorModal";
import { MeetingWorkspace } from "./MeetingWorkspace";
import { ReportReader } from "./ReportReader";
import paper from "./themes/packs/editorial-paper.json";
import slate from "./themes/packs/cool-slate.json";
import night from "./themes/packs/obsidian-night.json";

declare const __MUSEION_CSS__: string;

const themes = [paper, slate, night];

function App({
  api,
  surface,
  container,
  rpc,
  scrollMode,
}: {
  api: HostApi;
  surface: Surface;
  container: HTMLElement;
  rpc: RpcClient;
  scrollMode: "self" | "host";
}) {
  const [hostLocale, setHostLocale] = useState(api.locale || "en");
  const [scheme, setScheme] = useState(api.colorScheme || "light");
  const [settings, setSettings] = useState<Record<string, unknown>>({});
  const [selectedTheme, setSelectedTheme] = useState("auto");
  const [heroArtUrl, setHeroArtUrl] = useState<string>("");

  const [cards, setCards] = useState<MeetingCard[]>([]);
  const [presets, setPresets] = useState<MeetingPreset[]>([]);
  const [projects, setProjects] = useState<Project[]>(surface.projects?.() ?? []);
  const [connected, setConnected] = useState(false);

  const [view, setView] = useState<"hub" | "workspace" | "report">(
    surface.initial?.meetingId ? surface.initial.view ?? "workspace" : "hub",
  );
  const [activeMeetingId, setActiveMeetingId] = useState<string | null>(
    surface.initial?.meetingId ?? null,
  );
  const [selectedPageId, setSelectedPageId] = useState<string | null>(
    surface.initial?.pageId ?? null,
  );
  const [detail, setDetail] = useState<MeetingDetail | null>(null);
  const [cwd, setCwd] = useState(surface.initial?.projectCwd ?? "");
  const [setupOpen, setSetupOpen] = useState(Boolean(surface.initial?.newMeeting));
  const [setupInitialTitle, setSetupInitialTitle] = useState(
    surface.initial?.initialPrompt ?? "",
  );
  const [setupInitialPreset, setSetupInitialPreset] = useState(
    surface.initial?.presetId ?? "lab-meeting",
  );
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const locale = resolveLocale(hostLocale, settings.language);
  const l = (en: string, zh: string) => translate(locale, en, zh);

  const theme = useMemo(() => {
    const choice =
      selectedTheme !== "auto"
        ? selectedTheme
        : typeof settings.defaultTheme === "string" && settings.defaultTheme !== "auto"
          ? settings.defaultTheme
          : scheme === "dark"
            ? "obsidian-night"
            : "editorial-paper";
    return themes.find((t) => t.id === choice) ?? paper;
  }, [selectedTheme, settings.defaultTheme, scheme]);

  useEffect(() => {
    rpc.locale = locale;
  }, [rpc, locale]);

  useEffect(() => {
    return listenAppearance(api, document, (loc, sch) => {
      setHostLocale(loc);
      setScheme(sch);
    });
  }, [api]);

  useEffect(() => {
    const applySettings = (s: Record<string, unknown>) => setSettings(s);
    const off = api.storage.onChange(applySettings);
    void api.storage.get().then(applySettings).catch(() => {});
    return off;
  }, [api]);

  useEffect(() => {
    if (api.assets.url) {
      void Promise.resolve(api.assets.url("assets/art/museion.webp"))
        .then(setHeroArtUrl)
        .catch(() => {});
    }
  }, [api]);

  const activeMeetingIdRef = useRef<string | null>(activeMeetingId);
  activeMeetingIdRef.current = activeMeetingId;

  const refreshDetail = useCallback(
    async (id: string | null) => {
      if (!id) {
        setDetail(null);
        return;
      }
      try {
        const dRes = await rpc.call<{ detail: MeetingDetail }>("meetings/get", {
          meetingId: id,
        });
        if (activeMeetingIdRef.current === id) {
          setDetail(dRes.detail);
        }
      } catch (e) {
        if (activeMeetingIdRef.current === id) {
          setError(e instanceof Error ? e.message : "Failed to load meeting");
        }
      }
    },
    [rpc],
  );

  const refreshAll = useCallback(async () => {
    try {
      const idAtStart = activeMeetingIdRef.current;
      const [mRes, pRes, stRes, prjRes] = await Promise.allSettled([
        rpc.call<{ meetings: MeetingCard[] }>("meetings/list"),
        rpc.call<{ presets: MeetingPreset[] }>("presets/list"),
        rpc.call<{ connected: boolean }>("codexhost/status"),
        rpc.call<{ projects: Project[] }>("codexhost/projects"),
      ]);
      if (mRes.status === "fulfilled") setCards(mRes.value.meetings);
      if (pRes.status === "fulfilled") setPresets(pRes.value.presets);
      if (stRes.status === "fulfilled") setConnected(stRes.value.connected);
      if (prjRes.status === "fulfilled" && prjRes.value.projects.length > 0) {
        setProjects(prjRes.value.projects);
      }
      if (idAtStart && activeMeetingIdRef.current === idAtStart) {
        await refreshDetail(idAtStart);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refresh failed");
    }
  }, [rpc, refreshDetail]);

  useEffect(() => {
    setDetail((prev) => (prev?.card.id === activeMeetingId ? prev : null));
    void refreshDetail(activeMeetingId);
  }, [activeMeetingId, refreshDetail]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    watchEvents(rpc, document, api.signal, () => {
      void refreshAll();
    });
  }, [rpc, api.signal, refreshAll]);

  // Listen to custom navigation events from desktop/web overlays
  const navHandlerRef = useRef<(d: Destination) => void>(() => {});
  navHandlerRef.current = (d: Destination) => {
    if (d.meetingId) {
      setActiveMeetingId(d.meetingId);
      setView(d.view ?? "workspace");
      if (d.pageId) setSelectedPageId(d.pageId);
    } else if (d.newMeeting) {
      setSetupInitialTitle(d.initialPrompt ?? "");
      setSetupInitialPreset(d.presetId ?? String(settings.defaultPresetId || "lab-meeting"));
      if (d.projectCwd) setCwd(d.projectCwd);
      setSetupOpen(true);
    } else {
      setView("hub");
      setActiveMeetingId(null);
    }
  };
  useEffect(() => {
    const onNav = (e: Event) => {
      const custom = e as CustomEvent<Destination>;
      if (custom.detail) navHandlerRef.current(custom.detail);
    };
    container.addEventListener("museion:navigate", onNav);
    return () => container.removeEventListener("museion:navigate", onNav);
  }, [container]);

  const styleVars = useMemo(() => {
    const vars: Record<string, string> = {};
    for (const [k, v] of Object.entries(theme.tokens)) {
      vars[`--${k}`] = v;
    }
    return vars as CSSProperties;
  }, [theme]);

  async function startMeeting(cfg: SourceSelectionConfig) {
    setBusy(true);
    setError("");
    try {
      const { card } = await rpc.call<{ card: MeetingCard }>("meetings/create", {
        ...(cfg.title ? { title: cfg.title } : {}),
        presetId: cfg.presetId,
        projectCwd: cfg.projectCwd,
        captureMode: cfg.captureMode,
        ...(cfg.windowTitle ? { sourceWindowTitle: cfg.windowTitle } : {}),
        micEnabled: cfg.micEnabled,
        keepAudio: cfg.keepAudio,
        locale: cfg.locale,
      });
      let captureWarning = "";
      if (cfg.captureMode === "window" || cfg.captureMode === "mic_only") {
        const cap = await rpc.call<{ started: boolean; error?: string }>(
          "meetings/start-capture",
          {
            meetingId: card.id,
            captureMode: cfg.captureMode,
            ...(cfg.windowId != null ? { windowId: cfg.windowId } : {}),
            ...(cfg.bundleId ? { bundleId: cfg.bundleId } : {}),
            ...(cfg.windowTitle ? { sourceWindowTitle: cfg.windowTitle } : {}),
            micEnabled: cfg.micEnabled,
            keepAudio: cfg.keepAudio,
          },
        );
        if (!cap.started && cap.error) {
          captureWarning = cap.error;
        }
      }
      setSetupOpen(false);
      setActiveMeetingId(card.id);
      setSelectedPageId(null);
      setView("workspace");
      if (captureWarning) {
        setError(captureWarning);
      }
      await refreshAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to start meeting");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="museion-ext-root"
      data-theme={theme.id}
      data-scroll={scrollMode}
      style={{
        ...styleVars,
        background: "var(--canvas)",
        color: "var(--ink)",
        minHeight: "100%",
        height: scrollMode === "self" ? "100%" : "auto",
        overflowY: scrollMode === "self" ? "auto" : "visible",
      }}
    >
      <header className="global">
        <div className="global-inner">
          <button
            type="button"
            className="brand"
            onClick={() => {
              setView("hub");
              setActiveMeetingId(null);
            }}
          >
            <MuseionIcon size={34} />
            <span className="brand-type">
              <span>{l("The Museion", "缪斯殿")}</span>
              <small>{l("MEETING SCRIBE", "会议纪要圣殿")}</small>
            </span>
          </button>

          <div className="top-actions">
            <span className={`live${connected ? " on" : ""}`}>
              <span>●</span>
              <span>{connected ? l("CodexHost Ready", "宿主已连接") : l("Offline Mode", "离线采集模式")}</span>
            </span>

            <div className="theme">
              <select
                aria-label={l("Theme", "主题")}
                value={selectedTheme}
                onChange={(e) => setSelectedTheme(e.target.value)}
              >
                <option value="auto">{l("Auto Theme", "自动主题")}</option>
                {themes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>

            {surface.close && (
              <button
                type="button"
                className="plain"
                onClick={surface.close}
                title={l("Close", "关闭")}
              >
                <X size={18} />
              </button>
            )}
          </div>
        </div>
      </header>

      {error && (
        <div style={{ maxWidth: "var(--content-width)", margin: "10px auto 0", paddingInline: "var(--page-inset)" }}>
          <div className="panel" style={{ padding: "10px 14px", background: "var(--peach)", color: "var(--blue-ink)" }}>
            {error}
          </div>
        </div>
      )}

      {view === "hub" && (
        <Home
          locale={locale}
          cards={cards}
          presets={presets}
          projects={projects}
          cwd={cwd}
          setCwd={setCwd}
          heroArtUrl={heroArtUrl}
          busy={busy}
          onQuickStart={(title, presetId) => {
            setSetupInitialTitle(title);
            setSetupInitialPreset(presetId || String(settings.defaultPresetId || "lab-meeting"));
            setSetupOpen(true);
          }}
          onOpenSetup={(t = "", p) => {
            setSetupInitialTitle(t);
            setSetupInitialPreset(p || String(settings.defaultPresetId || "lab-meeting"));
            setSetupOpen(true);
          }}
          onOpenPresets={() => setPresetsOpen(true)}
          onOpenMeeting={(id) => {
            setActiveMeetingId(id);
            setSelectedPageId(null);
            setView("workspace");
          }}
          onOpenReport={(id) => {
            setActiveMeetingId(id);
            setView("report");
          }}
          onConfirmTitle={async (id) => {
            await rpc.call("meetings/update-metadata", {
              meetingId: id,
              confirmTitle: true,
            });
            await refreshAll();
          }}
          onConfirmAttendees={async (id) => {
            await rpc.call("meetings/update-metadata", {
              meetingId: id,
              confirmAttendees: true,
            });
            await refreshAll();
          }}
          onDeleteMeeting={async (id) => {
            await rpc.call("meetings/delete", { meetingId: id });
            await refreshAll();
          }}
        />
      )}

      {view !== "hub" && !detail && (
        <main className="ws-shell">
          <div className="ws-col muted" style={{ padding: "24px 18px" }}>
            {l("Loading meeting details…", "正在加载会议详情…")}
          </div>
        </main>
      )}

      {view === "workspace" && detail && (
        <MeetingWorkspace
          locale={locale}
          rpc={rpc}
          detail={detail}
          selectedPageId={selectedPageId}
          setSelectedPageId={setSelectedPageId}
          onBack={() => {
            setView("hub");
            setActiveMeetingId(null);
          }}
          onOpenReport={() => setView("report")}
          onRefresh={refreshAll}
          onJumpToPageNumber={(num) => {
            const p = detail.pages.find((x) => x.pageNumber === num);
            if (p) setSelectedPageId(p.id);
          }}
        />
      )}

      {view === "report" && detail && (
        <ReportReader
          locale={locale}
          detail={detail}
          markdown={
            detail.report?.markdown ??
            `# ${detail.card.title.value}\n\n${l("Report not yet generated. Click Regenerate to build it.", "总报告尚未生成，点击上方「重新总结」即可生成。")}`
          }
          onBackToWorkspace={() => setView("workspace")}
          onJumpToPageNumber={(num) => {
            const p = detail.pages.find((x) => x.pageNumber === num);
            if (p) setSelectedPageId(p.id);
            setView("workspace");
          }}
          onDownloadMarkdown={async () => {
            const res = await rpc.call<{ filename: string; content: string }>(
              "export/markdown",
              { meetingId: detail.card.id },
            );
            saveTextFile(res.content, res.filename, "text/markdown;charset=utf-8");
          }}
          onDownloadHtml={async () => {
            const res = await rpc.call<{ filename: string; content: string }>(
              "export/html",
              { meetingId: detail.card.id },
            );
            saveTextFile(res.content, res.filename, "text/html;charset=utf-8");
          }}
          onRegenerate={async () => {
            await rpc.call("meetings/generate-report", { meetingId: detail.card.id });
            await refreshAll();
          }}
        />
      )}

      <SourceSetupModal
        open={setupOpen}
        locale={locale}
        rpc={rpc}
        presets={presets}
        projects={projects}
        defaultPresetId={setupInitialPreset}
        defaultCwd={cwd || projects[0]?.cwd || ""}
        initialTitle={setupInitialTitle}
        onClose={() => setSetupOpen(false)}
        onStart={startMeeting}
      />

      <PresetEditorModal
        open={presetsOpen}
        locale={locale}
        presets={presets}
        onClose={() => setPresetsOpen(false)}
        onSave={async (next) => {
          await rpc.call("presets/save", { preset: next });
          await refreshAll();
        }}
      />
    </div>
  );
}

export function mountWorkspace(
  container: HTMLElement,
  api: HostApi,
  surface: Surface = {},
  signal = api.signal,
) {
  const rootNode = container.getRootNode();
  const isShadow = rootNode instanceof ShadowRoot;
  if (isShadow && !rootNode.querySelector("style[data-museion-style]")) {
    const s = document.createElement("style");
    s.dataset.museionStyle = "1";
    s.textContent = __MUSEION_CSS__;
    rootNode.prepend(s);
  }
  const scrollMode: "self" | "host" =
    surface.scrollContainer === "host"
      ? "host"
      : surface.scrollContainer === "self"
        ? "self"
        : isShadow
          ? "host"
          : "self";

  const host = container.ownerDocument.createElement("div");
  host.style.width = "100%";
  host.style.minWidth = "0";
  host.style.containerType = "inline-size";
  host.style.height = scrollMode === "self" ? "100%" : "auto";
  if (scrollMode === "host") host.style.minHeight = "100%";
  container.replaceChildren(host);

  const rpc = new RpcClient(api.backend, signal);
  const reactRoot = createRoot(host);
  reactRoot.render(
    <App
      api={api}
      surface={surface}
      container={container}
      rpc={rpc}
      scrollMode={scrollMode}
    />,
  );

  return () => {
    reactRoot.unmount();
    host.remove();
  };
}
