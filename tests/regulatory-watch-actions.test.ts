/** Suggested actions: AC12-AC14, through the tasks route. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GET as DETAIL } from '@/app/api/cve/[id]/route';
import { GET, POST } from '@/app/api/tasks/route';
import { SectorRadarPane } from '@/components/terminal/SectorRadarPane';
import { generateDeterministicBrief } from '@/lib/brief/deterministic-brief';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { buildDashboardPayload } from '@/lib/dashboard';
import { getAllIntelItems, saveBrief } from '@/lib/db/repository';
import type { BisoBrief, BriefActionItem } from '@/lib/types';
import * as fresh from './fresh-data.helpers';
import { addThreats, jsonRequest, seed, stored, threat, type Doc, type Seed } from './regulatory-watch.helpers';

beforeEach(() => fresh.setUp());
afterEach(fresh.tearDown);

const inDays = (n: number) => new Date(Date.now() + n * fresh.DAY).toISOString().slice(0, 10);
const suggestions = async () => ((await (await GET()).json()) as Doc).suggestions as BriefActionItem[];
const regulatory = async () => (await suggestions()).filter((s) => s.related_ids.some((id) => id.startsWith('REG-')));
const monthly = async () => (await suggestions()).filter((s) => s.action.includes('lautorite.qc.ca'));
const about = async (title: string) => (await regulatory()).filter((s) => s.action.includes(title));
const handle = (kind: 'accept' | 'dismiss', action: BriefActionItem) =>
  POST(jsonRequest('/api/tasks', { kind, action }));
const now = (days: number) => vi.setSystemTime(fresh.NOW + days * fresh.DAY);

const many: Seed[] = [
  { title: 'P2 notice', type: 'NOTICE' },
  { title: 'P1 US', type: 'IN FORCE', jurisdictions: ['US'] },
  { title: 'P1 EU', type: 'IN FORCE', jurisdictions: ['EU'] },
  { title: 'P1 CANADA', type: 'IN FORCE', jurisdictions: ['CANADA'] },
  { title: 'P1 QUEBEC', type: 'IN FORCE', jurisdictions: ['QUEBEC'] },
  { title: 'P0 later', type: 'ADOPTED', deadline: '2027-01-20', jurisdictions: ['QUEBEC'] },
  { title: 'P0 sooner', type: 'ADOPTED', deadline: '2027-01-05', jurisdictions: ['US'] },
];

describe('suggested actions', () => {
  it('regulatory-watch-AC12 suggests at most 5, by priority, deadline, then place, with owner, due date and link', async () => {
    seed(many);
    const list = await regulatory();
    expect(list.map((s) => s.action.match(/"(.*)"/)![1])).toEqual([
      'P0 sooner', 'P0 later', 'P1 QUEBEC', 'P1 CANADA', 'P1 EU',
    ]);
    for (const s of list) {
      expect(s.priority).toMatch(/^P[012]$/);
      expect(s.owner.length).toBeGreaterThan(2);
      expect(s.timeline).toMatch(/^Due \d{4}-\d\d-\d\d$/);
      expect(s.action).not.toMatch(/\bP[012]\b(?!")(?=[^"]*$)|days left/);
    }
    // The link names the change, and the route that opens it answers.
    const id = list[0].related_ids[0];
    expect(stored().find((c) => c.id === id)?.title).toBe('P0 sooner');
    const res = await DETAIL(jsonRequest(`/api/cve/${id}`), { params: Promise.resolve({ id }) });
    expect(((await res.json()) as Doc).regulatory.change.title).toBe('P0 sooner');
  });

  it('regulatory-watch-AC12 only first seen in 30 days or with a deadline ahead, among those the feed may show', async () => {
    seed([{ title: 'seen long ago', type: 'IN FORCE' }], 31);
    seed([{ title: 'old but due', type: 'IN FORCE', deadline: '2027-06-01', published: '2026-01-01T00:00:00.000Z' }], 31);
    seed([{ title: 'seen lately', type: 'IN FORCE' }], 29);
    seed([{ title: 'published long ago', type: 'IN FORCE', published: '2026-01-01T00:00:00.000Z' }]);
    expect((await regulatory()).map((s) => s.action.match(/"(.*)"/)![1]).sort()).toEqual(['old but due', 'seen lately']);
  });

  it('regulatory-watch-AC12 they stay when the current brief is an imported AI brief', async () => {
    seed(many);
    const config = loadSectorConfig();
    const own = { priority: 'P1', action: 'Imported action', owner: 'BISO', timeline: 'Now', related_ids: [] };
    saveBrief({
      ...generateDeterministicBrief([], config),
      id: 'imported',
      provider: 'imported' as BisoBrief['provider'],
      top_actions: [own as BriefActionItem],
    });
    expect((await suggestions()).map((s) => s.action)).toContain('Imported action');
    expect(await regulatory()).toHaveLength(5);
  });

  it('regulatory-watch-AC12 the free brief adds at most 2, P0 or P1, and keeps its other actions', () => {
    addThreats([
      threat('CVE-2026-1111', { item_type: 'cve', cve_id: 'CVE-2026-1111', is_kev: true, kev_due_date: inDays(3), severity: 'CRITICAL' }),
    ]);
    const config = loadSectorConfig();
    const without = generateDeterministicBrief(getAllIntelItems(), config, Date.now()).top_actions;
    seed(many);
    const with_ = generateDeterministicBrief(getAllIntelItems(), config, Date.now(), stored()).top_actions;
    expect(without.length).toBeGreaterThan(0);
    expect(with_.slice(0, without.length)).toEqual(without);
    const added = with_.slice(without.length);
    expect(added.map((a) => a.priority)).toEqual(['P0', 'P0']);

    const p2 = generateDeterministicBrief([], config, Date.now(), stored().filter((c) => c.title === 'P2 notice'));
    expect(p2.top_actions.filter((a) => a.related_ids.some((i) => i.startsWith('REG-')))).toEqual([]);
  });

  it('regulatory-watch-AC13 an accepted or dismissed action returns only when type or deadline changes', async () => {
    const base: Seed[] = [
      { id: 'REG-AAAAAAAAAAAAAA', title: 'Accepted one', type: 'PROPOSED', deadline: inDays(40) },
      { id: 'REG-BBBBBBBBBBBBBB', title: 'Dismissed one', type: 'PROPOSED', deadline: inDays(40) },
    ];
    seed(base);
    expect((await about('Accepted one'))[0].priority).toBe('P2');
    expect((await handle('accept', (await about('Accepted one'))[0])).status).toBeLessThan(300);
    expect((await handle('dismiss', (await about('Dismissed one'))[0])).status).toBeLessThan(300);

    // Later syncs, a new title and a nearer deadline with a higher priority.
    const same = base.map((b) => ({ ...b, deadline: inDays(40) }));
    now(25);
    seed(same.map((b) => ({ ...b, deadline: '2027-02-04', title: `${b.title} reworded`, published: new Date().toISOString() })));
    expect(buildDashboardPayload().regulatory!.changes.map((c) => c.priority)).toEqual(['P1', 'P1']);
    expect(await regulatory()).toEqual([]);

    seed([{ ...base[0], deadline: '2027-03-30' }, { ...base[1], type: 'ADOPTED', deadline: '2027-02-04' }]);
    expect((await regulatory()).map((s) => s.action.match(/"(.*)"/)![1]).sort()).toEqual(['Accepted one', 'Dismissed one']);
  });

  it('regulatory-watch-AC14 adds a monthly AMF check beside the 5, gone once handled until the next month', async () => {
    seed(many);
    expect(await regulatory()).toHaveLength(5);
    let [check, ...more] = await monthly();
    expect(more).toEqual([]);
    expect(check.priority).toBe('P2');
    expect(check.action).toContain('December 2026');
    await handle('accept', check);
    expect(await monthly()).toEqual([]);
    vi.setSystemTime(Date.UTC(2026, 11, 31, 23, 30));
    expect(await monthly()).toEqual([]);
    vi.setSystemTime(Date.UTC(2027, 0, 1, 0, 30));
    [check] = await monthly();
    expect(check.action).toContain('January 2027');
    await handle('dismiss', check);
    expect(await monthly()).toEqual([]);
    vi.setSystemTime(Date.UTC(2027, 1, 1, 0, 30));
    expect((await monthly())[0].action).toContain('February 2027');
  });

  it('regulatory-watch-AC14 the AMF rule always links to the AMF site in a new tab', () => {
    const html = renderToStaticMarkup(
      React.createElement(SectorRadarPane, { data: buildDashboardPayload(), activeTab: 'REGULATORS' } as never)
    );
    expect(html).toMatch(/<a href="https:\/\/lautorite\.qc\.ca\/" target="_blank" rel="noopener noreferrer"/);
  });
});
