export const CONTEXT_LEVELS = ["N5", "N4", "N3", "N2", "N1"] as const;
export type ContextLevel = typeof CONTEXT_LEVELS[number];
export const MAX_CONTEXTS = 10;
export const CONTEXT_BATCH = 3;
export type RealLifeContext = {
  situation: string;
  challenge: string;
  hint: string;
  answer: string;
  meaning: string;
  explanation: string;
};
const fields = ["situation", "challenge", "hint", "answer", "meaning", "explanation"] as const;
const sizes = [320, 250, 250, 250, 300, 400];
const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, "");
const japaneseScript = /[\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Han}]/u;
// Check normalized text to also reject compatibility and half-width kana.
const englishOnly = (text: string) => /[A-Za-z]/.test(text) && !japaneseScript.test(text.normalize("NFKC"));
export function contextLevel(value: unknown): value is ContextLevel {
  return CONTEXT_LEVELS.includes(value as ContextLevel);
}
export function batchSize(count: number): number {
  return Math.max(0, Math.min(CONTEXT_BATCH, MAX_CONTEXTS - count));
}
export function parseContexts(value: unknown): RealLifeContext[] | null {
  if (!Array.isArray(value) || value.length > MAX_CONTEXTS) return null;
  const output: RealLifeContext[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const entry = {} as RealLifeContext;
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      const v = item[f];
      if (typeof v !== "string" || !v.trim() || v.trim().length > sizes[i]) return null;
      entry[f] = v.trim();
    }
    if ([entry.situation, entry.challenge, entry.hint, entry.meaning, entry.explanation].some(t => !englishOnly(t))) return null;
    if (!/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(entry.answer)) return null;
    // As a second guard, a challenge and hint must not reveal a complete reference answer.
    const answer = normalize(entry.answer);
    if ([entry.situation, entry.challenge, entry.hint].some(t => normalize(t).includes(answer))) return null;
    output.push(entry);
  }
  return output;
}
export function mergeGenerated(previous: RealLifeContext[], value: unknown): RealLifeContext[] | null {
  const batch = parseContexts(value);
  const count = batchSize(previous.length);
  if (!batch || !count || batch.length !== count) return null;
  const result = [...previous];
  for (const entry of batch) {
    if (result.some(prior =>
      normalize(prior.situation) === normalize(entry.situation) ||
      normalize(prior.challenge) === normalize(entry.challenge) ||
      normalize(prior.answer) === normalize(entry.answer))) return null;
    result.push(entry);
  }
  return result;
}

// Gemini sometimes returns a valid JSON list under a contexts key or in a
// Markdown fence. Decode only those explicit shapes; never scrape arbitrary text.
export function decodeGenerated(raw: string): unknown[] | null {
  const clean = raw.trim().replace(/^\`\`\`(?:json)?\s*\n?([\s\S]*?)\n?\`\`\`$/i, "$1");
  try {
    const parsed: unknown = JSON.parse(clean);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === "object" && "contexts" in parsed && Array.isArray(parsed.contexts)) return parsed.contexts;
  } catch { /* Caller gives a format-specific error. */ }
  return null;
}

// Validate each generated entry independently using the exact existing strict
// parser. One malformed or duplicate entry must not discard the other safe
// entries. Never loosen English-only/no-answer-leak rules, and never save more
// than the requested batch size or ten contexts total.
export function collectGenerated(previous: RealLifeContext[], value: unknown[], targetWord: string): {
  contexts: RealLifeContext[];
  added: number;
  rejected: number;
} {
  const count = batchSize(previous.length);
  const contexts = [...previous];
  let added = 0;
  let rejected = 0;
  const word = targetWord.normalize("NFKC").trim();
  for (const candidate of value.slice(0, count)) {
    // The model often quotes the card's exact word in its English explanation.
    // That field is shown ONLY after reveal. Replace just that known word with
    // an English reference; all pre-reveal fields and other Japanese fragments
    // still go through unchanged, strict validation.
    let prepared = candidate;
    if (word && japaneseScript.test(word) && candidate && typeof candidate === "object" &&
        "explanation" in candidate && typeof candidate.explanation === "string") {
      const explanation = candidate.explanation.normalize("NFKC")
        .replaceAll(`「${word}」`, "the target word")
        .replaceAll(`『${word}』`, "the target word")
        .replaceAll(word, "the target word");
      prepared = { ...candidate, explanation };
    }
    const parsed = parseContexts([prepared]);
    const entry = parsed?.[0];
    if (!entry || contexts.some(prior =>
      normalize(prior.situation) === normalize(entry.situation) ||
      normalize(prior.challenge) === normalize(entry.challenge) ||
      normalize(prior.answer) === normalize(entry.answer))) {
      rejected++;
      continue;
    }
    contexts.push(entry);
    added++;
  }
  return { contexts, added, rejected };
}
