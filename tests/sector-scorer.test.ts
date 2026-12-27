import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { matchesTerm, scoreIntelItem } from '@/lib/scoring/sector-scorer';

describe('deterministic sector scoring engine', () => {
  it('uses boundary-safe matching so short tokens do not false-positive inside unrelated words', () => {
    expect(matchesTerm('FIS banking core vulnerability', 'fis')).toBe(true);
    expect(matchesTerm('phishing campaign targeting users', 'fis')).toBe(false);
    expect(matchesTerm('SEC 8-K disclosure deadline', 'sec')).toBe(true);
    expect(matchesTerm('section 4 of the manual', 'sec')).toBe(false);
    expect(matchesTerm('SAP NetWeaver RCE', 'sap')).toBe(true);
    expect(matchesTerm('disappearing messages', 'sap')).toBe(false);
  });

  it('ranks P&C insurance / financial KEVs dramatically higher than unrelated items', () => {
    const config = loadSectorConfig({ forceReload: true });
    const now = Date.now();

    const insuranceRansom = scoreIntelItem(
      {
        item_type: 'cve',
        title: 'Guidewire & MOVEit Actively Exploited Zero-Day by Cl0p targeting P&C Insurance Claims',
        summary: 'Ransomware extortion targeting policyholder data triggering NYDFS 23 NYCRR 500.',
        published_at: new Date(now - 2 * 3600 * 1000).toISOString(),
        cvss_score: 9.8,
        epss_score: 0.94,
        cwe_ids: ['CWE-89'],
        vendors: ['Guidewire', 'Progress'],
        products: ['MOVEit Transfer'],
        is_kev: true,
        kev_ransomware_use: 'Known',
      },
      config.profile,
      now
    );

    const unrelatedGameBug = scoreIntelItem(
      {
        item_type: 'cve',
        title: 'Minor rendering glitch in retro chess emulator',
        summary: 'Local UI redraw flicker on deprecated hobbyist desktop board viewer.',
        published_at: new Date(now - 20 * 24 * 3600 * 1000).toISOString(),
        cvss_score: 3.1,
        epss_score: 0.001,
        cwe_ids: [],
        vendors: ['HobbyChess'],
        products: ['ChessView'],
        is_kev: false,
      },
      config.profile,
      now
    );

    expect(insuranceRansom.sector_fit_score).toBeGreaterThanOrEqual(80);
    expect(insuranceRansom.biso_priority_score).toBeGreaterThanOrEqual(90);
    expect(insuranceRansom.matched_vendors).toContain('guidewire');
    expect(insuranceRansom.matched_vendors).toContain('moveit');
    expect(insuranceRansom.matched_actors).toContain('Cl0p');
    expect(insuranceRansom.matched_regulations).toContain('NYDFS-500');
    expect(insuranceRansom.matched_regulations).toContain('NAIC-668');

    expect(unrelatedGameBug.sector_fit_score).toBe(0);
    expect(unrelatedGameBug.biso_priority_score).toBeLessThan(15);
  });

  it('re-ranks healthcare EHR alerts higher when active_sector is switched to healthcare', () => {
    const fin = loadSectorConfig({ forceReload: true });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sector-hlth-'));
    const tmpCfg = path.join(tmpDir, 'sector.config.yaml');
    const raw = fs.readFileSync(path.resolve(process.cwd(), 'sector.config.yaml'), 'utf-8');
    fs.writeFileSync(tmpCfg, raw.replace('active_sector: financial-pc-insurance', 'active_sector: healthcare'));
    const hlth = loadSectorConfig({ configPath: tmpCfg, forceReload: true });

    const epicItem = {
      item_type: 'news' as const,
      title: 'Hospital EHR Epic portal targeted in HIPAA ePHI patient data breach',
      summary: 'Clinical infusion devices and hospital patient records impacted under HITECH.',
      published_at: new Date().toISOString(),
    };

    const scoreFin = scoreIntelItem(epicItem, fin.profile);
    const scoreHlth = scoreIntelItem(epicItem, hlth.profile);

    expect(scoreHlth.sector_fit_score).toBeGreaterThan(scoreFin.sector_fit_score);
    expect(scoreHlth.matched_regulations).toContain('HIPAA');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
