import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSectorConfig } from '@/lib/config/sector-loader';

describe('sector.config.yaml loader & validation', () => {
  it('loads default Financial Services & P&C Insurance sector cleanly', () => {
    const config = loadSectorConfig({ forceReload: true });
    expect(config.activeSectorKey).toBe('financial-pc-insurance');
    expect(config.profile.short_code).toBe('FIN-P&C');
    expect(config.profile.regulations.map((r) => r.code)).toContain('NYDFS-500');
    expect(config.profile.regulations.map((r) => r.code)).toContain('NAIC-668');
    expect(config.profile.regulations.map((r) => r.code)).toContain('SEC-8K');
    expect(config.profile.vendors_and_tech.critical).toContain('guidewire');
    expect(config.availableSectors.length).toBeGreaterThanOrEqual(5);
  });

  it('produces a new config hash and profile when switching active_sector in one file', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sector-cfg-'));
    const tmpCfg = path.join(tmpDir, 'sector.config.yaml');
    const original = fs.readFileSync(path.resolve(process.cwd(), 'sector.config.yaml'), 'utf-8');
    fs.writeFileSync(tmpCfg, original, 'utf-8');

    const fin = loadSectorConfig({ configPath: tmpCfg, forceReload: true });
    expect(fin.profile.short_code).toBe('FIN-P&C');

    const switchedYaml = original.replace(
      'active_sector: financial-pc-insurance',
      'active_sector: healthcare'
    );
    fs.writeFileSync(tmpCfg, switchedYaml, 'utf-8');

    const hlth = loadSectorConfig({ configPath: tmpCfg, forceReload: true });
    expect(hlth.activeSectorKey).toBe('healthcare');
    expect(hlth.profile.short_code).toBe('HLTH');
    expect(hlth.configHash).not.toBe(fin.configHash);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects an invalid active_sector with a descriptive error', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sector-bad-'));
    const tmpCfg = path.join(tmpDir, 'sector.config.yaml');
    const original = fs.readFileSync(path.resolve(process.cwd(), 'sector.config.yaml'), 'utf-8');
    fs.writeFileSync(
      tmpCfg,
      original.replace('active_sector: financial-pc-insurance', 'active_sector: nonexistent-sector'),
      'utf-8'
    );

    expect(() => loadSectorConfig({ configPath: tmpCfg, forceReload: true })).toThrow(
      /active_sector/i
    );

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
