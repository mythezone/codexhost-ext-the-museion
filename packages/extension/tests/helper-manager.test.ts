import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { HelperManager } from "../src/backend/helper-manager.ts";
import { MuseionStore } from "../src/backend/storage.ts";

test("helper counters can restart across meetings and source switches without replacing evidence", {
  skip: process.platform === "win32",
}, async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const tmp = mkdtempSync(path.join(os.tmpdir(), "museion-capture-"));
  const store = new MuseionStore(tmp);
  const helperPath = path.join(tmp, "helper.cjs");
  writeFileSync(helperPath, `#!/usr/bin/env node
const fs = require("node:fs");
const dir = process.argv[process.argv.indexOf("--meeting-dir") + 1];
const text = process.argv[process.argv.indexOf("--bundle-id") + 1];
const emit = (type, payload) => console.log(JSON.stringify({ type, payload }));
for (const folder of ["slides", "thumbs", "audio"]) fs.mkdirSync(dir + "/" + folder, { recursive: true });
for (const pageId of ["slide-001", "slide-002"]) {
  const slidePath = dir + "/slides/" + pageId + ".png";
  const thumbPath = dir + "/thumbs/" + pageId + ".jpg";
  fs.writeFileSync(slidePath, text);
  fs.writeFileSync(thumbPath, text);
  const parentPageId = pageId === "slide-002" ? "slide-001" : null;
  emit("slide_page", { pageId, slidePath, thumbPath, parentPageId, visitStartMs: parentPageId ? 500 : 0 });
}
emit("slide_revisit", { pageId: "slide-001", visitStartMs: 1000 });
emit("transcript", { segmentId: "meeting_output-seg-0001", t0Ms: 1100, t1Ms: 1200, text, isFinal: true });
const relativePath = "audio/meeting_output-0001.flac";
fs.writeFileSync(dir + "/" + relativePath, text);
emit("audio_segment", { relativePath, t0Ms: 0, t1Ms: 1200 });
emit("hotkey", { action: "new_chapter", timestampMs: 1300 });
process.stdin.resume();
`, { mode: 0o700 });

  const events = new EventEmitter();
  const helper = new HelperManager(store, () => ({ helperPath }), {
    onHotkey: (_, action, ms) => events.emit(action, ms),
  });
  async function capture(meetingId: string, bundleId: string) {
    const ready = once(events, "new_chapter", { signal: AbortSignal.timeout(5000) });
    await helper.startCapture(meetingId, { bundleId, keepAudio: true });
    const [timestamp] = await ready;
    await helper.stopCapture();
    return timestamp;
  }

  try {
    const first = store.createMeeting({ projectCwd: tmp });
    const second = store.createMeeting({ projectCwd: tmp });
    await capture(first.id, "first");
    await capture(second.id, "second");
    t.mock.timers.tick(5000);
    assert.equal(await capture(second.id, "switch"), 6300);

    const { pages, visits, transcripts, audioSegments } = store.getMeetingDetail(second.id)!;
    assert.equal(store.listPages(first.id).length, 2);
    assert.equal(pages.length, 4);
    assert.equal(pages[3].parentPageId, pages[2].id);
    assert.deepEqual(visits.map(v => v.pageId), [pages[0].id, pages[1].id, pages[0].id, pages[2].id, pages[3].id, pages[2].id]);
    assert.deepEqual(transcripts.map(s => [s.rawText, s.t0Ms, s.t1Ms]), [["second", 1100, 1200], ["switch", 6100, 6200]]);
    const dir = store.meetingDirectory(second.id);
    const contents = (file: string) => readFileSync(path.join(dir, file), "utf8");
    assert.deepEqual(audioSegments.map(s => contents(s.relativePath)), ["second", "switch"]);
    assert.equal(store.deleteAudioSegmentsOnly(second.id), 2);
    assert.ok(audioSegments.every(s => !existsSync(path.join(dir, s.relativePath))));
    assert.equal(contents(pages[0].slideRelPath), "second");
    assert.equal(contents(pages[2].thumbRelPath), "switch");
  } finally {
    await helper.stopCapture();
    store.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
