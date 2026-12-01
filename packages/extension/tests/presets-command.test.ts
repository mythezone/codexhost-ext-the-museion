import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { BUILTIN_PRESETS, parseMeetingPreset } from "../src/shared/presets.ts";
import { extractMuseionCommandPrefix, parseMuseionCommand } from "../src/shared/command.ts";
import { MuseionStore } from "../src/backend/storage.ts";

test("all 4 builtin presets validate cleanly", () => {
  assert.equal(BUILTIN_PRESETS.length, 4);
  const ids = BUILTIN_PRESETS.map((p) => p.id);
  assert.deepEqual(ids, ["lab-meeting", "academic-talk", "lecture", "training-notice"]);

  const lab = BUILTIN_PRESETS.find((p) => p.id === "lab-meeting")!;
  assert.equal(lab.nudge.enabled, true);
  assert.equal(lab.nudge.cooldownSec, 240);

  const talk = BUILTIN_PRESETS.find((p) => p.id === "academic-talk")!;
  assert.equal(talk.nudge.enabled, true);

  const lecture = BUILTIN_PRESETS.find((p) => p.id === "lecture")!;
  assert.equal(lecture.nudge.enabled, false);

  const training = BUILTIN_PRESETS.find((p) => p.id === "training-notice")!;
  assert.equal(training.nudge.enabled, false);

  for (const p of BUILTIN_PRESETS) {
    assert.ok(p.roles.length >= 3);
    assert.ok(parseMeetingPreset(p));
  }
});

test("preset snapshot stored on meeting remains immutable after editing custom preset", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "museion-preset-"));
  const store = new MuseionStore(tmp);
  try {
    const card = store.createMeeting({
      title: "Group Weekly",
      presetId: "lab-meeting",
      projectCwd: tmp,
    });
    const edited = { ...store.getPreset("lab-meeting"), label: { en: "Custom Lab", "zh-CN": "自定义组会" } };
    store.savePreset(edited);

    const detail = store.getMeetingDetail(card.id)!;
    assert.equal(detail.preset.label["zh-CN"], "组会");
    assert.equal(store.getPreset("lab-meeting").label["zh-CN"], "自定义组会");
  } finally {
    store.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("/museion slash command parser handles leading, trailing, fullwidth, and Chinese flags", () => {
  const lead = parseMuseionCommand("/museion --talk --mic Transformer Attention");
  assert.ok(lead);
  assert.equal(lead.presetId, "academic-talk");
  assert.equal(lead.mic, true);
  assert.equal(lead.prompt, "Transformer Attention");

  const trail = parseMuseionCommand("今天讲分布式训练／museion --听课 --record");
  assert.ok(trail);
  assert.equal(trail.presetId, "lecture");
  assert.equal(trail.keepAudio, true);
  assert.equal(trail.prompt, "今天讲分布式训练");

  const prefix = extractMuseionCommandPrefix("准备开会 /mus");
  assert.ok(prefix);
  assert.equal(prefix.position, "trailing");
  assert.equal(prefix.prompt, "准备开会");

  assert.equal(extractMuseionCommandPrefix("/other"), null);
});
