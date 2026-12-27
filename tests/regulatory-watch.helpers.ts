/** Shared by the regulatory-watch tests: saved samples, synthetic sources and stored changes. */
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { NextRequest } from 'next/server';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { listChanges, saveChanges } from '@/lib/db/regulatory';
import { upsertIntelItems } from '@/lib/db/repository';
import { runSync } from '@/lib/ingest/orchestrator';
import type { RegulatoryChange } from '@/lib/regulatory';
import { REGULATORY_FEEDS } from '@/lib/sources/global-feeds';
import type { RawIntelItem } from '@/lib/types';
import * as fresh from './fresh-data.helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Doc = Record<string, any>;

export const rules = () => loadSectorConfig().regulatory_watch!;
export const feedDef = (id: string) => REGULATORY_FEEDS.find((f) => f.id === id)!;

const FIXTURES = path.join(process.cwd(), 'tests/fixtures/regulatory');
export const fixture = (id: string) =>
  fs.readFileSync(path.join(FIXTURES, fs.readdirSync(FIXTURES).find((n) => n.split('.')[0] === id)!), 'utf8');

/** Each regulatory source answers with its saved sample unless the test gives its own answer. */
export function serve(own: (id: string, init: RequestInit) => unknown = () => undefined) {
  fresh.setRoute((url, init) => {
    const feed = REGULATORY_FEEDS.find((f) => f.url === url);
    if (!feed) return undefined;
    return (own(feed.id, init) as string | Response | undefined) ?? fixture(feed.id);
  });
}

export const sync = (options: Parameters<typeof runSync>[1] = {}, scope: Parameters<typeof runSync>[0] = 'rss') =>
  fresh.settle(runSync(scope, options));

export interface Entry {
  title: string;
  link?: string;
  date?: string | null;
  text?: string;
}
const DATE = 'Tue, 15 Dec 2026 10:00:00 GMT';
export const feedXml = (entries: Entry[]) =>
  `<rss><channel>${entries
    .map(
      (e, i) =>
        `<item><title>${e.title}</title><link>${e.link ?? `https://www.osfi-bsif.gc.ca/en/n/${i}`}</link>` +
        `${e.date === null ? '' : `<pubDate>${e.date ?? DATE}</pubDate>`}<description>${e.text ?? ''}</description></item>`
    )
    .join('')}</channel></rss>`;

export const caiPage = (cards: { title: string; date?: string; href?: string; text?: string }[]) =>
  `<html><body>${cards
    .map(
      (c, i) =>
        `<div class="elements-cards-actuality"><a href="${c.href ?? `https://www.cai.gouv.qc.ca/actualites/n${i}`}" class="cards-actuality-link"></a>` +
        `${c.date === undefined ? '' : `<div class="date">${c.date}</div>`}<h3 class="title">${c.title}</h3>` +
        `<div class="description"><p>${c.text ?? 'Protection des renseignements personnels.'}</p></div></div>`
    )
    .join('')}</body></html>`;

let serial = 0;
export interface Seed {
  id?: string;
  title?: string;
  summary?: string;
  type?: string;
  jurisdictions?: string[];
  deadline?: string | null;
  published?: string;
  source_name?: string;
  url?: string;
}
export function rawChange(s: Seed = {}): RawIntelItem {
  const n = ++serial;
  const id = s.id ?? `REG-${n.toString(16).toUpperCase().padStart(14, '0')}`;
  const published = s.published ?? new Date(Date.now() - 86_400_000).toISOString();
  return {
    id,
    item_type: 'regulation',
    source_id: 'osfi',
    source_name: s.source_name ?? 'OSFI',
    title: s.title ?? `Change number ${n}`,
    summary: s.summary ?? '',
    url: s.url ?? `https://www.osfi-bsif.gc.ca/en/c/${id}`,
    published_at: published,
    updated_at: published,
    raw_json: {
      jurisdictions: s.jurisdictions ?? ['CANADA'],
      type: s.type ?? 'GUIDANCE',
      deadline: s.deadline ?? null,
    },
  };
}
/** Stores changes as a sync would, `firstSeen` days ago. */
export function seed(list: Seed[], firstSeenDaysAgo = 0): RawIntelItem[] {
  const items = list.map(rawChange);
  saveChanges(items, undefined, undefined, new Date(Date.now() - firstSeenDaysAgo * 86_400_000).toISOString());
  return items;
}
export const stored = (): RegulatoryChange[] => listChanges();
export const byTitle = (part: string) => stored().find((c) => c.title.includes(part));

export function threat(id: string, over: Partial<RawIntelItem> = {}): RawIntelItem {
  const at = new Date(Date.now() - 3_600_000).toISOString();
  return {
    id,
    item_type: 'news',
    source_id: 'qq',
    source_name: 'Qq',
    title: `Qq title ${id}`,
    summary: '',
    url: 'https://example.test/x',
    published_at: at,
    updated_at: at,
    ...over,
  };
}
export function addThreats(list: RawIntelItem[]) {
  const config = loadSectorConfig();
  upsertIntelItems(list, config.profile, config.configHash);
}

export const jsonRequest = (url: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
  new NextRequest(`http://localhost:3000${url}`, {
    method,
    headers: { host: 'localhost:3000', 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

export function elements(node: unknown): React.ReactElement<Doc>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!React.isValidElement(node)) return [];
  const el = node as React.ReactElement<Doc>;
  return [el, ...elements(el.props.children)];
}
export const textOf = (node: unknown): string =>
  Array.isArray(node)
    ? node.map(textOf).join('')
    : typeof node === 'string' || typeof node === 'number'
      ? String(node)
      : React.isValidElement(node)
        ? textOf((node.props as Doc).children)
        : '';
export const button = (tree: unknown, label: RegExp) =>
  elements(tree).find((e) => e.type === 'button' && label.test(textOf(e)))!;
/** Visible text of static markup. */
export const visible = (html: string) =>
  html.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
