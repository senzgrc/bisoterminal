import { runSync, type SyncScope } from '../src/lib/ingest/orchestrator';

async function main() {
  const arg = (process.argv[2] ?? 'all') as SyncScope;
  const scope: SyncScope = arg === 'rss' || arg === 'vuln' ? arg : 'all';
  console.log(`[sync] Running local ${scope.toUpperCase()} ingestion...`);
  const summary = await runSync(scope);
  const okCount = summary.sources.filter((s) => s.ok).length;
  console.log(
    `[sync] Done! Sector=${summary.sector_code} | Upserted=${summary.total_upserted} | EPSS=${summary.epss_enriched} | Sources OK=${okCount}/${summary.sources.length}`
  );
  for (const s of summary.sources) {
    if (!s.ok) {
      console.warn(`  [WARN] ${s.source_name}: ${s.error}`);
    }
  }
}

main().catch((err) => {
  console.error('[sync] Fatal error:', err);
  process.exit(1);
});
