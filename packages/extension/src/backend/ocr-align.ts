import type { AlignedTerm } from "../shared/types.ts";

function levenshtein(a: string, b: string): number {
  const la = a.length;
  const lb = b.length;
  if (la === 0) return lb;
  if (lb === 0) return la;
  const dp = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) dp[j] = j;
  for (let i = 1; i <= la; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= lb; j++) {
      const tmp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = tmp;
    }
  }
  return dp[lb];
}

function normalizeAsciiToken(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function parseCustomGlossary(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  return raw
    .split(/[,，;\n]+/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && s.length <= 64);
}

/**
 * Align ASR transcript tokens against local OCR terms and lab glossary without
 * mutating `rawText`. Produces display highlight metadata only.
 */
export function alignTranscriptTerms(
  rawText: string,
  ocrTerms: readonly string[],
  customGlossary: readonly string[] = [],
): AlignedTerm[] {
  const candidates: { canonical: string; source: "ocr" | "glossary"; norm: string }[] = [];
  const seenCanon = new Set<string>();

  for (const term of ocrTerms) {
    const trimmed = term.trim();
    const norm = normalizeAsciiToken(trimmed);
    if (trimmed.length < 2 || norm.length < 2 || seenCanon.has(norm)) continue;
    seenCanon.add(norm);
    candidates.push({ canonical: trimmed, source: "ocr", norm });
  }
  for (const term of customGlossary) {
    const trimmed = term.trim();
    const norm = normalizeAsciiToken(trimmed);
    if (trimmed.length < 2 || norm.length < 2 || seenCanon.has(norm)) continue;
    seenCanon.add(norm);
    candidates.push({ canonical: trimmed, source: "glossary", norm });
  }

  if (candidates.length === 0 || !rawText.trim()) return [];

  const tokens = rawText.match(/[A-Za-z][A-Za-z0-9._-]{1,40}/g) ?? [];
  const results: AlignedTerm[] = [];
  const matchedSpans = new Set<string>();

  for (const rawSpan of tokens) {
    const spanNorm = normalizeAsciiToken(rawSpan);
    if (spanNorm.length < 2 || matchedSpans.has(rawSpan)) continue;

    // 1. Exact case-insensitive / punctuation-normalized match (fix casing like "lora" -> "LoRA")
    const exact = candidates.find((c) => c.norm === spanNorm);
    if (exact) {
      matchedSpans.add(rawSpan);
      results.push({
        rawSpan,
        canonical: exact.canonical,
        source: exact.source,
        confidence: 1.0,
      });
      continue;
    }

    // 2. Fuzzy edit-distance match for longer technical tokens (e.g. "Qven" -> "Qwen", "transfomer" -> "Transformer")
    if (spanNorm.length < 4) continue;
    let best: { candidate: (typeof candidates)[number]; dist: number; maxLen: number } | undefined;
    for (const c of candidates) {
      if (Math.abs(c.norm.length - spanNorm.length) > 2) continue;
      if (c.norm[0] !== spanNorm[0]) continue;
      const dist = levenshtein(spanNorm, c.norm);
      const maxDist = spanNorm.length >= 7 ? 2 : 1;
      if (dist <= maxDist && (!best || dist < best.dist)) {
        best = { candidate: c, dist, maxLen: Math.max(spanNorm.length, c.norm.length) };
      }
    }
    if (best) {
      matchedSpans.add(rawSpan);
      results.push({
        rawSpan,
        canonical: best.candidate.canonical,
        source: best.candidate.source,
        confidence: Number((1 - best.dist / best.maxLen).toFixed(2)),
      });
    }
  }

  return results;
}
