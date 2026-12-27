import { safeHttpUrl } from '../ingest/text';
import { researchFeed } from '../sources/global-feeds';
import type { IntelItem, MustReadItem } from '../types';

const DAY_MS = 24 * 60 * 60 * 1000;

function titleWords(title: string): Set<string> {
  return new Set(title.normalize('NFC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
}

/** At least 80% of all distinct words shared, and no word with a digit differs. */
function sameStory(a: Set<string>, b: Set<string>): boolean {
  const diff = [...a].filter((w) => !b.has(w)).concat([...b].filter((w) => !a.has(w)));
  const shared = [...a].filter((w) => b.has(w)).length;
  return shared > 0 && !diff.some((w) => /\p{N}/u.test(w)) && shared * 5 >= (shared + diff.length) * 4;
}

function buildReason(item: IntelItem): string {
  const names = (list: string[]) => list.slice(0, 2).join(', ');
  const parts: string[] = [];
  if (item.matched_vendors.length) parts.push(`Stack: ${names(item.matched_vendors)}`);
  if (item.matched_regulations.length) parts.push(`Reg: ${names(item.matched_regulations)}`);
  if (parts.length) return parts.join(' · ');
  if (item.matched_actors.length) return `Actor: ${names(item.matched_actors)}`;
  if (item.matched_keywords.length) return `Topic: ${names(item.matched_keywords)}`;
  return `Sector fit ${item.sector_fit_score}/100`;
}

/** Up to 5 recent, sector-relevant articles, at most 2 per source and one per story. */
export function selectMustRead(items: IntelItem[], nowMs: number): MustReadItem[] {
  const eligible = items
    .map((item) => ({ item, url: safeHttpUrl(item.url), ms: Date.parse(item.published_at) }))
    .filter(
      ({ item, url, ms }) =>
        (item.item_type === 'news' || item.item_type === 'advisory') &&
        url !== '' &&
        item.sector_fit_score >= 20 &&
        ms >= nowMs - 7 * DAY_MS &&
        ms <= nowMs + DAY_MS
    )
    .sort(
      (a, b) =>
        b.item.biso_priority_score - a.item.biso_priority_score ||
        b.ms - a.ms ||
        (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0)
    );

  const selected: MustReadItem[] = [];
  const titles: Set<string>[] = [];
  const perSource = new Map<string, number>();
  for (const { item, url } of eligible) {
    if (selected.length === 5) break;
    // A publisher's two research feeds count as one source.
    const source = researchFeed(item.source_id)?.topic_of ?? item.source_id;
    const count = perSource.get(source) ?? 0;
    const words = titleWords(item.title);
    if (count >= 2 || titles.some((t) => sameStory(t, words))) continue;
    perSource.set(source, count + 1);
    titles.push(words);
    selected.push({
      id: item.id,
      title: item.title,
      url,
      source_name: item.source_name,
      published_at: item.published_at,
      reason: buildReason(item),
    });
  }
  return selected;
}
