/**
 * Containerized Sync Scheduler (threatintel-sync)
 * Triggers the unified Next.js backend /api/sync endpoint on schedule so there is
 * strictly a single SQLite writer process (zero multi-container lock contention).
 * Run with --check to report container health from the heartbeat file.
 */

import { realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const baseUrl = (process.env.THREATINTEL_INTERNAL_URL || 'http://threatintel-web:3000').replace(/\/$/, '');
const HEARTBEAT_FILE = path.join(tmpdir(), 'threatintel-sync-heartbeat');

/** A text that is not a number gives the default. NaN, or a wait too long for a timer, would make it fire without a pause. */
function minutes(value, fallback, min) {
  const n = Number(value || fallback);
  return Math.min(1440, Math.max(min, Number.isFinite(n) ? n : fallback));
}

export function effectiveIntervals() {
  return {
    rssIntervalMin: minutes(process.env.SYNC_INTERVAL_RSS_MINUTES, 15, 5),
    vulnIntervalMin: minutes(process.env.SYNC_INTERVAL_VULN_MINUTES, 30, 10),
  };
}

export function recordSignOfLife(file = HEARTBEAT_FILE) {
  try {
    writeFileSync(file, new Date().toISOString());
  } catch (err) {
    console.error('[threatintel-sync] Could not write heartbeat:', err instanceof Error ? err.message : err);
  }
}

export function checkHealth({ file = HEARTBEAT_FILE, now = Date.now() } = {}) {
  const { rssIntervalMin, vulnIntervalMin } = effectiveIntervals();
  const limitMin = 2 * Math.min(rssIntervalMin, vulnIntervalMin);
  try {
    const age = now - statSync(file).mtimeMs;
    // Keep this direction: a NaN limit must fail.
    if (age <= limitMin * 60 * 1000) return 0;
    console.error(`[threatintel-sync] Unhealthy: no sign of life within ${limitMin}m`);
  } catch (err) {
    console.error('[threatintel-sync] Unhealthy: cannot read heartbeat:', err instanceof Error ? err.message : err);
  }
  return 1;
}

// The fast sources are checked at this pace whatever the settings say.
const FAST_INTERVAL_MIN = 5;

/** `scheduled` posts let the server skip sources that are not due. */
export async function triggerSync(scope, heartbeatFile = HEARTBEAT_FILE, scheduled = false) {
  recordSignOfLife(heartbeatFile);
  const ts = new Date().toISOString();
  console.log(`[threatintel-sync ${ts}] Starting ${scope.toUpperCase()} sync -> ${baseUrl}/api/sync`);
  try {
    const res = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        scheduled
          ? {
              scope,
              scheduled,
              intervals: { rss: effectiveIntervals().rssIntervalMin, vuln: effectiveIntervals().vulnIntervalMin },
            }
          : { scope }
      ),
    });
    const text = await res.text();
    if (!res.ok) {
      console.error(`[threatintel-sync] Sync (${scope}) HTTP ${res.status}: ${text.slice(0, 300)}`);
      return;
    }
    const data = JSON.parse(text);
    const okCount = (data.sources || []).filter((s) => s.ok).length;
    const totalCount = (data.sources || []).length;
    console.log(
      `[threatintel-sync] Completed (${scope}): upserted=${data.total_upserted}, epss=${data.epss_enriched}, sources=${okCount}/${totalCount}, sector=${data.sector_code}`
    );
  } catch (err) {
    console.error(`[threatintel-sync] Sync (${scope}) failed:`, err instanceof Error ? err.message : err);
  }
}

const waiting = new Set();
let queue = Promise.resolve();

/** Runs one sync at a time; a scope that is already waiting is not queued twice. */
function scheduleSync(scope) {
  // The scheduler is alive even while a sync has to wait its turn.
  recordSignOfLife();
  if (waiting.has(scope)) return;
  waiting.add(scope);
  queue = queue.then(() => {
    waiting.delete(scope);
    return triggerSync(scope, HEARTBEAT_FILE, true);
  });
}

export async function waitForHealth(heartbeatFile = HEARTBEAT_FILE) {
  for (let attempt = 1; attempt <= 30; attempt++) {
    recordSignOfLife(heartbeatFile);
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        console.log(`[threatintel-sync] Backend healthy at ${baseUrl}`);
        return;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  console.warn('[threatintel-sync] Proceeding after health wait timeout');
}

async function main() {
  const { rssIntervalMin, vulnIntervalMin } = effectiveIntervals();
  console.log(
    `[threatintel-sync] Scheduler online (fast sources every ${FAST_INTERVAL_MIN}m, research every ${rssIntervalMin}m, others every ${vulnIntervalMin}m)`
  );
  await waitForHealth();
  await triggerSync('all');

  setInterval(() => {
    scheduleSync('rss');
    scheduleSync('vuln');
  }, FAST_INTERVAL_MIN * 60 * 1000);

  setInterval(() => {
    scheduleSync('dark');
  }, vulnIntervalMin * 60 * 1000);
}

// Start only when run directly, so importing has no side effects.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--check') process.exit(checkHealth());
  main().catch((err) => {
    console.error('[threatintel-sync] Fatal error:', err);
    process.exit(1);
  });
}
