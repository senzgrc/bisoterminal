/** Type, history and priority: AC6, AC7, AC11. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GET as DETAIL } from '@/app/api/cve/[id]/route';
import { IntelInspectorDrawer } from '@/components/terminal/IntelInspectorDrawer';
import { RegulatoryDetail } from '@/components/terminal/RegulatoryDetail';
import { SectorRadarPane } from '@/components/terminal/SectorRadarPane';
import { buildDashboardPayload } from '@/lib/dashboard';
import { getItemById } from '@/lib/db/repository';
import { summarizeFeedText } from '@/lib/ingest/feed-text';
import { parseRegulatory } from '@/lib/ingest/regulatory';
import { changeActions, matchingRule, type RegulatoryChange } from '@/lib/regulatory';
import * as fresh from './fresh-data.helpers';
import { feedDef, feedXml, jsonRequest, rules, seed, serve, stored, sync, visible, type Doc } from './regulatory-watch.helpers';

beforeEach(() => fresh.setUp());
afterEach(fresh.tearDown);

const classify = (source: string, title: string, text = '') => {
  const host = rules().sources[source].hosts[0];
  const [item] = parseRegulatory(feedXml([{ title, text, link: `https://www.${host}/x` }]), feedDef(source), rules());
  return item.raw_json as Doc;
};

describe('type', () => {
  it.each([
    ['osfi', 'Guideline on cyber risk', '', 'GUIDANCE'],
    ['osfi', 'Consultation on draft cybersecurity guidance', '', 'PROPOSED'],
    ['osfi', 'Company fined after a data breach', '', 'ENFORCEMENT'],
    ['osfi', 'Privacy rules adopted', '', 'ADOPTED'],
    ['osfi', 'The new privacy rules are now in force', '', 'IN FORCE'],
    ['osfi', 'Final rule on cybersecurity disclosure', '', 'FINAL RULE'],
    ['osfi', 'Cybersecurity annual report', '', 'NOTICE'],
    ['osler', 'Canada: fine imposed, privacy rule now in force', '', 'COMMENTARY'],
    ['parliament-bills', 'C-36 An Act on consumer privacy and personal information', 'Latest activity: Debate at second reading', 'PROPOSED'],
    ['parliament-bills', 'C-8 An Act respecting cyber security', 'Latest activity: Royal assent on June 15, 2026', 'ADOPTED'],
    ['parliament-bills', 'C-9 An Act on cyber security, coming into force', 'Latest activity: Royal assent', 'ADOPTED'],
    ['parliament-bills', 'C-10 An Act on cyber security in force', 'Latest activity: Second reading', 'PROPOSED'],
  ])('regulatory-watch-AC6 %s "%s" is %s %s', (source, title, text, type) => {
    expect(classify(source, title, text).type).toBe(type);
  });

  it.each([
    'The cybersecurity regulation is not yet in force',
    'The cybersecurity regulation will come into force next year',
    'The cybersecurity rule comes into force on March 1, 2027',
    'The cybersecurity rule takes effect on March 1, 2027',
    'The cybersecurity rule comes into force March 1, 2027',
    'The cybersecurity rule takes effect March 1, 2027',
  ])('regulatory-watch-AC6 never IN FORCE: %s', (title) => {
    expect(classify('osfi', title).type).not.toBe('IN FORCE');
  });
});

describe('history', () => {
  const link = 'https://www.parl.ca/legisinfo/en/bill/45-1/C-77';
  const bill = (title: string, activity: string, date: string) =>
    feedXml([{ title: `C-77 ${title} cyber security`, link, date, text: activity }]);
  const detail = async (id: string) => {
    const res = await DETAIL(jsonRequest(`/api/cve/${id}`), { params: Promise.resolve({ id }) });
    const { regulatory } = (await res.json()) as Doc;
    return visible(renderToStaticMarkup(React.createElement(RegulatoryDetail, regulatory)));
  };
  const f6 = () =>
    visible(
      renderToStaticMarkup(
        React.createElement(SectorRadarPane, { data: buildDashboardPayload(), activeTab: 'REGULATORS' } as never)
      )
    );
  let xml = '';
  const fetchNow = async (next: string, days: number) => {
    xml = next;
    vi.setSystemTime(fresh.NOW + days * fresh.DAY);
    await sync();
  };
  const bills = () => stored().filter((c) => c.source_id === 'parliament-bills');

  it('regulatory-watch-AC7 keeps one entry for a returning bill, marks real changes and shows old and new', async () => {
    serve((id) => (id === 'parliament-bills' ? xml : undefined));
    const long = 'Latest activity: Debate at second reading on December 1, 2026 in the House of Commons, at length';
    const first = bill('An Act on', long, 'Tue, 01 Dec 2026 10:00:00 GMT');
    await fetchNow(first, 0);
    await fetchNow(first, 1);
    expect(bills()).toHaveLength(1);
    expect(bills()[0].changed).toBeUndefined();
    expect(f6()).not.toContain('CHANGED');

    // A new activity date with a shorter text: the newest text wins.
    await fetchNow(bill('An Act on', 'Latest activity: Referred', 'Thu, 10 Dec 2026 10:00:00 GMT'), 2);
    expect(bills()).toHaveLength(1);
    expect(bills()[0]).toMatchObject({ summary: 'Latest activity: Referred', type: 'PROPOSED' });
    expect(bills()[0].changed?.at.slice(0, 10)).toBe('2026-12-28');
    expect(f6()).toContain('CHANGED 2026-12-28');

    await fetchNow(bill('An Act on', 'Latest activity: Royal assent', 'Wed, 16 Dec 2026 10:00:00 GMT'), 3);
    expect(bills()).toHaveLength(1);
    expect(bills()[0].changed?.type).toEqual({ from: 'PROPOSED', to: 'ADOPTED' });
    const seen = await detail(bills()[0].id);
    expect(seen).toContain('CHANGED 2026-12-29');
    expect(seen).toContain('PROPOSED → ADOPTED');
    // The drawer shows the newest text of the source.
    const drawer = React.createElement(IntelInspectorDrawer, { item: getItemById(bills()[0].id)!, sectorCode: 'FIN', onClose: () => {} });
    expect(visible(renderToStaticMarkup(drawer))).toContain('Latest activity: Royal assent');
  });

  it('regulatory-watch-AC7 shows the earlier and new deadline', async () => {
    const notice = (day: string) =>
      feedXml([{ title: 'Cybersecurity consultation', text: `Comments by ${day}`, link: 'https://www.osfi-bsif.gc.ca/en/k' }]);
    serve((id) => (id === 'osfi' ? xml : undefined));
    await fetchNow(notice('March 1, 2027'), 0);
    await fetchNow(notice('April 2, 2027'), 1);
    const own = stored().filter((c) => c.source_id === 'osfi');
    expect(own).toHaveLength(1);
    expect(own[0].changed?.deadline).toEqual({ from: '2027-03-01', to: '2027-04-02' });
    expect(await detail(own[0].id)).toContain('2027-03-01 → 2027-04-02');
  });

  it('regulatory-watch-AC7 says when the source states no stage, with the last activity date', async () => {
    serve((id) => (id === 'parliament-bills' ? bill('An Act on', '', 'Tue, 01 Dec 2026 10:00:00 GMT') : undefined));
    await sync();
    expect(await detail(bills()[0].id)).toMatch(/does not state the stage\. Last activity: 2026-12-01/);
  });
});

describe('priority and due date', () => {
  const inDays = (n: number) => new Date(fresh.NOW + n * fresh.DAY).toISOString().slice(0, 10);
  const cases: [string, number | null, string, string][] = [
    ['IN FORCE', 30, 'P0', inDays(30)],
    ['FINAL RULE', 0, 'P0', inDays(0)],
    ['ADOPTED', 31, 'P1', inDays(31)],
    ['IN FORCE', null, 'P1', inDays(30)],
    ['ADOPTED', -1, 'P1', inDays(30)],
    ['PROPOSED', 30, 'P1', inDays(30)],
    ['GUIDANCE', 31, 'P2', inDays(31)],
    ['PROPOSED', null, 'P2', inDays(90)],
    ['ENFORCEMENT', 5, 'P2', inDays(5)],
    ['COMMENTARY', null, 'P2', inDays(90)],
    ['NOTICE', -5, 'P2', inDays(90)],
  ];
  it.each(cases)('regulatory-watch-AC11 %s with a deadline in %s days is %s, due %s', (type, days, priority, due) => {
    seed([{ type, deadline: days === null ? null : inDays(days) }]);
    const [view] = buildDashboardPayload().regulatory!.changes;
    expect(view.priority).toBe(priority);
    expect(view.next_deadline).toBe(days === null || days < 0 ? null : inDays(days));
    const [action] = changeActions(stored(), rules(), Date.now());
    expect([action.priority, action.timeline]).toEqual([priority, `Due ${due}`]);
  });
});

describe('found in the first live run', () => {
  it.each([
    ['EDPB adopts opinion on personal data about criminal offences', 'The Board adopted its opinion.', 'GUIDANCE'],
    ['Lawful access legislation on personal information receives Royal Assent', 'Guidance will follow.', 'ADOPTED'],
    ['Privacy regulation now in force', 'It will take effect in two steps.', 'ADOPTED'],
  ])('regulatory-watch-AC6 the title decides first: %s', (title, text, type) => {
    expect(classify('osfi', title, text).type).toBe(type);
  });
  it('regulatory-watch-AC11 a date without "on" is a deadline', () => {
    expect(classify('osfi', 'The cybersecurity rule comes into force March 1, 2027').deadline).toBe('2027-03-01');
  });
  it('regulatory-watch-AC9 an OSFI change goes with the rule it names most', () => {
    const about = (title: string) =>
      matchingRule({ title, summary: '', jurisdictions: ['CANADA'] } as unknown as RegulatoryChange, rules())?.code;
    expect(about('OSFI expects faster post-quantum cryptography migration')).toBe('OSFI-B-13');
    expect(about('OSFI updates its Technology and Cyber Security Incident Reporting advisory')).toBe('OSFI-INCIDENT');
    expect(about('OSFI Guideline E-21 on operational resilience')).toBe('OSFI-E-21');
    expect(about('Parks Canada opens a trail')).toBeUndefined();
  });
});

describe('found in review', () => {
  it.each([
    'On 17 January 2027 the cybersecurity rule comes into force',
    'The cybersecurity rule takes effect in January 2027',
    'The cybersecurity rule comes into force in 2027',
    'The cybersecurity regulation enters into force on the twentieth day following its publication',
    'La loi sur la cybersécurité entrera en vigueur en mars 2027',
    'La règle de cybersécurité sera en vigueur le 1er mars 2027',
  ])('regulatory-watch-AC6 never IN FORCE before its date: %s', (title) => {
    expect(classify('osfi', title).type).toBe('ADOPTED');
  });
  it.each(['The cybersecurity rule came into force in January 2025', 'Privacy regulation in force since 17 January 2025'])(
    'regulatory-watch-AC6 stays IN FORCE after its date: %s',
    (title) => expect(classify('osfi', title).type).toBe('IN FORCE')
  );

  it('regulatory-watch-AC7 a later date-only update does not repeat the old type change', async () => {
    const link = 'https://www.parl.ca/legisinfo/en/bill/45-1/C-78';
    const at = async (days: number, activity: string, date: string) => {
      vi.setSystemTime(fresh.NOW + days * fresh.DAY);
      serve((id) => (id === 'parliament-bills' ? feedXml([{ title: 'C-78 cyber security', link, date, text: activity }]) : feedXml([])));
      await sync();
      return stored().find((c) => c.title.startsWith('C-78'))!.changed!;
    };
    await at(0, 'Latest activity: Second reading', '2026-12-20T00:00:00Z');
    expect(await at(1, 'Latest activity: Royal assent', '2026-12-26T00:00:00Z')).toMatchObject({ type: { from: 'PROPOSED', to: 'ADOPTED' } });
    const last = await at(2, 'Latest activity: Royal assent', '2026-12-27T00:00:00Z');
    expect(last.at).toBeTruthy();
    expect(last.type).toBeUndefined();
  });

  it('regulatory-watch-AC1 one source cannot replace another\'s entry, flood the store or post from the future', () => {
    const parse = (source: string, items: Doc[]) => parseRegulatory(feedXml(items as never), feedDef(source), rules());
    const same = { title: 'OSFI privacy notice in Canada', link: 'https://www.osfi-bsif.gc.ca/en/x' };
    expect(parse('osfi', [same])[0].id).not.toBe(parse('osler', [same])[0].id);
    const ahead = { ...same, link: `${same.link}/9999`, date: '2099-01-01T00:00:00Z' };
    expect(parse('osfi', [same, ahead])).toHaveLength(1);
    const many = Array.from({ length: 500 }, (_, i) => ({ ...same, link: `${same.link}/${i}` }));
    expect(parse('osfi', many)).toHaveLength(200);
  });

  it('regulatory-watch-AC4 unclosed script and comment openings are read in no time', () => {
    const start = performance.now();
    for (const opener of ['<script ', '<style ', '<!--', '<![CDATA[']) summarizeFeedText(opener.repeat(60_000));
    expect(performance.now() - start).toBeLessThan(500);
    expect(summarizeFeedText('<p>a<script>x</script><!-- y -->b</p>')).toBe('a b');
  });
});
