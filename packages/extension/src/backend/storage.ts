import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BUILTIN_PRESETS, builtinPresetById, parseMeetingPreset } from "../shared/presets.ts";
import type {
  AgentArtifact,
  AgentRun,
  AlignedTerm,
  AudioSegmentRecord,
  CaptureMode,
  Chapter,
  DraftField,
  MeetingCard,
  MeetingDetail,
  MeetingPreset,
  MeetingReport,
  MeetingStatus,
  PageVisit,
  QaMessage,
  QaPreRetrievalHit,
  SlidePage,
  TranscriptSegment,
} from "../shared/types.ts";

const nowIso = () => new Date().toISOString();
const uid = () => randomUUID().slice(0, 12);

export const SAFE_MEETING_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function assertValidMeetingId(meetingId: string): string {
  if (typeof meetingId !== "string" || !SAFE_MEETING_ID_RE.test(meetingId)) {
    throw new Error("Invalid meetingId");
  }
  return meetingId;
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class MuseionStore {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly meetingsDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.meetingsDir = path.join(dataDir, "meetings");
    mkdirSync(this.meetingsDir, { recursive: true });
    this.db = new DatabaseSync(path.join(dataDir, "museion.db"));
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  close() {
    this.db.close();
  }

  resolveMeetingDirectory(meetingId: string): string {
    assertValidMeetingId(meetingId);
    const base = path.resolve(this.meetingsDir);
    const dir = path.resolve(base, meetingId);
    if (!dir.startsWith(base + path.sep) || path.dirname(dir) !== base) {
      throw new Error("Invalid meetingId path boundary");
    }
    return dir;
  }

  meetingDirectory(meetingId: string): string {
    const dir = this.resolveMeetingDirectory(meetingId);
    mkdirSync(path.join(dir, "slides"), { recursive: true });
    mkdirSync(path.join(dir, "thumbs"), { recursive: true });
    return dir;
  }

  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meetings (
        id TEXT PRIMARY KEY,
        title_json TEXT NOT NULL,
        preset_id TEXT NOT NULL,
        preset_snapshot_json TEXT NOT NULL,
        project_cwd TEXT NOT NULL,
        project_label TEXT NOT NULL,
        capture_mode TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        attendees_json TEXT NOT NULL,
        status TEXT NOT NULL,
        frozen INTEGER NOT NULL DEFAULT 0,
        mic_enabled INTEGER NOT NULL DEFAULT 0,
        keep_audio INTEGER NOT NULL DEFAULT 0,
        locale TEXT NOT NULL DEFAULT 'zh-CN',
        source_window_title TEXT,
        source_status TEXT NOT NULL DEFAULT 'idle',
        source_status_reason TEXT,
        latest_activity TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chapters (
        id TEXT PRIMARY KEY,
        meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
        idx INTEGER NOT NULL,
        title TEXT NOT NULL,
        speaker_json TEXT NOT NULL,
        started_ms INTEGER NOT NULL,
        ended_ms INTEGER,
        boundary_source TEXT NOT NULL,
        summary TEXT,
        revision INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS slide_pages (
        id TEXT PRIMARY KEY,
        meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
        page_number INTEGER NOT NULL,
        parent_page_id TEXT,
        phash_hex TEXT NOT NULL,
        scene_kind TEXT NOT NULL,
        manual INTEGER NOT NULL DEFAULT 0,
        slide_rel_path TEXT NOT NULL,
        thumb_rel_path TEXT NOT NULL,
        width INTEGER NOT NULL DEFAULT 0,
        height INTEGER NOT NULL DEFAULT 0,
        ocr_title TEXT NOT NULL DEFAULT '',
        ocr_text TEXT NOT NULL DEFAULT '',
        ocr_terms_json TEXT NOT NULL DEFAULT '[]',
        has_formula_hint INTEGER NOT NULL DEFAULT 0,
        starred INTEGER NOT NULL DEFAULT 0,
        created_ms INTEGER NOT NULL,
        first_chapter_id TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS page_visits (
        id TEXT PRIMARY KEY,
        meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
        chapter_id TEXT NOT NULL,
        page_id TEXT,
        started_ms INTEGER NOT NULL,
        ended_ms INTEGER,
        source TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS transcript_segments (
        id TEXT PRIMARY KEY,
        meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
        track TEXT NOT NULL,
        t0_ms INTEGER NOT NULL,
        t1_ms INTEGER NOT NULL,
        speaker_candidate TEXT,
        raw_text TEXT NOT NULL,
        aligned_terms_json TEXT NOT NULL DEFAULT '[]',
        is_final INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 1,
        source_provider TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_artifacts (
        id TEXT PRIMARY KEY,
        meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
        chapter_id TEXT,
        page_id TEXT,
        role_id TEXT NOT NULL,
        role_name TEXT NOT NULL,
        kind TEXT NOT NULL,
        source_type TEXT NOT NULL,
        title TEXT,
        body TEXT NOT NULL,
        evidence_refs_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'active',
        edited_by_user INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS qa_messages (
        id TEXT PRIMARY KEY,
        meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
        scope TEXT NOT NULL,
        scope_id TEXT,
        question TEXT NOT NULL,
        pre_retrieval_json TEXT NOT NULL DEFAULT '[]',
        answer TEXT,
        citations_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_runs (
        id TEXT PRIMARY KEY,
        meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
        role_id TEXT NOT NULL,
        role_name TEXT NOT NULL,
        kind TEXT NOT NULL,
        scope_id TEXT,
        harness_id TEXT NOT NULL,
        model TEXT,
        thinking TEXT,
        thread_id TEXT,
        status TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 10,
        step_summary TEXT,
        error TEXT,
        dedupe_key TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS reports (
        id TEXT PRIMARY KEY,
        meeting_id TEXT NOT NULL UNIQUE REFERENCES meetings(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        markdown TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audio_segments (
        id TEXT PRIMARY KEY,
        meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
        track TEXT NOT NULL,
        segment_index INTEGER NOT NULL,
        relative_path TEXT NOT NULL,
        t0_ms INTEGER NOT NULL,
        t1_ms INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        bytes INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS custom_presets (
        id TEXT PRIMARY KEY,
        preset_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        meeting_id TEXT NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        ts_ms INTEGER NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS meeting_fts USING fts5(
        meeting_id UNINDEXED,
        doc_type UNINDEXED,
        doc_id UNINDEXED,
        page_id UNINDEXED,
        chapter_id UNINDEXED,
        page_number UNINDEXED,
        text,
        tokenize='unicode61'
      );

      CREATE INDEX IF NOT EXISTS idx_chapters_meeting ON chapters(meeting_id, idx);
      CREATE INDEX IF NOT EXISTS idx_pages_meeting ON slide_pages(meeting_id, page_number);
      CREATE INDEX IF NOT EXISTS idx_visits_meeting ON page_visits(meeting_id, started_ms);
      CREATE INDEX IF NOT EXISTS idx_transcripts_meeting ON transcript_segments(meeting_id, t0_ms);
      CREATE INDEX IF NOT EXISTS idx_artifacts_meeting ON agent_artifacts(meeting_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_events_seq ON events(seq);
    `);
  }

  emitEvent(meetingId: string, type: string, payload: unknown): number {
    const info = this.db
      .prepare(
        "INSERT INTO events (meeting_id, type, payload_json, ts_ms) VALUES (?, ?, ?, ?)",
      )
      .run(meetingId, type, JSON.stringify(payload ?? {}), Date.now());
    return Number(info.lastInsertRowid);
  }

  eventsSince(seq: number, limit = 200): { events: { seq: number; meetingId: string; type: string; payload: unknown; tsMs: number }[]; latestSeq: number } {
    const rows = this.db
      .prepare("SELECT seq, meeting_id, type, payload_json, ts_ms FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?")
      .all(seq, limit) as { seq: number; meeting_id: string; type: string; payload_json: string; ts_ms: number }[];
    const maxRow = this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS m FROM events").get() as { m: number };
    return {
      events: rows.map((r) => ({
        seq: r.seq,
        meetingId: r.meeting_id,
        type: r.type,
        payload: safeJsonParse(r.payload_json, {}),
        tsMs: r.ts_ms,
      })),
      latestSeq: maxRow.m,
    };
  }

  // MARK: - Presets

  listPresets(): MeetingPreset[] {
    const customRows = this.db
      .prepare("SELECT id, preset_json FROM custom_presets ORDER BY updated_at DESC")
      .all() as { id: string; preset_json: string }[];
    const customMap = new Map<string, MeetingPreset>();
    for (const row of customRows) {
      try {
        customMap.set(row.id, { ...parseMeetingPreset(JSON.parse(row.preset_json)), builtin: false });
      } catch {
        // Ignore invalid legacy row
      }
    }
    const merged: MeetingPreset[] = BUILTIN_PRESETS.map((b) => customMap.get(b.id) ?? b);
    for (const [id, p] of customMap) {
      if (!BUILTIN_PRESETS.some((b) => b.id === id)) merged.push(p);
    }
    return merged;
  }

  getPreset(id: string): MeetingPreset {
    const customRow = this.db
      .prepare("SELECT preset_json FROM custom_presets WHERE id = ?")
      .get(id) as { preset_json: string } | undefined;
    if (customRow) {
      try {
        return parseMeetingPreset(JSON.parse(customRow.preset_json));
      } catch {
        // fallback to builtin
      }
    }
    return builtinPresetById(id);
  }

  savePreset(raw: unknown): MeetingPreset {
    const parsed = parseMeetingPreset(raw);
    const next: MeetingPreset = { ...parsed, revision: parsed.revision + 1 };
    this.db
      .prepare("INSERT OR REPLACE INTO custom_presets (id, preset_json, updated_at) VALUES (?, ?, ?)")
      .run(next.id, JSON.stringify(next), nowIso());
    return next;
  }

  // MARK: - Meetings

  createMeeting(input: {
    title?: string;
    presetId?: string;
    projectCwd: string;
    projectLabel?: string;
    captureMode?: CaptureMode;
    micEnabled?: boolean;
    keepAudio?: boolean;
    locale?: string;
    sourceWindowTitle?: string;
    status?: MeetingStatus;
  }): MeetingCard {
    const id = uid();
    const stamp = nowIso();
    const preset = this.getPreset(input.presetId || "lab-meeting");
    const defaultTitle =
      input.title?.trim() ||
      (input.sourceWindowTitle?.trim()
        ? input.sourceWindowTitle.trim()
        : `未命名会议 · ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`);
    const titleField: DraftField<string> = {
      value: defaultTitle,
      source: input.title?.trim()
        ? "manual"
        : input.sourceWindowTitle?.trim()
          ? "window_title"
          : "clock",
      confirmed: Boolean(input.title?.trim()),
    };
    const attendeesField: DraftField<string[]> = {
      value: [],
      source: "clock",
      confirmed: false,
    };

    const status = input.status ?? "live";
    const captureMode = input.captureMode ?? "window";
    const micEnabled = Boolean(input.micEnabled);
    const keepAudio = Boolean(input.keepAudio);
    const locale = input.locale || "zh-CN";
    const projectLabel =
      input.projectLabel?.trim() || path.basename(input.projectCwd) || "Workspace";

    this.meetingDirectory(id);

    this.db
      .prepare(
        `INSERT INTO meetings (
          id, title_json, preset_id, preset_snapshot_json, project_cwd, project_label,
          capture_mode, started_at, attendees_json, status, frozen, mic_enabled, keep_audio,
          locale, source_window_title, source_status, latest_activity, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        JSON.stringify(titleField),
        preset.id,
        JSON.stringify(preset),
        input.projectCwd,
        projectLabel,
        captureMode,
        stamp,
        JSON.stringify(attendeesField),
        status,
        micEnabled ? 1 : 0,
        keepAudio ? 1 : 0,
        locale,
        input.sourceWindowTitle ?? null,
        captureMode === "imported" ? "idle" : "active",
        "Waiting for slides or speech…",
        stamp,
        stamp,
      );

    // Chapter 1 starts at 0ms
    const chId = uid();
    const emptySpeaker: DraftField<string> = {
      value: "",
      source: "clock",
      confirmed: false,
    };
    this.db
      .prepare(
        `INSERT INTO chapters (id, meeting_id, idx, title, speaker_json, started_ms, boundary_source, revision)
         VALUES (?, ?, 1, ?, ?, 0, 'manual', 1)`,
      )
      .run(chId, id, "Chapter 1", JSON.stringify(emptySpeaker));

    this.emitEvent(id, "meeting.created", { meetingId: id });
    return this.getMeetingCard(id)!;
  }

  private rowToCard(row: Record<string, unknown>): MeetingCard {
    const preset = safeJsonParse<MeetingPreset>(row.preset_snapshot_json, builtinPresetById(String(row.preset_id)));
    const id = String(row.id);
    const counts = this.db
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM chapters WHERE meeting_id = ?) AS ch,
          (SELECT COUNT(*) FROM slide_pages WHERE meeting_id = ?) AS pg,
          (SELECT COUNT(*) FROM page_visits WHERE meeting_id = ?) AS vis,
          (SELECT COUNT(*) FROM reports WHERE meeting_id = ?) AS rep`,
      )
      .get(id, id, id, id) as { ch: number; pg: number; vis: number; rep: number };

    return {
      id,
      title: safeJsonParse<DraftField<string>>(row.title_json, {
        value: "Untitled",
        source: "clock",
        confirmed: false,
      }),
      presetId: String(row.preset_id),
      presetLabel: preset.label,
      projectCwd: String(row.project_cwd),
      projectLabel: String(row.project_label),
      captureMode: String(row.capture_mode) as CaptureMode,
      startedAt: String(row.started_at),
      ...(row.ended_at ? { endedAt: String(row.ended_at) } : {}),
      attendees: safeJsonParse<DraftField<string[]>>(row.attendees_json, {
        value: [],
        source: "clock",
        confirmed: false,
      }),
      status: String(row.status) as MeetingStatus,
      frozen: Boolean(row.frozen),
      micEnabled: Boolean(row.mic_enabled),
      keepAudio: Boolean(row.keep_audio),
      locale: String(row.locale),
      ...(row.source_window_title
        ? { sourceWindowTitle: String(row.source_window_title) }
        : {}),
      sourceStatus: String(row.source_status) as "idle" | "active" | "interrupted",
      ...(row.source_status_reason
        ? { sourceStatusReason: String(row.source_status_reason) }
        : {}),
      chapterCount: counts.ch,
      pageCount: counts.pg,
      visitCount: counts.vis,
      hasReport: counts.rep > 0,
      latestActivity: String(row.latest_activity || ""),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listMeetings(filter?: { status?: string; presetId?: string; query?: string; projectCwd?: string }): MeetingCard[] {
    const rows = this.db
      .prepare("SELECT * FROM meetings ORDER BY created_at DESC")
      .all() as Record<string, unknown>[];
    let cards = rows.map((r) => this.rowToCard(r));
    if (filter?.status && filter.status !== "all") {
      cards = cards.filter((c) => c.status === filter.status);
    }
    if (filter?.presetId && filter.presetId !== "all") {
      cards = cards.filter((c) => c.presetId === filter.presetId);
    }
    if (filter?.projectCwd) {
      cards = cards.filter((c) => c.projectCwd === filter.projectCwd);
    }
    if (filter?.query?.trim()) {
      const q = filter.query.trim().toLowerCase();
      cards = cards.filter(
        (c) =>
          c.title.value.toLowerCase().includes(q) ||
          c.attendees.value.some((a) => a.toLowerCase().includes(q)) ||
          c.projectLabel.toLowerCase().includes(q),
      );
    }
    return cards;
  }

  getMeetingCard(id: string): MeetingCard | null {
    const row = this.db
      .prepare("SELECT * FROM meetings WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.rowToCard(row) : null;
  }

  updateMeetingMetadata(
    meetingId: string,
    patch: {
      title?: { value: string; source?: DraftField<string>["source"]; sourceRef?: string; confirmed?: boolean };
      attendees?: { value: string[]; source?: DraftField<string[]>["source"]; sourceRef?: string; confirmed?: boolean };
      captureMode?: CaptureMode;
      sourceWindowTitle?: string | null;
      status?: MeetingStatus;
      frozen?: boolean;
      micEnabled?: boolean;
      keepAudio?: boolean;
      endedAt?: string;
      sourceStatus?: "idle" | "active" | "interrupted";
      sourceStatusReason?: string | null;
      latestActivity?: string;
    },
    respectConfirmed = false,
  ): MeetingCard {
    const row = this.db.prepare("SELECT * FROM meetings WHERE id = ?").get(meetingId) as Record<string, unknown> | undefined;
    if (!row) throw new Error("Meeting not found");

    const curTitle = safeJsonParse<DraftField<string>>(row.title_json, { value: "", source: "clock", confirmed: false });
    const curAtt = safeJsonParse<DraftField<string[]>>(row.attendees_json, { value: [], source: "clock", confirmed: false });

    let nextTitle = curTitle;
    if (patch.title && (!respectConfirmed || !curTitle.confirmed)) {
      nextTitle = {
        value: patch.title.value.trim() || curTitle.value,
        source: patch.title.source ?? curTitle.source,
        sourceRef: patch.title.sourceRef ?? curTitle.sourceRef,
        confirmed: patch.title.confirmed ?? curTitle.confirmed,
      };
    }

    let nextAtt = curAtt;
    if (patch.attendees && (!respectConfirmed || !curAtt.confirmed)) {
      const merged = patch.attendees.confirmed
        ? patch.attendees.value
        : [...new Set([...curAtt.value, ...patch.attendees.value])];
      nextAtt = {
        value: merged,
        source: patch.attendees.source ?? curAtt.source,
        sourceRef: patch.attendees.sourceRef ?? curAtt.sourceRef,
        confirmed: patch.attendees.confirmed ?? curAtt.confirmed,
      };
    }

    const updatedAt = nowIso();
    this.db
      .prepare(
        `UPDATE meetings SET
          title_json = ?,
          attendees_json = ?,
          capture_mode = COALESCE(?, capture_mode),
          source_window_title = ?,
          status = COALESCE(?, status),
          frozen = COALESCE(?, frozen),
          mic_enabled = COALESCE(?, mic_enabled),
          keep_audio = COALESCE(?, keep_audio),
          ended_at = COALESCE(?, ended_at),
          source_status = COALESCE(?, source_status),
          source_status_reason = ?,
          latest_activity = COALESCE(?, latest_activity),
          updated_at = ?
        WHERE id = ?`,
      )
      .run(
        JSON.stringify(nextTitle),
        JSON.stringify(nextAtt),
        patch.captureMode ?? null,
        patch.sourceWindowTitle !== undefined
          ? patch.sourceWindowTitle
          : (row.source_window_title as string | null),
        patch.status ?? null,
        patch.frozen === undefined ? null : patch.frozen ? 1 : 0,
        patch.micEnabled === undefined ? null : patch.micEnabled ? 1 : 0,
        patch.keepAudio === undefined ? null : patch.keepAudio ? 1 : 0,
        patch.endedAt ?? null,
        patch.sourceStatus ?? null,
        patch.sourceStatusReason !== undefined
          ? patch.sourceStatusReason
          : (row.source_status_reason as string | null),
        patch.latestActivity ?? null,
        updatedAt,
        meetingId,
      );

    const card = this.getMeetingCard(meetingId)!;
    this.emitEvent(meetingId, "meeting.updated", { meetingId, status: card.status });
    return card;
  }

  deleteMeeting(meetingId: string): boolean {
    const dir = this.resolveMeetingDirectory(meetingId);
    const res = this.db.prepare("DELETE FROM meetings WHERE id = ?").run(meetingId);
    this.db.prepare("DELETE FROM meeting_fts WHERE meeting_id = ?").run(meetingId);
    if (res.changes > 0) {
      rmSync(dir, { recursive: true, force: true });
      this.emitEvent(meetingId, "meeting.deleted", { meetingId });
      return true;
    }
    return false;
  }

  // MARK: - Chapters

  listChapters(meetingId: string): Chapter[] {
    const rows = this.db
      .prepare("SELECT * FROM chapters WHERE meeting_id = ? ORDER BY idx ASC")
      .all(meetingId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      meetingId: String(r.meeting_id),
      index: Number(r.idx),
      title: String(r.title),
      speaker: safeJsonParse<DraftField<string>>(r.speaker_json, {
        value: "",
        source: "clock",
        confirmed: false,
      }),
      startedMs: Number(r.started_ms),
      ...(r.ended_ms != null ? { endedMs: Number(r.ended_ms) } : {}),
      boundarySource: String(r.boundary_source) as "manual" | "auto",
      ...(r.summary ? { summary: String(r.summary) } : {}),
      revision: Number(r.revision),
    }));
  }

  private currentChapter(meetingId: string, atMs?: number): Chapter {
    const chapters = this.listChapters(meetingId);
    if (chapters.length === 0) {
      const chId = uid();
      this.db
        .prepare(
          `INSERT INTO chapters (id, meeting_id, idx, title, speaker_json, started_ms, boundary_source, revision)
           VALUES (?, ?, 1, 'Chapter 1', ?, 0, 'manual', 1)`,
        )
        .run(chId, meetingId, JSON.stringify({ value: "", source: "clock", confirmed: false }));
      return this.listChapters(meetingId)[0];
    }
    if (atMs !== undefined) {
      const match = chapters.find(
        (c) => atMs >= c.startedMs && (c.endedMs === undefined || atMs < c.endedMs),
      );
      if (match) return match;
    }
    return chapters[chapters.length - 1];
  }

  splitChapter(
    meetingId: string,
    atMs: number,
    options?: { title?: string; speaker?: string; boundarySource?: "manual" | "auto" },
  ): { closedChapter: Chapter; createdChapter: Chapter } {
    const chapters = this.listChapters(meetingId);
    const active = chapters[chapters.length - 1];
    const effectiveMs = Math.max(active ? active.startedMs + 1 : 0, Math.round(atMs));
    if (active) {
      this.db
        .prepare("UPDATE chapters SET ended_ms = ?, revision = revision + 1 WHERE id = ?")
        .run(effectiveMs, active.id);
    }
    const nextIdx = (active?.index ?? 0) + 1;
    const chId = uid();
    const speakerField: DraftField<string> = {
      value: options?.speaker?.trim() || "",
      source: options?.speaker ? "manual" : "clock",
      confirmed: Boolean(options?.speaker),
    };
    const title = options?.title?.trim() || `Chapter ${nextIdx}`;
    this.db
      .prepare(
        `INSERT INTO chapters (id, meeting_id, idx, title, speaker_json, started_ms, boundary_source, revision)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .run(
        chId,
        meetingId,
        nextIdx,
        title,
        JSON.stringify(speakerField),
        effectiveMs,
        options?.boundarySource ?? "manual",
      );

    // Reassign any page visits starting >= effectiveMs into the new chapter
    this.db
      .prepare("UPDATE page_visits SET chapter_id = ? WHERE meeting_id = ? AND started_ms >= ?")
      .run(chId, meetingId, effectiveMs);

    const updated = this.listChapters(meetingId);
    const closedChapter = updated.find((c) => c.id === active?.id) ?? updated[0];
    const createdChapter = updated.find((c) => c.id === chId)!;
    this.emitEvent(meetingId, "chapter.split", {
      meetingId,
      closedChapterId: closedChapter?.id,
      createdChapterId: createdChapter.id,
    });
    return { closedChapter, createdChapter };
  }

  updateChapter(
    meetingId: string,
    chapterId: string,
    patch: { title?: string; speaker?: string; summary?: string; startedMs?: number },
  ): Chapter {
    const chapters = this.listChapters(meetingId);
    const target = chapters.find((c) => c.id === chapterId);
    if (!target) throw new Error("Chapter not found");

    if (patch.title !== undefined) {
      this.db
        .prepare("UPDATE chapters SET title = ?, revision = revision + 1 WHERE id = ?")
        .run(patch.title.trim() || target.title, chapterId);
    }
    if (patch.speaker !== undefined) {
      const sp: DraftField<string> = {
        value: patch.speaker.trim(),
        source: "manual",
        confirmed: true,
      };
      this.db
        .prepare("UPDATE chapters SET speaker_json = ?, revision = revision + 1 WHERE id = ?")
        .run(JSON.stringify(sp), chapterId);
    }
    if (patch.summary !== undefined) {
      this.db
        .prepare("UPDATE chapters SET summary = ?, revision = revision + 1 WHERE id = ?")
        .run(patch.summary, chapterId);
    }
    if (patch.startedMs !== undefined && target.index > 1) {
      const prev = chapters[target.index - 2];
      const clamped = Math.max(prev.startedMs + 1, Math.round(patch.startedMs));
      this.db
        .prepare("UPDATE chapters SET ended_ms = ?, revision = revision + 1 WHERE id = ?")
        .run(clamped, prev.id);
      this.db
        .prepare("UPDATE chapters SET started_ms = ?, revision = revision + 1 WHERE id = ?")
        .run(clamped, chapterId);
      // Re-bucket visits across chapters by started_ms
      const all = this.listChapters(meetingId);
      const visits = this.listVisits(meetingId);
      const stmt = this.db.prepare("UPDATE page_visits SET chapter_id = ? WHERE id = ?");
      for (const v of visits) {
        const owner =
          all.find((c) => v.startedMs >= c.startedMs && (c.endedMs === undefined || v.startedMs < c.endedMs)) ??
          all[all.length - 1];
        if (owner && owner.id !== v.chapterId) stmt.run(owner.id, v.id);
      }
    }
    this.emitEvent(meetingId, "chapter.updated", { meetingId, chapterId });
    return this.listChapters(meetingId).find((c) => c.id === chapterId)!;
  }

  // MARK: - Slide Pages & Visits

  listPages(meetingId: string): SlidePage[] {
    const rows = this.db
      .prepare("SELECT * FROM slide_pages WHERE meeting_id = ? ORDER BY page_number ASC")
      .all(meetingId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      meetingId: String(r.meeting_id),
      pageNumber: Number(r.page_number),
      ...(r.parent_page_id ? { parentPageId: String(r.parent_page_id) } : {}),
      phashHex: String(r.phash_hex),
      sceneKind: String(r.scene_kind) as SlidePage["sceneKind"],
      manual: Boolean(r.manual),
      slideRelPath: String(r.slide_rel_path),
      thumbRelPath: String(r.thumb_rel_path),
      width: Number(r.width),
      height: Number(r.height),
      ocrTitle: String(r.ocr_title || ""),
      ocrText: String(r.ocr_text || ""),
      ocrTerms: safeJsonParse<string[]>(r.ocr_terms_json, []),
      hasFormulaHint: Boolean(r.has_formula_hint),
      starred: Boolean(r.starred),
      createdMs: Number(r.created_ms),
      firstChapterId: String(r.first_chapter_id),
    }));
  }

  getPage(meetingId: string, pageId: string): SlidePage | null {
    return this.listPages(meetingId).find((p) => p.id === pageId) ?? null;
  }

  listVisits(meetingId: string): PageVisit[] {
    const rows = this.db
      .prepare("SELECT * FROM page_visits WHERE meeting_id = ? ORDER BY started_ms ASC")
      .all(meetingId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      meetingId: String(r.meeting_id),
      chapterId: String(r.chapter_id),
      pageId: r.page_id != null ? String(r.page_id) : null,
      startedMs: Number(r.started_ms),
      ...(r.ended_ms != null ? { endedMs: Number(r.ended_ms) } : {}),
      source: String(r.source) as PageVisit["source"],
    }));
  }

  recordNewSlidePage(
    meetingId: string,
    input: {
      pageId?: string;
      parentPageId?: string | null;
      visitStartMs: number;
      capturedAtMs: number;
      pHashHex: string;
      sceneKind: SlidePage["sceneKind"];
      manual: boolean;
      slideRelPath: string;
      thumbRelPath: string;
      width: number;
      height: number;
      ocrTitle: string;
      ocrText: string;
      ocrTerms: string[];
      hasFormulaHint: boolean;
    },
  ): { page: SlidePage; visit: PageVisit } {
    const ch = this.currentChapter(meetingId, input.visitStartMs);
    const maxNumRow = this.db
      .prepare("SELECT COALESCE(MAX(page_number), 0) AS m FROM slide_pages WHERE meeting_id = ?")
      .get(meetingId) as { m: number };
    const pageNumber = maxNumRow.m + 1;
    const pageId = input.pageId || `slide-${String(pageNumber).padStart(3, "0")}-${uid().slice(0, 4)}`;

    // Close open visit
    this.db
      .prepare("UPDATE page_visits SET ended_ms = ? WHERE meeting_id = ? AND ended_ms IS NULL")
      .run(input.visitStartMs, meetingId);

    this.db
      .prepare(
        `INSERT INTO slide_pages (
          id, meeting_id, page_number, parent_page_id, phash_hex, scene_kind, manual,
          slide_rel_path, thumb_rel_path, width, height, ocr_title, ocr_text, ocr_terms_json,
          has_formula_hint, starred, created_ms, first_chapter_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(
        pageId,
        meetingId,
        pageNumber,
        input.parentPageId ?? null,
        input.pHashHex,
        input.sceneKind,
        input.manual ? 1 : 0,
        input.slideRelPath,
        input.thumbRelPath,
        input.width,
        input.height,
        input.ocrTitle,
        input.ocrText,
        JSON.stringify(input.ocrTerms),
        input.hasFormulaHint ? 1 : 0,
        input.capturedAtMs,
        ch.id,
      );

    const visitId = uid();
    this.db
      .prepare(
        `INSERT INTO page_visits (id, meeting_id, chapter_id, page_id, started_ms, source)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        visitId,
        meetingId,
        ch.id,
        pageId,
        input.visitStartMs,
        input.manual ? "manual" : "auto",
      );

    if (input.ocrText.trim() || input.ocrTitle.trim()) {
      this.db
        .prepare(
          "INSERT INTO meeting_fts (meeting_id, doc_type, doc_id, page_id, chapter_id, page_number, text) VALUES (?, 'ocr', ?, ?, ?, ?, ?)",
        )
        .run(
          meetingId,
          pageId,
          pageId,
          ch.id,
          String(pageNumber),
          [input.ocrTitle, input.ocrText].filter(Boolean).join("\n"),
        );
    }

    this.updateMeetingMetadata(meetingId, {
      latestActivity: `P${pageNumber} · ${input.ocrTitle || "Slide captured"}`,
    });
    const page = this.getPage(meetingId, pageId)!;
    const visit = this.listVisits(meetingId).find((v) => v.id === visitId)!;
    this.emitEvent(meetingId, "slide.created", { meetingId, pageId, visitId, pageNumber });
    return { page, visit };
  }

  recordSlideRevisit(
    meetingId: string,
    input: {
      pageId: string;
      visitStartMs: number;
      manual: boolean;
    },
  ): PageVisit {
    const pages = this.listPages(meetingId);
    const page =
      pages.find((p) => p.id === input.pageId) ??
      pages.find((p) => p.id.startsWith(input.pageId + "-"));
    if (!page) throw new Error(`Unknown slide page for revisit: ${input.pageId}`);

    const ch = this.currentChapter(meetingId, input.visitStartMs);
    this.db
      .prepare("UPDATE page_visits SET ended_ms = ? WHERE meeting_id = ? AND ended_ms IS NULL")
      .run(input.visitStartMs, meetingId);

    const visitId = uid();
    this.db
      .prepare(
        `INSERT INTO page_visits (id, meeting_id, chapter_id, page_id, started_ms, source)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        visitId,
        meetingId,
        ch.id,
        page.id,
        input.visitStartMs,
        input.manual ? "manual" : "auto",
      );

    this.updateMeetingMetadata(meetingId, {
      latestActivity: `Revisit P${page.pageNumber} · ${page.ocrTitle || page.id}`,
    });
    this.emitEvent(meetingId, "slide.revisited", {
      meetingId,
      pageId: page.id,
      visitId,
      pageNumber: page.pageNumber,
    });
    return this.listVisits(meetingId).find((v) => v.id === visitId)!;
  }

  startFrozenDiscussionVisit(meetingId: string, startedMs: number): PageVisit {
    const ch = this.currentChapter(meetingId, startedMs);
    this.db
      .prepare("UPDATE page_visits SET ended_ms = ? WHERE meeting_id = ? AND ended_ms IS NULL")
      .run(startedMs, meetingId);
    const visitId = uid();
    this.db
      .prepare(
        `INSERT INTO page_visits (id, meeting_id, chapter_id, page_id, started_ms, source)
         VALUES (?, ?, ?, NULL, ?, 'frozen_discussion')`,
      )
      .run(visitId, meetingId, ch.id, startedMs);
    this.emitEvent(meetingId, "visit.frozen_discussion", { meetingId, visitId });
    return this.listVisits(meetingId).find((v) => v.id === visitId)!;
  }

  toggleStarPage(meetingId: string, pageId: string, starred?: boolean): SlidePage {
    const page = this.getPage(meetingId, pageId);
    if (!page) throw new Error("Slide page not found");
    const next = starred ?? !page.starred;
    this.db
      .prepare("UPDATE slide_pages SET starred = ? WHERE meeting_id = ? AND id = ?")
      .run(next ? 1 : 0, meetingId, pageId);
    this.emitEvent(meetingId, "slide.starred", { meetingId, pageId, starred: next });
    return this.getPage(meetingId, pageId)!;
  }

  undoLastAutoPage(meetingId: string): { undonePageId: string | null } {
    const row = this.db
      .prepare(
        "SELECT id FROM slide_pages WHERE meeting_id = ? AND manual = 0 ORDER BY page_number DESC LIMIT 1",
      )
      .get(meetingId) as { id: string } | undefined;
    if (!row) return { undonePageId: null };

    this.db.prepare("DELETE FROM page_visits WHERE meeting_id = ? AND page_id = ?").run(meetingId, row.id);
    this.db.prepare("DELETE FROM agent_artifacts WHERE meeting_id = ? AND page_id = ?").run(meetingId, row.id);
    this.db.prepare("DELETE FROM meeting_fts WHERE meeting_id = ? AND page_id = ?").run(meetingId, row.id);
    this.db.prepare("DELETE FROM slide_pages WHERE meeting_id = ? AND id = ?").run(meetingId, row.id);

    this.emitEvent(meetingId, "slide.undone", { meetingId, pageId: row.id });
    return { undonePageId: row.id };
  }

  // MARK: - Transcripts

  listTranscripts(meetingId: string): TranscriptSegment[] {
    const rows = this.db
      .prepare("SELECT * FROM transcript_segments WHERE meeting_id = ? ORDER BY t0_ms ASC, id ASC")
      .all(meetingId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      meetingId: String(r.meeting_id),
      track: String(r.track) as TranscriptSegment["track"],
      t0Ms: Number(r.t0_ms),
      t1Ms: Number(r.t1_ms),
      ...(r.speaker_candidate ? { speakerCandidate: String(r.speaker_candidate) } : {}),
      rawText: String(r.raw_text),
      alignedTerms: safeJsonParse<AlignedTerm[]>(r.aligned_terms_json, []),
      isFinal: Boolean(r.is_final),
      revision: Number(r.revision),
      sourceProvider: String(r.source_provider),
    }));
  }

  upsertTranscript(
    meetingId: string,
    seg: Omit<TranscriptSegment, "meetingId">,
  ): TranscriptSegment {
    const rowId = `${meetingId}:${seg.id}`;
    this.db
      .prepare(
        `INSERT INTO transcript_segments (
          id, meeting_id, track, t0_ms, t1_ms, speaker_candidate, raw_text,
          aligned_terms_json, is_final, revision, source_provider
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          t0_ms = excluded.t0_ms,
          t1_ms = excluded.t1_ms,
          speaker_candidate = COALESCE(excluded.speaker_candidate, transcript_segments.speaker_candidate),
          raw_text = excluded.raw_text,
          aligned_terms_json = excluded.aligned_terms_json,
          is_final = excluded.is_final,
          revision = excluded.revision`,
      )
      .run(
        rowId,
        meetingId,
        seg.track,
        seg.t0Ms,
        seg.t1Ms,
        seg.speakerCandidate ?? null,
        seg.rawText,
        JSON.stringify(seg.alignedTerms ?? []),
        seg.isFinal ? 1 : 0,
        seg.revision,
        seg.sourceProvider,
      );

    if (seg.isFinal && seg.rawText.trim()) {
      // Find matching visit/page by t0Ms
      const visits = this.listVisits(meetingId);
      const visit =
        visits.find((v) => seg.t0Ms >= v.startedMs && (v.endedMs === undefined || seg.t0Ms < v.endedMs)) ??
        visits[visits.length - 1];
      const page = visit?.pageId ? this.getPage(meetingId, visit.pageId) : null;
      this.db
        .prepare("DELETE FROM meeting_fts WHERE meeting_id = ? AND doc_type = 'transcript' AND doc_id = ?")
        .run(meetingId, rowId);
      this.db
        .prepare(
          "INSERT INTO meeting_fts (meeting_id, doc_type, doc_id, page_id, chapter_id, page_number, text) VALUES (?, 'transcript', ?, ?, ?, ?, ?)",
        )
        .run(
          meetingId,
          rowId,
          page?.id ?? "",
          visit?.chapterId ?? "",
          page ? String(page.pageNumber) : "0",
          [seg.rawText, ...(seg.alignedTerms ?? []).map((t) => t.canonical)].join(" "),
        );
    }

    this.emitEvent(meetingId, "transcript.updated", {
      meetingId,
      segmentId: rowId,
      isFinal: seg.isFinal,
    });
    return { ...seg, id: rowId, meetingId };
  }

  // MARK: - Artifacts, Q&A, Runs, Reports, Audio

  listArtifacts(meetingId: string): AgentArtifact[] {
    const rows = this.db
      .prepare("SELECT * FROM agent_artifacts WHERE meeting_id = ? ORDER BY created_at ASC")
      .all(meetingId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      meetingId: String(r.meeting_id),
      ...(r.chapter_id ? { chapterId: String(r.chapter_id) } : {}),
      ...(r.page_id ? { pageId: String(r.page_id) } : {}),
      roleId: String(r.role_id),
      roleName: String(r.role_name),
      kind: String(r.kind) as AgentArtifact["kind"],
      sourceType: String(r.source_type) as AgentArtifact["sourceType"],
      ...(r.title ? { title: String(r.title) } : {}),
      body: String(r.body),
      evidenceRefs: safeJsonParse<string[]>(r.evidence_refs_json, []),
      status: String(r.status) as AgentArtifact["status"],
      editedByUser: Boolean(r.edited_by_user),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  addArtifact(
    meetingId: string,
    input: Omit<AgentArtifact, "id" | "meetingId" | "createdAt" | "updatedAt">,
  ): AgentArtifact {
    const id = uid();
    const stamp = nowIso();
    this.db
      .prepare(
        `INSERT INTO agent_artifacts (
          id, meeting_id, chapter_id, page_id, role_id, role_name, kind, source_type,
          title, body, evidence_refs_json, status, edited_by_user, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        meetingId,
        input.chapterId ?? null,
        input.pageId ?? null,
        input.roleId,
        input.roleName,
        input.kind,
        input.sourceType,
        input.title ?? null,
        input.body,
        JSON.stringify(input.evidenceRefs ?? []),
        input.status ?? "active",
        input.editedByUser ? 1 : 0,
        stamp,
        stamp,
      );

    this.db
      .prepare(
        "INSERT INTO meeting_fts (meeting_id, doc_type, doc_id, page_id, chapter_id, page_number, text) VALUES (?, 'artifact', ?, ?, ?, '', ?)",
      )
      .run(meetingId, id, input.pageId ?? "", input.chapterId ?? "", [input.title, input.body].filter(Boolean).join("\n"));

    this.emitEvent(meetingId, "artifact.created", { meetingId, artifactId: id, kind: input.kind });
    return this.listArtifacts(meetingId).find((a) => a.id === id)!;
  }

  updateArtifact(
    meetingId: string,
    artifactId: string,
    patch: { status?: AgentArtifact["status"]; body?: string; editedByUser?: boolean },
  ): AgentArtifact {
    const stamp = nowIso();
    this.db
      .prepare(
        `UPDATE agent_artifacts SET
          status = COALESCE(?, status),
          body = COALESCE(?, body),
          edited_by_user = COALESCE(?, edited_by_user),
          updated_at = ?
        WHERE meeting_id = ? AND id = ?`,
      )
      .run(
        patch.status ?? null,
        patch.body ?? null,
        patch.editedByUser === undefined ? null : patch.editedByUser ? 1 : 0,
        stamp,
        meetingId,
        artifactId,
      );
    const updated = this.listArtifacts(meetingId).find((a) => a.id === artifactId);
    if (!updated) throw new Error("Artifact not found");
    this.emitEvent(meetingId, "artifact.updated", { meetingId, artifactId });
    return updated;
  }

  // MARK: - FTS5 + Substring Pre-Retrieval

  searchEvidence(
    meetingId: string,
    query: string,
    scope: "page" | "chapter" | "meeting" = "meeting",
    scopeId?: string,
    limit = 6,
  ): QaPreRetrievalHit[] {
    const pages = this.listPages(meetingId);
    const pageById = new Map(pages.map((p) => [p.id, p]));
    const cleanTokens = query
      .trim()
      .split(/[\s,，。？！?!.;；:：()（）]+/u)
      .map((t) => t.replace(/["'*]/g, ""))
      .filter((t) => t.length >= 2);

    const hits: QaPreRetrievalHit[] = [];
    const seen = new Set<string>();

    if (cleanTokens.length > 0) {
      const ftsExpr = cleanTokens.map((t) => `"${t}"`).join(" OR ");
      try {
        const rows = this.db
          .prepare(
            `SELECT doc_id, page_id, chapter_id, page_number, text, bm25(meeting_fts) AS rank
             FROM meeting_fts
             WHERE meeting_id = ? AND meeting_fts MATCH ?
             ORDER BY rank ASC LIMIT ?`,
          )
          .all(meetingId, ftsExpr, limit * 3) as {
          doc_id: string;
          page_id: string;
          chapter_id: string;
          page_number: string;
          text: string;
          rank: number;
        }[];
        for (const r of rows) {
          if (scope === "page" && scopeId && r.page_id !== scopeId) continue;
          if (scope === "chapter" && scopeId && r.chapter_id !== scopeId) continue;
          const p = r.page_id ? pageById.get(r.page_id) : undefined;
          const key = `${r.page_id || "none"}:${r.doc_id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          hits.push({
            pageId: r.page_id || "",
            pageNumber: p?.pageNumber ?? (Number(r.page_number) || 0),
            chapterId: r.chapter_id || p?.firstChapterId || "",
            snippet: r.text.slice(0, 220),
            score: Math.abs(r.rank),
          });
        }
      } catch {
        // Malformed query falls through to substring match
      }
    }

    // Fallback substring scan (crucial for unsegmented Chinese queries)
    if (hits.length < limit && query.trim().length >= 2) {
      const needles = new Set<string>(cleanTokens.length > 0 ? cleanTokens : [query.trim()]);
      for (const tok of cleanTokens) {
        if (/[\u4e00-\u9fff]{3,}/u.test(tok)) {
          for (let i = 0; i <= tok.length - 2; i++) {
            const gram = tok.slice(i, i + 2);
            if (/^[\u4e00-\u9fff]{2}$/u.test(gram)) needles.add(gram);
          }
        }
      }
      const needleList = [...needles];
      for (const p of pages) {
        if (scope === "page" && scopeId && p.id !== scopeId) continue;
        if (scope === "chapter" && scopeId && p.firstChapterId !== scopeId) continue;
        const hay = `${p.ocrTitle}\n${p.ocrText}`.toLowerCase();
        if (needleList.some((n) => hay.includes(n.toLowerCase()))) {
          const key = `${p.id}:ocr`;
          if (!seen.has(key)) {
            seen.add(key);
            hits.push({
              pageId: p.id,
              pageNumber: p.pageNumber,
              chapterId: p.firstChapterId,
              snippet: (p.ocrTitle || p.ocrText).slice(0, 220),
              score: 1,
            });
          }
        }
      }
      const visits = this.listVisits(meetingId);
      for (const seg of this.listTranscripts(meetingId)) {
        if (!seg.isFinal) continue;
        const lower = seg.rawText.toLowerCase();
        if (!needleList.some((n) => lower.includes(n.toLowerCase()))) continue;
        const v = visits.find(
          (item) => seg.t0Ms >= item.startedMs && (item.endedMs === undefined || seg.t0Ms < item.endedMs),
        );
        if (scope === "page" && scopeId && v?.pageId !== scopeId) continue;
        if (scope === "chapter" && scopeId && v?.chapterId !== scopeId) continue;
        const p = v?.pageId ? pageById.get(v.pageId) : undefined;
        const key = `${p?.id || "none"}:${seg.id}`;
        if (!seen.has(key)) {
          seen.add(key);
          hits.push({
            pageId: p?.id ?? "",
            pageNumber: p?.pageNumber ?? 0,
            chapterId: v?.chapterId ?? "",
            snippet: seg.rawText.slice(0, 220),
            score: 0.8,
          });
        }
      }
    }

    return hits.slice(0, limit);
  }

  // MARK: - Q&A, Runs, Reports, Audio

  listQaMessages(meetingId: string): QaMessage[] {
    const rows = this.db
      .prepare("SELECT * FROM qa_messages WHERE meeting_id = ? ORDER BY created_at ASC")
      .all(meetingId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      meetingId: String(r.meeting_id),
      scope: String(r.scope) as QaMessage["scope"],
      ...(r.scope_id ? { scopeId: String(r.scope_id) } : {}),
      question: String(r.question),
      preRetrieval: safeJsonParse<QaPreRetrievalHit[]>(r.pre_retrieval_json, []),
      ...(r.answer ? { answer: String(r.answer) } : {}),
      citations: safeJsonParse<string[]>(r.citations_json, []),
      status: String(r.status) as QaMessage["status"],
      ...(r.error ? { error: String(r.error) } : {}),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  createQaMessage(input: {
    meetingId: string;
    scope: QaMessage["scope"];
    scopeId?: string;
    question: string;
    preRetrieval: QaPreRetrievalHit[];
  }): QaMessage {
    const id = uid();
    const stamp = nowIso();
    this.db
      .prepare(
        `INSERT INTO qa_messages (
          id, meeting_id, scope, scope_id, question, pre_retrieval_json, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
      )
      .run(
        id,
        input.meetingId,
        input.scope,
        input.scopeId ?? null,
        input.question,
        JSON.stringify(input.preRetrieval),
        stamp,
        stamp,
      );
    this.emitEvent(input.meetingId, "qa.created", { meetingId: input.meetingId, qaId: id });
    return this.listQaMessages(input.meetingId).find((q) => q.id === id)!;
  }

  updateQaMessage(
    meetingId: string,
    qaId: string,
    patch: { status?: QaMessage["status"]; answer?: string; citations?: string[]; error?: string },
  ): QaMessage {
    const stamp = nowIso();
    this.db
      .prepare(
        `UPDATE qa_messages SET
          status = COALESCE(?, status),
          answer = COALESCE(?, answer),
          citations_json = COALESCE(?, citations_json),
          error = COALESCE(?, error),
          updated_at = ?
        WHERE meeting_id = ? AND id = ?`,
      )
      .run(
        patch.status ?? null,
        patch.answer ?? null,
        patch.citations ? JSON.stringify(patch.citations) : null,
        patch.error ?? null,
        stamp,
        meetingId,
        qaId,
      );
    this.emitEvent(meetingId, "qa.updated", { meetingId, qaId, status: patch.status });
    return this.listQaMessages(meetingId).find((q) => q.id === qaId)!;
  }

  listRuns(meetingId: string): AgentRun[] {
    const rows = this.db
      .prepare("SELECT * FROM agent_runs WHERE meeting_id = ? ORDER BY created_at DESC")
      .all(meetingId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      meetingId: String(r.meeting_id),
      roleId: String(r.role_id),
      roleName: String(r.role_name),
      kind: String(r.kind) as AgentRun["kind"],
      ...(r.scope_id ? { scopeId: String(r.scope_id) } : {}),
      harnessId: String(r.harness_id),
      ...(r.model ? { model: String(r.model) } : {}),
      ...(r.thinking ? { thinking: String(r.thinking) } : {}),
      ...(r.thread_id ? { threadId: String(r.thread_id) } : {}),
      status: String(r.status) as AgentRun["status"],
      priority: Number(r.priority),
      ...(r.step_summary ? { stepSummary: String(r.step_summary) } : {}),
      ...(r.error ? { error: String(r.error) } : {}),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  enqueueRun(input: {
    meetingId: string;
    roleId: string;
    roleName: string;
    kind: AgentRun["kind"];
    scopeId?: string;
    harnessId: string;
    model?: string;
    thinking?: string;
    priority: number;
    dedupeKey?: string;
    stepSummary?: string;
  }): AgentRun | null {
    if (input.dedupeKey) {
      const existing = this.db
        .prepare(
          "SELECT id FROM agent_runs WHERE meeting_id = ? AND dedupe_key = ? AND status IN ('queued','running','completed')",
        )
        .get(input.meetingId, input.dedupeKey) as { id: string } | undefined;
      if (existing) return null;
    }
    const id = uid();
    const stamp = nowIso();
    this.db
      .prepare(
        `INSERT INTO agent_runs (
          id, meeting_id, role_id, role_name, kind, scope_id, harness_id, model, thinking,
          status, priority, step_summary, dedupe_key, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.meetingId,
        input.roleId,
        input.roleName,
        input.kind,
        input.scopeId ?? null,
        input.harnessId,
        input.model ?? null,
        input.thinking ?? null,
        input.priority,
        input.stepSummary ?? "Queued",
        input.dedupeKey ?? null,
        stamp,
        stamp,
      );
    this.emitEvent(input.meetingId, "run.updated", { meetingId: input.meetingId, runId: id });
    return this.listRuns(input.meetingId).find((r) => r.id === id)!;
  }

  updateRun(
    meetingId: string,
    runId: string,
    patch: {
      status?: AgentRun["status"];
      threadId?: string | null;
      stepSummary?: string;
      error?: string;
    },
  ): AgentRun {
    const stamp = nowIso();
    this.db
      .prepare(
        `UPDATE agent_runs SET
          status = COALESCE(?, status),
          thread_id = COALESCE(?, thread_id),
          step_summary = COALESCE(?, step_summary),
          error = COALESCE(?, error),
          updated_at = ?
        WHERE meeting_id = ? AND id = ?`,
      )
      .run(
        patch.status ?? null,
        patch.threadId !== undefined ? patch.threadId : null,
        patch.stepSummary ?? null,
        patch.error ?? null,
        stamp,
        meetingId,
        runId,
      );
    this.emitEvent(meetingId, "run.updated", { meetingId, runId, status: patch.status });
    return this.listRuns(meetingId).find((r) => r.id === runId)!;
  }

  saveReport(meetingId: string, title: string, markdown: string): MeetingReport {
    const existing = this.getReport(meetingId);
    const id = existing?.id ?? uid();
    const stamp = nowIso();
    const rev = (existing?.revision ?? 0) + 1;
    this.db
      .prepare(
        `INSERT INTO reports (id, meeting_id, title, markdown, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(meeting_id) DO UPDATE SET
           title = excluded.title,
           markdown = excluded.markdown,
           revision = excluded.revision,
           updated_at = excluded.updated_at`,
      )
      .run(id, meetingId, title, markdown, rev, existing?.createdAt ?? stamp, stamp);
    this.emitEvent(meetingId, "report.saved", { meetingId, revision: rev });
    return this.getReport(meetingId)!;
  }

  getReport(meetingId: string): MeetingReport | null {
    const r = this.db
      .prepare("SELECT * FROM reports WHERE meeting_id = ?")
      .get(meetingId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      meetingId: String(r.meeting_id),
      title: String(r.title),
      markdown: String(r.markdown),
      revision: Number(r.revision),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  addAudioSegment(
    meetingId: string,
    seg: Omit<AudioSegmentRecord, "id" | "meetingId">,
  ): AudioSegmentRecord {
    const id = uid();
    this.db
      .prepare(
        `INSERT INTO audio_segments (
          id, meeting_id, track, segment_index, relative_path, t0_ms, t1_ms, duration_ms, sha256, bytes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        meetingId,
        seg.track,
        seg.segmentIndex,
        seg.relativePath,
        seg.t0Ms,
        seg.t1Ms,
        seg.durationMs,
        seg.sha256,
        seg.bytes,
      );
    this.emitEvent(meetingId, "audio.segment", { meetingId, id, track: seg.track });
    return { ...seg, id, meetingId };
  }

  listAudioSegments(meetingId: string): AudioSegmentRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM audio_segments WHERE meeting_id = ? ORDER BY t0_ms ASC")
      .all(meetingId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      meetingId: String(r.meeting_id),
      track: String(r.track),
      segmentIndex: Number(r.segment_index),
      relativePath: String(r.relative_path),
      t0Ms: Number(r.t0_ms),
      t1Ms: Number(r.t1_ms),
      durationMs: Number(r.duration_ms),
      sha256: String(r.sha256),
      bytes: Number(r.bytes),
    }));
  }

  deleteAudioSegmentsOnly(meetingId: string): number {
    const meetingDir = this.resolveMeetingDirectory(meetingId);
    if (!this.getMeetingCard(meetingId)) {
      throw new Error("Meeting not found");
    }
    const audioDir = path.resolve(meetingDir, "audio");
    if (!audioDir.startsWith(meetingDir + path.sep) || path.dirname(audioDir) !== meetingDir) {
      throw new Error("Invalid meeting audio path boundary");
    }
    rmSync(audioDir, { recursive: true, force: true });
    if (existsSync(meetingDir)) {
      for (const entry of readdirSync(meetingDir, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name.startsWith("capture-")) {
          rmSync(path.join(meetingDir, entry.name, "audio"), { recursive: true, force: true });
        }
      }
    }
    const res = this.db.prepare("DELETE FROM audio_segments WHERE meeting_id = ?").run(meetingId);
    this.emitEvent(meetingId, "audio.deleted", { meetingId });
    return Number(res.changes);
  }

  getMeetingDetail(meetingId: string): MeetingDetail | null {
    const row = this.db
      .prepare("SELECT * FROM meetings WHERE id = ?")
      .get(meetingId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const card = this.rowToCard(row);
    const preset = safeJsonParse<MeetingPreset>(
      row.preset_snapshot_json,
      builtinPresetById(card.presetId),
    );
    const artifacts = this.listArtifacts(meetingId);
    const activeNudge =
      [...artifacts]
        .reverse()
        .find((a) => a.kind === "nudge" && a.status === "active") ?? null;

    return {
      card,
      preset,
      chapters: this.listChapters(meetingId),
      pages: this.listPages(meetingId),
      visits: this.listVisits(meetingId),
      transcripts: this.listTranscripts(meetingId),
      artifacts,
      qaMessages: this.listQaMessages(meetingId),
      runs: this.listRuns(meetingId),
      report: this.getReport(meetingId),
      audioSegments: this.listAudioSegments(meetingId),
      activeNudge,
    };
  }
}
