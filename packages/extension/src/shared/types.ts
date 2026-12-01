export type Locale = "en" | "zh-CN";

export type MeetingStatus =
  | "live"
  | "frozen"
  | "processing"
  | "completed"
  | "archived";

export type CaptureMode = "window" | "mic_only" | "imported";

export type DraftSource =
  | "clock"
  | "window_title"
  | "ocr"
  | "transcript"
  | "manual";

export interface DraftField<T> {
  value: T;
  source: DraftSource;
  sourceRef?: string;
  confirmed: boolean;
}

export interface AgentSeatConfig {
  harnessId: string;
  model?: { id: string; serviceTier?: "priority" | "ultrafast" } | string | null;
  thinking?: string;
}

export interface LocalizedText {
  en: string;
  "zh-CN": string;
}

export interface PresetRole {
  id: string;
  name: LocalizedText;
  modelProfile: "fast" | "reasoning";
  triggers: string[];
  inputs: string[];
  outputs: string[];
  prompt: string;
  seat?: AgentSeatConfig;
}

export interface MeetingPreset {
  schemaVersion: 1;
  id: string;
  revision: number;
  label: LocalizedText;
  description: LocalizedText;
  nudge: {
    enabled: boolean;
    cooldownSec: number;
    silenceMs: number;
  };
  slideFields: string[];
  chapterFields: string[];
  roles: PresetRole[];
  reportSections: string[];
  requireEvidenceRefs: boolean;
  builtin?: boolean;
}

export interface MeetingCard {
  id: string;
  title: DraftField<string>;
  presetId: string;
  presetLabel: LocalizedText;
  projectCwd: string;
  projectLabel: string;
  captureMode: CaptureMode;
  startedAt: string;
  endedAt?: string;
  attendees: DraftField<string[]>;
  status: MeetingStatus;
  frozen: boolean;
  micEnabled: boolean;
  keepAudio: boolean;
  locale: string;
  sourceWindowTitle?: string;
  sourceStatus: "idle" | "active" | "interrupted";
  sourceStatusReason?: string;
  chapterCount: number;
  pageCount: number;
  visitCount: number;
  hasReport: boolean;
  latestActivity: string;
  createdAt: string;
  updatedAt: string;
}

export interface Chapter {
  id: string;
  meetingId: string;
  index: number;
  title: string;
  speaker: DraftField<string>;
  startedMs: number;
  endedMs?: number;
  boundarySource: "manual" | "auto";
  summary?: string;
  revision: number;
}

export interface SlidePage {
  id: string;
  meetingId: string;
  pageNumber: number;
  parentPageId?: string;
  phashHex: string;
  sceneKind: "slide" | "code" | "browser" | "demo" | "unknown";
  manual: boolean;
  slideRelPath: string;
  thumbRelPath: string;
  width: number;
  height: number;
  ocrTitle: string;
  ocrText: string;
  ocrTerms: string[];
  hasFormulaHint: boolean;
  starred: boolean;
  createdMs: number;
  firstChapterId: string;
}

export interface PageVisit {
  id: string;
  meetingId: string;
  chapterId: string;
  pageId: string | null;
  startedMs: number;
  endedMs?: number;
  source: "auto" | "manual" | "frozen_discussion";
}

export interface AlignedTerm {
  rawSpan: string;
  canonical: string;
  source: "ocr" | "glossary";
  confidence: number;
}

export interface TranscriptSegment {
  id: string;
  meetingId: string;
  track: "meeting_output" | "local_mic" | "imported";
  t0Ms: number;
  t1Ms: number;
  speakerCandidate?: string;
  rawText: string;
  alignedTerms: AlignedTerm[];
  isFinal: boolean;
  revision: number;
  sourceProvider: string;
}

export type ArtifactKind =
  | "note"
  | "term"
  | "question"
  | "action_item"
  | "chapter_summary"
  | "nudge";

export interface AgentArtifact {
  id: string;
  meetingId: string;
  chapterId?: string;
  pageId?: string;
  roleId: string;
  roleName: string;
  kind: ArtifactKind;
  sourceType: "quote" | "inference" | "suggestion";
  title?: string;
  body: string;
  evidenceRefs: string[];
  status: "active" | "dismissed" | "pinned" | "resolved";
  editedByUser: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface QaPreRetrievalHit {
  pageId: string;
  pageNumber: number;
  chapterId: string;
  snippet: string;
  score: number;
}

export interface QaMessage {
  id: string;
  meetingId: string;
  scope: "page" | "chapter" | "meeting";
  scopeId?: string;
  question: string;
  preRetrieval: QaPreRetrievalHit[];
  answer?: string;
  citations: string[];
  status: "queued" | "running" | "completed" | "failed";
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentRun {
  id: string;
  meetingId: string;
  roleId: string;
  roleName: string;
  kind: "metadata" | "scribe" | "terminology" | "reasoning" | "report" | "qa";
  scopeId?: string;
  harnessId: string;
  model?: string;
  thinking?: string;
  threadId?: string | null;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  priority: number;
  stepSummary?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MeetingReport {
  id: string;
  meetingId: string;
  title: string;
  markdown: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface AudioSegmentRecord {
  id: string;
  meetingId: string;
  track: string;
  segmentIndex: number;
  relativePath: string;
  t0Ms: number;
  t1Ms: number;
  durationMs: number;
  sha256: string;
  bytes: number;
}

export interface MeetingDetail {
  card: MeetingCard;
  preset: MeetingPreset;
  chapters: Chapter[];
  pages: SlidePage[];
  visits: PageVisit[];
  transcripts: TranscriptSegment[];
  artifacts: AgentArtifact[];
  qaMessages: QaMessage[];
  runs: AgentRun[];
  report: MeetingReport | null;
  audioSegments: AudioSegmentRecord[];
  activeNudge: AgentArtifact | null;
}

export interface HelperProbeReport {
  available: boolean;
  error?: string;
  platform?: string;
  osVersion?: string;
  helperVersion?: string;
  screenRecordingAuthorized?: boolean;
  microphoneAuthorized?: boolean;
  speechAuthorized?: boolean;
  speechAnalyzerSupported?: boolean;
  supportedLocales?: string[];
  installedLocales?: string[];
  audioInputs?: { id: string; name: string; isDefault: boolean }[];
  executablePath?: string;
}

export interface HelperSourcesSnapshot {
  windows: {
    windowId: number;
    title: string;
    ownerName: string;
    bundleId: string;
    width: number;
    height: number;
  }[];
  audioInputs: { id: string; name: string; isDefault: boolean }[];
  screenRecordingAuthorized: boolean;
}
