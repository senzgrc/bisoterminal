import { describe, expect, it } from 'vitest';
import { parseCisaKevCatalog } from '@/lib/ingest/cisa-kev';
import { parseNvdResponse } from '@/lib/ingest/nvd-cve';
import { parseEpssResponse } from '@/lib/ingest/epss';
import { parseCisaAdvisoriesXml, parseGhsaAdvisories } from '@/lib/ingest/advisories';
import { parseRssOrAtomXml } from '@/lib/ingest/rss';

describe('public feed parsers', () => {
  it('parses CISA KEV JSON catalog', () => {
    const items = parseCisaKevCatalog({
      vulnerabilities: [
        {
          cveID: 'CVE-2025-10001',
          vendorProject: 'Palo Alto Networks',
          product: 'PAN-OS',
          vulnerabilityName: 'PAN-OS Authentication Bypass',
          dateAdded: '2026-12-20',
          shortDescription: 'Auth bypass in management interface.',
          requiredAction: 'Apply vendor mitigations.',
          dueDate: '2027-01-10',
          knownRansomwareCampaignUse: 'Known',
          cwes: ['CWE-287'],
        },
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe('CVE-2025-10001');
    expect(items[0].is_kev).toBe(true);
    expect(items[0].kev_due_date).toBe('2027-01-10');
    expect(items[0].vendors).toContain('Palo Alto Networks');
  });

  it('parses NVD API 2.0 CVE JSON with CVSS v3.1 & CPE vendors', () => {
    const items = parseNvdResponse({
      vulnerabilities: [
        {
          cve: {
            id: 'CVE-2026-22222',
            published: '2026-12-24T12:00:00.000',
            lastModified: '2026-12-24T14:00:00.000',
            descriptions: [{ lang: 'en', value: 'Remote code execution in Fortinet FortiOS.' }],
            metrics: {
              cvssMetricV31: [
                {
                  cvssData: {
                    baseScore: 9.8,
                    baseSeverity: 'CRITICAL',
                    vectorString: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
                  },
                },
              ],
            },
            weaknesses: [{ description: [{ lang: 'en', value: 'CWE-78' }] }],
            configurations: [
              {
                nodes: [
                  {
                    cpeMatch: [{ criteria: 'cpe:2.3:o:fortinet:fortios:7.4.1:*:*:*:*:*:*:*' }],
                  },
                ],
              },
            ],
          },
        },
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0].cvss_score).toBe(9.8);
    expect(items[0].severity).toBe('CRITICAL');
    expect(items[0].cwe_ids).toContain('CWE-78');
    expect(items[0].vendors).toContain('fortinet');
  });

  it('parses FIRST EPSS batch response', () => {
    const map = parseEpssResponse({
      data: [{ cve: 'CVE-2026-22222', epss: '0.8421', percentile: '0.9912' }],
    });
    expect(map.get('CVE-2026-22222')?.epss).toBeCloseTo(0.8421);
  });

  it('parses GitHub Security Advisories & CISA XML advisories', () => {
    const ghsa = parseGhsaAdvisories([
      {
        ghsa_id: 'GHSA-xxxx-yyyy-zzzz',
        cve_id: 'CVE-2026-33333',
        summary: 'Critical auth bypass in enterprise SSO library',
        severity: 'critical',
        cvss: { score: 9.1 },
        vulnerabilities: [{ package: { ecosystem: 'npm', name: 'sso-core' } }],
        published_at: '2026-12-24T10:00:00Z',
      },
    ]);
    expect(ghsa[0].id).toBe('GHSA-xxxx-yyyy-zzzz');
    expect(ghsa[0].item_type).toBe('advisory');

    const cisaXml = `<?xml version="1.0"?><rss><channel><item>
      <title>AA26-350A: Scattered Spider Targeting Insurance Sector</title>
      <link>https://www.cisa.gov/news-events/cybersecurity-advisories/aa26-350a</link>
      <description><![CDATA[<p>Advisory referencing CVE-2026-44444.</p>]]></description>
      <pubDate>Thu, 24 Dec 2026 15:00:00 GMT</pubDate>
    </item></channel></rss>`;
    const cisa = parseCisaAdvisoriesXml(cisaXml);
    expect(cisa[0].id).toBe('CISA-AA26-350A');
    expect(cisa[0].cve_id).toBe('CVE-2026-44444');
  });

  it('parses RSS & Atom feeds and applies optional sector filter_keywords', () => {
    const rssXml = `<?xml version="1.0"?><rss><channel>
      <item>
        <title>Major P&amp;C Insurer Discloses Ransomware Incident Under NYDFS</title>
        <link>https://example.com/cyber-story</link>
        <description>&lt;p&gt;Claims portal impacted.&lt;/p&gt;</description>
        <pubDate>Thu, 24 Dec 2026 16:00:00 GMT</pubDate>
      </item>
      <item>
        <title>Quarterly Auto Weather Outlook for Midwest</title>
        <link>https://example.com/weather</link>
        <description>Mild temperatures expected.</description>
        <pubDate>Thu, 24 Dec 2026 15:00:00 GMT</pubDate>
      </item>
    </channel></rss>`;

    const filtered = parseRssOrAtomXml(rssXml, {
      id: 'insurance-journal-cyber',
      name: 'Insurance Journal',
      url: 'https://example.com/rss',
      category: 'sector-news',
      filter_keywords: ['ransomware', 'cyber', 'nydfs'],
    });
    expect(filtered).toHaveLength(1);
    expect(filtered[0].title).toContain('NYDFS');
  });
});
