/** F6 REGULATORS and the Canada lists: AC8-AC10, AC19. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GET as DARK } from '@/app/api/dark/route';
import { DarkDeskView } from '@/components/terminal/DarkDeskView';
import { DarkRadarTab } from '@/components/terminal/DarkRadarTab';
import { RegulatoryWatch } from '@/components/terminal/RegulatoryWatch';
import { SectorRadarPane } from '@/components/terminal/SectorRadarPane';
import { buildDashboardPayload } from '@/lib/dashboard';
import * as fresh from './fresh-data.helpers';
import { addThreats, button, elements, jsonRequest, seed, textOf, threat, visible, type Doc } from './regulatory-watch.helpers';
import { runInStore, type Store } from './search-suggestions.react';

vi.mock('react', async (importOriginal) =>
  (await import('./search-suggestions.react')).patchReact(await importOriginal())
);

beforeEach(() => fresh.setUp());
afterEach(fresh.tearDown);

const filtered: string[] = [];
/** F6 as the user sees it, with its filter buttons. */
function f6() {
  const data = buildDashboardPayload();
  const pane = SectorRadarPane({ data, activeTab: 'REGULATORS', onFilterByRegulator: (c: string) => filtered.push(c), onInspectId: () => {} } as never);
  const watch = elements(pane).find((e) => e.type === RegulatoryWatch)!;
  const store: Store = { slots: [], index: 0, pending: [] };
  const tree = () => runInStore(store, () => RegulatoryWatch(watch.props as never));
  return {
    data,
    renderCards: watch.props.renderCards as (r: unknown[]) => React.ReactElement<Doc>[],
    html: () => renderToStaticMarkup(tree()),
    text: () => visible(renderToStaticMarkup(tree())),
    filter: (name: string) => button(tree(), new RegExp(`^${name} \\d`)).props.onClick(),
    count: (name: string) => Number(textOf(button(tree(), new RegExp(`^${name} \\d`))).split(' ')[1]),
  };
}
const daysAgo = (n: number) => new Date(Date.now() - n * fresh.DAY).toISOString();

describe('F6', () => {
  it('regulatory-watch-AC8 shows the feed above the rules, with filters, counts and full rows', () => {
    seed([
      { title: 'Quebec entry here', jurisdictions: ['QUEBEC'], type: 'PROPOSED', deadline: '2027-01-10', source_name: 'CAI (Quebec, Law 25)', published: daysAgo(3) },
      { title: 'Canada entry here', jurisdictions: ['CANADA'], published: daysAgo(2) },
      { title: 'Europe and US entry here', jurisdictions: ['EU', 'US'], published: daysAgo(1) },
    ]);
    const view = f6();
    const all = view.text();
    expect(['ALL', 'QUEBEC', 'CANADA', 'EU', 'US'].map(view.count)).toEqual([3, 1, 1, 1, 1]);
    expect(all.indexOf('Europe and US entry')).toBeLessThan(all.indexOf('Canada entry'));
    expect(all.indexOf('Canada entry')).toBeLessThan(all.indexOf('Quebec entry'));
    expect(all.indexOf('Quebec entry')).toBeLessThan(all.indexOf('RULES'));
    expect(all).toMatch(/P1 PROPOSED QUEBEC CAI \(Quebec, Law 25\) 3d\S* ago DEADLINE 2027-01-10 Quebec entry here/);
    // Titles wrap: nothing that cuts or keeps them on one line.
    for (const cls of view.html().match(/<button[^>]*class="[^"]*"[^>]*>[^<]*entry here/g)!) {
      expect(cls).not.toMatch(/truncate|whitespace-nowrap/);
    }

    view.filter('QUEBEC');
    const quebec = view.text();
    expect(quebec).toContain('Quebec entry');
    expect(quebec).not.toMatch(/Canada entry|Europe and US entry|OSFI-INCIDENT|C-8|EU-OMNIBUS/);
    expect(quebec).toContain('LAW-25');
    view.filter('EU');
    expect(view.text()).toContain('Europe and US entry');
    expect(view.text()).toContain('EU-OMNIBUS');
    expect(view.text()).not.toMatch(/Quebec entry|LAW-25/);
    view.filter('ALL');
    expect(view.text()).toContain('Canada entry');
  });

  it('regulatory-watch-AC8 holds 90 days plus older ones with a deadline ahead, newest first, 60 at most', () => {
    seed([
      { title: 'too old', published: daysAgo(91) },
      { title: 'old but still due', published: daysAgo(200), deadline: '2027-03-01' },
      { title: 'old and past', published: daysAgo(200), deadline: '2026-12-01' },
      { title: 'recent enough', published: daysAgo(89) },
    ]);
    expect(f6().data.regulatory!.changes.map((c) => c.title)).toEqual(['recent enough', 'old but still due']);
    seed(Array.from({ length: 65 }, (_, i) => ({ title: `bulk ${i}`, published: daysAgo(1 + i / 100) })));
    const { changes } = f6().data.regulatory!;
    expect(changes).toHaveLength(60);
    expect(changes.map((c) => c.title).slice(0, 2)).toEqual(['bulk 0', 'bulk 1']);
  });

  it('regulatory-watch-AC9 says so when empty, names F8 SYNC only before any sync, and keeps the rules', () => {
    const never = f6().text();
    expect(never).toMatch(/No change is stored yet\. Press F8 SYNC/);
    expect(never).toContain('LAW-25');
    seed([{ title: 'Canada only' }]);
    const view = f6();
    view.filter('US');
    expect(view.text()).toContain('No ');
    expect(view.text()).toMatch(/No (stored )?change/);
    expect(view.text()).not.toContain('Canada only');
  });

  it('regulatory-watch-AC9 after a sync with nothing to show, F8 is not asked for', async () => {
    fresh.setRoute((url) => (url.includes('osfi') ? '<rss><channel><item><title>Weather</title><pubDate>Tue, 15 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>' : new Response('no', { status: 500 })));
    const { runSync } = await import('@/lib/ingest/orchestrator');
    await fresh.settle(runSync('rss'));
    const text = f6().text();
    expect(text).toContain('No stored change to show.');
    expect(text).not.toContain('F8');
    expect(text).toContain('LAW-25');
  });

  it('regulatory-watch-AC10 shows the verified rules, the pending entries apart and the cards unchanged', () => {
    const view = f6();
    const text = view.text();
    const part = (from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from) + 1));
    const amf = part(' AMF IN FORCE', 'OSFI-INCIDENT');
    for (const fact of ['since 2025-04-23', 'secondary source', '24 hours of the internal report to officers or managers', 'every 3 days', 'within 30 days of the resolution notice']) {
      expect(amf).toContain(fact);
    }
    const osfi = part('OSFI-INCIDENT IN FORCE', 'LAW-25');
    expect(osfi).toContain('since 2021-08-13');
    expect(osfi).toMatch(/24 hours, or sooner/);
    const law = part('LAW-25 IN FORCE', 'OSFI-B-13');
    expect(law).toContain('promptly');
    expect(law).toContain('no fixed number of hours');
    const guidelines = part('OSFI-B-13', 'PENDING (NOT IN FORCE)');
    expect(guidelines).toContain('OSFI-E-21');
    expect(guidelines.replace(/checked \S+/g, '')).not.toMatch(/\d{4}-\d\d-\d\d/);
    const rules = view.data.regulatory!.rules;
    for (const r of [...rules, ...view.data.regulatory!.pending]) {
      expect(text).toContain(`checked ${r.checked}`);
      expect(r.checked).toMatch(/^2026-\d\d-\d\d$/);
      expect(text).toContain(r.source.name);
    }
    const pending = part('PENDING (NOT IN FORCE)', 'REGULATIONS AND MATCHED THREATS');
    expect(pending).toMatch(/Royal assent 2026-06-15; critical systems part not confirmed in force/);
    expect(pending).toMatch(/C-36 Second reading; not law/);
    expect(pending).toMatch(/EU-OMNIBUS Not adopted/);
    expect(pending.slice(pending.indexOf('C-8'), pending.indexOf('C-36'))).toContain('secondary source');
    expect(pending.slice(pending.indexOf('EU-OMNIBUS'))).toContain('secondary source');

    const cards = view.data.regulators;
    expect(cards.map((c) => c.code)).toEqual(['NYDFS-500', 'NAIC-668', 'SEC-8K', 'GLBA', 'PCI-DSS', 'SOX-ITGC', 'DORA']);
    for (const c of cards) {
      expect(text).toContain(`${c.code} ${c.name} CLOCK: ${c.reporting_window}`);
      expect(text).toContain(`MATCHED: ${c.match_count}`);
    }
    view.renderCards(cards).forEach((card) => card.props.onClick());
    expect(filtered.splice(0)).toEqual(cards.map((c) => c.code));
  });
});

describe('Canadian victims', () => {
  const leak = (id: string, country: string | null, over: Doc = {}) =>
    threat(id, { item_type: 'dark_leak', title: `Victim ${id}`, dark_country: country, ...over });
  /** 170 strong leaks elsewhere and one weak old Canadian one, past every list limit. */
  const crowd = (withCanada = true) =>
    addThreats([
      ...Array.from({ length: 170 }, (_, i) => leak(`US${i}`, 'US', { summary: 'insurance bank ransomware extortion', dark_sector: 'Financial' })),
      ...(withCanada ? [leak('NORTH', 'CA', { published_at: '2026-01-01T00:00:00.000Z' })] : []),
      leak('NOWHERE1', null),
      leak('NOWHERE2', null),
    ]);
  const props = { sectorCode: 'FIN', sectorName: 'Financial', onCloseToGrid: () => {}, onSelectItem: () => {} };

  function tab() {
    const data = buildDashboardPayload();
    const store: Store = { slots: [], index: 0, pending: [] };
    const tree = () =>
      runInStore(store, () =>
        DarkRadarTab({ leaks: data.dark_leaks ?? [], caLeaks: data.ca_leaks, withoutCountry: data.leaks_without_country, sectorCode: 'FIN', onInspectId: () => {} } as never)
      );
    button(tree(), /^CANADA$/).props.onClick();
    return { data, text: visible(renderToStaticMarkup(tree())) };
  }
  async function desk() {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => DARK(jsonRequest(url))));
    const store: Store = { slots: [], index: 0, pending: [] };
    const tree = () => runInStore(store, () => DarkDeskView(props));
    tree();
    await vi.advanceTimersByTimeAsync(50);
    button(tree(), /^CANADA$/).props.onClick();
    return visible(renderToStaticMarkup(tree()));
  }

  it('regulatory-watch-AC19 CANADA in the DARK tab and DARK DESK lists every CA leak and nothing else', async () => {
    crowd();
    const radar = tab();
    expect(radar.data.dark_leaks!.map((l) => l.id)).not.toContain('NORTH');
    expect(radar.data.ca_leaks!.map((l) => l.id)).toEqual(['NORTH']);
    expect(radar.text).toContain('Victim NORTH');
    expect(radar.text).not.toMatch(/Victim (US|NOWHERE)/);
    const full = await desk();
    expect(full).toContain('Victim NORTH');
    expect(full).not.toMatch(/Victim (US|NOWHERE)/);
  });

  it('regulatory-watch-AC19 with no CA leak, both say so and count the leaks without a country', async () => {
    crowd(false);
    const said = /No stored leak has country CA\. 2 leaks have no known country\./;
    expect(tab().text).toMatch(said);
    expect(await desk()).toMatch(said);
  });
});
