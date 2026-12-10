/**
 * Diagnostic: show the parsed condition tree of a rule text, and which
 * keyword each leaf linked to.
 *
 *   npx tsx scripts/inspect-tree.ts "<rule text>"
 */

import { deterministicCompile } from '../src/rules/compiler/deterministic.js';

const text = process.argv.slice(2).join(' ');
if (!text) {
  console.error('usage: inspect-tree "<rule text>"');
  process.exit(1);
}

const compiled = deterministicCompile(text);
console.log('text:');
console.log(text);
console.log('');
console.log('when:');
console.log(JSON.stringify(compiled.when, null, 2));
console.log('');
console.log('then:', JSON.stringify(compiled.then));
