// Turns a ruleset of English texts into compiled rules (Rule Language §1, §1.8).
// Order of attempts per rule text:
//   1. cache (same text compiled earlier, in any session)
//   2. deterministic parser (strict)
//   3. LLM fallback (only if ANTHROPIC_API_KEY is set)
//   4. lenient parser (unknown subjects read a missing fact)
//   5. a rule that never matches (logged loudly)
import { CompiledRule, CompiledRuleset, RawRuleset } from "../types";
import { llmCompileRule, llmEnabled } from "./llm-compiler";
import { ParseError, ParsedRule, parseRuleText } from "./rule-parser";
import { sortRules } from "./rule-evaluator";

const cache = new Map<string, ParsedRule>();
export type CompileSource = "cache" | "parser" | "llm" | "lenient" | "never";
export const compileLog: { text: string; source: CompileSource; error?: string }[] = [];

const LLM_BUDGET_MS = Number(process.env.NW_LLM_TIMEOUT_MS || 6000);

async function compileText(text: string): Promise<ParsedRule> {
  const hit = cache.get(text);
  if (hit) return hit;
  let firstError = "";
  try {
    const r = parseRuleText(text);
    cache.set(text, r);
    compileLog.push({ text, source: "parser" });
    return r;
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    firstError = e.message;
  }
  if (llmEnabled()) {
    try {
      const r = await llmCompileRule(text, LLM_BUDGET_MS);
      cache.set(text, r);
      compileLog.push({ text, source: "llm", error: firstError });
      return r;
    } catch (e: any) {
      firstError += ` | llm: ${e?.message}`;
    }
  }
  try {
    const r = parseRuleText(text, true);
    compileLog.push({ text, source: "lenient", error: firstError });
    return r; // not cached: an LLM may do better next time
  } catch (e: any) {
    console.error(`[compile] could not compile rule, it will never match: ${firstError} | ${e?.message}\n  ${text}`);
    compileLog.push({ text, source: "never", error: firstError });
    return { when: { any: [] }, then: { decision: "APPROVE", reason: "NONE", freeze: false }, stop: false };
  }
}

/** Throws only on a structural problem; the caller answers 422 then. */
export async function compileRuleset(raw: RawRuleset): Promise<CompiledRuleset> {
  const rules: CompiledRule[] = await Promise.all(
    raw.rules.map(async (r) => {
      // Disabled rules are skipped completely (§1.2): no need to compile them.
      const p = r.enabled ? await compileText(r.text) : { when: { any: [] }, then: { decision: "APPROVE" as const, reason: "NONE" as const, freeze: false }, stop: false };
      return { id: r.id, priority: r.priority, enabled: r.enabled, ...p };
    }),
  );
  return { version: raw.version, default: { ...raw.default }, rules: sortRules(rules) };
}
