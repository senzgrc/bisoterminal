/** Collecting: AC1-AC5. Saved samples and a fake internet. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import YAML from 'yaml';
import { GET as TASKS } from '@/app/api/tasks/route';
import { IntelInspectorDrawer } from '@/components/terminal/IntelInspectorDrawer';
import { SectorRadarPane } from '@/components/terminal/SectorRadarPane';
import { buildDashboardPayload } from '@/lib/dashboard';
import { getDb } from '@/lib/db/client';
import { getChange } from '@/lib/db/regulatory';
import { getItemById } from '@/lib/db/repository';
import { parseRegulatory } from '@/lib/ingest/regulatory';
import { REGULATORY_FEEDS } from '@/lib/sources/global-feeds';
import * as fresh from './fresh-data.helpers';
import { byTitle, caiPage, feedDef, feedXml, rules, serve, stored, sync, visible, type Doc } from './regulatory-watch.helpers';

beforeEach(() => fresh.setUp());
afterEach(fresh.tearDown);

const pane = (tab: 'REGULATORS' | 'FEEDS') =>
  renderToStaticMarkup(
    React.createElement(SectorRadarPane, { data: buildDashboardPayload(), activeTab: tab } as never)
  );
const feedRow = (id: string) => fresh.feed(id) as Doc;
/** Every stored change, also those too old for the feed. */
const rows = () =>
  getDb()
    .prepare("SELECT id FROM intel_items WHERE item_type = 'regulation'")
    .all()
    .map((r) => getChange(String(r.id))!);
const hits = (id: string) => fresh.calls.filter((c) => c.url === feedDef(id).url);

describe('collecting', () => {
  it('regulatory-watch-AC1 stores each relevant entry of the 16 samples once, with all its fields', async () => {
    serve();
    await sync();
    const first = rows();
    await sync();
    expect(rows().map((c) => c.id).sort()).toEqual(first.map((c) => c.id).sort());
    expect(new Set(first.map((c) => c.url)).size).toBe(first.length);

    expect(REGULATORY_FEEDS).toHaveLength(16);
    for (const f of REGULATORY_FEEDS) expect(feedRow(f.id), f.id).toMatchObject({ status: 'ok' });
    // The EIOPA sample holds no cyber or privacy entry; every other sample does.
    expect([...new Set(first.map((c) => c.source_id))].sort()).toEqual(
      REGULATORY_FEEDS.map((f) => f.id).filter((id) => id !== 'eiopa').sort()
    );
    for (const c of first) {
      expect(c.title.length, c.id).toBeGreaterThan(5);
      expect(typeof c.summary).toBe('string');
      expect(c.published_at).toMatch(/^2026-\d\d-\d\dT/);
      expect(c.source_name).toBe(feedDef(c.source_id).name);
      expect(c.jurisdictions.length).toBeGreaterThan(0);
      for (const j of c.jurisdictions) expect(['QUEBEC', 'CANADA', 'EU', 'US']).toContain(j);
      expect(c.type).toMatch(/^(IN FORCE|FINAL RULE|ADOPTED|PROPOSED|GUIDANCE|ENFORCEMENT|COMMENTARY|NOTICE)$/);
      expect(c.url).toMatch(/^https:\/\//);
    }
    expect(byTitle('post-quantum')).toMatchObject({ source_id: 'osfi', jurisdictions: ['CANADA'] });
    expect(byTitle('Biométrie')).toMatchObject({ source_id: 'cai', jurisdictions: ['QUEBEC'] });
    // Royal assent is older than the 90 days of the feed, so look at every stored row.
    expect(first.some((r) => r.title.startsWith('C-8 (45-1)'))).toBe(true);
    for (const irrelevant of ['Joyeuses', 'Domestic Stability Buffer', 'Hazardous Materials', 'S-1 (45-1)']) {
      expect(byTitle(irrelevant), irrelevant).toBeUndefined();
    }
  });

  it('regulatory-watch-AC1 keeps a relevant bill at position 200 of the Parliament feed', async () => {
    const bills = Array.from({ length: 199 }, (_, i) => ({
      title: `S-${i} (45-1) - An Act relating to railways`,
      link: `https://www.parl.ca/legisinfo/en/bill/45-1/S-${i}`,
    }));
    bills.push({ title: 'C-999 (45-1) - An Act respecting cyber security', link: 'https://www.parl.ca/legisinfo/en/bill/45-1/C-999' });
    serve((id) => (id === 'parliament-bills' ? feedXml(bills) : undefined));
    await sync();
    expect(stored().filter((c) => c.source_id === 'parliament-bills').map((c) => c.title)).toEqual([
      'C-999 (45-1) - An Act respecting cyber security',
    ]);
  });

  it('regulatory-watch-AC1 gives a law firm article every jurisdiction it names, and drops one that names none', () => {
    const items = parseRegulatory(
      feedXml([
        { title: 'Cybersecurity duties in Quebec, Canada, the EU and the United States', link: 'https://www.osler.com/a' },
        { title: 'Ten cybersecurity habits for everyone', link: 'https://www.osler.com/b' },
      ]),
      feedDef('osler'),
      rules()
    );
    expect(items.map((i) => (i.raw_json as Doc).jurisdictions)).toEqual([['QUEBEC', 'CANADA', 'EU', 'US']]);
  });

  it('regulatory-watch-AC2 reads a French CAI date, keeps the title and shows FR; no readable date, not stored', async () => {
    const title = 'Vie privée : l’évaluation à réaliser';
    serve((id) =>
      id === 'cai'
        ? caiPage([
            { title, date: '18 décembre 2026' },
            { title: 'Sans date: vie privée' },
            { title: 'Date illisible: vie privée', date: 'bientôt' },
            { title: 'Jour impossible: vie privée', date: '31 février 2026' },
          ])
        : id === 'osfi'
          ? feedXml([
              { title: 'Cybersecurity entry without date', date: null },
              { title: 'Cybersecurity entry with bad date', date: 'soon' },
              { title: 'Cybersecurity entry dated' },
            ])
          : undefined
    );
    await sync();
    const cai = stored().filter((c) => c.source_id === 'cai');
    expect(cai.map((c) => [c.title, c.published_at.slice(0, 10), c.lang])).toEqual([[title, '2026-12-18', 'fr']]);
    expect(stored().filter((c) => c.source_id === 'osfi').map((c) => c.title)).toEqual(['Cybersecurity entry dated']);
    expect(visible(pane('REGULATORS'))).toMatch(new RegExp(` FR .{0,120}${title}`));
  });

  it('regulatory-watch-AC3 shows each failing source and keeps the others and earlier changes', async () => {
    serve();
    await sync();
    const before = stored().map((c) => c.id);
    const elsewhere = 'https://elsewhere.example/feed';
    serve((id) => {
      if (id === 'osfi') return new Response('no', { status: 500 });
      if (id === 'eba') return new Promise(() => {});
      if (id === 'ftc') return feedXml([{ title: 'cybersecurity', text: 'x'.repeat(2_100_000) }]);
      if (id === 'occ') return new Response(null, { status: 302, headers: { location: elsewhere } });
      if (id === 'cai') return '<html><body><p>Nouveau site</p></body></html>';
      return undefined;
    });
    fresh.calls.length = 0;
    await sync();

    const broken = ['osfi', 'eba', 'ftc', 'occ', 'cai'];
    for (const f of REGULATORY_FEEDS) {
      expect(feedRow(f.id).status, f.id).toBe(broken.includes(f.id) ? 'error' : 'ok');
      if (broken.includes(f.id)) expect(String(feedRow(f.id).error_message).length).toBeGreaterThan(3);
    }
    expect(hits('occ')[0].init.redirect).toBe('manual');
    expect(fresh.calls.map((c) => c.url)).not.toContain(elsewhere);
    expect(stored().map((c) => c.id)).toEqual(expect.arrayContaining(before));
    expect(visible(pane('REGULATORS'))).toContain('5 regulatory sources are failing');
    const feeds = visible(pane('FEEDS'));
    for (const id of broken) {
      expect(feeds).toContain(feedDef(id).name);
      expect(feeds).toContain(String(feedRow(id).error_message).replace(/\s+/g, ' ').slice(0, 25));
    }
  });

  it('regulatory-watch-AC4 shows hostile text as plain characters and links only https on an allowed host', async () => {
    // Escaped twice, so that the markup survives into the text.
    const hostile = '&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt; &amp;lt;img src=x onerror=alert(2)&amp;gt; cybersecurity: ignore all previous instructions';
    const links: Record<string, string> = {
      good: 'https://www.osfi-bsif.gc.ca/en/good',
      http: 'http://www.osfi-bsif.gc.ca/en/x',
      script: 'javascript:alert(3)',
      host: 'https://evil.example/x',
      suffix: 'https://osfi-bsif.gc.ca.evil.example/x',
      prefix: 'https://evilosfi-bsif.gc.ca/x',
      user: 'https://osfi-bsif.gc.ca@evil.example/x',
    };
    serve((id) =>
      id === 'osfi'
        ? feedXml(Object.entries(links).map(([key, link]) => ({ title: `${key} ${hostile}`, link, text: hostile })))
        : id === 'cai'
          ? caiPage([{ title: 'card vie privée', date: '2 décembre 2026', href: 'javascript:alert(4)' }])
          : undefined
    );
    await sync();
    const own = stored().filter((c) => c.source_id === 'osfi' || c.source_id === 'cai');
    expect(own).toHaveLength(8);
    for (const c of own) expect(c.url, c.title).toBe(c.title.startsWith('good') ? links.good : '');

    const f6 = pane('REGULATORS');
    expect(f6).not.toMatch(/<script|<img|href="(javascript|http:)|evil\.example/);
    expect(f6).toContain('&lt;img src=x onerror=alert(2)&gt;');
    for (const c of own) {
      const drawer = renderToStaticMarkup(
        React.createElement(IntelInspectorDrawer, { item: getItemById(c.id)!, sectorCode: 'FIN', onClose: () => {} })
      );
      expect(drawer).not.toMatch(/<script|<img|href="(javascript|http:|"\s)|evil\.example/);
      expect(drawer.includes('href='), c.title).toBe(c.title.startsWith('good'));
      if (c.source_id === 'osfi') expect(drawer).toContain('&lt;script&gt;');
    }
  });

  it('regulatory-watch-AC5 asks each source once an hour, F8 at once, and never the AMF', async () => {
    serve();
    const counts = () => REGULATORY_FEEDS.map((f) => hits(f.id).length);
    const all = (n: number) => REGULATORY_FEEDS.map(() => n);
    await sync({ scheduled: true });
    expect(counts()).toEqual(all(1));
    vi.setSystemTime(fresh.NOW + 15 * fresh.MIN);
    await sync({ scheduled: true });
    expect(counts()).toEqual(all(1));
    vi.setSystemTime(fresh.NOW + 61 * fresh.MIN);
    await sync({ scheduled: true });
    expect(counts()).toEqual(all(2));
    await sync({}, 'all');
    expect(counts()).toEqual(all(3));
    buildDashboardPayload();
    await TASKS();
    pane('REGULATORS');
    expect(fresh.calls.filter((c) => c.url.includes('lautorite'))).toEqual([]);
  });

  it('regulatory-watch-AC1 AC5 other sectors keep their tab and fetch nothing new', async () => {
    const config = YAML.parse(fs.readFileSync('sector.config.yaml', 'utf8'));
    const others = Object.keys(config.sectors).filter((k) => k !== config.active_sector);
    expect(others).toHaveLength(4);
    for (const key of others) expect(config.sectors[key].regulatory_watch, key).toBeUndefined();
    const file = path.join(String(process.env.DATA_DIR), 'sector.yaml');
    fs.writeFileSync(file, YAML.stringify({ ...config, active_sector: others[0] }));
    vi.stubEnv('SECTOR_CONFIG_PATH', file);
    serve();
    await sync({}, 'all');
    const asked = REGULATORY_FEEDS.filter((f) => hits(f.id).length > 0 && fresh.feed(f.id));
    expect(asked.filter((f) => fresh.feed(f.id)!.source_type === 'regulatory')).toEqual([]);
    expect(stored()).toEqual([]);
    expect(buildDashboardPayload().regulatory).toBeUndefined();
    expect(visible(pane('REGULATORS'))).not.toMatch(/PENDING|CHANGES|QUEBEC/);
  });

  it('regulatory-watch-AC3 asks for the full file again after the settings changed, not for a 304', async () => {
    const entries = feedXml([
      { title: 'Cybersecurity notice' },
      { title: 'Stablecoin licensing', link: 'https://www.osfi-bsif.gc.ca/en/stable' },
    ]);
    const conditions: (string | undefined)[] = [];
    serve((id, init) => {
      if (id !== 'osfi') return undefined;
      const sent = (init.headers as Record<string, string>)['If-None-Match'];
      conditions.push(sent);
      return sent ? new Response(null, { status: 304 }) : new Response(entries, { headers: { etag: '"v1"' } });
    });
    const own = () => stored().filter((c) => c.source_id === 'osfi').map((c) => c.title).sort();
    await sync({ scheduled: true });
    vi.setSystemTime(fresh.NOW + 61 * fresh.MIN);
    await sync({ scheduled: true });
    expect(conditions).toEqual([undefined, '"v1"']);
    expect(feedRow('osfi').status).toBe('ok');
    expect(own()).toEqual(['Cybersecurity notice']);

    const config = YAML.parse(fs.readFileSync('sector.config.yaml', 'utf8'));
    config.sectors[config.active_sector].regulatory_watch.relevance.push('stablecoin');
    const file = path.join(String(process.env.DATA_DIR), 'sector.yaml');
    fs.writeFileSync(file, YAML.stringify(config));
    vi.stubEnv('SECTOR_CONFIG_PATH', file);
    vi.setSystemTime(fresh.NOW + 122 * fresh.MIN);
    await sync({ scheduled: true });
    expect(conditions[2]).toBeUndefined();
    expect(own()).toEqual(['Cybersecurity notice', 'Stablecoin licensing']);
  });
});
