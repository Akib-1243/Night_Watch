/**
 * Diagnostic: trace the comparison search of a phrase.
 */

import { linkKeyword } from '../src/rules/compiler/deterministic.js';

const text = process.argv.slice(2).join(' ');
const link = linkKeyword(text);
console.log('text:', text);
console.log('link:', link);

if (link) {
  const candidates = [
    { pattern: /\bor less\b/i, op: 'lte' },
    { pattern: /\bis\b/i, op: 'eq' },
    { pattern: /\bat least\b/i, op: 'gte' },
    { pattern: /\bor more\b/i, op: 'gte' },
  ];
  for (const candidate of candidates) {
    const flags = candidate.pattern.flags.includes('g')
      ? candidate.pattern.flags
      : `${candidate.pattern.flags}g`;
    const pattern = new RegExp(candidate.pattern.source, flags);
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const start = match.index;
      const end = match.index + match[0].length;
      const inside = start >= link.start && end <= link.end;
      console.log(`  ${candidate.op}: "${match[0]}" at ${start}..${end} insideKeyword=${inside}`);
    }
  }
}
