/** Canada in the prompts and existing features: AC19, AC20. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { GET as PROMPT } from '@/app/api/brief/prompt/route';
import { GET as BRIEF } from '@/app/api/brief/route';
import { GET as DARK } from '@/app/api/dark/route';
import { GET as HEALTH } from '@/app/api/health/route';
import { GET as ITEMS } from '@/app/api/items/route';
import { generateDeterministicBrief } from '@/lib/brief/deterministic-brief';
import { formatItemLine } from '@/lib/brief/prompt-builder';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { loadChatData } from '@/lib/chat/data';
import { buildChatRequest } from '@/lib/chat/prompt';
import { buildDashboardPayload } from '@/lib/dashboard';
import { getAllIntelItems, getItemById, rescoreAllItems, saveBrief } from '@/lib/db/repository';
import type { BisoBrief } from '@/lib/types';
import * as fresh from './fresh-data.helpers';
import { addThreats, jsonRequest, seed, threat, type Doc } from './regulatory-watch.helpers';

beforeEach(() => fresh.setUp());
afterEach(fresh.tearDown);

const stored = () =>
  addThreats([
    threat('CVE-2026-2222', { item_type: 'cve', cve_id: 'CVE-2026-2222', is_kev: true, severity: 'CRITICAL', title: 'Microsoft Exchange flaw used by LockBit against insurance' }),
    threat('ADV1', { item_type: 'advisory', title: 'Fortinet advisory for bank networks' }),
    threat('NEWS1', { title: 'DORA and SEC breach at an insurer through a prompt injection of an AI agent' }),
    threat('LEAKCA', { item_type: 'dark_leak', title: 'Victim north', dark_country: 'CA' }),
    threat('LEAKNONE', { item_type: 'dark_leak', title: 'Victim nowhere' }),
  ]);
const changes = () =>
  seed([
    { title: 'DORA NYDFS SEC insurance ransomware breach Microsoft LockBit prompt injection', type: 'IN FORCE', deadline: '2027-01-02' },
    { title: 'Another OSFI cyber change', jurisdictions: ['CANADA'] },
  ]);

const json = async (res: Response | Promise<Response>) => (await (await res).json()) as Doc;
const isChange = (a: Doc) => (a.related_ids ?? []).some((i: string) => i.startsWith('REG-'));
/** The brief without what the watch may add, and without its build time. */
const briefOf = ({ id, generated_at, ...b }: Doc) => ({
  ...b,
  top_actions: b.top_actions.filter((a: Doc) => !isChange(a)),
  board_talking_points: b.board_talking_points.filter((p: string) => !p.startsWith('Regulatory watch')),
});

async function snapshot() {
  const { regulatory, brief, feeds, last_sync_at, ...payload } = buildDashboardPayload() as unknown as Doc;
  const dark = await json(DARK(jsonRequest('/api/dark')));
  return {
    regulatory,
    feeds: feeds.length,
    last_sync_at,
    stored: brief,
    same: {
      payload,
      brief: briefOf(generateDeterministicBrief(getAllIntelItems(), loadSectorConfig(), Date.now())),
      items: (await json(ITEMS(jsonRequest('/api/items?limit=500')))).items,
      health: await json(HEALTH()),
      dark: { leaks: dark.leaks, stats: dark.stats, ca: dark.ca_leaks },
    },
  };
}

describe('Canada in the prompts', () => {
  it('regulatory-watch-AC19 a leak line has its country when known and no country part when not', async () => {
    stored();
    expect(formatItemLine(getItemById('LEAKCA')!)).toContain('COUNTRY:CA');
    expect(formatItemLine(getItemById('LEAKNONE')!)).not.toContain('COUNTRY');
    const brief = (await json(PROMPT())).prompt as string;
    const chat = JSON.stringify(buildChatRequest('claude-haiku-5-5', 'Any leaks?', [], loadChatData()).params);
    for (const text of [brief, chat]) {
      expect(text).toContain('COUNTRY:CA');
      expect(text.split('COUNTRY:').length - 1).toBe(text.split('COUNTRY:CA').length - 1);
    }
  });
});

describe('existing features', () => {
  it('regulatory-watch-AC20 changes leave every score, count, list and the brief as they were', async () => {
    stored();
    const before = await snapshot();
    changes();
    rescoreAllItems(loadSectorConfig().profile, loadSectorConfig().configHash);
    const after = await snapshot();
    expect(after.regulatory.changes).toHaveLength(2);
    expect(after.same).toEqual(before.same);
    expect(after.feeds).toBe(before.feeds);
    expect(JSON.stringify(after.same)).not.toContain('REG-');

    const withChanges = (await json(BRIEF())).brief;
    expect(briefOf(withChanges)).toEqual(briefOf(before.stored));
    for (const type of ['all', 'news', 'cve']) {
      expect(JSON.stringify(await json(ITEMS(jsonRequest(`/api/items?type=${type}&q=OSFI`))))).not.toContain('REG-');
    }
  });

  it('regulatory-watch-AC20 an AI brief imported before the update is still shown', async () => {
    const config = YAML.parse(fs.readFileSync('sector.config.yaml', 'utf8'));
    delete config.sectors[config.active_sector].regulatory_watch;
    const file = path.join(String(process.env.DATA_DIR), 'sector.yaml');
    fs.writeFileSync(file, YAML.stringify(config));
    vi.stubEnv('SECTOR_CONFIG_PATH', file);
    const old = loadSectorConfig({ forceReload: true });
    saveBrief({ ...generateDeterministicBrief([], old), id: 'imported', provider: 'imported' as BisoBrief['provider'], headline: 'Imported before the update' });

    vi.stubEnv('SECTOR_CONFIG_PATH', '');
    vi.unstubAllEnvs();
    vi.stubEnv('DATA_DIR', path.dirname(file));
    const now = loadSectorConfig({ forceReload: true });
    expect(now.regulatory_watch).toBeDefined();
    expect(now.configHash).toBe(old.configHash);
    changes();
    expect((await json(BRIEF())).brief.headline).toBe('Imported before the update');
    expect(buildDashboardPayload().brief.headline).toBe('Imported before the update');
  });
});
