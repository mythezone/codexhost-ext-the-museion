import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { CodexHostBridge } from "./codexhost-bridge.ts";
import { buildMarkdownReport, buildStandaloneHtmlReport } from "./export.ts";
import { HelperManager } from "./helper-manager.ts";
import { HudServer, type HudState } from "./hud-server.ts";
import { alignTranscriptTerms, parseCustomGlossary } from "./ocr-align.ts";
import { MuseionOrchestrator } from "./orchestrator.ts";
import { MuseionStore, SAFE_MEETING_ID_RE } from "./storage.ts";

const handlers = [
  "capabilities",
  "codexhost/status",
  "codexhost/projects",
  "codexhost/agents",
  "helper/probe",
  "helper/request-permissions",
  "helper/sources",
  "helper/levels",
  "presets/list",
  "presets/save",
  "meetings/list",
  "meetings/create",
  "meetings/get",
  "meetings/update-metadata",
  "meetings/start-capture",
  "meetings/stop-capture",
  "meetings/delete",
  "meetings/delete-audio",
  "meetings/capture-now",
  "meetings/import-slide",
  "meetings/import-transcript",
  "meetings/toggle-freeze",
  "meetings/toggle-mic",
  "meetings/toggle-keep-audio",
  "meetings/split-chapter",
  "meetings/update-chapter",
  "meetings/star-page",
  "meetings/undo-auto-page",
  "meetings/update-artifact",
  "meetings/trigger-role",
  "meetings/ask",
  "meetings/generate-report",
  "media/thumb",
  "media/slide-chunk",
  "export/markdown",
  "export/html",
  "events/since",
  "hud/open",
  "hud/close",
  "hud/show-host",
] as const;

export const methods = [...handlers, "operations/get"].map(
  (m) => "museion/" + m,
);

const meetingIdSchema = z.string().regex(SAFE_MEETING_ID_RE, "Invalid meetingId");

export function detectSlideImageFormat(buf: Buffer): ".png" | ".jpg" | ".webp" | null {
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return ".png";
  }
  // JPEG signature: FF D8 FF
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return ".jpg";
  }
  // WebP signature: "RIFF" <4-byte size> "WEBP"
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return ".webp";
  }
  return null;
}

const ALLOWED_IMAGE_MIMES = new Map<string, string>([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
]);

function resolveMeetingAsset(store: MuseionStore, meetingId: string, relPath: string): string {
  const base = path.resolve(store.resolveMeetingDirectory(meetingId));
  const candidate = path.resolve(base, relPath);
  if (!candidate.startsWith(base + path.sep)) {
    throw new Error("Invalid media asset path");
  }
  if (!existsSync(candidate)) {
    throw new Error("Media asset not found");
  }
  return candidate;
}

export async function createBackendEngine(ctx: {
  dataDir: string;
  readSettings: () => Promise<Record<string, unknown>>;
  writeSettings: (values: Record<string, unknown>) => Promise<Record<string, unknown>>;
  windows?: {
    available: boolean;
    clickThroughSupported: boolean;
    open(options: { url: string; width: number; height: number }): Promise<void>;
    close(): Promise<void>;
    showHost(route?: string): Promise<void>;
  };
}) {
  let settings: Record<string, unknown> = await ctx
    .readSettings()
    .catch((): Record<string, unknown> => ({}));
  const store = new MuseionStore(ctx.dataDir);
  const bridge = new CodexHostBridge(ctx, settings);
  const orchestrator = new MuseionOrchestrator(store, bridge);

  const helper = new HelperManager(store, () => settings, {
    onEvidenceUpdated: (meetingId) => {
      void orchestrator.onEvidenceUpdated(meetingId);
    },
    onHotkey: (meetingId, action, timestampMs) => {
      void handleAction(meetingId, action, timestampMs);
    },
  });

  async function handleAction(
    meetingId: string,
    action: string,
    timestampMs?: number,
  ) {
    const detail = store.getMeetingDetail(meetingId);
    if (!detail) return;
    const elapsedMs =
      timestampMs ??
      Math.max(0, Date.now() - Date.parse(detail.card.startedAt));

    switch (action) {
      case "capture_now":
        helper.sendCommand("capture_now", { forceNewPage: false });
        break;
      case "new_chapter": {
        const { closedChapter } = store.splitChapter(meetingId, elapsedMs);
        if (closedChapter) void orchestrator.onChapterClosed(meetingId, closedChapter.id);
        break;
      }
      case "toggle_freeze": {
        const nextFrozen = !detail.card.frozen;
        helper.sendCommand("set_frozen", { frozen: nextFrozen });
        store.updateMeetingMetadata(meetingId, {
          frozen: nextFrozen,
          status: nextFrozen ? "frozen" : "live",
        });
        if (nextFrozen) {
          store.startFrozenDiscussionVisit(meetingId, elapsedMs);
        }
        break;
      }
      case "star_page": {
        const latestPage = detail.pages[detail.pages.length - 1];
        if (latestPage) {
          store.toggleStarPage(meetingId, latestPage.id, true);
          void orchestrator.onPageStarred(meetingId, latestPage.id);
        }
        break;
      }
      case "undo_auto_page":
        store.undoLastAutoPage(meetingId);
        break;
      case "stop_meeting":
      case "toggle_meeting":
        if (detail.card.status === "live" || detail.card.status === "frozen") {
          await helper.stopCapture(meetingId);
          store.updateMeetingMetadata(meetingId, {
            status: "processing",
            endedAt: new Date().toISOString(),
            sourceStatus: "idle",
          });
          void orchestrator.generateReport(meetingId);
        }
        break;
    }
  }

  function currentHudState(): HudState {
    const activeCapture = helper.getActiveCapture();
    const cards = store.listMeetings();
    const liveCard =
      (activeCapture.meetingId
        ? cards.find((c) => c.id === activeCapture.meetingId)
        : undefined) ??
      cards.find((c) => c.status === "live" || c.status === "frozen") ??
      cards[0];

    if (!liveCard) {
      return {
        meetingId: null,
        title: "The Museion",
        status: "idle",
        frozen: false,
        micEnabled: false,
        keepAudio: false,
        chapterTitle: "Ready",
        pageNumber: 0,
        nudgeText: null,
        nudgeArtifactId: null,
        elapsedSec: 0,
      };
    }

    const detail = store.getMeetingDetail(liveCard.id)!;
    const ch = detail.chapters[detail.chapters.length - 1];
    const latestPage = detail.pages[detail.pages.length - 1];
    const startedMs = Date.parse(liveCard.startedAt);
    const endedMs = liveCard.endedAt ? Date.parse(liveCard.endedAt) : Date.now();
    return {
      meetingId: liveCard.id,
      title: liveCard.title.value,
      status: liveCard.status,
      frozen: liveCard.frozen,
      micEnabled: liveCard.micEnabled,
      keepAudio: liveCard.keepAudio,
      chapterTitle: ch?.title || "Chapter 1",
      pageNumber: latestPage?.pageNumber ?? 0,
      nudgeText: detail.activeNudge?.body ?? null,
      nudgeArtifactId: detail.activeNudge?.id ?? null,
      elapsedSec: Math.max(0, Math.floor((endedMs - startedMs) / 1000)),
    };
  }

  const hud = new HudServer(currentHudState, async (action, payload) => {
    const state = currentHudState();
    if (action === "show_host") {
      await ctx.windows?.showHost(
        state.meetingId ? `/?museion=${encodeURIComponent(state.meetingId)}` : "/",
      );
      return true;
    }
    if (!state.meetingId) return null;
    if (action === "dismiss_nudge" && typeof payload.artifactId === "string") {
      store.updateArtifact(state.meetingId, payload.artifactId, { status: "dismissed" });
      return true;
    }
    if (action === "ask" && typeof payload.question === "string") {
      const detail = store.getMeetingDetail(state.meetingId);
      const latestPage = detail?.pages[detail.pages.length - 1];
      return orchestrator.askQuestion(state.meetingId, {
        scope: latestPage ? "page" : "meeting",
        scopeId: latestPage?.id,
        question: payload.question,
      });
    }
    await handleAction(state.meetingId, action);
    return true;
  });

  let lastSettingsReadAt = Date.now();
  let lastSettingsSnapshot = JSON.stringify(settings);

  async function refreshSettings(force = false) {
    const now = Date.now();
    if (!force && now - lastSettingsReadAt < 2000) return settings;
    const next = await ctx.readSettings().catch(() => settings);
    lastSettingsReadAt = now;
    const nextSnapshot = JSON.stringify(next);
    if (nextSnapshot !== lastSettingsSnapshot) {
      settings = next;
      lastSettingsSnapshot = nextSnapshot;
      bridge.updateSettings(next);
    }
    return settings;
  }

  async function call(rawMethod: string, rawParams: unknown): Promise<unknown> {
    const method = rawMethod.startsWith("museion/")
      ? rawMethod.slice("museion/".length)
      : rawMethod;
    await refreshSettings(
      method.startsWith("codexhost/") ||
        method.startsWith("helper/") ||
        method === "meetings/create" ||
        method === "meetings/generate-report" ||
        method === "meetings/ask" ||
        method === "meetings/trigger-role",
    );
    const p = (rawParams && typeof rawParams === "object"
      ? rawParams
      : {}) as Record<string, unknown>;

    switch (method) {
      case "capabilities":
        return {
          version: "0.1.4",
          windowsAvailable: Boolean(ctx.windows?.available),
          clickThroughSupported: Boolean(ctx.windows?.clickThroughSupported),
        };
      case "codexhost/status":
        return bridge.getStatus();
      case "codexhost/projects":
        try {
          return await bridge.workspaces({
            query: typeof p.query === "string" ? p.query : undefined,
            refresh: Boolean(p.refresh),
          });
        } catch {
          const fallbackCwd = os.homedir() || "/tmp";
          return {
            projects: [
              {
                cwd: fallbackCwd,
                name: path.basename(fallbackCwd) || "Workspace",
              },
            ],
            total: 1,
            nextOffset: null,
          };
        }
      case "codexhost/agents":
        return bridge.listAgents(
          typeof p.cwd === "string" ? p.cwd : undefined,
          Boolean(p.refresh),
        );
      case "helper/probe":
        return helper.probe();
      case "helper/request-permissions":
        return helper.requestPermissions({
          mic: Boolean(p.mic),
          speech: p.speech !== false,
          openScreenSettings: Boolean(p.openScreenSettings),
        });
      case "helper/sources":
        return helper.listSources();
      case "helper/levels":
        return helper.getActiveCapture();
      case "presets/list":
        return { presets: store.listPresets() };
      case "presets/save":
        return { preset: store.savePreset(p.preset) };
      case "meetings/list":
        return {
          meetings: store.listMeetings({
            status: typeof p.status === "string" ? p.status : undefined,
            presetId: typeof p.presetId === "string" ? p.presetId : undefined,
            query: typeof p.query === "string" ? p.query : undefined,
            projectCwd: typeof p.projectCwd === "string" ? p.projectCwd : undefined,
          }),
        };
      case "meetings/create": {
        const card = store.createMeeting({
          title: typeof p.title === "string" ? p.title : undefined,
          presetId:
            typeof p.presetId === "string"
              ? p.presetId
              : String(settings.defaultPresetId || "lab-meeting"),
          projectCwd: z.string().min(1).parse(p.projectCwd),
          projectLabel:
            typeof p.projectLabel === "string" ? p.projectLabel : undefined,
          captureMode:
            p.captureMode === "mic_only" || p.captureMode === "imported"
              ? p.captureMode
              : "window",
          micEnabled: Boolean(p.micEnabled ?? settings.micDefault),
          keepAudio: Boolean(p.keepAudio ?? settings.keepAudioDefault),
          locale:
            typeof p.locale === "string"
              ? p.locale
              : String(settings.sttLocale || "zh-CN"),
          sourceWindowTitle:
            typeof p.sourceWindowTitle === "string"
              ? p.sourceWindowTitle
              : undefined,
          status: p.captureMode === "imported" ? "processing" : "live",
        });
        return { card };
      }
      case "meetings/get": {
        const detail = store.getMeetingDetail(meetingIdSchema.parse(p.meetingId));
        if (!detail) throw new Error("Meeting not found");
        return { detail, activeCapture: helper.getActiveCapture() };
      }
      case "meetings/update-metadata": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        const card = store.updateMeetingMetadata(meetingId, {
          ...(typeof p.title === "string"
            ? { title: { value: p.title, source: "manual", confirmed: p.confirmTitle !== false } }
            : {}),
          ...(p.confirmTitle === true && typeof p.title !== "string"
            ? {
                title: {
                  value: store.getMeetingCard(meetingId)?.title.value ?? "",
                  confirmed: true,
                },
              }
            : {}),
          ...(Array.isArray(p.attendees)
            ? {
                attendees: {
                  value: p.attendees.map(String).filter(Boolean),
                  source: "manual",
                  confirmed: p.confirmAttendees !== false,
                },
              }
            : {}),
          ...(p.confirmAttendees === true && !Array.isArray(p.attendees)
            ? {
                attendees: {
                  value: store.getMeetingCard(meetingId)?.attendees.value ?? [],
                  confirmed: true,
                },
              }
            : {}),
          ...(typeof p.status === "string" ? { status: p.status as any } : {}),
        });
        return { card };
      }
      case "meetings/start-capture": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        const card = store.getMeetingCard(meetingId);
        if (!card) throw new Error("Meeting not found");
        const windowId = typeof p.windowId === "number" ? p.windowId : undefined;
        const bundleId =
          typeof p.bundleId === "string" && p.bundleId.trim()
            ? p.bundleId.trim()
            : undefined;
        const sourceWindowTitle =
          typeof p.sourceWindowTitle === "string" && p.sourceWindowTitle.trim()
            ? p.sourceWindowTitle.trim()
            : undefined;
        const micEnabled = Boolean(p.micEnabled ?? card.micEnabled);
        const keepAudio = Boolean(p.keepAudio ?? card.keepAudio);
        const captureMode =
          windowId != null || bundleId
            ? "window"
            : p.captureMode === "mic_only"
              ? "mic_only"
              : card.captureMode;

        const started = await helper.startCapture(meetingId, {
          windowId,
          bundleId,
          micEnabled,
          keepAudio,
          locale: card.locale,
        });
        if (started.started) {
          const updatedCard = store.updateMeetingMetadata(meetingId, {
            captureMode,
            micEnabled,
            keepAudio,
            sourceWindowTitle:
              captureMode === "mic_only"
                ? null
                : (sourceWindowTitle ?? undefined),
          });
          return { ...started, card: updatedCard };
        }
        return started;
      }
      case "meetings/stop-capture": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        await helper.stopCapture(meetingId);
        const card = store.updateMeetingMetadata(meetingId, {
          status: p.generateReport === false ? "completed" : "processing",
          endedAt: new Date().toISOString(),
          sourceStatus: "idle",
        });
        if (p.generateReport !== false) {
          void orchestrator.generateReport(meetingId);
        }
        return { card };
      }
      case "meetings/delete": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        await helper.stopCapture(meetingId);
        return { deleted: store.deleteMeeting(meetingId) };
      }
      case "meetings/delete-audio": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        return { removedSegments: store.deleteAudioSegmentsOnly(meetingId) };
      }
      case "meetings/capture-now": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        const sent = helper.sendCommand("capture_now", {
          forceNewPage: Boolean(p.forceNewPage),
        });
        return { sent, meetingId };
      }
      case "meetings/import-slide": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        const card = store.getMeetingCard(meetingId);
        if (!card) throw new Error("Meeting not found");
        const base64 = z.string().min(1).max(2_000_000).parse(p.imageBase64);
        const buf = Buffer.from(base64, "base64");
        const detectedExt = detectSlideImageFormat(buf);
        if (!detectedExt) {
          throw new Error("Invalid slide image: expected PNG, JPEG, or WebP");
        }
        const dir = store.meetingDirectory(meetingId);
        const id = `slide-imp-${randomUUID().slice(0, 6)}`;
        const slideRel = `slides/${id}${detectedExt}`;
        const slidesDir = path.resolve(dir, "slides");
        const targetPath = path.resolve(slidesDir, `${id}${detectedExt}`);
        if (!targetPath.startsWith(slidesDir + path.sep) || path.dirname(targetPath) !== slidesDir) {
          throw new Error("Invalid slide output path");
        }
        await mkdir(slidesDir, { recursive: true });
        await writeFile(targetPath, buf);
        const elapsed =
          typeof p.timestampMs === "number"
            ? p.timestampMs
            : Math.max(0, Date.now() - Date.parse(card.startedAt));
        const res = store.recordNewSlidePage(meetingId, {
          pageId: id,
          visitStartMs: elapsed,
          capturedAtMs: elapsed,
          pHashHex: createHash("sha256").update(buf).digest("hex").slice(0, 16),
          sceneKind: "slide",
          manual: true,
          slideRelPath: slideRel,
          thumbRelPath: slideRel,
          width: Number(p.width ?? 0),
          height: Number(p.height ?? 0),
          ocrTitle: typeof p.ocrTitle === "string" ? p.ocrTitle : "",
          ocrText: typeof p.ocrText === "string" ? p.ocrText : "",
          ocrTerms: Array.isArray(p.ocrTerms) ? p.ocrTerms.map(String) : [],
          hasFormulaHint: Boolean(p.hasFormulaHint),
        });
        void orchestrator.onEvidenceUpdated(meetingId);
        return res;
      }
      case "meetings/import-transcript": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        const rawText = z.string().min(1).parse(p.text);
        const card = store.getMeetingCard(meetingId);
        if (!card) throw new Error("Meeting not found");
        const t0Ms =
          typeof p.t0Ms === "number"
            ? p.t0Ms
            : Math.max(0, Date.now() - Date.parse(card.startedAt));
        const t1Ms = typeof p.t1Ms === "number" ? p.t1Ms : t0Ms + 3000;
        const pages = store.listPages(meetingId);
        const latestPage = pages[pages.length - 1];
        const aligned = alignTranscriptTerms(
          rawText,
          latestPage?.ocrTerms ?? [],
          parseCustomGlossary(settings.customGlossary),
        );
        const seg = store.upsertTranscript(meetingId, {
          id: `imp-${randomUUID().slice(0, 8)}`,
          track:
            p.track === "local_mic"
              ? "local_mic"
              : p.track === "meeting_output"
                ? "meeting_output"
                : "imported",
          t0Ms,
          t1Ms,
          rawText,
          alignedTerms: aligned,
          isFinal: true,
          revision: 1,
          sourceProvider: typeof p.provider === "string" ? p.provider : "imported",
        });
        void orchestrator.onEvidenceUpdated(meetingId);
        return { segment: seg };
      }
      case "meetings/toggle-freeze": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        const card = store.getMeetingCard(meetingId);
        if (!card) throw new Error("Meeting not found");
        const next = typeof p.frozen === "boolean" ? p.frozen : !card.frozen;
        helper.sendCommand("set_frozen", { frozen: next });
        const updated = store.updateMeetingMetadata(meetingId, {
          frozen: next,
          status: next ? "frozen" : "live",
        });
        if (next) {
          const elapsed = Math.max(0, Date.now() - Date.parse(card.startedAt));
          store.startFrozenDiscussionVisit(meetingId, elapsed);
        }
        return { card: updated };
      }
      case "meetings/toggle-mic": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        const card = store.getMeetingCard(meetingId);
        if (!card) throw new Error("Meeting not found");
        const next = typeof p.micEnabled === "boolean" ? p.micEnabled : !card.micEnabled;
        helper.sendCommand("set_mic", { micEnabled: next });
        return { card: store.updateMeetingMetadata(meetingId, { micEnabled: next }) };
      }
      case "meetings/toggle-keep-audio": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        const card = store.getMeetingCard(meetingId);
        if (!card) throw new Error("Meeting not found");
        const next = typeof p.keepAudio === "boolean" ? p.keepAudio : !card.keepAudio;
        helper.sendCommand("set_keep_audio", { keepAudio: next });
        return { card: store.updateMeetingMetadata(meetingId, { keepAudio: next }) };
      }
      case "meetings/split-chapter": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        const card = store.getMeetingCard(meetingId);
        if (!card) throw new Error("Meeting not found");
        const atMs =
          typeof p.atMs === "number"
            ? p.atMs
            : Math.max(0, Date.now() - Date.parse(card.startedAt));
        const res = store.splitChapter(meetingId, atMs, {
          title: typeof p.title === "string" ? p.title : undefined,
          speaker: typeof p.speaker === "string" ? p.speaker : undefined,
          boundarySource: "manual",
        });
        if (res.closedChapter) {
          void orchestrator.onChapterClosed(meetingId, res.closedChapter.id);
        }
        return res;
      }
      case "meetings/update-chapter": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        const chapterId = z.string().min(1).parse(p.chapterId);
        return {
          chapter: store.updateChapter(meetingId, chapterId, {
            ...(typeof p.title === "string" ? { title: p.title } : {}),
            ...(typeof p.speaker === "string" ? { speaker: p.speaker } : {}),
            ...(typeof p.startedMs === "number" ? { startedMs: p.startedMs } : {}),
          }),
        };
      }
      case "meetings/star-page": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        const pageId = z.string().min(1).parse(p.pageId);
        const page = store.toggleStarPage(
          meetingId,
          pageId,
          typeof p.starred === "boolean" ? p.starred : undefined,
        );
        if (page.starred) void orchestrator.onPageStarred(meetingId, pageId);
        return { page };
      }
      case "meetings/undo-auto-page": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        return store.undoLastAutoPage(meetingId);
      }
      case "meetings/update-artifact": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        const artifactId = z.string().min(1).parse(p.artifactId);
        return {
          artifact: store.updateArtifact(meetingId, artifactId, {
            ...(typeof p.status === "string" ? { status: p.status as any } : {}),
            ...(typeof p.body === "string" ? { body: p.body, editedByUser: true } : {}),
          }),
        };
      }
      case "meetings/trigger-role": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        const roleId = z.string().min(1).parse(p.roleId);
        const run = await orchestrator.triggerRoleManually(
          meetingId,
          roleId,
          typeof p.pageId === "string" ? p.pageId : undefined,
        );
        return { run };
      }
      case "meetings/ask": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        const question = z.string().min(1).max(4000).parse(p.question);
        const scope =
          p.scope === "page" || p.scope === "chapter" ? p.scope : "meeting";
        const qa = await orchestrator.askQuestion(meetingId, {
          scope,
          scopeId: typeof p.scopeId === "string" ? p.scopeId : undefined,
          question,
        });
        return { qa };
      }
      case "meetings/generate-report": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        return orchestrator.generateReport(meetingId);
      }
      case "media/thumb": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        const pageId = z.string().min(1).parse(p.pageId);
        const page = store.getPage(meetingId, pageId);
        if (!page) throw new Error("Slide page not found");
        const file = resolveMeetingAsset(store, meetingId, page.thumbRelPath);
        const ext = path.extname(file).toLowerCase();
        const mimeType = ALLOWED_IMAGE_MIMES.get(ext) ?? "image/jpeg";
        const bytes = await readFile(file);
        if (bytes.length > 900 * 1024) throw new Error("Thumbnail too large");
        return {
          mimeType,
          dataUrl: `data:${mimeType};base64,${bytes.toString("base64")}`,
        };
      }
      case "media/slide-chunk": {
        const meetingId = meetingIdSchema.parse(p.meetingId);
        const pageId = z.string().min(1).parse(p.pageId);
        const page = store.getPage(meetingId, pageId);
        if (!page) throw new Error("Slide page not found");
        const file = resolveMeetingAsset(store, meetingId, page.slideRelPath);
        const info = await stat(file);
        const offset = Math.max(0, Math.min(info.size, Number(p.offset ?? 0)));
        const limit = Math.min(
          512 * 1024,
          Math.max(1024, Number(p.limit ?? 256 * 1024)),
        );
        const toRead = Math.max(0, Math.min(limit, info.size - offset));
        const buf = Buffer.alloc(toRead);
        if (toRead > 0) {
          const handle = await open(file, "r");
          try {
            const { bytesRead } = await handle.read(buf, 0, toRead, offset);
            const slice = buf.subarray(0, bytesRead);
            const ext = path.extname(file).toLowerCase();
            return {
              mimeType: ALLOWED_IMAGE_MIMES.get(ext) ?? "image/png",
              totalBytes: info.size,
              offset,
              nextOffset:
                offset + bytesRead < info.size ? offset + bytesRead : null,
              eof: offset + bytesRead >= info.size,
              base64: slice.toString("base64"),
            };
          } finally {
            await handle.close();
          }
        }
        const ext = path.extname(file).toLowerCase();
        return {
          mimeType: ALLOWED_IMAGE_MIMES.get(ext) ?? "image/png",
          totalBytes: info.size,
          offset,
          nextOffset: null,
          eof: true,
          base64: "",
        };
      }
      case "export/markdown": {
        const detail = store.getMeetingDetail(meetingIdSchema.parse(p.meetingId));
        if (!detail) throw new Error("Meeting not found");
        return {
          filename: `${detail.card.id}.md`,
          content: buildMarkdownReport(detail),
        };
      }
      case "export/html": {
        const detail = store.getMeetingDetail(meetingIdSchema.parse(p.meetingId));
        if (!detail) throw new Error("Meeting not found");
        return {
          filename: `${detail.card.id}.html`,
          content: buildStandaloneHtmlReport(detail),
        };
      }
      case "events/since":
        return store.eventsSince(Number(p.seq ?? 0));
      case "hud/open": {
        if (!ctx.windows?.available) {
          return { opened: false, reason: "CodexHost Desktop Shell windows unavailable; using widget fallback" };
        }
        const url = await hud.start();
        await ctx.windows.open({ url, width: 440, height: 196 });
        return { opened: true, clickThroughSupported: ctx.windows.clickThroughSupported };
      }
      case "hud/close":
        await ctx.windows?.close();
        return { closed: true };
      case "hud/show-host": {
        if (!ctx.windows?.available) return { shown: false };
        await ctx.windows.showHost(typeof p.route === "string" ? p.route : "/");
        return { shown: true };
      }
      default:
        throw new Error(`Unknown method: ${rawMethod}`);
    }
  }

  async function dispose() {
    bridge.dispose();
    await orchestrator.dispose();
    await helper.stopCapture();
    await ctx.windows?.close().catch(() => {});
    await hud.stop();
    store.close();
  }

  return { store, bridge, helper, orchestrator, call, dispose };
}
