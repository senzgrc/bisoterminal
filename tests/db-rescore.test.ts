import { describe, expect, it } from 'vitest';
import { createDatabase } from '@/lib/db/client';
import {
  getItemById,
  queryIntelItems,
  rescoreAllItems,
  updateEpssScores,
  upsertIntelItems,
} from '@/lib/db/repository';
import { loadSectorConfig } from '@/lib/config/sector-loader';

describe('SQLite repository merge upsert & hot-reload rescore', () => {
  it('merges CISA KEV + NVD CVSS + FIRST EPSS onto a single CVE record without losing fields', () => {
    const db = createDatabase(':memory:');
    const config = loadSectorConfig({ forceReload: true });

    // 1. Ingest CISA KEV first (no CVSS yet)
    upsertIntelItems(
      [
        {
          id: 'CVE-2026-99999',
          item_type: 'cve',
          source_id: 'cisa-kev',
          source_name: 'CISA KEV',
          title: 'Fortinet FortiOS Authentication Bypass',
          summary: 'Actively exploited FortiOS auth bypass.',
          url: 'https://nvd.nist.gov/vuln/detail/CVE-2026-99999',
          published_at: '2026-12-24T00:00:00.000Z',
          updated_at: '2026-12-24T00:00:00.000Z',
          cve_id: 'CVE-2026-99999',
          vendors: ['Fortinet'],
          products: ['FortiOS'],
          is_kev: true,
          kev_date_added: '2026-12-24',
          kev_due_date: '2027-01-14',
          kev_ransomware_use: 'Known',
          kev_required_action: 'Apply vendor patch immediately.',
        },
      ],
      config.profile,
      config.configHash,
      db
    );

    // 2. NVD updates same CVE with CVSS 9.8 and CWE-287 (is_kev: false)
    upsertIntelItems(
      [
        {
          id: 'CVE-2026-99999',
          item_type: 'cve',
          source_id: 'nvd-cve',
          source_name: 'NVD CVE 2.0',
          title: 'fortinet fortios: Authentication bypass',
          summary: 'Full NVD description of FortiOS authentication bypass affecting enterprise perimeter.',
          url: 'https://nvd.nist.gov/vuln/detail/CVE-2026-99999',
          published_at: '2026-12-23T00:00:00.000Z',
          updated_at: '2026-12-24T12:00:00.000Z',
          cve_id: 'CVE-2026-99999',
          cvss_score: 9.8,
          severity: 'CRITICAL',
          cwe_ids: ['CWE-287'],
          vendors: ['fortinet'],
          products: ['fortios'],
          is_kev: false,
        },
      ],
      config.profile,
      config.configHash,
      db
    );

    // 3. EPSS enrichment updates same CVE
    updateEpssScores(
      new Map([['CVE-2026-99999', { epss: 0.91, percentile: 0.99 }]]),
      config.profile,
      config.configHash,
      db
    );

    const merged = getItemById('CVE-2026-99999', db);
    expect(merged).not.toBeNull();
    expect(merged!.is_kev).toBe(true);
    expect(merged!.kev_due_date).toBe('2027-01-14');
    expect(merged!.cvss_score).toBe(9.8);
    expect(merged!.epss_score).toBeCloseTo(0.91);
    expect(merged!.matched_vendors).toContain('fortinet');
    expect(merged!.biso_priority_score).toBeGreaterThanOrEqual(85);

    // 4. Rescoring under a modified profile updates stored sector_hash
    const count = rescoreAllItems(config.profile, 'newhash123', db);
    expect(count).toBe(1);
    const rescored = queryIntelItems({ kevOnly: true }, db);
    expect(rescored[0].sector_hash).toBe('newhash123');

    db.close();
  });
});
