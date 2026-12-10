/**
 * Diagnostic: run the LLM compiler on a rule text and print the result.
 *
 *   npx tsx scripts/inspect-llm.ts "the rule text"
 *
 * Reads ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN and ANTHROPIC_BASE_URL from
 * the environment so it can be pointed at a local gateway for testing.
 */

import { callLlm } from '../src/rules/compiler/llm.js';
import { buildAllowList } from '../src/rules/compiler/llm.js';
import { validateCond } from '../src/rules/compiler/types.js';

const text = process.argv.slice(2).join(' ');
if (!text) {
  console.error('usage: inspect-llm "<rule text>"');
  process.exit(1);
}

console.log('text:', text);
console.log('');

const startedAt = Date.now();
const raw = await callLlm(text, 20000, 'primary');
console.log('raw response in', Date.now() - startedAt, 'ms');
console.log(JSON.stringify(raw, null, 2));

if (raw) {
  const obj = raw as Record<string, unknown>;
  const validated = validateCond(obj['when'], buildAllowList());
  console.log('');
  console.log('validated when:', JSON.stringify(validated, null, 2));
}
