import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as CHAT } from '@/app/api/chat/route';
import { POST as EXPLAIN } from '@/app/api/regulatory/explain/route';
import { getItemById } from '@/lib/db/repository';
import { getDb } from '@/lib/db/client';
import { runSync } from '@/lib/ingest/orchestrator';
import { DAY, kevEntry, isNvdCheck, nvd, page, setRoute, settle, setUp, tearDown } from './fresh-data.helpers';
import { seed } from './regulatory-watch.helpers';

// Only the paid client and the last step of the spend count are replaced.
vi.mock('@/lib/chat/client', () => ({
  createChatClient: () => ({
    messages: {
      create: async () => ({
        content: [{ type: 'text', text: 'SECRETANSWER' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    },
  }),
}));
vi.mock('@/lib/chat/budget', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/chat/budget')>()),
  settle: () => {
    throw new Error('database is locked');
  },
}));

const FUTURE = Date.UTC(2027, 5, 1);
const iso = (ms: number) => new Date(ms).toISOString();
const rows = () =>
  getDb().prepare('SELECT id, title, url, published_at, updated_at FROM intel_items ORDER BY id').all();

afterEach(tearDown);

describe('audit-hardening: one place for the limits of every source', () => {
  beforeEach(() => {
    setUp();
    setRoute((url) => {
      if (/ransomware\.live/.test(url))
        return [{ victim: `${'v'.repeat(290)} john.doe@example.com ${'w'.repeat(300)}`, group: 'g', discovered: iso(FUTURE) }];
      if (url.includes('known_exploited'))
        return { vulnerabilities: [kevEntry('CVE-2026-9000', '2027-06-01', { vulnerabilityName: 'k'.repeat(900) })] };
      if (isNvdCheck(url)) return page(1, [nvd('CVE-2026-9000', iso(FUTURE), 9.8)]);
      if (url.includes('api.github.com/advisories'))
        return [{ ghsa_id: 'GHSA-1', summary: 'g'.repeat(900), html_url: `https://a.example/${'h'.repeat(3000)}`, published_at: iso(FUTURE) }];
      return undefined;
    });
  });

  it('audit-hardening-AC5 audit-hardening-AC9 a whole sync stores no long text and no future date', async () => {
    await settle(runSync('all'));
    const first = rows();
    expect(first.some((r) => String(r.id).startsWith('DARK-'))).toBe(true);
    expect(first.length).toBeGreaterThan(20);
    for (const row of first) {
      expect(String(row.title).length, String(row.id)).toBeLessThanOrEqual(300);
      expect(String(row.url).length, String(row.id)).toBeLessThanOrEqual(2000);
      expect(Date.parse(String(row.published_at)), String(row.id)).toBeLessThanOrEqual(Date.now() + DAY);
      expect(Date.parse(String(row.updated_at)), String(row.id)).toBeLessThanOrEqual(Date.now() + DAY);
    }
    // The mask was made before the cut, so the cut shows no part of the address.
    expect(first.map((r) => r.title).join()).not.toContain('john.doe');
    expect(getItemById('CVE-2026-9000')).toMatchObject({ is_kev: true, cvss_score: 9.8 });

    // An item without a usable date keeps the day it was first seen.
    await vi.advanceTimersByTimeAsync(2 * DAY);
    await settle(runSync('all'));
    const later = new Map(rows().map((r) => [r.id, r]));
    for (const row of first.filter((r) => /^(DARK|GHSA)-/.test(String(r.id))))
      expect(later.get(row.id), String(row.id)).toEqual(row);
  });
});

describe('audit-hardening: errors after a paid answer', () => {
  beforeEach(() => {
    setUp(false);
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test-RECOGNISABLE');
  });

  it('audit-hardening-AC4 a failure while counting the spend is logged without the question or the answer', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const id = 'REG-000000000001';
    seed([{ id, title: 'OSFI advisory', summary: 'SECRETCHANGE', type: 'GUIDANCE' }]);
    const post = (path: string, body: unknown) =>
      new NextRequest(`http://localhost:3000${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const answers = [
      await CHAT(post('/api/chat', { engine: 'API', question: 'SECRETQUESTION', choice: 'SONNET', history: [] })),
      await EXPLAIN(post('/api/regulatory/explain', { id })),
    ];
    for (const res of answers) {
      const text = await res.text();
      expect(res.status, text).toBe(500);
      expect(text).not.toContain('locked');
    }
    const lines = log.mock.calls.map((c) => c.join(' '));
    expect(lines).toEqual([
      '[api] POST /api/chat failed: database is locked',
      '[api] POST /api/regulatory/explain failed: database is locked',
    ]);
  });
});
