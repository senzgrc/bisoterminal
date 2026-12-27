import { decodeEntities, MARKUP, summarizeFeedText } from './ingest/feed-text';
import { researchFeed } from './sources/global-feeds';
import type { IntelItem, ResearchReport } from './types';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_PER_PUBLISHER = 30;

// The closing line or an old 517-character cut.
const OLD_LEFTOVERS = /The post .+ appeared first on |^[\s\S]{477,}\.\.\.$/i;

/**
 * Repairs rows stored before research feeds had their own cleaning. Other text is left alone:
 * a tag name such as <iframe> was escaped on purpose.
 */
function repairSummary(summary: string): string {
  return MARKUP.test(summary) || OLD_LEFTOVERS.test(summary)
    ? summarizeFeedText(summary)
    : decodeEntities(summary).trim();
}

/** Reports of the last 90 days, newest first, at most 30 per publisher. */
export function buildResearchList(items: IntelItem[], nowMs: number): ResearchReport[] {
  const perPublisher = new Map<string, number>();
  return items
    .flatMap((item) => {
      const feed = researchFeed(item.source_id);
      const ms = Date.parse(item.published_at);
      return feed?.publisher && ms >= nowMs - 90 * DAY_MS && ms <= nowMs + DAY_MS
        ? [{ item, ms, feed, publisher: feed.publisher }]
        : [];
    })
    .sort((a, b) => b.ms - a.ms || (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0))
    .filter(({ publisher }) => {
      const count = perPublisher.get(publisher) ?? 0;
      perPublisher.set(publisher, count + 1);
      return count < MAX_PER_PUBLISHER;
    })
    .map(({ item, ms, feed, publisher }) => ({
      id: item.id,
      cve_id: item.cve_id,
      title: item.title,
      summary: repairSummary(item.summary) || 'No summary in the feed',
      url: item.url,
      source_name: item.source_name,
      published_at: item.published_at,
      sector_fit_score: item.sector_fit_score,
      vendors: item.vendors,
      matched_vendors: item.matched_vendors,
      matched_regulations: item.matched_regulations,
      matched_actors: item.matched_actors,
      tags: item.tags,
      publisher,
      is_new: ms >= nowMs - 48 * HOUR_MS,
      threat_research: Boolean(feed.research_label),
    }));
}

export function listPublishers(reports: ResearchReport[]): string[] {
  return [...new Set(reports.map((r) => r.publisher))].sort((a, b) => a.localeCompare(b));
}

export function filterByPublisher(reports: ResearchReport[], publisher: string): ResearchReport[] {
  return publisher === 'ALL' ? reports : reports.filter((r) => r.publisher === publisher);
}
