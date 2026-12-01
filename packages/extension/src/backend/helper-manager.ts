import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { alignTranscriptTerms, parseCustomGlossary } from "./ocr-align.ts";
import type { MuseionStore } from "./storage.ts";
import type {
  HelperProbeReport,
  HelperSourcesSnapshot,
  SlidePage,
} from "../shared/types.ts";

const execFileAsync = promisify(execFile);

export interface ActiveCaptureState {
  meetingId: string;
  process: ChildProcess;
  windowId?: number;
  bundleId?: string;
  audioLevels: { meetingOutput: number; localMic: number; timestampMs: number };
  lastHotkey?: { action: string; label: string; timestampMs: number };
  startedAtMs: number;
}

export class HelperManager {
  private active: ActiveCaptureState | null = null;
  private onSlideOrTranscript?: (meetingId: string) => void;
  private onHotkeyAction?: (meetingId: string, action: string, timestampMs: number) => void;

  constructor(
    private readonly store: MuseionStore,
    private getSettings: () => Record<string, unknown>,
    callbacks?: {
      onEvidenceUpdated?: (meetingId: string) => void;
      onHotkey?: (meetingId: string, action: string, timestampMs: number) => void;
    },
  ) {
    this.onSlideOrTranscript = callbacks?.onEvidenceUpdated;
    this.onHotkeyAction = callbacks?.onHotkey;
  }

  resolveBinaryPath(): string | null {
    const custom = String(this.getSettings().helperPath ?? "").trim();
    if (custom && existsSync(custom)) return custom;

    const envPath = String(process.env.CODEXHOST_MUSEION_HELPER_PATH ?? "").trim();
    if (envPath && existsSync(envPath)) return envPath;

    const installed = path.join(
      os.homedir(),
      "Library",
      "Application Support",
      "codexhost-museion",
      "MuseionHelper.app",
      "Contents",
      "MacOS",
      "museion-helper",
    );
    if (existsSync(installed)) return installed;

    return null;
  }

  async probe(): Promise<HelperProbeReport> {
    const bin = this.resolveBinaryPath();
    if (!bin) {
      return {
        available: false,
        error:
          "MuseionHelper.app is not installed. Run packages/macos-helper/scripts/install-helper.sh or configure helperPath.",
      };
    }
    try {
      const { stdout } = await execFileAsync(bin, ["probe"], {
        timeout: 4000,
        maxBuffer: 512 * 1024,
      });
      const parsed = JSON.parse(stdout) as Omit<HelperProbeReport, "available">;
      return { available: true, ...parsed };
    } catch (e) {
      return {
        available: false,
        error: e instanceof Error ? e.message : "Failed to probe MuseionHelper",
      };
    }
  }

  async requestPermissions(options?: {
    mic?: boolean;
    speech?: boolean;
    openScreenSettings?: boolean;
  }) {
    const bin = this.resolveBinaryPath();
    if (!bin) throw new Error("MuseionHelper is not installed");
    const args = ["request-permissions"];
    if (options?.mic) args.push("--mic");
    if (options?.speech !== false) args.push("--speech");
    if (options?.openScreenSettings) args.push("--open-settings");
    const { stdout } = await execFileAsync(bin, args, {
      timeout: 5000,
      maxBuffer: 256 * 1024,
    });
    return JSON.parse(stdout) as Record<string, boolean>;
  }

  async listSources(): Promise<HelperSourcesSnapshot> {
    const bin = this.resolveBinaryPath();
    if (!bin) {
      return { windows: [], audioInputs: [], screenRecordingAuthorized: false };
    }
    const { stdout } = await execFileAsync(bin, ["list-sources"], {
      timeout: 4500,
      maxBuffer: 1024 * 1024,
    });
    return JSON.parse(stdout) as HelperSourcesSnapshot;
  }

  getActiveCapture(): {
    meetingId: string | null;
    audioLevels: { meetingOutput: number; localMic: number; timestampMs: number };
  } {
    if (!this.active) {
      return {
        meetingId: null,
        audioLevels: { meetingOutput: 0, localMic: 0, timestampMs: 0 },
      };
    }
    return {
      meetingId: this.active.meetingId,
      audioLevels: this.active.audioLevels,
    };
  }

  async startCapture(
    meetingId: string,
    opts: {
      windowId?: number;
      bundleId?: string;
      micEnabled?: boolean;
      keepAudio?: boolean;
      locale?: string;
    },
  ): Promise<{ started: boolean; error?: string }> {
    const bin = this.resolveBinaryPath();
    if (!bin) {
      return {
        started: false,
        error: "MuseionHelper is not installed on this machine",
      };
    }

    await this.stopCapture();

    const meetingDir = this.store.meetingDirectory(meetingId);
    const args = ["run", "--meeting-dir", meetingDir, "--locale", opts.locale || "zh-CN"];
    if (opts.windowId) args.push("--window-id", String(opts.windowId));
    if (opts.bundleId) args.push("--bundle-id", opts.bundleId);
    if (opts.micEnabled) args.push("--mic");
    if (opts.keepAudio) args.push("--keep-audio");

    const child = spawn(bin, args, {
      stdio: ["pipe", "pipe", "pipe"],
    });

    const state: ActiveCaptureState = {
      meetingId,
      process: child,
      windowId: opts.windowId,
      bundleId: opts.bundleId,
      audioLevels: { meetingOutput: 0, localMic: 0, timestampMs: 0 },
      startedAtMs: Date.now(),
    };
    this.active = state;

    let buf = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) this.handleHelperLine(meetingId, line);
      }
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      const msg = chunk.trim();
      if (msg) {
        this.store.emitEvent(meetingId, "helper.stderr", { message: msg.slice(0, 300) });
      }
    });

    child.on("exit", (code, signal) => {
      if (this.active?.process === child) {
        this.active = null;
        const card = this.store.getMeetingCard(meetingId);
        if (card && (card.status === "live" || card.status === "frozen")) {
          this.store.updateMeetingMetadata(meetingId, {
            sourceStatus: "interrupted",
            sourceStatusReason: `Capture helper exited (${signal ?? code ?? 0})`,
          });
        }
      }
    });

    return { started: true };
  }

  sendCommand(op: string, payload: Record<string, unknown> = {}): boolean {
    const child = this.active?.process;
    if (!child || !child.stdin || child.killed || child.exitCode !== null) {
      return false;
    }
    try {
      child.stdin.write(JSON.stringify({ op, ...payload }) + "\n");
      return true;
    } catch {
      return false;
    }
  }

  async stopCapture(meetingId?: string): Promise<void> {
    const current = this.active;
    if (!current) return;
    if (meetingId && current.meetingId !== meetingId) return;
    this.active = null;

    const child = current.process;
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      child.stdin?.write(JSON.stringify({ op: "stop" }) + "\n");
      child.stdin?.end();
    } catch {
      // ignore broken pipe
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        resolve();
      }, 650);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private handleHelperLine(meetingId: string, line: string) {
    let ev: { type: string; tsMs?: number; payload?: Record<string, unknown> };
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    const p = ev.payload ?? {};

    switch (ev.type) {
      case "audio_levels":
        if (this.active?.meetingId === meetingId) {
          this.active.audioLevels = {
            meetingOutput: Number(p.meetingOutput ?? 0),
            localMic: Number(p.localMic ?? 0),
            timestampMs: Number(p.timestampMs ?? 0),
          };
        }
        break;
      case "helper_ready":
        this.store.updateMeetingMetadata(meetingId, {
          sourceStatus: p.windowAttached ? "active" : "idle",
          sourceStatusReason: null,
          ...(typeof p.windowTitle === "string" && p.windowTitle.trim()
            ? {
                title: {
                  value: p.windowTitle.trim(),
                  source: "window_title",
                },
              }
            : {}),
        }, true);
        break;
      case "source_status":
        this.store.updateMeetingMetadata(meetingId, {
          sourceStatus: (p.status as "idle" | "active" | "interrupted") ?? "interrupted",
          sourceStatusReason: typeof p.reason === "string" ? p.reason : null,
        });
        break;
      case "slide_page": {
        const pageId = String(p.pageId || "");
        const slideRel = path.relative(
          this.store.meetingDirectory(meetingId),
          String(p.slidePath || ""),
        );
        const thumbRel = path.relative(
          this.store.meetingDirectory(meetingId),
          String(p.thumbPath || ""),
        );
        this.store.recordNewSlidePage(meetingId, {
          pageId,
          parentPageId: typeof p.parentPageId === "string" ? p.parentPageId : null,
          visitStartMs: Number(p.visitStartMs ?? 0),
          capturedAtMs: Number(p.capturedAtMs ?? 0),
          pHashHex: String(p.pHashHex ?? ""),
          sceneKind: (p.sceneKind as SlidePage["sceneKind"]) ?? "slide",
          manual: Boolean(p.manual),
          slideRelPath: slideRel,
          thumbRelPath: thumbRel,
          width: Number(p.width ?? 0),
          height: Number(p.height ?? 0),
          ocrTitle: String(p.ocrTitle ?? ""),
          ocrText: String(p.ocrText ?? ""),
          ocrTerms: Array.isArray(p.ocrTerms) ? p.ocrTerms.map(String) : [],
          hasFormulaHint: Boolean(p.hasFormulaHint),
        });
        this.onSlideOrTranscript?.(meetingId);
        break;
      }
      case "slide_revisit": {
        const pageId = String(p.pageId || "");
        try {
          this.store.recordSlideRevisit(meetingId, {
            pageId,
            visitStartMs: Number(p.visitStartMs ?? 0),
            manual: Boolean(p.manual),
          });
          this.onSlideOrTranscript?.(meetingId);
        } catch {
          // ignore unknown revisit
        }
        break;
      }
      case "transcript": {
        const rawText = String(p.text ?? "").trim();
        if (!rawText) break;
        const isFinal = Boolean(p.isFinal);
        const t0Ms = Number(p.t0Ms ?? 0);
        const pages = this.store.listPages(meetingId);
        const visits = this.store.listVisits(meetingId);
        const activeVisit =
          visits.find(
            (v) => t0Ms >= v.startedMs && (v.endedMs === undefined || t0Ms < v.endedMs),
          ) ?? visits[visits.length - 1];
        const activePage = activeVisit?.pageId
          ? pages.find((item) => item.id === activeVisit.pageId)
          : pages[pages.length - 1];
        const customGlossary = parseCustomGlossary(this.getSettings().customGlossary);
        const aligned = isFinal
          ? alignTranscriptTerms(rawText, activePage?.ocrTerms ?? [], customGlossary)
          : [];

        this.store.upsertTranscript(meetingId, {
          id: String(p.segmentId || `seg-${t0Ms}`),
          track: (p.track as "meeting_output" | "local_mic") ?? "meeting_output",
          t0Ms,
          t1Ms: Number(p.t1Ms ?? t0Ms),
          rawText,
          alignedTerms: aligned,
          isFinal,
          revision: Number(p.revision ?? 1),
          sourceProvider: String(p.provider ?? "apple-speechanalyzer"),
        });
        if (isFinal) {
          this.onSlideOrTranscript?.(meetingId);
        }
        break;
      }
      case "audio_segment":
        this.store.addAudioSegment(meetingId, {
          track: String(p.track ?? "meeting_output"),
          segmentIndex: Number(p.segmentIndex ?? 1),
          relativePath: String(p.relativePath ?? ""),
          t0Ms: Number(p.t0Ms ?? 0),
          t1Ms: Number(p.t1Ms ?? 0),
          durationMs: Number(p.durationMs ?? 0),
          sha256: String(p.sha256 ?? ""),
          bytes: Number(p.bytes ?? 0),
        });
        break;
      case "hotkey":
        if (this.active?.meetingId === meetingId) {
          this.active.lastHotkey = {
            action: String(p.action ?? ""),
            label: String(p.label ?? ""),
            timestampMs: Number(p.timestampMs ?? 0),
          };
        }
        this.onHotkeyAction?.(
          meetingId,
          String(p.action ?? ""),
          Number(p.timestampMs ?? 0),
        );
        break;
      case "freeze_changed":
        this.store.updateMeetingMetadata(meetingId, {
          frozen: Boolean(p.frozen),
          status: p.frozen ? "frozen" : "live",
        });
        break;
      case "error":
        this.store.emitEvent(meetingId, "helper.error", p);
        break;
    }
  }
}
