import { randomUUID } from "node:crypto";
import path from "node:path";
import { pickSeatDefaults, type Agent } from "../shared/agents.ts";
import { CodexHostBridge, type Model } from "./codexhost-bridge.ts";
import type { MuseionStore } from "./storage.ts";
import type {
  AgentArtifact,
  AgentRun,
  Chapter,
  MeetingDetail,
  PresetRole,
  QaMessage,
  SlidePage,
  TranscriptSegment,
} from "../shared/types.ts";

const MAX_CONCURRENT_PER_MEETING = 2;
const MAX_BACKGROUND_PER_MEETING = 1;

function formatMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function tryExtractJson(text: string): Record<string, unknown> | null {
  for (const fence of text.matchAll(
    /^ {0,3}`{3}json[ \t]*\r?\n([\s\S]*?)^ {0,3}`{3}[ \t]*\r?$/gim,
  )) {
    try {
      const parsed = JSON.parse(fence[1]);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // continue searching
    }
  }
  const firstBrace = text.indexOf("{");
  const lastBrace = text.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(text.slice(firstBrace, lastBrace + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // fallback to prose
    }
  }
  return null;
}

function extractCitations(text: string): string[] {
  const matches = text.match(/\[P\d{1,3}\]/g) ?? [];
  return [...new Set(matches)];
}

export class MuseionOrchestrator {
  private readonly activeMeetings = new Set<string>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly runPayloads = new Map<
    string,
    {
      task: string;
      qaId?: string;
      chapterId?: string;
      pageId?: string;
      requestId: string;
    }
  >();
  private readonly lastNudgeMs = new Map<string, number>();
  private readonly pendingEnqueue = new Set<Promise<unknown>>();
  private timer?: NodeJS.Timeout;
  private scanning = false;
  private disposed = false;
  private cachedAgents: Agent[] | null = null;
  private cachedAgentsAt = 0;

  constructor(
    private readonly store: MuseionStore,
    private readonly bridge: CodexHostBridge,
    private readonly intervalMs = 1500,
  ) {}

  async dispose() {
    this.disposed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.activeMeetings.clear();
    await Promise.race([
      Promise.allSettled([...this.pendingEnqueue, ...this.inFlight.values()]),
      new Promise((r) => setTimeout(r, 500)),
    ]);
  }

  trackTask<T>(promise: Promise<T>): Promise<T> {
    this.pendingEnqueue.add(promise);
    return promise.finally(() => {
      this.pendingEnqueue.delete(promise);
    });
  }

  private wake(meetingId: string) {
    if (this.disposed) return;
    this.activeMeetings.add(meetingId);
    this.timer ??= setInterval(() => {
      void this.scan();
    }, this.intervalMs).unref();
    void this.scan();
  }

  private async resolveAgents(cwd?: string): Promise<Agent[]> {
    if (this.cachedAgents && Date.now() - this.cachedAgentsAt < 30_000) {
      return this.cachedAgents;
    }
    try {
      const { agents } = await this.bridge.listAgents(cwd);
      this.cachedAgents = agents;
      this.cachedAgentsAt = Date.now();
      return agents;
    } catch {
      return [];
    }
  }

  private async pickSeat(
    role: PresetRole | undefined,
    profile: "fast" | "reasoning",
    cwd: string,
  ): Promise<{ harnessId: string; model: Model | null; thinking: string }> {
    if (role?.seat?.harnessId) {
      return {
        harnessId: role.seat.harnessId,
        model: role.seat.model ?? null,
        thinking: role.seat.thinking ?? "",
      };
    }
    if (this.disposed) {
      return { harnessId: "codex", model: null, thinking: "" };
    }
    const agents = await this.trackTask(this.resolveAgents(cwd));
    const picked = pickSeatDefaults(agents, profile);
    return {
      harnessId: picked.harnessId,
      model: picked.model,
      thinking: picked.thinking,
    };
  }

  /**
   * Called whenever new slides or final transcripts land. Enqueues bounded background jobs.
   */
  async onEvidenceUpdated(meetingId: string): Promise<void> {
    if (this.disposed) return;
    const detail = this.store.getMeetingDetail(meetingId);
    if (!detail) return;
    const { card, preset, chapters, pages, visits, transcripts } = detail;
    const finals = transcripts.filter((t) => t.isFinal);

    // 1. Auto metadata draft extraction once we have opening slide OCR or >=2 final segments
    if (
      (!card.title.confirmed || !card.attendees.confirmed) &&
      (pages.length > 0 || finals.length >= 2)
    ) {
      const openingPage = pages[0];
      const openingSpeech = finals.slice(0, 6);
      if (openingPage?.ocrText.trim() || openingSpeech.length > 0) {
        await this.enqueueMetadataExtraction(detail, openingPage, openingSpeech);
      }
    }

    // 2. Per-page fast Scribe when a page has associated final transcript
    const scribeRole = preset.roles.find(
      (r) =>
        r.triggers.includes("page.settled_with_transcript") &&
        r.modelProfile === "fast",
    );
    if (scribeRole && pages.length > 0) {
      const latestPage = pages[pages.length - 1];
      const pageTranscripts = this.transcriptsForPage(latestPage, visits, finals);
      if (pageTranscripts.length > 0) {
        await this.enqueueRoleForPage(detail, scribeRole, latestPage, pageTranscripts, "scribe", 10);
      }
    }

    // 3. Optional fast Terminology role when OCR terms appear
    const termRole = preset.roles.find((r) => r.triggers.includes("term.detected"));
    if (termRole && pages.length > 0) {
      const latestPage = pages[pages.length - 1];
      if (latestPage.ocrTerms.length > 0) {
        const pageTranscripts = this.transcriptsForPage(latestPage, visits, finals);
        await this.enqueueRoleForPage(
          detail,
          termRole,
          latestPage,
          pageTranscripts,
          "terminology",
          11,
        );
      }
    }

    // 4. Formula detection trigger (e.g., lecture preset Proof Tutor)
    const formulaRole = preset.roles.find((r) =>
      r.triggers.includes("formula.detected"),
    );
    if (formulaRole && pages.length > 0) {
      const latestPage = pages[pages.length - 1];
      if (latestPage.hasFormulaHint) {
        const pageTranscripts = this.transcriptsForPage(latestPage, visits, finals);
        await this.enqueueRoleForPage(
          detail,
          formulaRole,
          latestPage,
          pageTranscripts,
          "reasoning",
          6,
        );
      }
    }

    // Keep unused variable check quiet if chapters empty
    void chapters;
  }

  async onPageStarred(meetingId: string, pageId: string): Promise<void> {
    const detail = this.store.getMeetingDetail(meetingId);
    if (!detail) return;
    const page = detail.pages.find((p) => p.id === pageId);
    if (!page || !page.starred) return;

    const reasoningRole =
      detail.preset.roles.find(
        (r) => r.triggers.includes("page.starred") && r.modelProfile === "reasoning",
      ) ?? detail.preset.roles.find((r) => r.modelProfile === "reasoning");
    if (!reasoningRole) return;

    const finals = detail.transcripts.filter((t) => t.isFinal);
    const pageTranscripts = this.transcriptsForPage(page, detail.visits, finals);
    await this.enqueueRoleForPage(
      detail,
      reasoningRole,
      page,
      pageTranscripts,
      "reasoning",
      3,
    );
  }

  async onChapterClosed(meetingId: string, chapterId: string): Promise<void> {
    const detail = this.store.getMeetingDetail(meetingId);
    if (!detail) return;
    const chapter = detail.chapters.find((c) => c.id === chapterId);
    if (!chapter) return;

    const role =
      detail.preset.roles.find((r) => r.triggers.includes("chapter.closed")) ??
      detail.preset.roles.find((r) => r.modelProfile === "reasoning");
    if (!role) return;

    const seat = await this.pickSeat(role, role.modelProfile, detail.card.projectCwd);
    const chapterVisits = detail.visits.filter((v) => v.chapterId === chapter.id);
    const chapterPageIds = new Set(
      chapterVisits.map((v) => v.pageId).filter((x): x is string => Boolean(x)),
    );
    const chapterPages = detail.pages.filter((p) => chapterPageIds.has(p.id));
    const chapterTranscripts = detail.transcripts.filter(
      (t) =>
        t.isFinal &&
        t.t0Ms >= chapter.startedMs &&
        (chapter.endedMs === undefined || t.t0Ms < chapter.endedMs),
    );
    const chapterNotes = detail.artifacts.filter(
      (a) => a.chapterId === chapter.id || (a.pageId && chapterPageIds.has(a.pageId)),
    );

    const task = [
      `你担任「${role.name["zh-CN"]}」(${role.name.en})。`,
      role.prompt,
      `会议预设：${detail.preset.label["zh-CN"]}，当前章节：第 ${chapter.index} 章《${chapter.title}》 (${formatMs(chapter.startedMs)} - ${chapter.endedMs ? formatMs(chapter.endedMs) : "进行中"})。`,
      chapterPages.length
        ? "本章节幻灯片：\n" +
          chapterPages
            .map((p) => `- [P${String(p.pageNumber).padStart(2, "0")}] ${p.ocrTitle || "未命名页"} | OCR要点: ${p.ocrText.slice(0, 260)}`)
            .join("\n")
        : "本章节暂无截图页面。",
      chapterTranscripts.length
        ? "本章节转写摘录：\n" +
          chapterTranscripts
            .slice(-30)
            .map((t) => `[${formatMs(t.t0Ms)}] (${t.track}) ${t.rawText}`)
            .join("\n")
        : "本章节暂无语音转写。",
      chapterNotes.length
        ? "已有页级笔记：\n" + chapterNotes.map((n) => `- (${n.roleName}) ${n.body}`).join("\n")
        : "",
      '请以 JSON 代码块输出：{"title":"章节标题建议","summary":"章节核心综述","question":"可选的一个切中要害或探索性问题(没有则空字符串)","evidenceRefs":["[P01]"]}',
    ]
      .filter(Boolean)
      .join("\n\n");

    const run = this.store.enqueueRun({
      meetingId,
      roleId: role.id,
      roleName: role.name["zh-CN"],
      kind: "reasoning",
      scopeId: chapter.id,
      harnessId: seat.harnessId,
      model: typeof seat.model === "string" ? seat.model : seat.model?.id,
      thinking: seat.thinking,
      priority: 7,
      dedupeKey: `chapter:${role.id}:${chapter.id}:${chapter.revision}`,
      stepSummary: `Summarizing chapter ${chapter.index}`,
    });
    if (run) {
      this.runPayloads.set(run.id, {
        task,
        chapterId: chapter.id,
        requestId: randomUUID(),
      });
      this.wake(meetingId);
    }
  }

  async triggerRoleManually(
    meetingId: string,
    roleId: string,
    pageId?: string,
  ): Promise<AgentRun | null> {
    const detail = this.store.getMeetingDetail(meetingId);
    if (!detail) throw new Error("Meeting not found");
    const role = detail.preset.roles.find((r) => r.id === roleId);
    if (!role) throw new Error("Role not found in meeting preset");

    const page =
      (pageId ? detail.pages.find((p) => p.id === pageId) : undefined) ??
      detail.pages[detail.pages.length - 1];
    if (!page) {
      const ch = detail.chapters[detail.chapters.length - 1];
      if (ch) await this.onChapterClosed(meetingId, ch.id);
      return null;
    }
    const finals = detail.transcripts.filter((t) => t.isFinal);
    const pageTranscripts = this.transcriptsForPage(page, detail.visits, finals);
    return this.enqueueRoleForPage(
      detail,
      role,
      page,
      pageTranscripts,
      role.modelProfile === "reasoning" ? "reasoning" : "scribe",
      2,
      true,
    );
  }

  async askQuestion(
    meetingId: string,
    input: { scope: "page" | "chapter" | "meeting"; scopeId?: string; question: string },
  ): Promise<QaMessage> {
    const detail = this.store.getMeetingDetail(meetingId);
    if (!detail) throw new Error("Meeting not found");

    const hits = this.store.searchEvidence(
      meetingId,
      input.question,
      input.scope,
      input.scopeId,
      6,
    );
    const qa = this.store.createQaMessage({
      meetingId,
      scope: input.scope,
      scopeId: input.scopeId,
      question: input.question,
      preRetrieval: hits,
    });

    const seat = await this.pickSeat(undefined, "reasoning", detail.card.projectCwd);
    const targetPage =
      input.scope === "page" && input.scopeId
        ? detail.pages.find((p) => p.id === input.scopeId)
        : hits.find((h) => h.pageId)
          ? detail.pages.find((p) => p.id === hits.find((x) => x.pageId)!.pageId)
          : detail.pages[detail.pages.length - 1];

    const filesPrefix = targetPage
      ? this.attachmentPrefix([targetPage], detail.card.id)
      : "";

    const evidenceContext = [
      `会议：《${detail.card.title.value}》（预设：${detail.preset.label["zh-CN"]}）`,
      `提问范围：${input.scope}${input.scopeId ? ` (${input.scopeId})` : ""}`,
      hits.length
        ? "本地检索命中证据：\n" +
          hits
            .map(
              (h) =>
                `- ${h.pageNumber ? `[P${String(h.pageNumber).padStart(2, "0")}]` : "[全局]"} ${h.snippet}`,
            )
            .join("\n")
        : "本地检索未直接命中关键词，请结合以下最近上下文回答。",
      detail.pages.length
        ? "相关页面摘要：\n" +
          detail.pages
            .slice(-6)
            .map(
              (p) =>
                `[P${String(p.pageNumber).padStart(2, "0")}] ${p.ocrTitle || ""} | ${p.ocrText.slice(0, 200)}`,
            )
            .join("\n")
        : "",
      detail.transcripts.filter((t) => t.isFinal).length
        ? "最近转写片段：\n" +
          detail.transcripts
            .filter((t) => t.isFinal)
            .slice(-20)
            .map((t) => `[${formatMs(t.t0Ms)}] (${t.track}) ${t.rawText}`)
            .join("\n")
        : "",
      `用户问题：${input.question}`,
      "回答要求：1) 严格区分「报告原话/PPT内容」「Agent 推断解释」「材料不足之处」；2) 结论必须引用具体页码如 [P03]；3) 简明直接，无需客套。",
    ]
      .filter(Boolean)
      .join("\n\n");

    const run = this.store.enqueueRun({
      meetingId,
      roleId: "qa",
      roleName: "Q&A",
      kind: "qa",
      scopeId: qa.id,
      harnessId: seat.harnessId,
      model: typeof seat.model === "string" ? seat.model : seat.model?.id,
      thinking: seat.thinking,
      priority: 1, // Highest priority: pre-empts background batching
      stepSummary: `Answering: ${input.question.slice(0, 48)}`,
    });
    if (run) {
      this.runPayloads.set(run.id, {
        task: filesPrefix + evidenceContext,
        qaId: qa.id,
        requestId: randomUUID(),
      });
      this.wake(meetingId);
    }
    return qa;
  }

  async generateReport(meetingId: string): Promise<AgentRun | { fallbackSaved: boolean }> {
    const detail = this.store.getMeetingDetail(meetingId);
    if (!detail) throw new Error("Meeting not found");

    const chronicler =
      detail.preset.roles.find((r) => r.triggers.includes("meeting.ended")) ??
      detail.preset.roles[detail.preset.roles.length - 1];
    const seat = await this.pickSeat(
      chronicler,
      chronicler?.modelProfile ?? "reasoning",
      detail.card.projectCwd,
    );

    const status = await this.bridge.getStatus();
    if (!status.connected) {
      // Offline deterministic report fallback so meetings always conclude reliably
      const md = this.buildOfflineFallbackMarkdown(detail);
      this.store.saveReport(meetingId, detail.card.title.value, md);
      this.store.updateMeetingMetadata(meetingId, { status: "completed" });
      return { fallbackSaved: true };
    }

    const task = [
      `你担任「${chronicler?.name["zh-CN"] ?? "纪要官"}」。`,
      chronicler?.prompt ?? "请生成结构化会议总结报告。",
      `会议标题：${detail.card.title.value}`,
      `会议预设：${detail.preset.label["zh-CN"]}`,
      `开始时间：${detail.card.startedAt} | 参会人候选：${detail.card.attendees.value.join("、") || "未指定"}`,
      `报告要求包含章节：${detail.preset.reportSections.join(", ")}`,
      "章节与子页资料：\n" + this.summarizeForReportPrompt(detail),
      "输出要求：直接输出完整的 Markdown 报告正文（不要套 JSON），所有论断必须附带 [Pxx] 页码索引。",
    ].join("\n\n");

    const run = this.store.enqueueRun({
      meetingId,
      roleId: chronicler?.id ?? "chronicler",
      roleName: chronicler?.name["zh-CN"] ?? "纪要官",
      kind: "report",
      harnessId: seat.harnessId,
      model: typeof seat.model === "string" ? seat.model : seat.model?.id,
      thinking: seat.thinking,
      priority: 4,
      stepSummary: "Generating final meeting report",
    });
    if (run) {
      this.runPayloads.set(run.id, {
        task,
        requestId: randomUUID(),
      });
      this.wake(meetingId);
    }
    return run!;
  }

  buildOfflineFallbackMarkdown(detail: MeetingDetail): string {
    const lines: string[] = [
      `# ${detail.card.title.value}`,
      "",
      `- **会议预设**：${detail.preset.label["zh-CN"]} (${detail.preset.label.en})`,
      `- **开始时间**：${detail.card.startedAt}`,
      ...(detail.card.endedAt ? [`- **结束时间**：${detail.card.endedAt}`] : []),
      `- **参会人候选**：${detail.card.attendees.value.join("、") || "未确认"}`,
      `- **统计**：${detail.chapters.length} 章节 · ${detail.pages.length} 张截图子页 · ${detail.visits.length} 次展示时段`,
      "",
    ];

    for (const ch of detail.chapters) {
      lines.push(`## 第 ${ch.index} 章 · ${ch.title} (${formatMs(ch.startedMs)} – ${ch.endedMs ? formatMs(ch.endedMs) : "结束"})`);
      if (ch.speaker.value) lines.push(`> 演讲人：${ch.speaker.value}`);
      if (ch.summary) lines.push("", ch.summary);

      const chVisits = detail.visits.filter((v) => v.chapterId === ch.id);
      const seenPages = new Set<string>();
      for (const v of chVisits) {
        if (!v.pageId || seenPages.has(v.pageId)) continue;
        seenPages.add(v.pageId);
        const p = detail.pages.find((item) => item.id === v.pageId);
        if (!p) continue;
        lines.push("", `### [P${String(p.pageNumber).padStart(2, "0")}] ${p.ocrTitle || "未命名画面"}`);
        const notes = detail.artifacts.filter((a) => a.pageId === p.id && a.status !== "dismissed");
        for (const n of notes) {
          lines.push(`- **[${n.roleName}]** ${n.body}`);
        }
        const segs = detail.transcripts.filter(
          (t) => t.isFinal && t.t0Ms >= v.startedMs && (v.endedMs === undefined || t.t0Ms < v.endedMs),
        );
        if (segs.length > 0 && notes.length === 0) {
          lines.push(`- **转写摘录**：${segs.map((s) => s.rawText).join(" ").slice(0, 360)}`);
        }
      }
      lines.push("");
    }

    const questions = detail.artifacts.filter((a) => a.kind === "question" && a.status !== "dismissed");
    if (questions.length > 0) {
      lines.push("## 待探讨 / 关键问题", "");
      for (const q of questions) {
        lines.push(`- (${q.roleName}) ${q.body} ${q.evidenceRefs.join(" ")}`);
      }
      lines.push("");
    }

    const actions = detail.artifacts.filter((a) => a.kind === "action_item" && a.status !== "dismissed");
    if (actions.length > 0) {
      lines.push("## 行动项 (Action Items)", "");
      for (const a of actions) {
        lines.push(`- [ ] ${a.body} ${a.evidenceRefs.join(" ")}`);
      }
      lines.push("");
    }

    const terms = detail.artifacts.filter((a) => a.kind === "term" && a.status !== "dismissed");
    if (terms.length > 0) {
      lines.push("## 术语表", "");
      for (const t of terms) {
        lines.push(`- **${t.title || "术语"}**：${t.body}`);
      }
      lines.push("");
    }

    if (detail.qaMessages.length > 0) {
      lines.push("## 会议追问记录", "");
      for (const qa of detail.qaMessages) {
        lines.push(`**Q**: ${qa.question}`);
        lines.push(`**A**: ${qa.answer || "（待回答）"}`);
        lines.push("");
      }
    }

    return lines.join("\n");
  }

  private summarizeForReportPrompt(detail: MeetingDetail): string {
    return detail.chapters
      .map((ch) => {
        const visits = detail.visits.filter((v) => v.chapterId === ch.id);
        const pageIds = [...new Set(visits.map((v) => v.pageId).filter((x): x is string => Boolean(x)))];
        const pageText = pageIds
          .map((pid) => {
            const p = detail.pages.find((x) => x.id === pid);
            if (!p) return "";
            const notes = detail.artifacts
              .filter((a) => a.pageId === pid && a.status !== "dismissed")
              .map((a) => `  - [${a.roleName}/${a.kind}] ${a.body}`)
              .join("\n");
            return `[P${String(p.pageNumber).padStart(2, "0")}] ${p.ocrTitle || "Slide"} (OCR: ${p.ocrText.slice(0, 180)})\n${notes}`;
          })
          .filter(Boolean)
          .join("\n");
        const speech = detail.transcripts
          .filter(
            (t) =>
              t.isFinal &&
              t.t0Ms >= ch.startedMs &&
              (ch.endedMs === undefined || t.t0Ms < ch.endedMs),
          )
          .slice(0, 40)
          .map((t) => `[${formatMs(t.t0Ms)}] ${t.rawText}`)
          .join("\n");
        return `### 第${ch.index}章 ${ch.title}\n${pageText}\n转写：\n${speech}`;
      })
      .join("\n\n");
  }

  private async enqueueMetadataExtraction(
    detail: MeetingDetail,
    openingPage: SlidePage | undefined,
    openingSpeech: TranscriptSegment[],
  ) {
    const seat = await this.pickSeat(undefined, "fast", detail.card.projectCwd);
    if (this.disposed) return;
    const rev = (openingPage ? 1 : 0) + (openingSpeech.length >= 2 ? 1 : 0);
    const filesPrefix = openingPage ? this.attachmentPrefix([openingPage], detail.card.id) : "";
    const task =
      filesPrefix +
      [
        "请根据开场幻灯片和开场语音摘录，抽取会议元信息草稿。",
        openingPage
          ? `首页标题OCR：${openingPage.ocrTitle}\n首页OCR全文：${openingPage.ocrText.slice(0, 500)}`
          : "",
        openingSpeech.length
          ? "开场语音：\n" + openingSpeech.map((s) => `[${s.track}] ${s.rawText}`).join("\n")
          : "",
        '请仅返回 JSON 代码块：{"title":"简洁准确的会议主题","attendees":["听到的人名或首页作者(不确定留空数组)"]}',
      ]
        .filter(Boolean)
        .join("\n\n");

    const run = this.store.enqueueRun({
      meetingId: detail.card.id,
      roleId: "metadata",
      roleName: "Meta Extractor",
      kind: "metadata",
      harnessId: seat.harnessId,
      model: typeof seat.model === "string" ? seat.model : seat.model?.id,
      thinking: seat.thinking,
      priority: 5,
      dedupeKey: `metadata:${rev}`,
      stepSummary: "Extracting meeting title & attendees draft",
    });
    if (run) {
      this.runPayloads.set(run.id, { task, requestId: randomUUID() });
      this.wake(detail.card.id);
    }
  }

  private async enqueueRoleForPage(
    detail: MeetingDetail,
    role: PresetRole,
    page: SlidePage,
    pageTranscripts: TranscriptSegment[],
    kind: AgentRun["kind"],
    priority: number,
    force = false,
  ): Promise<AgentRun | null> {
    const seat = await this.pickSeat(role, role.modelProfile, detail.card.projectCwd);
    if (this.disposed) return null;
    const evidenceRev = pageTranscripts.length + (page.starred ? 100 : 0);
    const dedupeKey = force
      ? undefined
      : `page:${role.id}:${page.id}:${evidenceRev}`;

    const prevPage = detail.pages.find((p) => p.pageNumber === page.pageNumber - 1);
    const prevSummary = prevPage
      ? detail.artifacts
          .filter((a) => a.pageId === prevPage.id)
          .slice(0, 2)
          .map((a) => a.body)
          .join("；")
      : "";

    const filesPrefix = this.attachmentPrefix([page], detail.card.id);
    const task =
      filesPrefix +
      [
        `你担任「${role.name["zh-CN"]}」(${role.name.en})。`,
        role.prompt,
        `当前页面：[P${String(page.pageNumber).padStart(2, "0")}] ${page.ocrTitle || "未命名画面"} (场景: ${page.sceneKind})`,
        page.ocrText ? `本页本地 OCR 文本：\n${page.ocrText.slice(0, 900)}` : "",
        page.ocrTerms.length ? `本页识别术语：${page.ocrTerms.join(", ")}` : "",
        prevSummary ? `上一页要点衔接：${prevSummary.slice(0, 240)}` : "",
        pageTranscripts.length
          ? "本页时段语音转写：\n" +
            pageTranscripts
              .slice(-15)
              .map((t) => `[${formatMs(t.t0Ms)}] (${t.track}) ${t.rawText}`)
              .join("\n")
          : "（本页暂无配套语音，请结合画面 OCR 分析）",
        `请输出 JSON 代码块：{"notes":"结构化要点","terms":[{"term":"术语","explanation":"简明解释"}],"question":"可选的一句值得问的问题(不需要则空字符串)","actionItems":["可选待办"],"evidenceRefs":["[P${String(page.pageNumber).padStart(2, "0")}]"]}`,
      ]
        .filter(Boolean)
        .join("\n\n");

    const run = this.store.enqueueRun({
      meetingId: detail.card.id,
      roleId: role.id,
      roleName: role.name["zh-CN"],
      kind,
      scopeId: page.id,
      harnessId: seat.harnessId,
      model: typeof seat.model === "string" ? seat.model : seat.model?.id,
      thinking: seat.thinking,
      priority,
      dedupeKey,
      stepSummary: `${role.name["zh-CN"]} analyzing P${page.pageNumber}`,
    });
    if (run) {
      this.runPayloads.set(run.id, {
        task,
        pageId: page.id,
        chapterId: page.firstChapterId,
        requestId: randomUUID(),
      });
      this.wake(detail.card.id);
    }
    return run;
  }

  private attachmentPrefix(pages: SlidePage[], meetingId: string): string {
    const dir = this.store.meetingDirectory(meetingId);
    const lines: string[] = [];
    for (const p of pages) {
      if (!p.slideRelPath) continue;
      const abs = path.resolve(dir, p.slideRelPath);
      lines.push(`## ${path.basename(abs)}: ${abs}`);
      lines.push("Image attachment: true");
      lines.push("");
    }
    if (lines.length === 0) return "";
    return `# Files mentioned by the user:\n\n${lines.join("\n")}## My request:\n`;
  }

  private transcriptsForPage(
    page: SlidePage,
    visits: MeetingDetail["visits"],
    finals: TranscriptSegment[],
  ): TranscriptSegment[] {
    const pageVisits = visits.filter((v) => v.pageId === page.id);
    if (pageVisits.length === 0) return [];
    return finals.filter((t) =>
      pageVisits.some(
        (v) => t.t0Ms >= v.startedMs - 1500 && (v.endedMs === undefined || t.t0Ms <= v.endedMs + 1500),
      ),
    );
  }

  private async scan() {
    if (this.disposed || this.scanning) return;
    this.scanning = true;
    try {
      for (const meetingId of [...this.activeMeetings]) {
        const runs = this.store.listRuns(meetingId);
        const running = runs.filter((r) => r.status === "running");
        const queued = runs
          .filter((r) => r.status === "queued")
          .sort((a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt));

        if (running.length === 0 && queued.length === 0) {
          this.activeMeetings.delete(meetingId);
          continue;
        }

        let runningTotal = running.length;
        let runningBg = running.filter((r) => r.kind !== "qa").length;
        for (const run of queued) {
          if (this.inFlight.has(run.id)) continue;
          if (runningTotal >= MAX_CONCURRENT_PER_MEETING) break;
          if (run.kind !== "qa" && runningBg >= MAX_BACKGROUND_PER_MEETING) continue;

          runningTotal += 1;
          if (run.kind !== "qa") runningBg += 1;

          const p = this.executeRun(run).finally(() => {
            this.inFlight.delete(run.id);
          });
          this.inFlight.set(run.id, p);
        }
      }
      if (this.activeMeetings.size === 0 && this.timer) {
        clearInterval(this.timer);
        this.timer = undefined;
      }
    } finally {
      this.scanning = false;
    }
  }

  private async executeRun(run: AgentRun): Promise<void> {
    const detail = this.store.getMeetingDetail(run.meetingId);
    const meta = this.runPayloads.get(run.id);
    if (!detail || !meta) {
      this.store.updateRun(run.meetingId, run.id, {
        status: "failed",
        error: "Missing run payload",
      });
      return;
    }

    this.store.updateRun(run.meetingId, run.id, {
      status: "running",
      stepSummary: run.stepSummary || "Running…",
    });
    if (meta.qaId) {
      this.store.updateQaMessage(run.meetingId, meta.qaId, { status: "running" });
    }

    try {
      const started = await this.bridge.delegateStart({
        harness: run.harnessId,
        cwd: detail.card.projectCwd,
        task: meta.task,
        model: run.model,
        thinking: run.thinking,
        taskName: `Museion · ${run.roleName}`,
        requestId: meta.requestId,
        watch: false,
      });
      if (this.disposed) return;

      this.store.updateRun(run.meetingId, run.id, { threadId: started.threadId });

      // Poll until terminal (or up to 120s)
      const deadline = Date.now() + 120_000;
      let text = "";
      while (!this.disposed && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1200));
        if (this.disposed) return;
        const snap = await this.bridge.readThread(started.threadId, "result");
        if (this.disposed) return;
        const st = snap.status;
        if (st === "completed" || st === "idle") {
          text = snap.result?.text || snap.result?.message || "";
          if (!text) {
            const msgSnap = await this.bridge.readThread(started.threadId, "messages");
            if (this.disposed) return;
            const lastMsg = msgSnap.turns?.[0]?.messages
              ?.filter((m) => m.role === "assistant")
              .at(-1);
            text = lastMsg?.text ?? "";
          }
          break;
        }
        if (st === "failed" || st === "error" || st === "cancelled" || st === "canceled") {
          throw new Error(snap.result?.message || `Thread ended with status ${st}`);
        }
      }

      if (this.disposed) return;
      if (!text.trim()) {
        throw new Error("Harness returned empty result or timed out");
      }

      this.ingestRunOutput(run, meta, text.trim());
      this.store.updateRun(run.meetingId, run.id, {
        status: "completed",
        stepSummary: "Completed",
      });
    } catch (e) {
      if (this.disposed) return;
      const msg = e instanceof Error ? e.message : "Run failed";
      this.store.updateRun(run.meetingId, run.id, {
        status: "failed",
        error: msg,
        stepSummary: msg,
      });
      if (meta.qaId) {
        this.store.updateQaMessage(run.meetingId, meta.qaId, {
          status: "failed",
          error: msg,
        });
      }
    } finally {
      this.runPayloads.delete(run.id);
    }
  }

  private ingestRunOutput(
    run: AgentRun,
    meta: { qaId?: string; chapterId?: string; pageId?: string },
    rawText: string,
  ) {
    const meetingId = run.meetingId;
    if (run.kind === "qa" && meta.qaId) {
      this.store.updateQaMessage(meetingId, meta.qaId, {
        status: "completed",
        answer: rawText,
        citations: extractCitations(rawText),
      });
      return;
    }

    if (run.kind === "report") {
      const detail = this.store.getMeetingDetail(meetingId);
      this.store.saveReport(
        meetingId,
        detail?.card.title.value || "Meeting Report",
        rawText,
      );
      this.store.updateMeetingMetadata(meetingId, { status: "completed" });
      return;
    }

    const parsed = tryExtractJson(rawText);
    if (run.kind === "metadata") {
      if (parsed) {
        const title = typeof parsed.title === "string" ? parsed.title.trim() : "";
        const attendees = Array.isArray(parsed.attendees)
          ? parsed.attendees.map(String).filter(Boolean)
          : [];
        this.store.updateMeetingMetadata(
          meetingId,
          {
            ...(title ? { title: { value: title, source: "transcript" } } : {}),
            ...(attendees.length
              ? { attendees: { value: attendees, source: "transcript" } }
              : {}),
          },
          true,
        );
      }
      return;
    }

    const refs =
      parsed && Array.isArray(parsed.evidenceRefs)
        ? parsed.evidenceRefs.map(String)
        : extractCitations(rawText);

    if (meta.chapterId && !meta.pageId) {
      // Chapter close synthesis
      const summaryText =
        parsed && typeof parsed.summary === "string" ? parsed.summary : rawText;
      this.store.updateChapter(meetingId, meta.chapterId, {
        summary: summaryText,
        ...(parsed && typeof parsed.title === "string" && parsed.title.trim()
          ? { title: parsed.title.trim() }
          : {}),
      });
      this.store.addArtifact(meetingId, {
        chapterId: meta.chapterId,
        roleId: run.roleId,
        roleName: run.roleName,
        kind: "chapter_summary",
        sourceType: "inference",
        body: summaryText,
        evidenceRefs: refs,
        status: "active",
        editedByUser: false,
      });
      if (parsed && typeof parsed.question === "string" && parsed.question.trim()) {
        this.recordQuestionAndMaybeNudge(
          meetingId,
          run,
          parsed.question.trim(),
          refs,
          meta.chapterId,
        );
      }
      return;
    }

    // Page-level output
    if (parsed) {
      const notes = typeof parsed.notes === "string" ? parsed.notes.trim() : "";
      if (notes) {
        this.store.addArtifact(meetingId, {
          chapterId: meta.chapterId,
          pageId: meta.pageId,
          roleId: run.roleId,
          roleName: run.roleName,
          kind: "note",
          sourceType: "quote",
          body: notes,
          evidenceRefs: refs,
          status: "active",
          editedByUser: false,
        });
      }
      if (Array.isArray(parsed.terms)) {
        for (const t of parsed.terms) {
          if (t && typeof t === "object") {
            const obj = t as Record<string, unknown>;
            const term = String(obj.term ?? "").trim();
            const exp = String(obj.explanation ?? "").trim();
            if (term && exp) {
              this.store.addArtifact(meetingId, {
                chapterId: meta.chapterId,
                pageId: meta.pageId,
                roleId: run.roleId,
                roleName: run.roleName,
                kind: "term",
                sourceType: "inference",
                title: term,
                body: exp,
                evidenceRefs: refs,
                status: "active",
                editedByUser: false,
              });
            }
          }
        }
      }
      if (Array.isArray(parsed.actionItems)) {
        for (const item of parsed.actionItems) {
          const text = String(item ?? "").trim();
          if (text) {
            this.store.addArtifact(meetingId, {
              chapterId: meta.chapterId,
              pageId: meta.pageId,
              roleId: run.roleId,
              roleName: run.roleName,
              kind: "action_item",
              sourceType: "quote",
              body: text,
              evidenceRefs: refs,
              status: "active",
              editedByUser: false,
            });
          }
        }
      }
      if (typeof parsed.question === "string" && parsed.question.trim()) {
        this.recordQuestionAndMaybeNudge(
          meetingId,
          run,
          parsed.question.trim(),
          refs,
          meta.chapterId,
          meta.pageId,
        );
      }
      return;
    }

    this.store.addArtifact(meetingId, {
      chapterId: meta.chapterId,
      pageId: meta.pageId,
      roleId: run.roleId,
      roleName: run.roleName,
      kind: "note",
      sourceType: "inference",
      body: rawText,
      evidenceRefs: refs,
      status: "active",
      editedByUser: false,
    });
  }

  private recordQuestionAndMaybeNudge(
    meetingId: string,
    run: AgentRun,
    questionText: string,
    refs: string[],
    chapterId?: string,
    pageId?: string,
  ) {
    this.store.addArtifact(meetingId, {
      chapterId,
      pageId,
      roleId: run.roleId,
      roleName: run.roleName,
      kind: "question",
      sourceType: "suggestion",
      body: questionText,
      evidenceRefs: refs,
      status: "active",
      editedByUser: false,
    });

    const detail = this.store.getMeetingDetail(meetingId);
    if (!detail || !detail.preset.nudge.enabled) return;
    if (detail.card.status !== "live" && detail.card.status !== "frozen") return;

    const last = this.lastNudgeMs.get(meetingId) ?? 0;
    const cooldown = detail.preset.nudge.cooldownSec * 1000;
    if (Date.now() - last < cooldown) return;

    this.lastNudgeMs.set(meetingId, Date.now());
    this.store.addArtifact(meetingId, {
      chapterId,
      pageId,
      roleId: run.roleId,
      roleName: run.roleName,
      kind: "nudge",
      sourceType: "suggestion",
      body: questionText,
      evidenceRefs: refs,
      status: "active",
      editedByUser: false,
    });
  }
}
