import { z } from "zod";
import labMeeting from "../../../../presets/lab-meeting.json" with { type: "json" };
import academicTalk from "../../../../presets/academic-talk.json" with { type: "json" };
import lecture from "../../../../presets/lecture.json" with { type: "json" };
import trainingNotice from "../../../../presets/training-notice.json" with { type: "json" };
import type { MeetingPreset } from "./types.ts";

const localizedSchema = z.object({
  en: z.string().min(1).max(2000),
  "zh-CN": z.string().min(1).max(2000),
});

const seatSchema = z.object({
  harnessId: z.string().min(1).max(128),
  model: z
    .union([
      z.string(),
      z.object({
        id: z.string().min(1),
        serviceTier: z.enum(["priority", "ultrafast"]).optional(),
      }),
    ])
    .nullable()
    .optional(),
  thinking: z.string().max(128).optional(),
});

export const presetRoleSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  name: localizedSchema,
  modelProfile: z.enum(["fast", "reasoning"]),
  triggers: z.array(z.string().min(1)).min(1),
  inputs: z.array(z.string().min(1)).min(1),
  outputs: z.array(z.string().min(1)).min(1),
  prompt: z.string().min(1).max(8000),
  seat: seatSchema.optional(),
});

export const meetingPresetSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  revision: z.number().int().positive(),
  label: localizedSchema,
  description: localizedSchema,
  nudge: z.object({
    enabled: z.boolean(),
    cooldownSec: z.number().int().min(30).max(3600),
    silenceMs: z.number().int().min(300).max(15000),
  }),
  slideFields: z.array(z.string().min(1)).min(1),
  chapterFields: z.array(z.string().min(1)).min(1),
  roles: z.array(presetRoleSchema).min(1),
  reportSections: z.array(z.string().min(1)).min(1),
  requireEvidenceRefs: z.boolean(),
  builtin: z.boolean().optional(),
});

export function parseMeetingPreset(raw: unknown): MeetingPreset {
  return meetingPresetSchema.parse(raw);
}

export const BUILTIN_PRESETS: readonly MeetingPreset[] = [
  labMeeting,
  academicTalk,
  lecture,
  trainingNotice,
].map((item) => ({ ...parseMeetingPreset(item), builtin: true }));

export function builtinPresetById(id: string): MeetingPreset {
  return (
    BUILTIN_PRESETS.find((p) => p.id === id) ?? BUILTIN_PRESETS[0]
  );
}
