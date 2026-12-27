import {
  canadianLeaks,
  changesAbout,
  placesNamed,
  ruleLine,
  rulesNamed,
  type RegulatoryChange,
} from '../regulatory';
import { matchesTerm } from '../scoring/sector-scorer';
import { cvssText, isUnscored, severityText } from '../scoring/score-text';
import type { IntelItem, SectorProfile } from '../types';
import type { ChatData } from './data';

export type QuestionType =
  | { type: 'cve'; cveId: string }
  | { type: 'vendor'; vendor: string }
  | { type: 'regulation'; code: string }
  | { type: 'actions' }
  | { type: 'news' }
  | { type: 'summary' };

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const LIST_LIMIT = 5;

export const cveIdsIn = (text: string): string[] => [
  ...new Set(
    (text.match(/(?<![a-z0-9])CVE-\d{4}-\d{4,}(?![a-z0-9])/gi) ?? []).map((id) => id.toUpperCase())
  ),
];

const configuredVendors = (profile: SectorProfile) => [
  ...new Set([...profile.vendors_and_tech.critical, ...profile.vendors_and_tech.high]),
];

/** The longest match first, so that a name inside another name does not win. */
const namedIn = (question: string, names: string[]) =>
  [...names].sort((a, b) => b.length - a.length).find((name) => matchesTerm(question, name));

export function classifyQuestion(question: string, profile: SectorProfile): QuestionType | null {
  const [cveId] = cveIdsIn(question);
  if (cveId) return { type: 'cve', cveId };
  const vendor = namedIn(question, configuredVendors(profile));
  if (vendor) return { type: 'vendor', vendor };
  const code = namedIn(question, profile.regulations.map((r) => r.code));
  if (code) return { type: 'regulation', code };
  if (/\b(act on|actions?|to-?do|priorit(y|ies)|do today)\b/i.test(question)) return { type: 'actions' };
  if (/\b(news|headlines?)\b/i.test(question)) return { type: 'news' };
  if (/\b(summary|summari[sz]e|talking points?|points for|board|ciso|brief)\b/i.test(question)) {
    return { type: 'summary' };
  }
  return null;
}

const hasName = (names: string[], name: string) => names.some((n) => n.toLowerCase() === name.toLowerCase());
const byPriority = (a: IntelItem, b: IntelItem) => b.biso_priority_score - a.biso_priority_score;

export function vendorItemsThisWeek(items: IntelItem[], vendor: string, nowMs: number): IntelItem[] {
  return items
    .filter((i) => hasName(i.matched_vendors, vendor) && nowMs - Date.parse(i.published_at) <= WEEK_MS)
    .sort(byPriority);
}

export const regulationItems = (items: IntelItem[], code: string) =>
  items.filter((i) => hasName(i.matched_regulations, code)).sort(byPriority);

export function suggestedPrompts(data: ChatData, nowMs: number = Date.now()): string[] {
  let top = { vendor: '', count: 0 };
  for (const vendor of configuredVendors(data.config.profile)) {
    const count = vendorItemsThisWeek(data.items, vendor, nowMs).length;
    if (count > top.count) top = { vendor, count };
  }
  return [
    'What must I act on today?',
    top.count > 0 ? `What changed for ${top.vendor} this week?` : 'What are the top news items?',
    'Give me 3 points for my CISO',
  ];
}

export interface LocalAnswer {
  text: string;
  ids: string[];
}

const NO_DATA: LocalAnswer = { text: 'No matching data is stored.', ids: [] };

const CANNOT = [
  'LOCAL cannot answer that. It can answer questions about:',
  '- what to act on today',
  '- a CVE id',
  '- a watched vendor (last 7 days)',
  '- a regulation code',
  '- the top news',
  '- a summary with points for the board or CISO',
].join('\n');

function list(heading: string, items: IntelItem[]): LocalAnswer {
  if (items.length === 0) return NO_DATA;
  const shown = items.slice(0, LIST_LIMIT);
  return {
    text: [heading, ...shown.map((i) => `- ${i.id}: ${i.title} (${i.published_at.slice(0, 10)})`)].join('\n'),
    ids: shown.map((i) => i.id),
  };
}

const changeList = (changes: RegulatoryChange[]) =>
  changes.slice(0, LIST_LIMIT).map((c) => `- ${c.id}: ${c.title} (${c.published_at.slice(0, 10)})`);
const changeIds = (changes: RegulatoryChange[]) => changes.slice(0, LIST_LIMIT).map((c) => c.id);
const NO_CHANGE = 'No regulatory change is stored.';

/** Answers about a named rule, or the legal news of a jurisdiction; `null` for every other question. */
function answerRegulatory(question: string, asked: QuestionType | null, data: ChatData): LocalAnswer | null {
  const rules = data.config.regulatory_watch;
  if (!rules || (asked && ['cve', 'vendor', 'regulation'].includes(asked.type))) return null;
  const changes = data.changes ?? [];

  const { named, about } = rulesNamed(question, rules, changes);
  if (named.length > 0) {
    return {
      text: [...named.map((r) => ruleLine(r)), ...(about.length ? changeList(about) : [NO_CHANGE])].join('\n'),
      ids: changeIds(about),
    };
  }

  const asksNews = /(?<!\p{L})(news|headlines?|nouvelles|actualit[eé]s)(?!\p{L})/iu.test(question);
  const places = asksNews && (!asked || asked.type === 'news') ? placesNamed(question, rules) : [];
  if (places.length === 0) return null;

  const matching = changes.filter((c) => c.jurisdictions.some((j) => places.includes(j)));
  const inForce = rules.rules.filter((r) => r.status === 'IN FORCE' && places.includes(r.jurisdiction));
  const leaks = places.includes('CANADA') ? canadianLeaks(data.items).ca_leaks.slice(0, LIST_LIMIT) : [];
  return {
    text: [
      `Legal changes, ${places.join(' and ')}:`,
      ...(matching.length ? changeList(matching) : [NO_CHANGE]),
      ...(inForce.length ? ['Rules in force:', ...inForce.map((r) => ruleLine(r))] : []),
      ...(leaks.length
        ? ['Leak victims in Canada:', ...leaks.map((i) => `- ${i.id}: ${i.title} (${i.published_at.slice(0, 10)})`)]
        : []),
    ].join('\n'),
    ids: [...changeIds(matching), ...leaks.map((i) => i.id)],
  };
}

export function answerLocal(question: string, data: ChatData, nowMs: number = Date.now()): LocalAnswer {
  const { config, items, brief } = data;
  const asked = classifyQuestion(question, config.profile);
  const regulatory = answerRegulatory(question, asked, data);
  if (regulatory) return regulatory;
  if (!asked) return { text: CANNOT, ids: [] };

  const find = (id: string) =>
    items.find((i) => i.id.toUpperCase() === id.toUpperCase()) ??
    items.find((i) => i.cve_id?.toUpperCase() === id.toUpperCase());

  switch (asked.type) {
    case 'cve': {
      const item = find(asked.cveId);
      if (!item) return NO_DATA;
      const facts = [
        `Severity ${severityText(item)}`,
        item.cvss_score !== null || isUnscored(item) ? `CVSS ${cvssText(item)}` : null,
        item.epss_score !== null ? `EPSS ${(item.epss_score * 100).toFixed(1)}%` : null,
        item.is_kev ? `CISA KEV${item.kev_due_date ? `, due ${item.kev_due_date}` : ''}` : null,
      ].filter(Boolean);
      return {
        text: [`${item.id}: ${item.title}`, facts.join(' · '), item.summary.slice(0, 400)].join('\n'),
        ids: [item.id],
      };
    }
    case 'vendor':
      return list(`${asked.vendor}, last 7 days:`, vendorItemsThisWeek(items, asked.vendor, nowMs));
    case 'regulation': {
      const answer = list(`Items matching ${asked.code}:`, regulationItems(items, asked.code));
      const about = asked.code.toUpperCase() === 'DORA' ? changesAbout(data.changes ?? [], ['DORA']) : [];
      if (about.length === 0) return answer;
      return {
        text: [...(answer.ids.length ? [answer.text] : []), 'DORA changes:', ...changeList(about)].join('\n'),
        ids: [...answer.ids, ...changeIds(about)],
      };
    }
    case 'news':
      return list('Top news:', items.filter((i) => i.item_type === 'news').sort(byPriority));
    case 'actions': {
      // With nothing stored, the brief only asks for a first sync.
      if (items.length === 0 || brief.top_actions.length === 0) return NO_DATA;
      const ids = new Set<string>();
      const lines = brief.top_actions.slice(0, LIST_LIMIT).map((a) => {
        const stored = a.related_ids.filter(find);
        stored.forEach((id) => ids.add(id));
        const cited = stored.length ? ` [${stored.join(', ')}]` : '';
        return `- ${a.priority} ${a.action} (${a.owner}, ${a.timeline})${cited}`;
      });
      return { text: ['Actions today:', ...lines].join('\n'), ids: [...ids] };
    }
    case 'summary': {
      if (items.length === 0 || brief.board_talking_points.length === 0) return NO_DATA;
      const points = brief.board_talking_points.slice(0, 3).map((p, i) => `${i + 1}. ${p}`);
      return { text: points.join('\n'), ids: [] };
    }
  }
}
