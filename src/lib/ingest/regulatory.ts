/** Reads the legislation and regulator sources. Their content is untrusted. */
import crypto from 'node:crypto';
import type { RegulatoryRules } from '../config/sector-schema';
import {
  allowedLink,
  classifyChange,
  findDeadline,
  isRelevant,
  namedJurisdictions,
  type ChangeMeta,
} from '../regulatory';
import type { FeedDefinition, RawIntelItem } from '../types';
import { parseFrenchDate, summarizeFeedText } from './feed-text';
import { capText, stripHtml } from './text';
import { parseRssOrAtomXml } from './rss';

/** No `truncate`: a larger file fails. No redirect is followed. */
export const REGULATORY_FETCH_OPTIONS = { timeoutMs: 14000, maxBytes: 2_000_000, redirect: 'manual' as const };

interface Entry {
  id: string;
  title: string;
  summary: string;
  url: string;
  published_at: string;
  /** Text that relevance is judged on, beside the title. */
  body: string;
  deadline?: string | null;
  registerType?: string;
}

const idFor = (key: string) => `REG-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 14).toUpperCase()}`;

/** Relevant entries kept from one source, newest first. */
const MAX_CHANGES = 200;

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

function feedEntries(text: string, feed: FeedDefinition): Entry[] {
  // ESMA gives the date only inside the description.
  const xml =
    feed.format === 'esma'
      ? text.replace(/<item>[\s\S]*?(?=<item>|<\/channel>)/g, (item) => {
          const date = /datetime=(?:"|&quot;)([0-9T:+-]{10,25})/.exec(item)?.[1];
          return date ? item.replace('<item>', `<item><pubDate>${date}</pubDate>`) : item;
        })
      : text;
  return parseRssOrAtomXml(xml, feed, Infinity).map((i) => {
    const summary = oneLine(i.summary.replace(/[^\s@]{1,64}@[^\s@]{1,255}/g, ''));
    return {
      id: idFor(`${feed.id}:${i.id}`),
      title: oneLine(capText(i.title, 300)),
      summary,
      url: i.url,
      published_at: i.published_at,
      body: summary,
    };
  });
}

/** The news cards of the CAI page, read with bounded patterns. The page is never run or shown. */
function caiEntries(html: string, feed: FeedDefinition): Entry[] {
  const cards = html.split('class="elements-cards-actuality"').slice(1, 61);
  const entries: Entry[] = [];
  let found = 0;
  for (const card of cards.map((c) => c.slice(0, 5000))) {
    const tag = /<a\s[^<>]{0,1000}cards-actuality-link[^<>]{0,1000}>/.exec(card)?.[0];
    const href = tag?.match(/href="([^"<>]{1,600})"/)?.[1];
    const title = stripHtml(/class="title"[^<>]{0,100}>([^<]{1,1000})</.exec(card)?.[1] ?? '');
    if (!href || !title) continue;
    found++;
    const published = parseFrenchDate(oneLine(/class="date"[^<>]{0,100}>([^<]{1,200})</.exec(card)?.[1] ?? ''));
    if (!published) continue;
    const summary = summarizeFeedText(
      /class="description[^"<>]{0,60}"[^<>]{0,100}>([\s\S]{0,4000}?)<\/div>/.exec(card)?.[1] ?? ''
    );
    let url = '';
    try {
      url = new URL(href, feed.url).href;
    } catch {
      // shown without a link
    }
    entries.push({
      id: idFor(`${feed.id}:${url || title}`),
      title: title.slice(0, 300),
      summary,
      url,
      published_at: published,
      body: summary,
    });
  }
  if (found === 0) throw new Error('No news cards were found on this page');
  return entries;
}

function registerEntries(json: string, feed: FeedDefinition): Entry[] {
  const results = (JSON.parse(json) as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  return (results as Array<Record<string, unknown> | null>).slice(0, 200).flatMap((r) => {
    const title = oneLine(stripHtml(capText(r?.title, 1000))).slice(0, 300);
    if (!r || !title || !isDay(r.publication_date)) return [];
    const body = stripHtml(capText(r.abstract, 4000));
    const registerType = String(r.type);
    const effective = registerType === 'Rule' && isDay(r.effective_on) ? r.effective_on : null;
    const comments = isDay(r.comments_close_on) ? r.comments_close_on : null;
    const url = capText(r.html_url, 600);
    return [
      {
        id: idFor(`${feed.id}:${url || title}`),
        title,
        summary: summarizeFeedText(body),
        url,
        published_at: new Date(r.publication_date).toISOString(),
        body,
        deadline: effective ?? comments,
        registerType,
      },
    ];
  });
}

/** The relevant entries of one source. Throws when it has no readable entry at all. */
export function parseRegulatory(text: string, feed: FeedDefinition, rules: RegulatoryRules): RawIntelItem[] {
  const source = rules.sources[feed.id];
  const entries =
    feed.format === 'cai'
      ? caiEntries(text, feed)
      : feed.format === 'federal-register'
        ? registerEntries(text, feed)
        : feedEntries(text, feed);
  if (entries.length === 0) throw new Error('No entry with a readable date was found');

  const byId = new Map<string, RawIntelItem>();
  // An entry from the future would stay on top of the feed forever.
  const latest = new Date(Date.now() + 2 * 86_400_000).toISOString();
  for (const entry of entries.sort((a, b) => b.published_at.localeCompare(a.published_at))) {
    if (byId.size >= MAX_CHANGES) break;
    if (byId.has(entry.id) || entry.published_at > latest) continue;
    const words = `${entry.title} ${entry.body}`;
    if (!isRelevant(words, rules)) continue;
    const jurisdictions =
      source.kind === 'law_firm' || !source.jurisdiction ? namedJurisdictions(words, rules) : [source.jurisdiction];
    if (jurisdictions.length === 0) continue;

    const isBill = feed.format === 'bills';
    const deadline = entry.deadline !== undefined ? entry.deadline : findDeadline(words, rules.deadline_words);
    const meta: Omit<ChangeMeta, 'first_seen' | 'action_title'> = {
      jurisdictions,
      type: classifyChange(
        {
          kind: source.kind,
          title: entry.title,
          text: words,
          published: entry.published_at,
          deadline,
          isBill,
          registerType: entry.registerType,
        },
        rules
      ),
      deadline,
      ...(feed.format === 'cai' ? { lang: 'fr' as const } : {}),
      ...(isBill && !/latest activity:/i.test(entry.summary) ? { stage_unknown: true } : {}),
    };
    byId.set(entry.id, {
      id: entry.id,
      item_type: 'regulation',
      source_id: feed.id,
      source_name: feed.name,
      title: entry.title,
      summary: entry.summary,
      url: allowedLink(entry.url, source.hosts),
      published_at: entry.published_at,
      updated_at: entry.published_at,
      cve_id: null,
      severity: 'INFO',
      vendors: [],
      products: [],
      is_kev: false,
      raw_json: meta as unknown as Record<string, unknown>,
    });
  }
  return [...byId.values()];
}
