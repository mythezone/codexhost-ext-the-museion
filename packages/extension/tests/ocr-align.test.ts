import test from "node:test";
import assert from "node:assert/strict";
import { alignTranscriptTerms, parseCustomGlossary } from "../src/backend/ocr-align.ts";

test("alignTranscriptTerms fixes casing and near-spelling matches without altering raw text", () => {
  const rawText = "今天我们来看 transfomer 中的 lora 微调和 qven 模型，还有 kvcache 优化";
  const ocrTerms = ["Transformer", "LoRA", "Qwen", "KV-Cache"];
  const glossary = parseCustomGlossary("FlashAttention, Triton；DeepSeek");

  const aligned = alignTranscriptTerms(rawText, ocrTerms, glossary);
  const bySpan = new Map(aligned.map((a) => [a.rawSpan, a]));

  assert.equal(bySpan.get("transfomer")?.canonical, "Transformer");
  assert.equal(bySpan.get("transfomer")?.source, "ocr");
  assert.equal(bySpan.get("lora")?.canonical, "LoRA");
  assert.equal(bySpan.get("lora")?.confidence, 1);
  assert.equal(bySpan.get("qven")?.canonical, "Qwen");
  assert.equal(bySpan.get("kvcache")?.canonical, "KV-Cache");

  // Ensure raw text itself is never mutated
  assert.equal(rawText.includes("transfomer"), true);
});
