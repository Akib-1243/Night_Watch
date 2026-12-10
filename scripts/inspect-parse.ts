/**
 * Diagnostic: show how the deterministic parser links a rule text.
 *
 *   npx tsx scripts/inspect-parse.ts "the customer's SIM was swapped 60 minutes ago or less"
 */

import { deterministicCompile, lookupPhrase, PHRASE_TABLE } from '../src/rules/compiler/deterministic.js';

const text = process.argv.slice(2).join(' ');
if (!text) {
  console.error('usage: inspect-parse "<rule text>"');
  process.exit(1);
}

console.log('text:', text);
console.log('compiled:', JSON.stringify(deterministicCompile(text), null, 2));
console.log('');
for (const entry of PHRASE_TABLE) {
  const match = entry.pattern.exec(text);
  if (match) {
    console.log(
      `match ${entry.keyword} (family=${entry.family?.prefix ?? '-'}, windowGroup=${entry.windowGroup ?? '-'}) <= "${match[0]}"`,
    );
  }
}
console.log('');
console.log('lookupPhrase:', lookupPhrase(text));
