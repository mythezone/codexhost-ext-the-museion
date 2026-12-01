import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MuseionOrchestrator } from "../src/backend/orchestrator.ts";
import { MuseionStore } from "../src/backend/storage.ts";
import type { CodexHostBridge } from "../src/backend/codexhost-bridge.ts";

class MockBridge {
  activeDelegations = 0;
  maxConcurrentDelegations = 0;
  submittedTasks: { taskName?: string; task: string }[] = [];
  private threads = new Map<string, string>();
  connected = true;

  async getStatus() {
    return { connected: this.connected, info: {}, error: null };
  }
  async listAgents() {
    return {
      agents: [
        {
          id: "codex",
          label: "Codex",
          section: "main",
          configuredForDelegation: true,
          status: "ready",
          statusMessage: "",
          defaultModel: { id: "gpt-6.2-sol" },
          defaultThinking: "medium",
          defaultThinkingLabel: "Medium",
          models: [
            {
              ref: { id: "gpt-6.2-sol" },
              fastModel: { id: "gpt-6.2-sol", serviceTier: "priority" },
              label: "GPT-6.2-Sol",
              resolvedModelLabel: "GPT-6.2-Sol",
              supportedThinkingOptionIds: ["low", "medium", "high"],
            },
          ],
          thinkingOptions: [{ id: "low", label: "Low" }, { id: "high", label: "High" }],
        },
      ],
    };
  }
  async delegateStart(req: { task: string; taskName?: string }) {
    this.activeDelegations += 1;
    if (this.activeDelegations > this.maxConcurrentDelegations) {
      this.maxConcurrentDelegations = this.activeDelegations;
    }
    this.submittedTasks.push({ taskName: req.taskName, task: req.task });
    const id = "thr-" + this.submittedTasks.length;

    let reply = '```json\n{"notes":"Key takeaway from [P01]","question":"Why does latency drop?","evidenceRefs":["[P01]"]}\n```';
    if (req.taskName?.includes("Meta Extractor")) {
      reply = '```json\n{"title":"Auto Draft Topic","attendees":["Dr. Lin"]}\n```';
    } else if (req.taskName?.includes("Q&A")) {
      reply = "报告原话指出在 [P01] 上通过剪枝降低了 30% 延迟。";
    } else if (req.taskName?.includes("纪要")) {
      reply = "# 组会总报告\n\n- 核心结论见 [P01]。";
    }
    this.threads.set(id, reply);
    return { threadId: id, status: "running" };
  }
  async readThread(threadId: string) {
    this.activeDelegations = Math.max(0, this.activeDelegations - 1);
    return {
      threadId,
      status: "completed",
      result: { text: this.threads.get(threadId) || "" },
    };
  }
  dispose() {}
}

test("orchestrator enforces bounded concurrency, preserves image attachments, prioritizes Q&A, and saves offline fallback report", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "museion-orch-"));
  const store = new MuseionStore(tmp);
  const bridge = new MockBridge();
  const orch = new MuseionOrchestrator(store, bridge as unknown as CodexHostBridge, 50);

  try {
    const card = store.createMeeting({
      presetId: "lab-meeting",
      projectCwd: tmp,
    });
    const dir = store.meetingDirectory(card.id);
    writeFileSync(path.join(dir, "slides", "slide-001.png"), "png-bytes");

    const { page } = store.recordNewSlidePage(card.id, {
      pageId: "slide-001",
      visitStartMs: 0,
      capturedAtMs: 500,
      pHashHex: "1111222233334444",
      sceneKind: "slide",
      manual: false,
      slideRelPath: "slides/slide-001.png",
      thumbRelPath: "thumbs/slide-001.jpg",
      width: 1280,
      height: 720,
      ocrTitle: "Pruning Architecture",
      ocrText: "Structured pruning reduces latency by 30%",
      ocrTerms: ["Pruning"],
      hasFormulaHint: false,
    });
    store.upsertTranscript(card.id, {
      id: "seg-1",
      track: "meeting_output",
      t0Ms: 600,
      t1Ms: 2200,
      rawText: "我们在剪枝架构中实现了 30% 延迟下降",
      alignedTerms: [],
      isFinal: true,
      revision: 1,
      sourceProvider: "apple-speechanalyzer",
    });

    await orch.onEvidenceUpdated(card.id);
    const qa = await orch.askQuestion(card.id, {
      scope: "page",
      scopeId: page.id,
      question: "延迟降低了多少？",
    });
    assert.ok(qa.preRetrieval.length >= 1);

    // Wait for bounded scheduler cycles to drain
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 150));
      const detail = store.getMeetingDetail(card.id)!;
      if (detail.runs.length > 0 && detail.runs.every((r) => r.status === "completed")) break;
    }

    const detail = store.getMeetingDetail(card.id)!;
    assert.ok(bridge.maxConcurrentDelegations <= 2);
    assert.ok(bridge.submittedTasks.some((t) => t.task.includes("# Files mentioned by the user:") && t.task.includes("Image attachment: true")));
    assert.equal(detail.card.title.value, "Auto Draft Topic");
    assert.equal(detail.card.title.confirmed, false);
    assert.ok(detail.artifacts.some((a) => a.kind === "note"));
    assert.ok(detail.artifacts.some((a) => a.kind === "nudge"));
    assert.equal(detail.qaMessages[0].status, "completed");
    assert.ok(detail.qaMessages[0].citations.includes("[P01]"));

    // Offline fallback report works even when bridge is disconnected
    bridge.connected = false;
    const offline = await orch.generateReport(card.id);
    assert.deepEqual(offline, { fallbackSaved: true });
    assert.ok(store.getReport(card.id)?.markdown.includes("Auto Draft Topic"));
  } finally {
    await orch.dispose();
    store.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
