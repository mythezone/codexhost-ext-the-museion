import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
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
  captureId: string;
  offsetMs: number;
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

    // The native helper restarts its page, speech and audio counters on every launch.
    const captureId = `capture-${randomUUID()}`;
    const captureDir = path.join(this.store.meetingDirectory(meetingId), captureId);
    const card = this.store.getMeetingCard(meetingId)!;
    const offsetMs = Math.max(0, Date.now() - Date.parse(card.startedAt));
    const args = ["run", "--meeting-dir", captureDir, "--locale", opts.locale || "zh-CN"];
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
      captureId,
      offsetMs,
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
        if (line) this.handleHelperLine(state, line);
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

  private handleHelperLine({ meetingId, captureId, offsetMs }: ActiveCaptureState, line: string) {
    let ev: { type: string; tsMs?: number; payload?: Record<string, unknown> };
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    const p = ev.payload ?? {};
    const meetingMs = (value: unknown) => offsetMs + Number(value ?? 0);
    const captureKey = (id: unknown) => `${captureId}-${id}`;

    switch (ev.type) {
      case "audio_levels":
        if (this.active?.meetingId === meetingId) {
          this.active.audioLevels = {
            meetingOutput: Number(p.meetingOutput ?? 0),
            localMic: Number(p.localMic ?? 0),
            timestampMs: meetingMs(p.timestampMs),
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
        const pageId = captureKey(p.pageId);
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
          parentPageId: typeof p.parentPageId === "string" ? captureKey(p.parentPageId) : null,
          visitStartMs: meetingMs(p.visitStartMs),
          capturedAtMs: meetingMs(p.capturedAtMs),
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
        const pageId = captureKey(p.pageId);
        try {
          this.store.recordSlideRevisit(meetingId, {
            pageId,
            visitStartMs: meetingMs(p.visitStartMs),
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
        const t0Ms = meetingMs(p.t0Ms);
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
          id: captureKey(p.segmentId || `seg-${t0Ms}`),
          track: (p.track as "meeting_output" | "local_mic") ?? "meeting_output",
          t0Ms,
          t1Ms: meetingMs(p.t1Ms ?? p.t0Ms),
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
          relativePath: path.join(captureId, String(p.relativePath ?? "")),
          t0Ms: meetingMs(p.t0Ms),
          t1Ms: meetingMs(p.t1Ms),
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
            timestampMs: meetingMs(p.timestampMs),
          };
        }
        this.onHotkeyAction?.(
          meetingId,
          String(p.action ?? ""),
          meetingMs(p.timestampMs),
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
