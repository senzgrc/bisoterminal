import type { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { safeHttpUrl } from '@/lib/ingest/http';
import { parseGhsaAdvisories } from '@/lib/ingest/advisories';
import { parseRssOrAtomXml } from '@/lib/ingest/rss';
import type { FeedDefinition } from '@/lib/types';
import { createDatabase } from '@/lib/db/client';
import { getItemById, upsertIntelItems } from '@/lib/db/repository';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { assertGeminiPolicyApplies, runIsolatedCli } from '../scripts/ai-cli.mjs';

describe('feed links', () => {
  it('keeps http(s) links and drops everything else', () => {
    expect(safeHttpUrl(' https://example.com/a?b=1 ')).toBe('https://example.com/a?b=1');
    expect(safeHttpUrl('http://example.com')).toBe('http://example.com');
    for (const bad of ['javascript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', '/a', '', null]) {
      expect(safeHttpUrl(bad)).toBe('');
    }
  });

  it('is applied by the feed parsers', () => {
    const feed = { id: 't', name: 'T', url: 'https://example.com', category: 'news' } as unknown as FeedDefinition;
    const xml = '<rss><channel><item><title>Bad</title><link>javascript:alert(1)</link></item></channel></rss>';
    expect(parseRssOrAtomXml(xml, feed)[0].url).toBe('');
    expect(parseGhsaAdvisories([{ ghsa_id: 'GHSA-1', html_url: 'javascript:alert(1)' }])[0].url).toBe(
      'https://github.com/advisories/GHSA-1'
    );
  });
});

describe('links stored before the check existed', () => {
  it('are not returned, and are cleared by the next sync', () => {
    const db = createDatabase(':memory:');
    const config = loadSectorConfig({ forceReload: true });
    const save = (url: string) =>
      upsertIntelItems(
        [
          {
            id: 'WIRE-1',
            item_type: 'news',
            source_id: 't',
            source_name: 'T',
            title: 'Old item',
            summary: 'Text',
            url,
            published_at: '2026-12-24T00:00:00.000Z',
            updated_at: '2026-12-24T00:00:00.000Z',
            vendors: [],
            products: [],
            is_kev: false,
          },
        ],
        config.profile,
        config.configHash,
        db
      );
    const stored = () => db.prepare('SELECT url FROM intel_items WHERE id = ?').get('WIRE-1')?.url;

    save('https://example.com/a');
    save('');
    expect(stored()).toBe('https://example.com/a');

    db.prepare('UPDATE intel_items SET url = ? WHERE id = ?').run('javascript:alert(1)', 'WIRE-1');
    expect(getItemById('WIRE-1', db)?.url).toBe('');
    save('');
    expect(stored()).toBe('');
  });
});

describe('AI CLI isolation', () => {
  it('refuses gemini when system policies would override the deny-all policy', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'policies-'));
    try {
      expect(() => assertGeminiPolicyApplies([dir, path.join(dir, 'missing')])).not.toThrow();
      writeFileSync(path.join(dir, 'corp.toml'), '');
      expect(() => assertGeminiPolicyApplies([dir])).toThrow(/override the no-tools policy/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const run = (bin: string) => {
    let seen = { args: [] as string[], cwd: '', input: '', files: ['unset'], policy: '' };
    const fakeSpawn = (_bin: string, args: string[], opts: { cwd: string; input: string }) => {
      const at = args.indexOf('--admin-policy');
      seen = {
        args,
        cwd: opts.cwd,
        input: opts.input,
        files: readdirSync(opts.cwd),
        policy: at >= 0 ? readFileSync(args[at + 1], 'utf-8') : '',
      };
      return { status: 0, stdout: '' };
    };
    runIsolatedCli(bin, 'feed text', fakeSpawn as unknown as typeof spawnSync);
    return seen;
  };

  it('runs claude without tools or MCP servers in an empty folder', () => {
    const seen = run('claude');
    expect(seen.args[seen.args.indexOf('--tools') + 1]).toBe('');
    expect(seen.args).toContain('--strict-mcp-config');
    expect(seen.input).toBe('feed text');
    expect(seen.files).toEqual([]);
    expect(existsSync(seen.cwd)).toBe(false);
  });

  it('runs gemini with a deny-all policy in an empty folder', () => {
    const seen = run('gemini');
    expect(seen.policy).toMatch(/toolName = "\*"\s+decision = "deny"/);
    expect(seen.files).toEqual([]);
  });
});
