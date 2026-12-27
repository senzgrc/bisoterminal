import crypto from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import {
  capText,
  extractFirstCveId,
  feedLink,
  fetchTextWithTimeout,
  MAX_FEED_TITLE,
  parseIsoDate,
  pastDate,
  stripHtml,
} from './http';
import { decodeEntities, extractText, parseFeedDate, summarizeFeedText } from './feed-text';
import { researchFeed } from '../sources/global-feeds';
import { matchesTerm } from '../scoring/sector-scorer';
import type { FeedDefinition, RawIntelItem } from '../types';

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  trimValues: true,
  processEntities: false,
});

function extractAtomLink(linkVal: unknown): string {
  if (typeof linkVal === 'string') return linkVal.trim();
  if (Array.isArray(linkVal)) {
    const alt = linkVal.find(
      (l) => typeof l === 'object' && l !== null && (l as Record<string, unknown>)['@_rel'] === 'alternate'
    );
    const chosen = alt ?? linkVal[0];
    return extractAtomLink(chosen);
  }
  if (linkVal && typeof linkVal === 'object') {
    const obj = linkVal as Record<string, unknown>;
    if (typeof obj['@_href'] === 'string') return obj['@_href'].trim();
    if (typeof obj['#text'] === 'string') return obj['#text'].trim();
  }
  return '';
}

/** A feed cut at the size limit ends inside an entry: keep the complete ones, the newest come first. */
function dropCutEntry(xml: string): string {
  if (/<\/(?:rss|feed|rdf:RDF)\s*>/i.test(xml.slice(-2000))) return xml;
  const end = Math.max(xml.lastIndexOf('</item>') + 7, xml.lastIndexOf('</entry>') + 8);
  return end > 8 ? xml.slice(0, end) : xml;
}

export function parseRssOrAtomXml(
  xml: string,
  feed: FeedDefinition,
  maxItems = 25
): RawIntelItem[] {
  const parsed = xmlParser.parse(dropCutEntry(xml)) as Record<string, unknown>;
  const results: RawIntelItem[] = [];

  // RSS 2.0 / RDF
  const rssChannel = (parsed.rss as { channel?: { item?: unknown } } | undefined)?.channel;
  const rdfItems = (parsed['rdf:RDF'] as { item?: unknown } | undefined)?.item;
  const rssRaw = rssChannel?.item ?? rdfItems;

  // Atom
  const atomEntries = (parsed.feed as { entry?: unknown } | undefined)?.entry;

  const rawEntries = rssRaw ?? atomEntries;
  const list = Array.isArray(rawEntries) ? rawEntries : rawEntries ? [rawEntries] : [];

  const isRegulatory = feed.category === 'regulatory';
  // Research reports and legal changes need their own date and a plain-text summary.
  const isResearch = isRegulatory || Boolean(researchFeed(feed.id));
  // Regulatory text is cut before any pattern runs on it.
  const limited = (value: unknown, max: number) => (isRegulatory ? capText(extractText(value), max) : extractText(value));
  let entries = (list as Record<string, unknown>[]).map((rec) => {
    const rawDate =
      extractText(rec.pubDate) ||
      extractText(rec.published) ||
      extractText(rec.updated) ||
      extractText(rec['dc:date']);
    return { rec, rawDate, date: parseFeedDate(rawDate) };
  });

  // A report needs its own date: the current time would mark an old article as new.
  if (isResearch) {
    entries = entries
      .filter((e) => e.date !== null)
      .sort((a, b) => b.date!.localeCompare(a.date!));
    if (list.length > 0 && entries.length === 0) {
      throw new Error('No entry in this feed has a readable date');
    }
  }

  for (const { rec, rawDate, date } of entries.slice(0, maxItems * 2)) {
    const rawTitle = stripHtml(capText(extractText(rec.title), 1000));
    const title = (isResearch ? decodeEntities(rawTitle).trim() : rawTitle).slice(0, MAX_FEED_TITLE);
    if (!title) continue;

    const rawLink = extractAtomLink(rec.link) || extractText(rec.guid).trim();
    const url = feedLink(rawLink);
    const descriptions = [rec.description, rec.summary, rec['content:encoded'], rec.content].map((d) =>
      limited(d, 30_000)
    );
    let summary = '';
    if (isResearch) {
      for (const raw of descriptions) {
        summary = summarizeFeedText(raw);
        if (summary) break;
      }
    } else {
      const cleanSummary = stripHtml(descriptions.find(Boolean) ?? '');
      summary = cleanSummary.length > 520 ? `${cleanSummary.slice(0, 517).trim()}...` : cleanSummary;
    }

    // Optional keyword filter for broad industry feeds (e.g. Insurance Journal)
    if (feed.filter_keywords && feed.filter_keywords.length > 0) {
      const combined = `${title} ${summary}`;
      const relevant = feed.filter_keywords.some((kw) => matchesTerm(combined, kw));
      if (!relevant) continue;
    }

    const read = date ?? parseIsoDate(rawDate);
    // Legal changes have their own rule for future dates.
    const known = isRegulatory ? read : pastDate(read);
    const published = known ?? new Date().toISOString();

    const uniqueKey = rawLink || `${feed.id}:${title}`;
    const hash = crypto.createHash('sha1').update(uniqueKey).digest('hex').slice(0, 14).toUpperCase();
    const itemType = feed.category === 'advisory' ? 'advisory' : 'news';
    const cveId = extractFirstCveId(`${title} ${summary}`);

    results.push({
      id: `${feed.category === 'advisory' ? 'ADV' : 'WIRE'}-${hash}`,
      item_type: itemType,
      source_id: feed.id,
      source_name: feed.name,
      title,
      summary,
      url,
      published_at: published,
      updated_at: published,
      ...(known ? {} : { date_missing: true }),
      cve_id: cveId,
      severity: 'INFO',
      vendors: [],
      products: [],
      is_kev: false,
    });

    if (results.length >= maxItems) break;
  }

  return results;
}

export const RSS_FETCH_OPTIONS = { timeoutMs: 14000, maxBytes: 5_000_000, truncate: true };

export async function fetchRssFeed(feed: FeedDefinition, maxItems = 25): Promise<RawIntelItem[]> {
  const xml = await fetchTextWithTimeout(feed.url, RSS_FETCH_OPTIONS);
  return parseRssOrAtomXml(xml, feed, maxItems);
}
