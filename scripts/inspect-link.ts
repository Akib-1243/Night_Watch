/**
 * Diagnostic: show the keyword link and the comparison of a phrase.
 */

import { linkKeyword } from '../src/rules/compiler/deterministic.js';

const text = process.argv.slice(2).join(' ');
if (!text) {
  console.error('usage: inspect-link "<phrase>"');
  process.exit(1);
}

const link = linkKeyword(text);
console.log('text:', text);
console.log('link:', link);
if (link) {
  console.log('span text:', JSON.stringify(text.slice(link.start, link.end)));
}
