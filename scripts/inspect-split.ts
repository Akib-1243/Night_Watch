/**
 * Diagnostic: show how the condition text is split into spans.
 *
 *   npx tsx scripts/inspect-split.ts "<condition text>"
 */

const text = process.argv.slice(2).join(' ');
if (!text) {
  console.error('usage: inspect-split "<condition text>"');
  process.exit(1);
}

const togetherMatch = /\b(?:\w+\s+)?things?\s+come\s+together\s*:?/i.exec(text);
const anyMatch = /\bany one of these\s*:?/i.exec(text);
const allMatch = /\ball of these\s*:?/i.exec(text);
const eitherMatch = /\beither\b/i.exec(text);
const bothMatch = /\bboth\b/i.exec(text);

console.log('together:', togetherMatch?.index, JSON.stringify(togetherMatch?.[0]));
console.log('any:', anyMatch?.index, JSON.stringify(anyMatch?.[0]));
console.log('all:', allMatch?.index, JSON.stringify(allMatch?.[0]));
console.log('either:', eitherMatch?.index, JSON.stringify(eitherMatch?.[0]));
console.log('both:', bothMatch?.index, JSON.stringify(bothMatch?.[0]));

function splitCommaList(inner: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of inner) {
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

if (togetherMatch) {
  const rest = text.slice(togetherMatch.index + togetherMatch[0].length);
  console.log('');
  console.log('rest after together marker:');
  console.log(JSON.stringify(rest));
  console.log('');
  splitCommaList(rest).forEach((part, index) => {
    console.log(`part ${index}: ${JSON.stringify(part)}`);
  });
}
