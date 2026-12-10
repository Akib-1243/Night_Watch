/**
 * Diagnostic: print the compiled ruleset for a night file's rulesets.
 *
 *   npx tsx scripts/inspect-compile.ts kit/reference/Night_Watch_Night_0.json
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { compileRuleset } from '../src/rules/compiler/index.js';

const path = resolve(process.argv[2] ?? 'kit/reference/Night_Watch_Night_0.json');
const night = JSON.parse(readFileSync(path, 'utf8')) as {
  deliveries: { event: Record<string, unknown> }[];
};

const seen = new Set<string>();
for (const delivery of night.deliveries) {
  const event = delivery.event;
  const rules =
    event['type'] === 'SESSION_START'
      ? ((event['config'] as Record<string, unknown>)?.['rules'] as never)
      : event['type'] === 'RULES_UPDATE'
        ? (event['rules'] as never)
        : undefined;
  if (!rules) continue;
  const key = JSON.stringify(rules);
  if (seen.has(key)) continue;
  seen.add(key);

  console.log(`\n=== ruleset ${(rules as { version: string }).version} ===`);
  const result = await compileRuleset(rules);
  console.log('source:', result.diagnostics.source, 'in', result.diagnostics.durationMs, 'ms');
  console.log(JSON.stringify(result.ruleset, null, 2));
}
