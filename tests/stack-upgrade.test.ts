import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { createDatabase } from '@/lib/db/client';
import { parseCisaAdvisoriesXml } from '@/lib/ingest/advisories';
import { parseRssOrAtomXml } from '@/lib/ingest/rss';
import * as middlewareFile from '@/middleware';
import nextConfig from '../next.config';

/* eslint-disable @typescript-eslint/no-explicit-any */
const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');
const manifest = JSON.parse(read('package.json'));
const locked = JSON.parse(read('package-lock.json')).packages;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-upgrade-'));
afterEach(() => vi.useRealTimers());
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const sha = (value: unknown) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** True when version `a` is at least `b`. */
const atLeast = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }) >= 0;

const settings = (change: (sector: any, file: any) => void) => {
  const file = YAML.parse(read('sector.config.yaml'));
  change(file.sectors[file.active_sector], file);
  const configPath = path.join(dir, 'sector.yaml');
  fs.writeFileSync(configPath, YAML.stringify(file));
  return () => loadSectorConfig({ configPath, forceReload: true }) as any;
};

describe('stack-upgrade', () => {
  it.each([
    ['next', 16],
    ['zod', 4],
    ['fast-xml-parser', 5],
    ['typescript', 7],
    ['vitest', 5],
    ['lucide-react', 1],
    ['@types/node', 24],
  ])('stack-upgrade-AC1 %s is locked on major version %i', (name, major) => {
    expect(Number(locked[`node_modules/${name}`].version.split('.')[0])).toBe(major);
  });

  it('stack-upgrade-AC1 the dependency lists name the same packages as before', () => {
    expect(Object.keys(manifest.dependencies).sort()).toEqual(
      ['@anthropic-ai/sdk', 'fast-xml-parser', 'lucide-react', 'next', 'react', 'react-dom', 'yaml', 'zod']
    );
    expect(Object.keys(manifest.devDependencies).sort()).toEqual(
      ['@tailwindcss/postcss', '@types/node', '@types/react', '@types/react-dom', 'tailwindcss', 'tsx', 'typescript', 'vitest']
    );
  });

  it('stack-upgrade-AC3 left-out sections still get all their defaults', () => {
    const config = settings((s) => {
      delete s.scoring_weights;
      s.dark_intel = { sector_activities: ['Insurance'] };
    })();
    expect(Object.values(config.profile.scoring_weights).length).toBeGreaterThan(8);
    expect(Object.values(config.profile.scoring_weights).every((w) => typeof w === 'number')).toBe(true);
    expect(config.profile.dark_intel.leak_watch).toMatchObject({ org_names: [], domains: [], custom_regex: [] });
    expect(config.profile.dark_intel.leak_watch.enabled_detectors.length).toBeGreaterThan(0);
  });

  it('stack-upgrade-AC3 refused settings name the allowed values and never the content', () => {
    const load = settings((s) => {
      s.dark_intel = { sector_activities: [], leak_watch: { enabled_detectors: ['private-value-123'] } };
    });
    expect(load).toThrow(/Invalid sector settings: .*Expected one of: .*credentials/);
    expect(load).not.toThrow(/private-value-123/);
  });

  // A require of node:sqlite passes every test, and then fails in the built app.
  it('stack-upgrade-AC5 the database module comes from Node itself, not through the build tool', () => {
    const source = read('src/lib/db/client.ts');
    expect(source).toContain("process.getBuiltinModule('node:sqlite')");
    expect(source).not.toMatch(/createRequire|from 'node:sqlite'/);
  });

  // First version without the vulnerabilities that `npm audit` listed on 2026-12-26.
  it.each([
    ['next', '16.3.0'],
    ['postcss', '8.5.23'],
    ['fast-xml-parser', '5.12.1'],
    ['zod', '4.6.6'],
    ['vitest', '4.1.12'],
    ['@vitest/mocker', '4.1.12'],
    ['tinypool', '2.1.2'],
  ])('stack-upgrade-AC2 no copy of %s is older than %s', (name, fixed) => {
    const copies = Object.keys(locked).filter((key) => key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`));
    if (name !== 'tinypool') expect(copies.length).toBeGreaterThan(0);
    for (const key of copies) expect(atLeast(locked[key].version, fixed), `${key} ${locked[key].version}`).toBe(true);
  });

  it('stack-upgrade-AC4 saved feeds give exactly the items that fast-xml-parser 4 gave', () => {
    vi.useFakeTimers({ now: new Date('2026-12-26T12:00:00Z') });
    const folder = 'tests/fixtures/regulatory';
    const items: Record<string, unknown> = {};
    for (const file of fs.readdirSync(folder).filter((f) => f.endsWith('.xml')).sort()) {
      const xml = read(path.join(folder, file));
      const feed = { id: 't', name: 'T', url: 'https://example.com/f', category: 'news' } as any;
      items[file] = [parseRssOrAtomXml(xml, feed, 25), parseCisaAdvisoriesXml(xml)];
    }
    // Made with the code and packages from before the upgrade.
    expect(sha(items)).toBe('c3529824e1143fc4a9d79f5e22c299fac79334fbbb9ea43cf3bf57ae76aa1c79');
  });

  it('stack-upgrade-AC5 stack-upgrade-AC9 the database structure is the one the previous version made', () => {
    const db = createDatabase(':memory:');
    const structure = db.prepare('SELECT name, sql FROM sqlite_master ORDER BY name').all();
    db.close();
    expect(sha(structure).slice(0, 16)).toBe('25be27bf16994b68');
  });

  it('stack-upgrade-AC6 the build makes the server that the container starts', () => {
    expect(nextConfig).toEqual({ output: 'standalone', poweredByHeader: false });
    expect(manifest.scripts.build).toBe('NEXT_TELEMETRY_DISABLED=1 next build');
    expect(read('Dockerfile')).toContain('CMD ["node", "server.js"]');
  });

  it('stack-upgrade-AC7 the guard covers every path and refuses foreign hosts and sites', () => {
    expect(Object.keys(middlewareFile)).toEqual(['middleware']);
    const status = (url: string, method: string, headers: Record<string, string>) =>
      middlewareFile.middleware(new NextRequest(`http://localhost:3000${url}`, { method, headers })).status;
    for (const url of ['/', '/api/dashboard', '/_next/static/x']) {
      expect(status(url, 'GET', { host: 'evil.example' }), url).toBe(403);
      expect(status(url, 'GET', { host: 'localhost:3000' }), url).toBe(200);
    }
    expect(status('/api/sync', 'POST', { host: 'localhost:3000', origin: 'https://evil.example', 'content-type': 'application/json' })).toBe(403);
  });

  it('stack-upgrade-AC8 the image takes only named files, and the build tool does not follow the data folder', () => {
    const copies = read('Dockerfile').split('AS web')[1].match(/^COPY .*$/gm)!.map((line) => line.split(' ').at(-1));
    expect(copies).toEqual(['./', './.next/static', './sector.config.yaml', './scripts/sync-daemon.mjs', './scripts/restore-backup.mjs']);
    for (const file of ['src/lib/db/client.ts', 'src/lib/config/sector-loader.ts']) {
      const calls = read(file).match(/.{0,30}process\.cwd\(\)/g)!;
      for (const call of calls) expect(call, file).toContain('/* turbopackIgnore: true */');
    }
    expect(read('.dockerignore').split('\n')).toEqual(expect.arrayContaining(['data', 'secrets', 'tests']));
  });

  it('stack-upgrade-AC9 the way back restores the tags that were saved, for both containers', () => {
    const tags = [...read('docs/GUIDE.md').matchAll(/^docker tag (\S+) (\S+)$/gm)].map((m) => [m[1], m[2]]);
    expect(tags).toHaveLength(4);
    const [saved, restored] = [tags.slice(0, 2), tags.slice(2)];
    expect(restored).toEqual(saved.map(([live, kept]) => [kept, live]));
    expect(read('docs/GUIDE.md')).toContain('docker compose up -d --no-build');
  });

  it('stack-upgrade-AC10 a type error fails the type check, and the build does not ignore it', () => {
    expect(nextConfig.typescript).toBeUndefined();
    const file = path.join(dir, 'wrong.ts');
    fs.writeFileSync(file, 'export const wrong: number = "x";\n');
    const tsc = path.join(process.cwd(), 'node_modules/typescript/bin/tsc');
    const run = spawnSync(process.execPath, [tsc, '--noEmit', '--ignoreConfig', '--strict', '--types', '', file], { encoding: 'utf8' });
    expect(run.status).not.toBe(0);
    expect(run.stdout).toContain('TS2322');
  });
});
