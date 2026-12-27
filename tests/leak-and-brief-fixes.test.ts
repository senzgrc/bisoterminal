import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET as getCve } from '@/app/api/cve/[id]/route';
import { POST as scanPost } from '@/app/api/dark/scan/route';
import { GET as getItems } from '@/app/api/items/route';
import { DarkDeskView } from '@/components/terminal/DarkDeskView';
import { generateDeterministicBrief } from '@/lib/brief/deterministic-brief';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { analyzeLeakText, leakRegulations } from '@/lib/dark/ail-analyzer';
import { findValues } from '@/lib/dark/find-values';
import { getDb } from '@/lib/db/client';
import { getLatestBrief, saveBrief } from '@/lib/db/repository';
import { mergeAndNormalizeRansomwareVictims } from '@/lib/ingest/ransomware-leaks';
import { setUp, tearDown } from './fresh-data.helpers';

// Synthetic values: 046 454 286 is the well-known test number that passes the check.
const SIN = '046454286';
const local = { host: 'localhost:3000' };

async function scan(text: string) {
  const res = await scanPost(
    new NextRequest('http://localhost:3000/api/dark/scan', {
      method: 'POST',
      headers: { ...local, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'test', text, save: true }),
    })
  );
  expect(res.status).toBe(200);
  const json = await res.json();
  const stored = JSON.stringify(getDb().prepare('SELECT * FROM dark_triage_scans').all());
  return { result: json.result, everywhere: JSON.stringify(json) + stored };
}

beforeEach(() => setUp());
afterEach(tearDown);

describe('leak-and-brief-fixes: masking', () => {
  it.each(['046 454 286', '046-454-286', '046454286', '123 046 454 286', 'NAS:046454286.', '046/454/286', '046\u2013454\u2011286', '046_454_286', '046     454 \t   286', 'http://abcdefghijklmnop.onion/046454286.pdf'])(
    'leak-and-brief-fixes-AC1 masks the SIN in %s everywhere',
    async (text) => {
      const { everywhere } = await scan(`file ${text} end`);
      expect(everywhere).not.toMatch(/046\D?454\D?286/);
      expect(everywhere).toContain('***-***-***');
    }
  );

  it.each([
    ['health_id', 'TREM 5662 1415', /5662 ?1415/],
    ['health_id', 'trem56621415', /56621415/],
    ['health_id', 'ramq: trem 5662 1415', /5662 1415/],
    ['bank_account', '12345-815-1234567', /1234567/],
    ['bank_account', 'transit 12345 institution 815 account 1234567', /1234567/],
    ['bank_account', '815-12345-1234567', /1234567/],
    ['bank_account', 'succursale 12345 institution 815 compte 1234567', /1234567/],
    ['birth_date', 'DOB: 1980-04-12', /1980-04-12/],
    ['birth_date', 'date of birth April 12, 1980', /April 12/],
    ['birth_date', 'né le 12 avril 1980', /12 avril/],
    ['birth_date', 'date de naissance : 12/04/1980', /12\/04/],
    ['birth_date', 'Date of birth:\n1980-04-12', /1980-04-12/],
    ['phones', 'call 5145550199 now', /5145550199/],
    ['phones', 'Tel.5145550199', /5145550199/],
    ['phones', 'call 514    555    0199.', /514 +555/],
  ])('leak-and-brief-fixes-AC2 masks %s: %s', async (type, text, raw) => {
    const { result, everywhere } = await scan(`record ${text} end`);
    expect(everywhere).not.toMatch(raw);
    expect(result.summary_counts[type]).toBe(1);
  });

  it('leak-and-brief-fixes-AC2 keeps the path of an onion link out of the artifacts', () => {
    const link = 'http://abcdefghijklmnop.onion/';
    const res = analyzeLeakText(`${link}TREM56621415/5145550199/jane@corp.example`);
    expect(JSON.stringify(res)).not.toMatch(/56621415|5145550199|jane@/);
    expect(res.artifacts.some((a) => a.masked_value === 'hxxp://abcdefghijklmnop[.]onion')).toBe(true);
  });

  it('leak-and-brief-fixes-AC2 masks every field a gang writes', () => {
    const { profile } = loadSectorConfig({ forceReload: true });
    const items = mergeAndNormalizeRansomwareVictims(
      [{ victim: 'Acme', group: `g ${SIN}`, activity: 'call 5145550199', country: 'CA', attackdate: '2026-12-25T10:00:00Z', description: 'x', data_size: `SIN ${SIN}` } as never],
      [],
      profile
    );
    expect(items).toHaveLength(1);
    expect(JSON.stringify(items)).not.toMatch(/046454286|5145550199/);
  });

  it('leak-and-brief-fixes-AC2 leaves ordinary numbers and dates alone', () => {
    const text = 'Published 2026-12-01, 48211 records, build 20261201, CVE-2026-12345';
    expect(analyzeLeakText(text).redacted_excerpt).toBe(text);
  });

  it('leak-and-brief-fixes-AC3 rates a certain SIN HIGH and only masks an unlabelled number', () => {
    for (const text of ['046 454 286', `SIN ${SIN}`, `NAS: ${SIN}`, `${SIN} (NAS)`, `N.A.S. ${SIN}`]) {
      expect(['HIGH', 'CRITICAL']).toContain(analyzeLeakText(text).risk_level);
    }
    const plain = analyzeLeakText(`ticket ${SIN} closed`);
    expect(plain.risk_level).toBe('LOW');
    expect(plain.redacted_excerpt).not.toContain(SIN);
  });

  it('leak-and-brief-fixes-AC4 masks the values of detectors that are off', () => {
    const res = analyzeLeakText(`jane@corp.example 514-555-0199 SIN ${SIN} DE89370400440532013000`, {
      leakWatch: { org_names: [], domains: [], third_party_watch: [], custom_regex: [], enabled_detectors: ['cves'] },
    });
    for (const raw of ['jane@', '514-555', SIN, 'DE89370400440532013000']) {
      expect(res.redacted_excerpt).not.toContain(raw);
    }
    expect(res.summary_counts.emails).toBeUndefined();
  });

  it('leak-and-brief-fixes-AC5 says that names and addresses are not masked', () => {
    const html = renderToStaticMarkup(
      React.createElement(DarkDeskView, {
        sectorCode: 'X', sectorName: 'X', initialLeaks: [], onCloseToGrid: () => {}, onSelectItem: () => {},
      })
    );
    expect(html).toContain('Names and postal addresses are not masked');
  });

  it('leak-and-brief-fixes-AC6 takes the rules from the sector file', () => {
    const { profile } = loadSectorConfig({ forceReload: true });
    const codes = analyzeLeakText(`SIN ${SIN}`, { regulations: leakRegulations(profile) }).matched_regulations;
    expect(codes).toEqual(expect.arrayContaining(['LAW-25', 'PIPEDA']));
    expect(analyzeLeakText('nothing here', { regulations: leakRegulations(profile) }).matched_regulations).toEqual([]);
    expect(fs.readFileSync('src/lib/dark/ail-analyzer.ts', 'utf-8')).not.toMatch(/PCI-DSS|GLBA|NYDFS|NAIC|HIPAA|SEC-8K|DORA|SOC2|GDPR/);
  });

  it('leak-and-brief-fixes-AC7 loads a sector file without the section and rejects unknown data', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leak-rules-'));
    const file = path.join(dir, 'sector.config.yaml');
    const yaml = fs.readFileSync('sector.config.yaml', 'utf-8');
    const load = (text: string) => {
      fs.writeFileSync(file, text);
      return loadSectorConfig({ configPath: file, forceReload: true });
    };
    try {
      const without = load(yaml.replace(/^ {6}leak_rules:\n(?: {8}.*\n)+/gm, ''));
      expect(without.profile.dark_intel?.leak_rules).toBeUndefined();
      expect(() => load(yaml.replace('LAW-25: ["sin"', 'LAW-25: ["shoe_size"'))).toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['digits', '1'], ['groups', '123 '], ['dashes', '046-'], ['letters', 'ABCD'], ['transit', 'transit '],
    ['birth words', 'date of birth '], ['born', 'born '], ['health', 'TREM 56'], ['accounts', '12345-815-'],
    ['SIN list', '046454286 '], ['spaces', ' '], ['phones', '514555'],
    ['labels', 'ramq '], ['institutions', 'institution 815 '], ['underscores', '___'],
  ])('leak-and-brief-fixes-AC10 scans 120,000 characters of %s within a second', (_name, unit) => {
    const text = unit.repeat(Math.ceil(120_000 / unit.length)).slice(0, 120_000);
    const start = performance.now();
    analyzeLeakText(text);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('leak-and-brief-fixes: many different values', () => {
  const passes = (digits: string) =>
    [...digits].reduce((sum, c, i) => sum + (i % 2 ? (Number(c) * 2 > 9 ? Number(c) * 2 - 9 : Number(c) * 2) : Number(c)), 0) % 10 === 0;
  const lists: Array<[string, () => string[]]> = [
    ['SINs', () => Array.from({ length: 125_000 }, (_, i) => String(100_000_000 + i)).filter(passes)],
    ['phones', () => Array.from({ length: 11_000 }, (_, i) => String(5_142_000_000 + i * 13))],
    ['emails', () => Array.from({ length: 6_000 }, (_, i) => `samestart1234${i}@corp.ca`)],
    ['dates', () => Array.from({ length: 8_000 }, (_, i) => `dob ${1900 + (i % 100)}-${1 + (i % 12)}-${1 + (i % 28)}`)],
    ['nested passwords', () => Array.from({ length: 480 }, (_, i) => `a@b.co:${'a'.repeat(i + 6)}`)],
    ['nested passwords with an own end', () => Array.from({ length: 480 }, (_, i) => `a@b.co:${'a'.repeat(i + 6)}b`)],
  ];
  it.each(lists)('leak-and-brief-fixes-AC10 scans 120,000 characters of different %s within a second', (_name, make) => {
    const text = make().join(' ').slice(0, 120_000);
    expect(text.length).toBeGreaterThan(110_000);
    const start = performance.now();
    analyzeLeakText(text);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('leak-and-brief-fixes: finding values again', () => {
  it('leak-and-brief-fixes-AC1 covers the same characters as a search per value', () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const word = (length: number) => Array.from({ length }, () => 'abc'[random(3)]).join('');
    for (let round = 0; round < 500; round++) {
      const text = word(60);
      const values = Array.from({ length: 1 + random(8) }, () => word(1 + random(7)));
      const expected = new Set<number>();
      for (const value of values)
        for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + 1))
          for (let i = 0; i < value.length; i++) expected.add(at + i);
      const covered = new Set<number>();
      for (const { start, end, value } of findValues(text, values)) {
        expect(text.slice(start, end)).toBe(value);
        for (let i = start; i < end; i++) covered.add(i);
      }
      expect([...covered].sort((a, b) => a - b)).toEqual([...expected].sort((a, b) => a - b));
    }
  });
});

describe('leak-and-brief-fixes: brief and requests', () => {
  it('leak-and-brief-fixes-AC8 drops an imported brief after 24 hours and keeps it stored', () => {
    const config = loadSectorConfig({ forceReload: true });
    const free = generateDeterministicBrief([], config);
    saveBrief(free);
    const latest = () => getLatestBrief(config.profile.short_code, config.configHash)!.id;
    const importAt = (id: string, hours: number) =>
      saveBrief({ ...free, id, provider: 'manual-import', generated_at: new Date(Date.now() - hours * 3_600_000).toISOString() });
    importAt('old', 25);
    expect(latest()).toBe(free.id);
    importAt('young', 23);
    expect(latest()).toBe('young');
    expect(getDb().prepare("SELECT count(*) AS n FROM biso_briefs WHERE id = 'old'").get()).toEqual({ n: 1 });
  });

  it.each(['limit=abc', 'offset=x', 'minCvss=high', 'minEpss=NaN', 'limit=1.5', 'limit=Infinity'])(
    'leak-and-brief-fixes-AC9 answers 400 to %s',
    async (query) => {
      const res = await getItems(new NextRequest(`http://localhost:3000/api/items?${query}`, { headers: local }));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/^Invalid request/);
    }
  );

  it('leak-and-brief-fixes-AC9 still answers good requests, and 400 to a broken id', async () => {
    const ok = await getItems(new NextRequest('http://localhost:3000/api/items?limit=5&minCvss=7.5&offset=', { headers: local }));
    expect(ok.status).toBe(200);
    const bad = await getCve(new NextRequest('http://localhost:3000/api/cve/x', { headers: local }), {
      params: Promise.resolve({ id: '%E0%A4%A' }),
    });
    expect(bad.status).toBe(400);
  });
});
