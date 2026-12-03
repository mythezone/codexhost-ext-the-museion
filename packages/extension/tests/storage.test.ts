import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MuseionStore } from "../src/backend/storage.ts";

test("storage handles A->B->C->A->C revisits, frozen discussion visits, chapter re-bucketing, FTS5, and audio deletion", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "museion-storage-"));
  const store = new MuseionStore(tmp);
  try {
    const card = store.createMeeting({
      presetId: "lab-meeting",
      projectCwd: tmp,
      keepAudio: true,
    });

    // Confirmed metadata is protected from auto-draft overwrites
    store.updateMeetingMetadata(card.id, {
      title: { value: "Weekly Alignment", source: "manual", confirmed: true },
    });
    store.updateMeetingMetadata(
      card.id,
      {
        title: { value: "Noisy Window Title", source: "window_title" },
        attendees: { value: ["Alice", "Bob"], source: "transcript" },
      },
      true,
    );
    const updatedCard = store.getMeetingCard(card.id)!;
    assert.equal(updatedCard.title.value, "Weekly Alignment");
    assert.deepEqual(updatedCard.attendees.value, ["Alice", "Bob"]);

    // Pages A, B, C then revisit A, C
    const a = store.recordNewSlidePage(card.id, {
      pageId: "slide-a",
      visitStartMs: 1000,
      capturedAtMs: 1500,
      pHashHex: "aaaaaaaaaaaaaaaa",
      sceneKind: "slide",
      manual: false,
      slideRelPath: "slides/a.png",
      thumbRelPath: "thumbs/a.jpg",
      width: 1280,
      height: 720,
      ocrTitle: "Sparse Attention Overview",
      ocrText: "稀疏注意力机制 KV-Cache 压缩方案",
      ocrTerms: ["KV-Cache"],
      hasFormulaHint: false,
    });
    const b = store.recordNewSlidePage(card.id, {
      pageId: "slide-b",
      visitStartMs: 4000,
      capturedAtMs: 4500,
      pHashHex: "bbbbbbbbbbbbbbbb",
      sceneKind: "slide",
      manual: false,
      slideRelPath: "slides/b.png",
      thumbRelPath: "thumbs/b.jpg",
      width: 1280,
      height: 720,
      ocrTitle: "Ablation Results",
      ocrText: "Latency reduced by 42%",
      ocrTerms: [],
      hasFormulaHint: false,
    });
    const c = store.recordNewSlidePage(card.id, {
      pageId: "slide-c",
      visitStartMs: 7000,
      capturedAtMs: 7500,
      pHashHex: "cccccccccccccccc",
      sceneKind: "slide",
      manual: false,
      slideRelPath: "slides/c.png",
      thumbRelPath: "thumbs/c.jpg",
      width: 1280,
      height: 720,
      ocrTitle: "Future Work",
      ocrText: "Next steps",
      ocrTerms: [],
      hasFormulaHint: false,
    });

    store.recordSlideRevisit(card.id, { pageId: a.page.id, visitStartMs: 10000, manual: false });
    store.recordSlideRevisit(card.id, { pageId: c.page.id, visitStartMs: 13000, manual: false });

    assert.equal(store.listPages(card.id).length, 3);
    assert.equal(store.listVisits(card.id).length, 5);

    // Frozen discussion creates visit with pageId = null
    const frozenVisit = store.startFrozenDiscussionVisit(card.id, 15000);
    assert.equal(frozenVisit.pageId, null);
    assert.equal(frozenVisit.source, "frozen_discussion");

    // Split chapter at 10000ms -> revisits at 10000 and 13000 move to Chapter 2
    const split = store.splitChapter(card.id, 10000, { title: "Q&A Session" });
    assert.equal(split.createdChapter.index, 2);
    const visits = store.listVisits(card.id);
    assert.equal(visits.filter((v) => v.chapterId === split.createdChapter.id).length, 3);

    // Move Chapter 2 boundary earlier to 6500ms -> slide-c at 7000ms re-buckets to Chapter 2
    store.updateChapter(card.id, split.createdChapter.id, { startedMs: 6500 });
    const rebucketed = store.listVisits(card.id);
    const cVisit = rebucketed.find((v) => v.pageId === c.page.id && v.startedMs === 7000)!;
    assert.equal(cVisit.chapterId, split.createdChapter.id);

    // Transcript & FTS5 + Chinese substring retrieval
    store.upsertTranscript(card.id, {
      id: "seg-1",
      track: "meeting_output",
      t0Ms: 1800,
      t1Ms: 3200,
      rawText: "这里我们引入了稀疏注意力压缩来降低显存",
      alignedTerms: [],
      isFinal: true,
      revision: 1,
      sourceProvider: "apple-speechanalyzer",
    });
    const enHits = store.searchEvidence(card.id, "Latency", "meeting");
    assert.ok(enHits.some((h) => h.pageId === b.page.id));
    const zhHits = store.searchEvidence(card.id, "稀疏注意力", "meeting");
    assert.ok(zhHits.some((h) => h.pageId === a.page.id));

    // Undo last auto page removes slide-c (the latest auto page)
    const undo = store.undoLastAutoPage(card.id);
    assert.equal(undo.undonePageId, c.page.id);
    assert.equal(store.listPages(card.id).length, 2);

    // Audio segment storage + delete audio only without deleting notes
    const audioDir = path.join(store.meetingDirectory(card.id), "audio");
    mkdirSync(audioDir, { recursive: true });
    const flacPath = path.join(audioDir, "meeting_output-0001.flac");
    writeFileSync(flacPath, "fake-flac");
    store.addAudioSegment(card.id, {
      track: "meeting_output",
      segmentIndex: 1,
      relativePath: "audio/meeting_output-0001.flac",
      t0Ms: 0,
      t1Ms: 30000,
      durationMs: 30000,
      sha256: "deadbeef",
      bytes: 9,
    });
    const removed = store.deleteAudioSegmentsOnly(card.id);
    assert.equal(removed, 1);
    assert.equal(existsSync(flacPath), false);
    assert.equal(store.listPages(card.id).length, 2);

    // Switching captureMode and sourceWindowTitle persists cleanly
    const switchedToWindow = store.updateMeetingMetadata(card.id, {
      captureMode: "window",
      sourceWindowTitle: "腾讯会议 (1020×674)",
    });
    assert.equal(switchedToWindow.captureMode, "window");
    assert.equal(switchedToWindow.sourceWindowTitle, "腾讯会议 (1020×674)");

    const switchedToMic = store.updateMeetingMetadata(card.id, {
      captureMode: "mic_only",
      sourceWindowTitle: null,
    });
    assert.equal(switchedToMic.captureMode, "mic_only");
    assert.equal(switchedToMic.sourceWindowTitle, undefined);

    // Traversal and nonexistent meetingId checks must fail before touching disk
    const siblingAudio = path.join(tmp, "outside", "audio");
    mkdirSync(siblingAudio, { recursive: true });
    const siblingKeep = path.join(siblingAudio, "keep.flac");
    writeFileSync(siblingKeep, "keep");

    const ghostAudio = path.join(tmp, "meetings", "missing-1234", "audio");
    mkdirSync(ghostAudio, { recursive: true });
    const ghostKeep = path.join(ghostAudio, "keep.flac");
    writeFileSync(ghostKeep, "ghost");

    assert.throws(() => store.deleteAudioSegmentsOnly("../outside"), /Invalid meetingId/);
    assert.throws(() => store.deleteMeeting("../outside"), /Invalid meetingId/);
    assert.throws(() => store.deleteAudioSegmentsOnly("missing-1234"), /Meeting not found/);
    assert.equal(existsSync(siblingKeep), true);
    assert.equal(existsSync(ghostKeep), true);
  } finally {
    store.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
