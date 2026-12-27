import { findValues } from './find-values';
import { defangUrl } from './defang';
import { matchesTerm } from '../scoring/sector-scorer';
import type {
  AilArtifact,
  AilArtifactType,
  AilScanResult,
  LeakedData,
  LeakWatchConfig,
  PersonalDataType,
  RegulationRule,
  SectorProfile,
} from '../types';

export const ALL_AIL_DETECTORS: AilArtifactType[] = [
  'credentials',
  'api_keys',
  'credit_cards',
  'iban',
  'crypto',
  'onion',
  'emails',
  'pgp',
  'cves',
  'phones',
];

export const DEFAULT_LEAK_WATCH: LeakWatchConfig = {
  org_names: [],
  domains: [],
  third_party_watch: [],
  custom_regex: [],
  enabled_detectors: [...ALL_AIL_DETECTORS],
};

const PERSONAL_DATA = new Set<AilArtifactType>(['sin', 'health_id', 'bank_account', 'birth_date'] satisfies PersonalDataType[]);

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/** Standard Luhn checksum validation for payment card numbers. */
export function isValidLuhn(digits: string): boolean {
  const clean = digits.replace(/\D/g, '');
  if (clean.length < 13 || clean.length > 19) return false;
  if (/^(\d)\1+$/.test(clean)) return false; // reject 0000... / 1111...
  return passesLuhn(clean);
}

/** ISO 13616 Mod-97 checksum validation for IBAN bank accounts. */
export function isValidIban(raw: string): boolean {
  const clean = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(clean)) return false;
  const rearranged = clean.slice(4) + clean.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i++) {
    const ch = rearranged.charCodeAt(i);
    if (ch >= 48 && ch <= 57) {
      remainder = (remainder * 10 + (ch - 48)) % 97;
    } else if (ch >= 65 && ch <= 90) {
      const val = ch - 55; // A=10 .. Z=35
      remainder = (remainder * 100 + val) % 97;
    } else {
      return false;
    }
  }
  return remainder === 1;
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***@***';
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***@${domain.toLowerCase()}`;
}

function maskSecret(val: string, keepHead = 4, keepTail = 4): string {
  if (val.length <= keepHead + keepTail + 2) {
    return `${val.slice(0, 2)}****`;
  }
  return `${val.slice(0, keepHead)}${'*'.repeat(Math.min(12, val.length - keepHead - keepTail))}${val.slice(-keepTail)}`;
}

function maskCard(digits: string): string {
  const clean = digits.replace(/\D/g, '');
  return `${clean.slice(0, 4)}-****-****-${clean.slice(-4)}`;
}

function maskIban(raw: string): string {
  const clean = raw.replace(/\s+/g, '').toUpperCase();
  return `${clean.slice(0, 4)}********${clean.slice(-4)}`;
}

const API_KEY_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'AWS Access Key', regex: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { label: 'GitHub Token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_\w{20,}\b/g },
  { label: 'Slack Token', regex: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g },
  { label: 'Stripe Live Key', regex: /\b(?:sk|rk)_live_[0-9A-Za-z]{16,}\b/g },
  { label: 'Google API Key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  // The first two parts are bounded: "eyJ-eyJ-..." is otherwise searched to its end from every start.
  { label: 'JWT Token', regex: /\beyJ[A-Za-z0-9_-]{10,1000}\.eyJ[A-Za-z0-9_-]{10,20000}\.[A-Za-z0-9_-]{10,}\b/g },
  // The whole block, or everything after the header when the end marker is missing.
  {
    label: 'Private Key Block',
    regex: /-----BEGIN [A-Z0-9 ]{0,30}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,30}PRIVATE KEY(?: BLOCK)?-----|$)/g,
  },
];

const CARD_BRANDS =
  // Visa (4), Mastercard (51-55 / 2221-2720), Amex (34/37), Discover (6011/65)
  /^(?:4\d{12}(?:\d{3})?(?:\d{3})?|5[1-5]\d{14}|2(?:2[2-9]\d|2[3-9]\d|[3-6]\d{2}|7[01]\d|720)\d{12}|3[47]\d{13}|6(?:011|5\d{2})\d{12})$/;

/** Length of an IBAN per country (ISO 13616 registry). */
const IBAN_LENGTHS = new Map(
  (
    'AD24 AE23 AL28 AT20 AZ28 BA20 BE16 BG22 BH22 BI27 BR29 BY28 CH21 CR22 CY28 CZ24 DE22 DJ27 DK18 DO28 ' +
    'EE20 EG29 ES24 FI18 FK18 FO18 FR27 GB22 GE22 GI23 GL18 GR27 GT28 HN28 HR21 HU28 IE22 IL23 IQ23 IS26 ' +
    'IT27 JO30 KW30 KZ20 LB28 LC32 LI21 LT20 LU20 LV21 LY25 MC27 MD24 ME22 MK19 MN20 MR27 MT31 MU30 NI28 ' +
    'NL18 NO15 OM23 PK24 PL28 PS29 PT25 QA29 RO24 RS22 RU33 SA24 SC31 SD18 SE24 SI19 SK24 SM27 SO23 ST25 ' +
    'SV28 TL23 TN24 TR26 UA29 VA22 VG24 XK20 YE30'
  )
    .split(' ')
    .map((c) => [c.slice(0, 2), Number(c.slice(2))])
);

const MAX_SEPARATORS = 20;

interface NumberMatch {
  start: number;
  end: number;
  value: string;
}

/**
 * Cards sit next to dates, amounts, currency codes and words, so every group of
 * digit runs joined by spaces, dashes or line breaks that could be one is tested,
 * not only the longest. For each start: the longest valid span to mask, and the
 * shortest valid value in it, since a longer one may end in a CVV.
 */
function findCards(text: string): NumberMatch[] {
  const runs = Array.from(text.matchAll(/\d+/g), (m) => ({ start: m.index, end: m.index + m[0].length, value: m[0] }));
  const found: NumberMatch[] = [];
  for (let i = 0; i < runs.length; i++) {
    let value = '';
    let hit: NumberMatch | undefined;
    for (let j = i; j < runs.length; j++) {
      const run = runs[j];
      if (j > i) {
        const gap = run.start - runs[j - 1].end;
        if (gap > MAX_SEPARATORS || !/^[\s-]+$/.test(text.slice(runs[j - 1].end, run.start))) break;
      }
      if (value.length + run.value.length > 19) break;
      value += run.value;
      if (CARD_BRANDS.test(value) && isValidLuhn(value)) {
        hit = { start: runs[i].start, end: run.end, value: hit?.value ?? value };
      }
    }
    if (hit) found.push(hit);
  }
  return found;
}

/** Reads as many characters as the country's IBANs have, whatever stands before or after. */
function findIbans(text: string): NumberMatch[] {
  const found: NumberMatch[] = [];
  for (const m of text.matchAll(/(?=([A-Za-z]{2})\d{2})/g)) {
    const length = IBAN_LENGTHS.get(m[1].toUpperCase());
    if (!length) continue;
    let value = '';
    let separators = 0;
    let at = m.index;
    for (; at < text.length && value.length < length; at++) {
      const ch = text[at];
      if (/[A-Za-z0-9]/.test(ch)) {
        value += ch.toUpperCase();
        separators = 0;
      } else if (!/[\s-]/.test(ch) || ++separators > MAX_SEPARATORS) {
        break;
      }
    }
    if (value.length === length && isValidIban(value)) found.push({ start: m.index, end: at, value });
  }
  return found;
}

// Spaces, dots, slashes, underscores and every kind of dash, as spreadsheets and word processors write them.
// Any number of spaces, because the excerpt closes them up again.
const GAP = String.raw`(?:\s+|\s*[._/\u2010-\u2015\u2212-]{1,3}\s*)`;
// Looked for from every group of digits: in "123 046 454 286" the last three groups are the number.
const SIN_GROUPED = new RegExp(String.raw`(?<!\d)(?=(\d{3}${GAP}\d{3}${GAP}\d{3})(?!\d))`, 'g');
const SIN_PLAIN = /(?<!\d)\d{9}(?!\d)/g;
const SIN_LABEL = String.raw`(?:SIN|NAS|S\.I\.N\.?|N\.A\.S\.?|social insurance(?: number)?|assurance sociale)`;
const SIN_BEFORE = new RegExp(String.raw`(?<!\p{L})${SIN_LABEL}(?!\p{L})[^]{0,20}$`, 'iu');
const SIN_AFTER = new RegExp(String.raw`^[^\p{L}]{0,10}${SIN_LABEL}(?!\p{L})`, 'iu');

/** Canadian social insurance numbers. `certain` is false for 9 digits that only happen to pass the check. */
function findSins(text: string): Array<NumberMatch & { certain: boolean }> {
  const found: Array<NumberMatch & { certain: boolean }> = [];
  const add = (start: number, raw: string, grouped: boolean) => {
    const value = raw.replace(/\D/g, '');
    if (/^(\d)\1+$/.test(value) || !passesLuhn(value)) return;
    const end = start + raw.length;
    const certain =
      grouped || SIN_BEFORE.test(text.slice(Math.max(0, start - 50), start)) || SIN_AFTER.test(text.slice(end, end + 40));
    found.push({ start, end, value, certain });
  };
  for (const m of text.matchAll(SIN_GROUPED)) add(m.index, m[1], true);
  for (const m of text.matchAll(SIN_PLAIN)) add(m.index, m[0], false);
  return found;
}

/** Quebec health insurance number: 4 letters, then year, month (+50 for women), day and 2 more digits. */
const HEALTH_DIGITS = String.raw`\d{2}(?:[05][1-9]|[16][0-2])${GAP}?(?:0[1-9]|[12]\d|3[01])\d{2}(?!\d)`;
const HEALTH_IDS = [
  new RegExp(String.raw`(?<!\p{L})(?:[A-Z]{4}${GAP}?|[A-Za-z]{4})${HEALTH_DIGITS}`, 'gu'),
  // Small letters with a gap could be any word, so only after a label.
  new RegExp(String.raw`(?<=(?:ramq|nam|maladie|health)[^\n]{0,20}(?<!\p{L}))[a-z]{4}${GAP}${HEALTH_DIGITS}`, 'giu'),
];

const BANK_ACCOUNTS = [
  // Transit and institution, in either order, then the account.
  new RegExp(String.raw`(?<!\d)(?:\d{5}${GAP}\d{3}|\d{3}${GAP}\d{5})${GAP}\d(?:-?\d){6,11}(?!\d)`, 'g'),
  /(?<!\p{L})(?:transit|succursale|institution)\D{0,40}(?:\d{5}\D{1,30}\d{3}|\d{3}\D{1,30}\d{5})\D{1,30}\d{7,12}(?!\d)/giu,
];

/** Also without separators. */
const NORTH_AMERICAN_PHONE = new RegExp(
  String.raw`(?<!\d|\d\.)(?:\+?1${GAP}?)?(?:\([2-9]\d{2}\)|[2-9]\d{2})${GAP}?[2-9]\d{2}${GAP}?\d{4}(?!\d)`,
  'g'
);

/** A date counts as a birth date only right after a word that says so. */
const BIRTH_DATE = new RegExp(
  String.raw`(?<!\p{L})(?:dob|d\.o\.b\.?|date[ _-]?of[ _-]?birth|birth[ _-]?(?:date|day)|born(?: on)?|(?:date[ _-]?de[ _-]?)?naissance|n(?:é|e\u0301)e?(?:\(e\))? le|ddn)(?!\p{L})(?:\s*[^\d\s]){0,15}?\s*` +
    String.raw`(\d{4}${GAP}\d{1,2}${GAP}\d{1,2}|\d{1,2}${GAP}\d{1,2}${GAP}\d{2,4}|\d{8}|\d{1,2}(?:er|st|nd|rd|th)?${GAP}\p{L}{3,9}\.?,?${GAP}\d{4}|\p{L}{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4})(?!\d)`,
  'giu'
);

/** The sector's rules, and those that only its `leak_rules` name. */
export function leakRegulations(profile: SectorProfile): RegulationRule[] {
  const known = new Set(profile.regulations.map((r) => r.code));
  const others = Object.entries(profile.dark_intel?.leak_rules ?? {}).filter(([code]) => !known.has(code));
  return [
    ...profile.regulations,
    ...others.map(([code, leaked_data]) => ({ code, name: code, reporting_window: '', keywords: [], leaked_data })),
  ];
}

function cleanDomain(domain: string): string {
  return domain.trim().toLowerCase().replace(/^@/, '');
}

/** Terms of the configured watch lists found in the text. */
function findLeakWatchHits(
  text: string,
  leakWatch: LeakWatchConfig,
  discoveredDomains: Set<string> = new Set()
): string[] {
  const hits: string[] = [];
  for (const org of leakWatch.org_names) {
    if (matchesTerm(text, org)) {
      hits.push(`ORG:${org}`);
    }
  }
  for (const dom of leakWatch.domains) {
    const cleanDom = cleanDomain(dom);
    if (!cleanDom) continue;
    if (discoveredDomains.has(cleanDom) || matchesTerm(text, cleanDom)) {
      hits.push(`DOMAIN:${cleanDom}`);
    }
  }
  for (const tp of leakWatch.third_party_watch) {
    if (matchesTerm(text, tp)) {
      hits.push(`THIRD-PARTY:${tp}`);
    }
  }
  for (let i = 0; i < leakWatch.custom_regex.length; i++) {
    const pattern = leakWatch.custom_regex[i];
    try {
      const re = new RegExp(pattern, 'i');
      if (re.test(text)) {
        hits.push(`REGEX:#${i + 1}`);
      }
    } catch {
      // Ignore malformed user regexes cleanly rather than crashing scan
    }
  }
  return Array.from(new Set(hits));
}

/** Hits named by their rule, to store: REGEX:#n is a position, which moves when the list is edited. */
export function leakWatchKeys(hits: string[], leakWatch: LeakWatchConfig = DEFAULT_LEAK_WATCH): string[] {
  return hits.map((h) =>
    h.startsWith('REGEX:#') ? `REGEX:${leakWatch.custom_regex[Number(h.slice(7)) - 1]}` : h
  );
}

/**
 * Whether a stored leak is still a hit under the current watch lists: its stored
 * text matches, or a rule that matched the original text is still configured.
 */
export function isStoredLeakWatchHit(
  text: string,
  storedKeys: string[],
  leakWatch: LeakWatchConfig = DEFAULT_LEAK_WATCH
): boolean {
  const configured = new Set([
    ...leakWatch.org_names.map((t) => `ORG:${t}`),
    ...leakWatch.domains.map((t) => `DOMAIN:${cleanDomain(t)}`),
    ...leakWatch.third_party_watch.map((t) => `THIRD-PARTY:${t}`),
    ...leakWatch.custom_regex.map((t) => `REGEX:${t}`),
  ]);
  return storedKeys.some((k) => configured.has(k)) || findLeakWatchHits(text, leakWatch).length > 0;
}

export interface AnalyzeOptions {
  leakWatch?: LeakWatchConfig;
  regulations?: RegulationRule[];
  maxArtifacts?: number;
  /** Length of redacted_excerpt, 600 unless a longer masked text is needed. */
  excerptChars?: number;
}

/**
 * Native TypeScript port of CIRCL AIL Framework's highest-signal leak & artifact
 * detectors. Masks all sensitive values before returning or storing.
 */
export function analyzeLeakText(rawText: string, options: AnalyzeOptions = {}): AilScanResult {
  const text = rawText.slice(0, 120_000);
  const leakWatch = options.leakWatch ?? DEFAULT_LEAK_WATCH;
  const enabled = new Set<AilArtifactType>(
    leakWatch.enabled_detectors.length > 0 ? leakWatch.enabled_detectors : ALL_AIL_DETECTORS
  );
  const maxArtifacts = options.maxArtifacts ?? 40;

  const artifacts: AilArtifact[] = [];
  const seen = new Set<string>();
  const summary_counts: Partial<Record<AilArtifactType, number>> = {};

  // Places to mask in redacted_excerpt, and raw values to mask wherever else they occur
  const spans: Array<{ start: number; end: number; masked: string }> = [];
  const redactions = new Map<string, string>();

  const pushArtifact = (
    type: AilArtifactType,
    label: string,
    masked_value: string,
    at?: { start: number; end: number },
    context?: string,
    /** What makes two finds different when their masks are equal. */
    identity: string = masked_value
  ) => {
    // Recorded before deduplication: different secrets can share one mask.
    if (at) {
      spans.push({ start: at.start, end: at.end, masked: masked_value });
      // Short values only at their own place: masking every "abc" would wreck the text.
      if (at.end - at.start >= 6) redactions.set(text.slice(at.start, at.end), masked_value);
    }
    // A disabled detector still redacts.
    if (!enabled.has(type) && !PERSONAL_DATA.has(type)) return;
    const key = `${type}:${identity}`;
    if (seen.has(key)) return;
    seen.add(key);
    summary_counts[type] = (summary_counts[type] ?? 0) + 1;
    // Equal masks fill one line only.
    if (identity !== masked_value) {
      const line = `${type}:${masked_value}`;
      if (seen.has(line)) return;
      seen.add(line);
    }
    if (artifacts.length < maxArtifacts) {
      artifacts.push({ type, label, masked_value, ...(context ? { context } : {}) });
    }
  };
  const spanOf = (m: RegExpMatchArray) => ({ start: m.index!, end: m.index! + m[0].length });

  // 1. Credentials / combo lists (email:password)
  {
    // Bounded quantifiers: unbounded ones take quadratic time on a long run of letters.
    // The password is a quoted text with what is stuck to it, or everything up to the next space.
    const comboRe =
      /([A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63})["'`]?\s{0,100}[:;|](\s{0,100})("(?:[^"\\\n]|\\.){1,200}"[^\s,;}\]]*|'(?:[^'\\\n]|\\.){1,200}'[^\s,;}\]]*|`[^`\n]{1,200}`[^\s,;}\]]*|\S+)/g;
    for (const m of text.matchAll(comboRe)) {
      const [, email, gap, rawPass] = m;
      const pass = rawPass.replace(/^["'`]|["'`]$/g, '');
      if (!pass) continue;
      // Ignore obvious URLs/timestamps or placeholder words
      if (/^(?:https?:\/\/|mailto:|(?:none|null|n\/a)$)/i.test(pass)) continue;
      // "contact a@b.com: call us" is a sentence: after a space, a short word or a quoted
      // phrase without digits is not a password.
      if (gap && !/\d/.test(pass) && (pass.length < 6 || /\s/.test(pass))) continue;
      const masked = `${maskEmail(email)}:********`;
      pushArtifact('credentials', 'Credential Combo', masked, spanOf(m), email.split('@')[1]?.toLowerCase());
      if (pass.length >= 6) redactions.set(pass, '********');
    }
  }

  // 2. API Keys & Cryptographic Private Keys
  {
    for (const { label, regex } of API_KEY_PATTERNS) {
      regex.lastIndex = 0;
      for (const m of text.matchAll(regex)) {
        const val = m[0];
        const masked = val.startsWith('-----BEGIN') ? '[PRIVATE KEY BLOCK REDACTED]' : maskSecret(val);
        pushArtifact('api_keys', label, masked, spanOf(m));
      }
    }
  }

  // 3. Payment Cards (Luhn-validated)
  {
    for (const found of findCards(text)) {
      pushArtifact('credit_cards', 'Payment Card (Luhn)', maskCard(found.value), found);
    }
  }

  // 4. IBAN Bank Accounts (ISO 13616 Mod-97 validated)
  {
    for (const found of findIbans(text)) {
      pushArtifact('iban', 'IBAN Account (Mod-97)', maskIban(found.value), found, found.value.slice(0, 2));
    }
  }

  // Canadian personal data. Fully masked: with a name beside it, a few digits already identify someone.
  for (const found of findSins(text)) {
    const masked = '***-***-***';
    if (found.certain) pushArtifact('sin', 'Social Insurance Number', masked, found, undefined, found.value);
    else {
      spans.push({ start: found.start, end: found.end, masked });
      redactions.set(found.value, masked);
    }
  }
  for (const pattern of HEALTH_IDS) {
    for (const m of text.matchAll(pattern)) {
      const value = m[0].replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      pushArtifact('health_id', 'Health Insurance Number (RAMQ)', '****-****-****', spanOf(m), undefined, value);
    }
  }
  for (const pattern of BANK_ACCOUNTS) {
    for (const m of text.matchAll(pattern)) {
      pushArtifact('bank_account', 'Canadian Bank Account', '*****-***-*******', spanOf(m), undefined, m[0].replace(/\D/g, ''));
    }
  }
  for (const m of text.matchAll(BIRTH_DATE)) {
    const end = m.index + m[0].length;
    pushArtifact('birth_date', 'Birth Date', '****-**-**', { start: end - m[1].length, end }, undefined, m[1]);
  }

  // 5. Cryptocurrency Addresses (BTC / ETH / XMR)
  if (enabled.has('crypto')) {
    const btcBech32 = /\bbc1[a-z0-9]{25,62}\b/g;
    const btcLegacy = /\b[13][a-km-zA-HJ-NP-Z1-9]{25,34}\b/g;
    const ethRe = /\b0x[a-fA-F0-9]{40}\b/g;
    const xmrRe = /\b4[0-9AB][1-9A-HJ-NP-Za-km-z]{93}\b/g;

    for (const m of text.matchAll(btcBech32)) pushArtifact('crypto', 'Bitcoin (bech32)', m[0]);
    for (const m of text.matchAll(btcLegacy)) {
      if (/[a-z]/.test(m[0]) && /[A-Z]/.test(m[0]) && /\d/.test(m[0])) {
        pushArtifact('crypto', 'Bitcoin', m[0]);
      }
    }
    for (const m of text.matchAll(ethRe)) pushArtifact('crypto', 'Ethereum', m[0]);
    for (const m of text.matchAll(xmrRe)) pushArtifact('crypto', 'Monero', maskSecret(m[0], 6, 6));
  }

  // 6. Tor .onion Hidden Services (auto-defanged)
  if (enabled.has('onion')) {
    // Without the path: a file name there can hold personal data.
    const onionRe = /\b(?:https?:\/\/)?[a-z2-7]{16,56}\.onion\b/gi;
    for (const m of text.matchAll(onionRe)) {
      pushArtifact('onion', 'Tor Onion', defangUrl(m[0]));
    }
  }

  // 7. Email Addresses & Domains
  const discoveredDomains = new Set<string>();
  {
    const emailRe = /[A-Za-z0-9._%+-]{1,64}@([A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63})\b/g;
    for (const m of text.matchAll(emailRe)) {
      const email = m[0];
      const domain = m[1].toLowerCase();
      if (enabled.has('emails')) discoveredDomains.add(domain);
      pushArtifact('emails', 'Email Address', maskEmail(email), spanOf(m), domain);
    }
  }

  // 8. PGP Key / Message Blocks
  if (enabled.has('pgp')) {
    const pgpRe = /-----BEGIN PGP (?:PUBLIC KEY BLOCK|PRIVATE KEY BLOCK|MESSAGE|SIGNED MESSAGE)-----/g;
    for (const m of text.matchAll(pgpRe)) {
      pushArtifact('pgp', 'PGP Block', m[0].replaceAll('-----', '').trim());
    }
  }

  // 9. CVE References
  if (enabled.has('cves')) {
    const cveRe = /\bCVE-\d{4}-\d{4,7}\b/gi;
    for (const m of text.matchAll(cveRe)) {
      pushArtifact('cves', 'CVE Reference', m[0].toUpperCase());
    }
  }

  // 10. Phone Numbers
  {
    const phoneRes = [
      /(?<!\d|\d\.)(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}(?!\d|\.\d)/g,
      NORTH_AMERICAN_PHONE,
    ];
    for (const phoneRe of phoneRes) {
      for (const m of text.matchAll(phoneRe)) {
        const clean = m[0].replace(/\D/g, '');
        pushArtifact('phones', 'Phone Number', `***-***-${clean.slice(-4)}`, spanOf(m));
      }
    }
  }

  // 11. leak_watch direct hits (org names, corporate domains, third-party watch, custom regex)
  const leak_watch_hits = findLeakWatchHits(text, leakWatch, discoveredDomains);

  // Regulatory mapping from detected sensitive artifacts + active sector rules
  const regSet = new Set<string>();
  const leaked = (data: LeakedData) =>
    data === 'leak_watch' ? leak_watch_hits.length > 0 : (summary_counts[data] ?? 0) > 0;
  for (const reg of options.regulations ?? []) {
    if (reg.leaked_data?.some(leaked) || reg.keywords.some((kw) => matchesTerm(text, kw))) {
      regSet.add(reg.code);
    }
  }

  // Risk level calculation
  let risk_level: AilScanResult['risk_level'] = 'LOW';
  const hasHighImpact =
    leak_watch_hits.length > 0 ||
    (summary_counts.credit_cards ?? 0) > 0 ||
    (summary_counts.iban ?? 0) > 0 ||
    (summary_counts.api_keys ?? 0) > 0 ||
    (summary_counts.credentials ?? 0) > 0 ||
    (summary_counts.sin ?? 0) > 0 ||
    (summary_counts.health_id ?? 0) > 0 ||
    (summary_counts.bank_account ?? 0) > 0;

  if (
    leak_watch_hits.length > 0 ||
    (summary_counts.credit_cards ?? 0) > 0 ||
    (summary_counts.api_keys ?? 0) > 0 ||
    (summary_counts.credentials ?? 0) >= 3
  ) {
    risk_level = 'CRITICAL';
  } else if (hasHighImpact || (summary_counts.onion ?? 0) > 0 || (summary_counts.crypto ?? 0) > 0) {
    risk_level = 'HIGH';
  } else if (artifacts.length > 0) {
    risk_level = 'MEDIUM';
  }

  // Build redacted excerpt. Overlapping places are masked as one, so no part of a secret remains.
  // Redact the whole text first: cutting first would leave part of a secret unmatched.
  for (const { start, end, value } of findValues(text, redactions.keys())) {
    spans.push({ start, end, masked: redactions.get(value)! });
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  let redacted = '';
  let done = 0;
  for (const s of spans) {
    if (s.start >= done) redacted += text.slice(done, s.start) + s.masked;
    done = Math.max(done, s.end);
  }
  redacted += text.slice(done);
  const redacted_excerpt = redacted
    .slice(0, options.excerptChars ?? 600)
    .replace(/\s+/g, ' ')
    .trim();

  return {
    risk_level,
    artifacts,
    summary_counts,
    leak_watch_hits,
    matched_regulations: Array.from(regSet),
    redacted_excerpt,
  };
}
