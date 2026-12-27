import fs from 'node:fs';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { fmtDateShort, fmtTimeShort } from '@/components/terminal/format';
import { useBrowserZone } from '@/components/terminal/useBrowserZone';
import { defangUrl } from '@/lib/dark/defang';
import { decodeEntities, parseFrenchDate } from '@/lib/ingest/feed-text';
import { extractFirstCveId, stripHtml } from '@/lib/ingest/http';
import { NewsWirePane } from '@/components/terminal/NewsWirePane';

const read = (file: string) => fs.readFileSync(file, 'utf8');

describe('sonar-cleanup', () => {
  it('sonar-cleanup-AC1 the server draws wire times in UTC, whatever its own zone is', () => {
    const Zone = () => createElement('i', null, String(useBrowserZone()));
    expect(renderToString(createElement(Zone))).toBe('<i>UTC</i>');
    const item = {
      id: 'W1', item_type: 'news', title: 'T', summary: '', source_name: 'S', url: '', published_at: '2026-12-26T23:30:00.000Z',
      sector_fit_score: 40, tags: [], matched_vendors: [], matched_regulations: [], matched_actors: [], matched_keywords: [],
    };
    const before = process.env.TZ;
    try {
      for (const zone of ['America/Toronto', 'Asia/Tokyo']) {
        process.env.TZ = zone;
        const html = renderToString(
          createElement(NewsWirePane, {
            wire: [item], advisories: [], research: [], researchPublishers: [], onInspectId() {}, sectorCode: 'X', selectedId: null,
            isMaximized: false, onToggleMaximize() {}, onSelectItem() {},
          } as any)
        );
        expect(html, zone).toContain('>23:30<');
        expect(html, zone).toContain('>DEC 26<');
      }
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  it('sonar-cleanup-AC1 times and dates follow the asked zone, and midnight is 00', () => {
    expect(fmtTimeShort('2026-01-01T00:05:00Z', 'UTC')).toBe('00:05');
    expect(fmtTimeShort('2026-01-01T00:05:00Z', 'America/Toronto')).toBe('19:05');
    expect(fmtDateShort('2026-01-01T00:05:00Z', 'America/Toronto')).toBe('DEC 31');
    expect(fmtDateShort('2026-12-05T12:00:00Z', 'UTC')).toBe('DEC 05');
    expect(fmtDateShort('nonsense')).toBe('nonsense');
    expect(fmtTimeShort(null)).toBe('--:--');
  });

  it('sonar-cleanup-AC1 an age on the first screen may differ by a minute without an error', () => {
    for (const file of ['BisoBriefPane', 'VulnMonitorPane']) {
      const source = read(`src/components/terminal/${file}.tsx`);
      const ages = source.match(/\{ago\(/g)!.length;
      expect(source.match(/suppressHydrationWarning>\s*\{ago\(/g)?.length, file).toBe(ages);
    }
  });

  it('sonar-cleanup-AC2 the two charts have a name for screen readers', () => {
    const charts = read('src/components/terminal/charts/SvgCharts.tsx');
    const named = charts.match(/<svg\s[^>]*(?:aria-label|aria-hidden|role)/g)?.length ?? 0;
    expect(named).toBe(charts.match(/<svg\s/g)!.length);
  });

  it('sonar-cleanup-AC4 the text helpers give the same result as before', () => {
    expect(stripHtml('<b>A&amp;B</b>&nbsp;&lt;x&gt; &quot;q&quot; &#39;s&apos; &#233;')).toBe(`A&B <x> "q" 's' é`);
    expect(extractFirstCveId('see cve-2026-12345, CVE-2025-1111')).toBe('CVE-2026-12345');
    expect(defangUrl('https://evil.example.com/a.b')).toBe('hxxps://evil[.]example[.]com/a.b');
    expect(decodeEntities('&#x41;&#66;&constructor;')).toBe('AB&constructor;');
    expect(parseFrenchDate('1er janvier 2026')).toMatch(/^2026-01-01/);
  });

  it('sonar-cleanup-AC3 comparisons that treat an unreadable date as old stay', () => {
    expect(read('src/lib/ingest/orchestrator.ts')).toMatch(/!\(Date\.now\(\) - Date\.parse\(.*\) < 60 \* 60 \* 1000\)/);
    expect(read('src/lib/support.ts')).toContain('!(left <= WARN_DAYS)');
  });
});
