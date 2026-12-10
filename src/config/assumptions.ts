import 'dotenv/config';

/**
 * Documented ambiguities (AGENT.md "Documented ambiguities").
 *
 * Every switch here is a real ambiguity in the specs. The default is the
 * documented one; each is isolated so it can be flipped in exactly one place.
 * See NOTES.md for the reasoning behind each default.
 */

export type AggregationMode = 'MOST_SEVERE' | 'FIRST_MATCH' | 'LAST_MATCH';

export interface Assumptions {
  /** A1: how the final decision is chosen when several rules match. */
  aggregation: AggregationMode;
  /** A5: include `balance_after` on every money-event response (declines too). */
  balanceAfterOnDecline: boolean;
  /** Extra guard: hard ceiling for a single /decide request (Problem Statement §5.1). */
  requestTimeoutMs: number;
  /** Gap timeout fallback when config.gap_timeout_ms is absent/invalid (doc 01 §2). */
  defaultGapTimeoutMs: number;
  /** Sessions idle for longer than this are evicted (doc 02 §8). */
  sessionTtlMs: number;
  /** LLM compiler hard timeout per ruleset (doc 03 §5). */
  compilerTimeoutMs: number;
  /** LLM compiler total budget including the self-consistency samples. */
  compilerBudgetMs: number;
}

export const assumptions: Assumptions = {
  // A1 - docs never define multi-match aggregation. Most-severe wins; ties go to
  // the earliest matched rule. Alternative modes are kept behind this switch.
  aggregation: 'MOST_SEVERE',
  // A5 - balance_after present on every money event response, incl. declines.
  balanceAfterOnDecline: true,
  // Grader cutoff is 8 s; answer before it with a best-effort body.
  requestTimeoutMs: 7000,
  // Problem Statement §6.2: gap timeout is 1500 ms in every night.
  defaultGapTimeoutMs: 1500,
  // 6 h idle eviction (doc 02 §8); duplicates may arrive late.
  sessionTtlMs: 6 * 60 * 60 * 1000,
  // Doc 03 §5: one LLM call budgeted at 4 s, whole ruleset at 5 s.
  compilerTimeoutMs: 4000,
  compilerBudgetMs: 5000,
};

export const config = {
  port: Number(process.env.PORT ?? 8080),
  host: process.env.HOST ?? '0.0.0.0',
  anthropicApiKey: process.env.ANTHROPIC_API_KEY ?? '',
  /** An auth token is an alternative to the API key (gateway setups). */
  anthropicAuthToken: process.env.ANTHROPIC_AUTH_TOKEN ?? '',
  anthropicBaseUrl: (process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com').replace(/\/+$/, ''),
  geminiApiKey: process.env.GEMINI_API_KEY ?? '',
  geminiBaseUrl: (process.env.GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, ''),
  compilerProvider:
    process.env.COMPILER_PROVIDER ??
    (process.env.GEMINI_API_KEY ? 'gemini' : 'anthropic'),
  compilerModel:
    process.env.COMPILER_MODEL ??
    (process.env.GEMINI_API_KEY ? 'gemini-4-hydrogen' : 'claude-haiku-4-5-20251001'),
  logLevel: process.env.LOG_LEVEL ?? 'info',
};

/** True when the service has credentials for the LLM compiler. */
export function hasLlmCredentials(): boolean {
  if (config.compilerProvider === 'gemini') return config.geminiApiKey.length > 0;
  if (config.compilerProvider === 'anthropic') {
    return config.anthropicApiKey.length > 0 || config.anthropicAuthToken.length > 0;
  }
  return config.geminiApiKey.length > 0 ||
    config.anthropicApiKey.length > 0 ||
    config.anthropicAuthToken.length > 0;
}
