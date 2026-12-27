import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { checkHealth, recordSignOfLife, triggerSync, waitForHealth } from '../scripts/sync-daemon.mjs';

const ROOT = path.resolve(__dirname, '..');
const DAEMON = path.join(ROOT, 'scripts', 'sync-daemon.mjs');
const MIN = 60_000;
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'sync-health-'));
  file = path.join(dir, 'heartbeat');
  vi.stubEnv('SYNC_INTERVAL_RSS_MINUTES', undefined);
  vi.stubEnv('SYNC_INTERVAL_VULN_MINUTES', undefined);
  // Any unstubbed request fails instead of reaching the network.
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network disabled in tests')));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function signOfLifeAged(ageMs: number, now = NOW, target = file) {
  writeFileSync(target, 'x');
  const at = new Date(now - ageMs);
  utimesSync(target, at, at);
}

/** Runs the real `--check` command; its heartbeat lives in the temp dir given through TMPDIR. */
function runCheck(env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [DAEMON, '--check'], {
    env: { PATH: process.env.PATH, TMPDIR: dir, ...env } as unknown as NodeJS.ProcessEnv,
    timeout: 15_000,
  }).status;
}

const cliHeartbeat = () => path.join(dir, 'threatintel-sync-heartbeat');

describe('sync container health check', () => {
  it('sync-health-AC1: a sign of life no older than the default 30 minute limit exits 0', () => {
    for (const age of [0, 29 * MIN, 30 * MIN]) {
      signOfLifeAged(age);
      expect(checkHealth({ file, now: NOW })).toBe(0);
    }
  });

  it('sync-health-AC1: a freshly recorded sign of life exits 0', () => {
    recordSignOfLife(file);
    expect(checkHealth({ file })).toBe(0);
  });

  it('sync-health-AC1: the --check command exits 0 for a recent heartbeat', () => {
    signOfLifeAged(5 * MIN, Date.now(), cliHeartbeat());
    expect(runCheck()).toBe(0);
  });

  it('sync-health-AC2: a sign of life older than the limit exits 1', () => {
    for (const age of [30 * MIN + 1000, 24 * 60 * MIN]) {
      signOfLifeAged(age);
      expect(checkHealth({ file, now: NOW })).toBe(1);
    }
  });

  it('sync-health-AC2: no recorded sign of life exits 1', () => {
    expect(checkHealth({ file, now: NOW })).toBe(1);
  });

  it('sync-health-AC2: the --check command exits 1 for a stale or missing heartbeat', () => {
    expect(runCheck()).toBe(1);
    signOfLifeAged(31 * MIN, Date.now(), cliHeartbeat());
    expect(runCheck()).toBe(1);
  });

  it.each([
    ['is unreachable', () => Promise.reject(new TypeError('fetch failed'))],
    ['returns HTTP 500', () => Promise.resolve(new Response('boom', { status: 500 }))],
    ['returns a body that is not JSON', () => Promise.resolve(new Response('<html>', { status: 200 }))],
  ])('sync-health-AC3: an attempt counts as a sign of life when /api/sync %s', async (_name, reply) => {
    const fetchStub = vi.fn(reply);
    vi.stubGlobal('fetch', fetchStub);
    signOfLifeAged(60 * MIN, Date.now());

    await expect(triggerSync('rss', file)).resolves.toBeUndefined();

    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(checkHealth({ file })).toBe(0);
  });

  it('sync-health-AC3: the sign of life is recorded when the attempt begins, before any reply', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    void triggerSync('all', file);
    expect(checkHealth({ file })).toBe(0);
  });

  it('sync-health-AC3: each retry of the startup wait renews the sign of life', async () => {
    vi.useFakeTimers({ now: NOW });
    const healthyAtRequest: number[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        healthyAtRequest.push(checkHealth({ file }));
        // Age the heartbeat so only a new write can make the next request healthy.
        signOfLifeAged(60 * MIN, Date.now());
        throw new TypeError('fetch failed');
      })
    );

    const waiting = waitForHealth(file);
    await vi.advanceTimersByTimeAsync(61_000);
    await waiting;

    expect(healthyAtRequest).toEqual(Array(30).fill(0));
  });

  it('sync-health-AC3: a failed heartbeat write is logged and the sync still runs', async () => {
    const fetchStub = vi.fn().mockResolvedValue(new Response('{"sources":[]}', { status: 200 }));
    vi.stubGlobal('fetch', fetchStub);
    const unwritable = path.join(dir, 'missing', 'heartbeat');

    await expect(triggerSync('rss', unwritable)).resolves.toBeUndefined();

    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalled();
    expect(existsSync(unwritable)).toBe(false);
  });

  it('sync-health-AC3: the started daemon is healthy while the web container is unreachable', async () => {
    const stub = path.join(dir, 'offline.mjs');
    writeFileSync(stub, "globalThis.fetch = async () => { throw new TypeError('fetch failed'); };\n");
    const daemon = spawn(process.execPath, ['--import', pathToFileURL(stub).href, DAEMON], {
      env: { PATH: process.env.PATH, TMPDIR: dir } as unknown as NodeJS.ProcessEnv,
      stdio: 'ignore',
    });
    try {
      await vi.waitFor(() => expect(existsSync(cliHeartbeat())).toBe(true), { timeout: 10_000, interval: 50 });
      expect(runCheck()).toBe(0);
      expect(daemon.exitCode).toBeNull();
    } finally {
      daemon.kill();
    }
  }, 30_000);

  it.each([
    ['defaults', undefined, undefined, 30],
    ['RSS 1, vuln 60 (RSS minimum of 5)', '1', '60', 10],
    ['RSS 60, vuln 20 (vuln is shorter)', '60', '20', 40],
    ['RSS 60, vuln 1 (vuln minimum of 10)', '60', '1', 20],
    ['RSS 45, vuln 90 (limit above the default)', '45', '90', 90],
  ])('sync-health-AC4: %s', (_name, rss, vuln, limit) => {
    vi.stubEnv('SYNC_INTERVAL_RSS_MINUTES', rss);
    vi.stubEnv('SYNC_INTERVAL_VULN_MINUTES', vuln);

    signOfLifeAged(limit * MIN);
    expect(checkHealth({ file, now: NOW })).toBe(0);
    signOfLifeAged(limit * MIN + 1000);
    expect(checkHealth({ file, now: NOW })).toBe(1);
  });

  it('sync-health-AC4: the --check command reads the intervals from its environment', () => {
    signOfLifeAged(15 * MIN, Date.now(), cliHeartbeat());
    expect(runCheck({ SYNC_INTERVAL_RSS_MINUTES: '1', SYNC_INTERVAL_VULN_MINUTES: '60' })).toBe(1);
    expect(runCheck({ SYNC_INTERVAL_RSS_MINUTES: '60', SYNC_INTERVAL_VULN_MINUTES: '20' })).toBe(0);
  });

  // AC5 itself is a manual Docker check; these cover what the files declare.
  const compose = () => parse(readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8')).services;

  it('sync-health-AC5: the sync service declares its own health check that runs --check', () => {
    const sync = compose()['threatintel-sync'];
    expect(sync.healthcheck.test).toEqual(['CMD', 'node', 'scripts/sync-daemon.mjs', '--check']);
    expect(sync.healthcheck.disable).toBeUndefined();
    // The first result must arrive within the two minutes AC5 allows.
    const seconds = (v: string) => Number(/^(\d+)s$/.exec(v)?.[1]);
    expect(seconds(sync.healthcheck.interval)).toBeLessThan(120);
    expect(sync.command).toEqual(['node', 'scripts/sync-daemon.mjs']);
  });

  it('sync-health-AC5: the web health check is unchanged', () => {
    expect(compose()['threatintel-web'].healthcheck).toBeUndefined();
    const dockerfile = readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
    expect(dockerfile).toContain(
      'HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \\\n' +
        `  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"`
    );
  });
});
