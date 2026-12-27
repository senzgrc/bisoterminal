import { FR } from './fr';

export type Lang = 'en' | 'fr';
export type TextKey = keyof typeof FR;
/** The names between braces in a text. */
type Slots<K extends string> = K extends `${string}{${infer Name}}${infer Rest}` ? Name | Slots<Rest> : never;
export type TextArgs<K extends string> = [Slots<K>] extends [never] ? [] : [values: Record<Slots<K>, string | number>];

/** A text without anything to fill in. */
export type PlainKey = { [K in TextKey]: [Slots<K>] extends [never] ? K : never }[TextKey];

export const LANG_COOKIE = 'biso-lang';
export const htmlLang = (lang: Lang) => (lang === 'fr' ? 'fr-CA' : 'en');

const fill = (text: string, values: Record<string, string | number> = {}) =>
  // One pass, so that a value with braces is never filled in itself.
  text.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : whole));

export function translate<K extends TextKey>(lang: Lang, key: K, ...args: TextArgs<K>): string {
  return fill(lang === 'fr' ? FR[key] : key, args[0]);
}

const NBSP = '\u00a0';

const MONTHS: Record<string, string> = { FEB: 'FÉV', APR: 'AVR', MAY: 'MAI', AUG: 'AOÛ', DEC: 'DÉC' };
/** "DEC 3" as "3 DÉC". */
const frenchDate = (date: string) => {
  const [month, day] = date.split(' ');
  return [day, MONTHS[month] ?? month].filter(Boolean).join(' ');
};
const UNITS: Record<string, string> = { s: 's', m: 'min', h: 'h', d: 'j' };
/** "51m" as "51 min". */
const frenchAge = (age: string) => age.replace(/^(\d+)([smhd])$/, (_, n: string, unit: string) => `${n} ${UNITS[unit]}`);

/** Texts that arrive with their values already in place. The first one that fits is used. */
const FILLED = (
  [
    'No successful check for {age}',
    'Newest item is {age} old',
    'Failing: {error}',
    'Triage Scan {time} UTC',
    'Brief JSON did not match required BISO brief schema: {error}',
    '{n} days',
    '{n} hours',
    '{n} business days',
    'JAN–{month}',
    'VS {year}: {n}',
    '{n} OF {total} SELECTED CVES IN KEV',
    '{n} OF {total} CVES ASSESSED FOR REACH',
    '{n} ({share}) · {known} ASSESSED',
    '{n} ({share})',
    'MATCHED YTD WINDOW: JAN 1 – {date} ({year} VS {other})',
    'FULL PUBLICATION YEAR COMPARISON ({year} VS {other})',
    '{model} · {cost} · {n} INPUT TOKENS FROM CACHE',
    'OVER THE LIMIT OF 5,000 CHARACTERS ({n})',
    'Use /{command} {arg}, for example {example}',
    '/{command} {arg} : {help}, for example {example}',
    '/{command} takes no text, for example {example}',
  ] as const
).map((key) => ({
  key,
  // `n` and `total` are numbers; the other values are any text.
  pattern: new RegExp(
    `^${key.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w+)\}/g, (_, name: string) =>
      name === 'n' || name === 'total' ? `(?<${name}>[\\d,.]+)` : `(?<${name}>.${name === 'arg' ? '*' : '+'}?)`
    )}$`
  ),
}));

/** For a text only known while running, such as an error of the server: without French it stays English. */
export function translateKnown(lang: Lang, text: string): { text: string; english: boolean } {
  if (lang === 'en') return { text, english: true };
  if (Object.hasOwn(FR, text)) return { text: FR[text as TextKey], english: false };
  // A number as English writes it: 1,234.5%
  if (/^\d{1,3}(,?\d{3})*(\.\d+)?%?$/.test(text)) {
    return { text: text.replaceAll(',', NBSP).replace('.', ',').replace('%', FR['%']), english: false };
  }
  // No label is this long, and the patterns would be slow on it.
  if (text.length > 500) return { text, english: true };
  const dollars = /^\$(\d+(?:\.\d+)?)$/.exec(text)?.[1];
  if (dollars) return { text: `${dollars.replace('.', ',')}${NBSP}$`, english: false };
  for (const { key, pattern } of FILLED) {
    const found = pattern.exec(text)?.groups;
    if (!found) continue;
    const french = (name: string, value: string) => {
      if (name === 'age') return frenchAge(value);
      if (name === 'date' || name === 'month') return frenchDate(value);
      return translateKnown(lang, value).text;
    };
    const values = Object.fromEntries(Object.entries(found).map(([name, value]) => [name, french(name, value)]));
    return { text: fill(FR[key], values), english: false };
  }
  return { text, english: true };
}

/** The stored choice, or else the language that the browser prefers. */
export function chooseLang(cookie: string | undefined, acceptLanguage: string | null): Lang {
  if (cookie === 'en' || cookie === 'fr') return cookie;
  const wanted = (acceptLanguage ?? '')
    .split(',')
    .map((part) => {
      const [tag, ...params] = part.trim().toLowerCase().split(';');
      const q = params.map((p) => /^\s*q=([\d.]+)\s*$/.exec(p)?.[1]).find(Boolean);
      return { lang: tag.split('-')[0], q: q === undefined ? 1 : Number(q) };
    })
    .filter(({ lang, q }) => (lang === 'en' || lang === 'fr') && q > 0)
    // A stable sort: with equal wishes the first one wins.
    .sort((a, b) => b.q - a.q);
  return wanted[0]?.lang === 'fr' ? 'fr' : 'en';
}

export function formatNumber(lang: Lang, value: number, digits = 0): string {
  // English keeps the plain form it always had, without separators.
  if (lang === 'en') return value.toFixed(digits);
  return new Intl.NumberFormat('fr-CA', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}
