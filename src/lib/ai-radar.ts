import { matchesTerm } from './scoring/sector-scorer';
import type { AiRadarSection } from './config/sector-schema';
import type { AiRadarRules, AiTopicId, DashboardPayload, IntelItem } from './types';

export const AI_TOPICS: ReadonlyArray<{ id: AiTopicId; label: string }> = [
  { id: 'ai_attacks', label: 'AI-POWERED ATTACKS' },
  { id: 'ai_tools', label: 'NEW TOOLS THAT POWER ATTACKS' },
  { id: 'frontier', label: 'AI MODELS: CYBER CAPABILITY' },
  { id: 'ai_targets', label: 'ATTACKS ON AI SYSTEMS' },
  { id: 'ai_governance', label: 'AI RULES FOR THE SECTOR' },
];

const DAY_MS = 24 * 60 * 60 * 1000;
const TAB_DAYS = 90;
const TAB_ITEMS_PER_TOPIC = 25;

/** Shared terms plus the sector's. A sector's recommended action replaces the shared one. */
export function buildAiRadarRules(shared?: AiRadarSection, sector?: AiRadarSection): AiRadarRules | null {
  if (!shared && !sector) return null;
  return {
    ai_terms: [...(shared?.ai_terms ?? []), ...(sector?.ai_terms ?? [])],
    topics: AI_TOPICS.map(({ id }) => {
      const base = shared?.topics[id];
      const own = sector?.topics[id];
      return {
        id,
        terms: [...(base?.terms ?? []), ...(own?.terms ?? [])],
        terms_with_ai: [...(base?.terms_with_ai ?? []), ...(own?.terms_with_ai ?? [])],
        recommended: own?.recommended_action ?? base?.recommended_action ?? null,
      };
    }),
  };
}

// The dashboard classifies every item on each build, and most texts have not changed.
const MAX_REMEMBERED = 30_000;
const remembered = new WeakMap<AiRadarRules, Map<string, AiTopicId[]>>();

export function classifyAiTopics(
  item: Pick<IntelItem, 'title' | 'summary'>,
  rules: AiRadarRules | null
): AiTopicId[] {
  if (!rules) return [];
  let known = remembered.get(rules);
  if (!known || known.size >= MAX_REMEMBERED) remembered.set(rules, (known = new Map()));
  const key = `${item.title}\0${item.summary}`;
  const before = known.get(key);
  if (before) return [...before];

  // A line break between title and summary, so that a phrase cannot span both.
  const text = [item.title, item.summary].map((s) => s.replace(/\s+/g, ' ')).join('\n');

  const matches = (term: string) => matchesTerm(text, term);
  let mentionsAi: boolean | undefined;
  const topics = rules.topics
    .filter(
      (topic) =>
        topic.terms.some(matches) ||
        (topic.terms_with_ai.some(matches) && (mentionsAi ??= rules.ai_terms.some(matches)))
    )
    .map((topic) => topic.id);
  known.set(key, topics);
  return [...topics];
}

/** AI items published in the last `days` days, in rank order: sector fit, date, id. */
export function findAiItems(
  items: IntelItem[],
  rules: AiRadarRules | null,
  nowMs: number,
  days: number
): Array<{ item: IntelItem; topics: AiTopicId[] }> {
  if (!rules) return [];
  return items
    .map((item) => ({ item, ms: Date.parse(item.published_at) }))
    .filter(({ ms }) => ms >= nowMs - days * DAY_MS && ms <= nowMs + DAY_MS)
    .map(({ item, ms }) => ({ item, ms, topics: classifyAiTopics(item, rules) }))
    .filter(({ topics }) => topics.length > 0)
    .sort(
      (a, b) =>
        b.item.sector_fit_score - a.item.sector_fit_score ||
        b.ms - a.ms ||
        (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0)
    )
    .map(({ item, topics }) => ({ item, topics }));
}

export function buildAiRadar(
  items: IntelItem[],
  wire: Pick<IntelItem, 'id' | 'title' | 'summary'>[],
  rules: AiRadarRules | null,
  nowMs: number
): DashboardPayload['ai_radar'] {
  if (!rules) return null;
  const found = findAiItems(items, rules, nowMs, TAB_DAYS);
  return {
    groups: AI_TOPICS.map(({ id, label }) => ({
      id,
      label,
      recommended: rules.topics.find((t) => t.id === id)?.recommended ?? null,
      items: found
        .filter((f) => f.topics.includes(id))
        .slice(0, TAB_ITEMS_PER_TOPIC)
        .map(({ item }) => ({
          id: item.id,
          title: item.title,
          url: item.url,
          source_name: item.source_name,
          published_at: item.published_at,
          sector_fit_score: item.sector_fit_score,
        })),
    })),
    // The AI command has no age limit: it covers every loaded wire item with a topic.
    wire_ids: wire.filter((i) => classifyAiTopics(i, rules).length > 0).map((i) => i.id),
  };
}
