/** The NVD's yearly files, made up, and a snapshot from numbers written by hand. */
import crypto from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { LANDSCAPE_CATEGORIES, type LandscapeSnapshot } from '@/lib/landscape';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Doc = Record<string, any>;

const vector = { cvssMetricV40: 'CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:N/VA:N/SC:H/SI:H/SA:H', cvssMetricV31: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:N/A:N', cvssMetricV2: 'AV:N/AC:L/Au:N/C:P/I:N/A:N' };
export const metric = (version: keyof typeof vector, baseSeverity: string, type = 'Primary', vectorString = vector[version]): Doc => ({
  [version]: [{ type, ...(version === 'cvssMetricV2' ? { baseSeverity } : {}), cvssData: { baseScore: 5, vectorString, ...(version === 'cvssMetricV2' ? {} : { baseSeverity }) } }],
});
export const cpe = (...names: string[]): Doc => ({
  configurations: [{ nodes: [{ cpeMatch: names.map((n) => ({ vulnerable: true, criteria: `cpe:2.3:${n}:thing:1:*:*:*:*:*:*:*` })) }] }],
});
let number = 0;
export const cve = (published: string, extra: Doc = {}): Doc => ({
  id: `CVE-2026-${10_000 + number++}`,
  published: published.length === 10 ? `${published}T00:00:00.000` : published,
  vulnStatus: 'Analyzed',
  metrics: metric('cvssMetricV31', 'HIGH'),
  ...extra,
});

export interface FakeNvd {
  modified: string;
  /** By the year of the file. The others are empty. */
  files: Record<number, Doc[]>;
}

/** Answers like nvd.nist.gov. `breakFile` changes what is sent, but not the checksum. */
export function nvdFetch(data: () => FakeNvd | null, onUrl: (url: string) => void = () => {}, breakFile: (body: Buffer, year: number) => Buffer = (b) => b) {
  return async (input: unknown) => {
    const url = String(input);
    onUrl(url);
    const nvd = data();
    if (!nvd) throw new Error('offline');
    const [, year, kind] = /^https:\/\/nvd\.nist\.gov\/feeds\/json\/cve\/2\.0\/nvdcve-2\.0-(\d{4})\.(meta|json\.gz)$/.exec(url) ?? [];
    if (!year) throw new Error(`Unexpected URL: ${url}`);
    const text = JSON.stringify({ resultsPerPage: 1, vulnerabilities: (nvd.files[Number(year)] ?? []).map((c) => ({ cve: c })) });
    if (kind === 'json.gz') return new Response(new Uint8Array(breakFile(gzipSync(text), Number(year))));
    const sum = crypto.createHash('sha256').update(text).digest('hex').toUpperCase();
    return new Response(`lastModifiedDate:${nvd.modified}\r\nsize:1\r\nsha256:${sum}\r\n`);
  };
}

const severities = () => ({ Critical: 0, High: 0, Medium: 0, Low: 0, Unknown: 0 });
const part = (raw: Doc = {}) => ({
  total: 0, critical: 0, kev: 0, ...raw,
  severity: { ...severities(), ...raw.severity }, kevSeverity: { ...severities(), ...raw.kevSeverity },
});
const slice = (raw: Doc): any => ({
  ...part(raw),
  categories: Object.fromEntries(LANDSCAPE_CATEGORIES.map((c) => [c, part(raw.categories?.[c])])),
  ...(raw.through ? { through: slice(raw.through) } : {}),
});

/** A snapshot from hand-written numbers, for the tests of the charts. */
export function handMadeSnapshot(summary: Doc, monthly: Doc, fetchedAt: string): LandscapeSnapshot {
  const { start, end, nvdLastSync = end, kevLastSync = end } = summary.coverage;
  const { partialYear, endMonthDay, endTime = '' } = summary.comparisonWindow;
  return {
    schema_version: 1,
    fetched_at: fetchedAt,
    generated_at: summary.generatedAt,
    coverage: { start, end, nvd_last_sync: nvdLastSync, kev_last_sync: kevLastSync },
    comparison_window: { partial_year: partialYear, end_month_day: endMonthDay, end_time: endTime },
    total_cves: summary.totalCves,
    catalog_kev: summary.catalogKev ?? 0,
    weakness_labels: { ...summary.weaknessLabels?.names },
    years: summary.years.map(slice),
    monthly: { categories: {}, publishers: {}, all: monthly.all, ...(monthly.categories && { categories: monthly.categories }), ...(monthly.publishers && { publishers: monthly.publishers }) },
  };
}
