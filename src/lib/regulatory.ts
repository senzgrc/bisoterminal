/** Fixed rules for legal changes: type, deadline, priority and actions. Pure, so that the browser can use it too. */
import type { RegulatoryRule, RegulatoryRules } from './config/sector-schema';
import { matchesTerm } from './scoring/sector-scorer';
import type { BriefActionItem, IntelItem } from './types';

export type Jurisdiction = 'QUEBEC' | 'CANADA' | 'EU' | 'US';
export const JURISDICTIONS: Jurisdiction[] = ['QUEBEC', 'CANADA', 'EU', 'US'];

export type ChangeType = keyof RegulatoryRules['actions'];
export type Priority = BriefActionItem['priority'];

/** What is stored with a change, beside its title, summary, date and link. */
export interface ChangeMeta {
  jurisdictions: Jurisdiction[];
  type: ChangeType;
  /** As the source gave it, YYYY-MM-DD; it may be past. */
  deadline: string | null;
  lang?: 'fr';
  stage_unknown?: boolean;
  first_seen: string;
  /** The title as used in the action, so that a reworded title is not suggested again. */
  action_title: string;
  changed?: {
    at: string;
    type?: { from: ChangeType; to: ChangeType };
    deadline?: { from: string | null; to: string | null };
  };
}

export interface RegulatoryChange extends ChangeMeta {
  id: string;
  title: string;
  summary: string;
  url: string;
  source_id: string;
  source_name: string;
  published_at: string;
}

export interface ViewChange extends RegulatoryChange {
  priority: Priority;
  /** The deadline if it is not past. */
  next_deadline: string | null;
}

export interface RegulatoryView {
  changes: ViewChange[];
  rules: RegulatoryRule[];
  pending: RegulatoryRule[];
  card_jurisdictions: Record<string, Jurisdiction>;
  failing: number;
  synced: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;
export const FEED_DAYS = 90;
export const FEED_LIMIT = 60;
const SUGGEST_DAYS = 30;
const SUGGEST_LIMIT = 5;

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Two capitals, such as EU and US, match only as capitals: "for us" is not the United States. */
export function namesTerm(text: string, term: string): boolean {
  if (/^[A-Z]{2}$/.test(term)) return new RegExp(`(?<![A-Za-z0-9])${term}(?![A-Za-z0-9])`).test(text);
  return matchesTerm(text, term);
}

const namesAny = (text: string, terms: string[]) => terms.some((t) => namesTerm(text, t));

export const namedJurisdictions = (text: string, rules: RegulatoryRules): Jurisdiction[] =>
  JURISDICTIONS.filter((j) => namesAny(text, rules.jurisdictions[j]));

export const isRelevant = (text: string, rules: RegulatoryRules) => namesAny(text, rules.relevance);

const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
  'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
];
const MONTH = `(${MONTHS.join('|')})`;
const DATE = new RegExp(
  `(\\d{4})-(\\d{2})-(\\d{2})|${MONTH} (\\d{1,2})(?:st|nd|rd|th)?,? (\\d{4})|(\\d{1,2})(?:er|st|nd|rd|th)? ${MONTH},? (\\d{4})`,
  'i'
);

const MONTH_OR_YEAR = new RegExp(`(?:${MONTH} )?(?<!\\d)(20\\d{2})(?!\\d)`, 'gi');

function toDay(match: RegExpMatchArray): string | null {
  const [, y1, m1, d1, name2, d2, y2, d3, name3, y3] = match;
  const month = (name: string) => (MONTHS.indexOf(name.toLowerCase()) % 12) + 1;
  const [y, m, d] = y1 ? [+y1, +m1, +d1] : name2 ? [+y2, month(name2), +d2] : [+y3, month(name3), +d3];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : null;
}

/** The first date that follows one of the deadline words. */
export function findDeadline(text: string, words: string[]): string | null {
  const lower = text.toLowerCase();
  let best: { at: number; date: string } | null = null;
  for (const word of words) {
    let at = lower.indexOf(word.toLowerCase());
    while (at >= 0) {
      const after = text.slice(at + word.length, at + word.length + 40);
      const match = DATE.exec(after);
      const date = match && match.index! <= 15 ? toDay(match) : null;
      if (date && (!best || at < best.at)) best = { at, date };
      at = lower.indexOf(word.toLowerCase(), at + 1);
    }
  }
  return best?.date ?? null;
}

export function classifyChange(
  input: {
    kind: 'official' | 'law_firm';
    title: string;
    /** Title and summary. */
    text: string;
    published: string;
    deadline: string | null;
    isBill?: boolean;
    registerType?: string;
  },
  rules: RegulatoryRules
): ChangeType {
  const words = rules.type_words;
  if (input.kind === 'law_firm') return 'COMMENTARY';
  if (input.registerType === 'Rule') return 'FINAL RULE';
  if (input.registerType === 'Proposed Rule') return 'PROPOSED';
  if (input.isBill) return namesAny(input.text, words.royal_assent) ? 'ADOPTED' : 'PROPOSED';
  // A date after publication, or words such as "not yet in force", mean that it does not apply yet.
  const later =
    (input.deadline !== null && input.deadline > input.published.slice(0, 10)) ||
    namesAny(input.text, words.adopted.filter((w) => /force|effect|vigueur/.test(w))) ||
    laterDateNear(input.text, words.in_force, input.published);
  // The title says what an entry is; its summary often names other texts.
  const fromTitle = typeByWords(input.title, words, later);
  return fromTitle === 'NOTICE' ? typeByWords(input.text, words, later) : fromTitle;
}

/** A day, month or year after publication, close to one of the words on either side. */
function laterDateNear(text: string, words: string[], published: string): boolean {
  const lower = text.toLowerCase();
  const day = published.slice(0, 10);
  for (const word of words) {
    for (let at = lower.indexOf(word.toLowerCase()); at >= 0; at = lower.indexOf(word.toLowerCase(), at + 1)) {
      const near = text.slice(Math.max(0, at - 80), at + word.length + 80);
      for (const match of near.matchAll(new RegExp(DATE, 'gi'))) if ((toDay(match) ?? '') > day) return true;
      for (const [, name, year] of near.matchAll(MONTH_OR_YEAR)) {
        const month = name ? String((MONTHS.indexOf(name.toLowerCase()) % 12) + 1).padStart(2, '0') : '';
        if (month ? `${year}-${month}` > day.slice(0, 7) : year > day.slice(0, 4)) return true;
      }
    }
  }
  return false;
}

function typeByWords(text: string, words: RegulatoryRules['type_words'], later: boolean): ChangeType {
  const has = (list: string[]) => namesAny(text, list);
  if (has(words.enforcement)) return 'ENFORCEMENT';
  if (has(words.proposed)) return 'PROPOSED';
  if (has(words.adopted)) return 'ADOPTED';
  if (has(words.in_force)) return later ? 'ADOPTED' : 'IN FORCE';
  if (has(words.final_rule)) return 'FINAL RULE';
  if (has(words.guidance)) return 'GUIDANCE';
  return 'NOTICE';
}

/** The link if it is https on an allowed host or a subdomain of one, otherwise ''. */
export function allowedLink(url: string, hosts: string[]): string {
  try {
    const { protocol, hostname, username, password } = new URL(url);
    const host = hostname.toLowerCase();
    const known = hosts.some((h) => host === h.toLowerCase() || host.endsWith(`.${h.toLowerCase()}`));
    return protocol === 'https:' && known && !username && !password ? url : '';
  } catch {
    return '';
  }
}

export const activeDeadline = (change: { deadline: string | null }, nowMs: number): string | null =>
  change.deadline && change.deadline >= day(nowMs) ? change.deadline : null;

export function priorityOf(change: { type: ChangeType; deadline: string | null }, nowMs: number): Priority {
  const deadline = activeDeadline(change, nowMs);
  const soon = deadline !== null && Date.parse(deadline) - Date.parse(day(nowMs)) <= 30 * DAY_MS;
  if (change.type === 'IN FORCE' || change.type === 'FINAL RULE' || change.type === 'ADOPTED') {
    return soon ? 'P0' : 'P1';
  }
  if (change.type === 'PROPOSED' || change.type === 'GUIDANCE') return soon ? 'P1' : 'P2';
  return 'P2';
}

export function dueDate(change: RegulatoryChange, nowMs: number): string {
  const deadline = activeDeadline(change, nowMs);
  if (deadline) return deadline;
  const days = priorityOf(change, nowMs) === 'P1' ? 30 : 90;
  return day(Date.parse(change.first_seen) + days * DAY_MS);
}

/** In the feed: from the last 90 days, or with a deadline ahead. */
export const inFeed = (change: RegulatoryChange, nowMs: number) =>
  nowMs - Date.parse(change.published_at) <= FEED_DAYS * DAY_MS || activeDeadline(change, nowMs) !== null;

export const viewChange = (change: RegulatoryChange, nowMs: number): ViewChange => ({
  ...change,
  priority: priorityOf(change, nowMs),
  next_deadline: activeDeadline(change, nowMs),
});

const jurisdictionRank = (c: RegulatoryChange) =>
  Math.min(JURISDICTIONS.length, ...c.jurisdictions.map((j) => JURISDICTIONS.indexOf(j)));

/** Priority, then the nearest deadline, then QUEBEC, CANADA, EU, US. */
function byUrgency(a: ViewChange, b: ViewChange): number {
  return (
    a.priority.localeCompare(b.priority) ||
    (a.next_deadline ?? '9999').localeCompare(b.next_deadline ?? '9999') ||
    jurisdictionRank(a) - jurisdictionRank(b) ||
    b.published_at.localeCompare(a.published_at)
  );
}

/** By priority and then newest. */
export const topChanges = (changes: RegulatoryChange[], nowMs: number, limit: number) =>
  changes
    .map((c) => viewChange(c, nowMs))
    .sort((a, b) => a.priority.localeCompare(b.priority) || b.published_at.localeCompare(a.published_at))
    .slice(0, limit);

/** The action for a change. Its text holds no priority or days left: it identifies the action. */
export function changeAction(change: RegulatoryChange, rules: RegulatoryRules, nowMs: number): BriefActionItem {
  const template = rules.actions[change.type];
  const facts = [
    change.source_name,
    change.type,
    ...(change.deadline ? [`deadline ${change.deadline}`] : []),
    `recorded ${change.first_seen.slice(0, 10)}`,
  ].join(', ');
  return {
    priority: priorityOf(change, nowMs),
    action: `${template.text} "${change.action_title}" (${facts}).`,
    owner: template.owner,
    timeline: `Due ${dueDate(change, nowMs)}`,
    related_ids: [change.id],
  };
}

/** Actions for the changes that may be suggested, most urgent first. */
export function changeActions(changes: RegulatoryChange[], rules: RegulatoryRules, nowMs: number): BriefActionItem[] {
  return changes
    .filter(
      (c) =>
        inFeed(c, nowMs) &&
        (nowMs - Date.parse(c.first_seen) <= SUGGEST_DAYS * DAY_MS || activeDeadline(c, nowMs) !== null)
    )
    .map((c) => viewChange(c, nowMs))
    .sort(byUrgency)
    .map((c) => changeAction(c, rules, nowMs));
}

/** At most 5 unhandled change actions, and the monthly check of the site that cannot be read. */
export function regulatorySuggestions(
  changes: RegulatoryChange[],
  rules: RegulatoryRules,
  isHandled: (action: string) => boolean,
  nowMs: number
): BriefActionItem[] {
  const month = new Date(nowMs).toLocaleString('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const end = new Date(nowMs);
  return [
    ...changeActions(changes, rules, nowMs)
      .filter((a) => !isHandled(a.action))
      .slice(0, SUGGEST_LIMIT),
    {
      priority: 'P2',
      action: `${rules.monthly_check.text} (${month}): ${rules.monthly_check.url}`,
      owner: rules.monthly_check.owner,
      timeline: `Due ${day(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0))}`,
      related_ids: [],
    },
  ];
}

const changeText = (c: RegulatoryChange) => `${c.title} ${c.summary} ${c.source_name}`;

const isAbout = (change: RegulatoryChange, rule: RegulatoryRule) =>
  change.jurisdictions.includes(rule.jurisdiction) && namesAny(changeText(change), [...rule.terms, ...rule.topics]);

/** The rules that a question names, with the stored changes about them. */
export function rulesNamed(question: string, rules: RegulatoryRules, changes: RegulatoryChange[]) {
  const named = rules.rules.filter((r) => namesAny(question, r.terms));
  return { named, about: changes.filter((c) => named.some((r) => isAbout(c, r))) };
}

export const placesNamed = (question: string, rules: RegulatoryRules): Jurisdiction[] =>
  JURISDICTIONS.filter((j) => namesAny(question, rules.news_places[j]));

export const changesAbout = <T extends RegulatoryChange>(changes: T[], terms: string[]): T[] =>
  changes.filter((c) => namesAny(changeText(c), terms));

/** The rule in force that a change is about, if there is one. */
export function matchingRule(change: RegulatoryChange, rules: RegulatoryRules): RegulatoryRule | null {
  const text = changeText(change);
  let best: { rule: RegulatoryRule; named: number } | null = null;
  for (const rule of rules.rules) {
    if (!isAbout(change, rule)) continue;
    const named = [...rule.terms, ...rule.topics].filter((t) => namesTerm(text, t)).length;
    if (named > (best?.named ?? 0)) best = { rule, named };
  }
  return best?.rule ?? null;
}

export function ruleLine(rule: RegulatoryRule, pending = false): string {
  const status = pending ? `PENDING, NOT IN FORCE: ${rule.status}` : rule.status;
  return [
    `- ${pending ? 'PENDING' : 'RULE'} ${rule.code} (${rule.jurisdiction}; ${status}${
      rule.since ? `; since ${rule.since}` : ''
    }) ${rule.name}: ${rule.facts.join(' ')}`,
    `${rule.secondary ? 'Secondary source. ' : ''}Checked ${rule.checked}.`,
  ].join(' ');
}

export const changeLine = (c: RegulatoryChange): string =>
  `- [${c.id}] ${c.type} | ${c.jurisdictions.join(',')} | DATE:${c.published_at.slice(0, 10)}${
    c.deadline ? ` | DEADLINE:${c.deadline}` : ''
  } :: ${c.title.slice(0, 160)}`;

/** Rules, pending entries and at most 10 changes, for a prompt. */
export const promptLines = (changes: RegulatoryChange[], rules: RegulatoryRules, nowMs: number): string[] => [
  ...rules.rules.map((r) => ruleLine(r)),
  ...rules.pending.map((r) => ruleLine(r, true)),
  ...topChanges(changes, nowMs, 10).map(changeLine),
];

/** Every stored leak with country CA, and how many leaks have no known country. */
export function canadianLeaks(items: IntelItem[]): { ca_leaks: IntelItem[]; leaks_without_country: number } {
  const leaks = items.filter((i) => i.item_type === 'dark_leak');
  return {
    ca_leaks: leaks
      .filter((i) => i.dark_country?.toUpperCase() === 'CA')
      .sort((a, b) => b.biso_priority_score - a.biso_priority_score || b.published_at.localeCompare(a.published_at)),
    leaks_without_country: leaks.filter((i) => !i.dark_country).length,
  };
}
