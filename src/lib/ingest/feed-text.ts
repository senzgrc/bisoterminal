/** Text and dates from research feeds. Pure, so that the browser can use it too. */
import { replaceUpToLast } from './text';

const MAX_SUMMARY = 520;
/** Below the length of the old cut summaries, so that a cut text is not cut twice. */
const MAX_WORD_CUT = 479;
const OLD_CUT_LENGTH = 480;
const MIN_SENTENCE_CUT = 100;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
  reg: '®',
  trade: '™',
};

// A dot after one of these, or after an initial, does not end a sentence.
const ABBREVIATION = /(?:\b[A-Za-z]\.[A-Za-z]|\b(?:vs|etc|cf|Mr|Mrs|Ms|Dr)|(?:^|[\s("'“.])[A-Z])\.$/;

// Date.parse is lenient, so only these forms are passed to it.
const MONTH = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]{0,6}';
const TIME = String.raw`\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?: ?[AP]M)?(?: ?(?:Z|UT|UTC|GMT|[ECMP][SD]T|[+-]\d{2}:?\d{2}))?`;
const WEEKDAY = '(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]{0,6},? )?';
const DATE_FORMS = [
  String.raw`\d{4}-\d{2}-\d{2}(?:[T ]${TIME})?`,
  String.raw`${WEEKDAY}\d{1,2} ${MONTH} (?:\d{4}|\d{2})(?: ${TIME})?`,
  String.raw`${WEEKDAY}${MONTH} \d{1,2}, (?:\d{4}|\d{2})(?: ${TIME})?`,
].map((form) => new RegExp(`^${form}$`, 'i'));

/** Feed date as ISO UTC, or null if it cannot be read. A time without a zone is UTC. */
export function parseFeedDate(raw: string): string | null {
  // Cut first: the patterns below are slow on a very long text.
  let value = raw.slice(0, 100).trim().replace(/\s*\([^()]*\)$/, '').replace(/\s+/g, ' ');
  if (!DATE_FORMS.some((form) => form.test(value))) return null;
  const hasZone = /\d:\d{2}(:\d{2}(\.\d+)?)?\s*([AP]M\s*)?(Z|UT|UTC|GMT|[ECMP][SD]T|[+-]\d{2}:?\d{2})$/i;
  if (!hasZone.test(value) && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    value += /^\d{4}-\d{2}-\d{2}T/.test(value) ? 'Z' : ' UTC';
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** The text of a parsed XML element, whatever its form; '' if it has none. */
export function extractText(val: unknown): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number') return String(val);
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (typeof obj['#text'] === 'string') return obj['#text'];
    if (typeof obj.__cdata === 'string') return obj.__cdata;
  }
  return '';
}

/** Decodes entities. Some feeds escape them more than once, so it repeats, three times at most. */
export function decodeEntities(text: string): string {
  let current = text;
  for (let pass = 0; pass < 3; pass++) {
    const next = decodeOnce(current);
    if (next === current) break;
    current = next;
  }
  return current;
}

/** One pass over decimal, hex and common named entities. */
function decodeOnce(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, body: string) => {
    if (body[0] !== '#') return Object.hasOwn(NAMED_ENTITIES, body) ? NAMED_ENTITIES[body] : entity;
    const code = /^#x/i.test(body) ? Number.parseInt(body.slice(2), 16) : Number(body.slice(1));
    if (code > 0x10ffff) return entity;
    return code < 32 || (code >= 127 && code < 160) ? ' ' : String.fromCodePoint(code);
  });
}

function removeClosingLine(text: string): string {
  const start = text.lastIndexOf('The post ');
  const isClosing = /^The post .{1,400} appeared first on .{1,150}$/;
  return start >= 0 && isClosing.test(text.slice(start)) ? text.slice(0, start).trim() : text;
}

/** Ends at the last complete sentence, otherwise at a whole word with an ellipsis. */
function cut(text: string): string {
  let end = 0;
  // The next word must start like a new sentence.
  for (const match of text.matchAll(/(?<![[.])[.!?]["'”’)]*(?=\s+["'“‘([]*[A-Z0-9]|\s*$)/g)) {
    if (ABBREVIATION.test(text.slice(Math.max(0, match.index - 8), match.index + 1))) continue;
    const next = match.index + match[0].length;
    if (next > MAX_SUMMARY) break;
    end = next;
  }
  if (end >= MIN_SENTENCE_CUT) return text.slice(0, end);
  const head = text.slice(0, MAX_WORD_CUT - 2);
  const space = head.lastIndexOf(' ');
  return `${head.slice(0, space > 0 ? space : MAX_WORD_CUT - 3).trim()}...`;
}

/** Closing tags, attributes, <p> or <br>. A lone tag name in a sentence is not markup. */
export const MARKUP = /<\/[a-z][\w-]*\s*>|<[a-z][\w-]*\s[^<>]*=|<(?:p|br)\s*\/?>/i;

/** Plain-text summary made only from the feed's own text; '' if there is none. */
export function summarizeFeedText(raw: string): string {
  let html = replaceUpToLast(raw, /\]\]>/g, /<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  if (!html.includes('<')) {
    // Escaped HTML, or plain text that only names a tag.
    const plain = decodeEntities(html);
    if (!MARKUP.test(plain)) return limitLength(removeClosingLine(plain.replace(/\s+/g, ' ').trim()));
    html = decodeOnce(html);
  }
  html = replaceUpToLast(html, /<\/script>/gi, /<script\b[\s\S]*?<\/script>/gi, ' ');
  html = replaceUpToLast(html, /<\/style>/gi, /<style\b[\s\S]*?<\/style>/gi, ' ');
  html = replaceUpToLast(html, /-->/g, /<!--[\s\S]*?-->/g, ' ');
  const stripped = html
    .replace(/<\/?(?:a|abbr|b|code|em|font|i|mark|small|span|strong|sub|sup|u)\b[^<>]*>/gi, '')
    .replace(/<\/?[a-z!?][^<>]*>/gi, ' ');
  const text = removeClosingLine(
    decodeEntities(stripped)
      // Some feeds escape their tags twice.
      .replace(/<\/?(?:a|b|blockquote|br|div|em|h[1-6]|i|img|li|ol|p|span|strong|ul)\b[^<>]*>/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );

  return limitLength(text);
}

function limitLength(text: string): string {
  if (text.length >= OLD_CUT_LENGTH && text.endsWith('...')) return cut(text.slice(0, -3));
  return text.length > MAX_SUMMARY ? cut(text) : text;
}

const FRENCH_MONTHS = [
  'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
];

/** "1er mars 2027" as ISO UTC, or null if it cannot be read. */
export function parseFrenchDate(raw: string): string | null {
  const match = /^(\d{1,2})(?:er)?\s+(\p{L}{3,9})\s+(\d{4})$/u.exec(raw.slice(0, 40).trim().normalize('NFC'));
  if (!match) return null;
  const month = FRENCH_MONTHS.indexOf(match[2].toLowerCase());
  const day = Number(match[1]);
  const date = new Date(Date.UTC(Number(match[3]), month, day));
  return month >= 0 && date.getUTCDate() === day ? date.toISOString() : null;
}
