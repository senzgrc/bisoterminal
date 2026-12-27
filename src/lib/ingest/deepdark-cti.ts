import crypto from 'node:crypto';
import { MAX_DARK_FEED_BYTES, fetchTextWithTimeout } from './http';
import { clickableDarkUrl, defangUrl, isOnionUrl } from '../dark/defang';
import type { DarkSourceCategory, DarkSourceEntry, DarkSourceStatus } from '../types';

export const DEEPDARK_RAW_BASE = 'https://raw.githubusercontent.com/fastfire/deepdarkCTI/main';

export interface DeepDarkCatalogSpec {
  file: string;
  category: DarkSourceCategory;
  label: string;
}

export const DEEPDARK_CATALOGS: DeepDarkCatalogSpec[] = [
  { file: 'ransomware_gang.md', category: 'ransomware_gang', label: 'Ransomware Gangs (DLS)' },
  { file: 'cve_most_exploited.md', category: 'cve_poc', label: 'Most Exploited CVEs & PoCs' },
  { file: 'telegram_threat_actors.md', category: 'telegram_actor', label: 'Telegram Threat Actors' },
  { file: 'telegram_infostealer.md', category: 'telegram_infostealer', label: 'Telegram Infostealers' },
  { file: 'forum.md', category: 'forum', label: 'Underground Forums' },
  { file: 'markets.md', category: 'market', label: 'Underground Markets' },
  { file: 'exploits.md', category: 'exploit', label: 'Exploit Sources' },
  { file: 'maas.md', category: 'maas', label: 'Malware-as-a-Service' },
];

export function normalizeDarkStatus(raw: string | undefined): DarkSourceStatus {
  const s = (raw ?? '').trim().toUpperCase();
  if (s === 'ONLINE' || s === 'ACTIVE' || s === 'UP') return 'ONLINE';
  if (s === 'OFFLINE' || s === 'SEIZED' || s === 'DOWN' || s === 'CLOSED' || s === 'DEAD') return 'OFFLINE';
  if (s === 'VALID') return 'VALID';
  if (s === 'EXPIRED' || s === 'INVALID' || s === 'BANNED') return 'EXPIRED';
  return 'UNKNOWN';
}

function parseMarkdownLink(cell: string): { label: string; url: string } {
  const trimmed = cell.trim();
  // Neither part may hold a "[", so a long run of them is not searched again from each one.
  const md = /\[([^[\]]{1,300})\]\(([^[)]{1,2000})\)/.exec(trimmed);
  if (md) {
    return { label: md[1].trim(), url: md[2].trim() };
  }
  const bareUrl = /https?:\/\/\S+|(?:[a-z2-7]{16,56}\.onion\S*)/i.exec(trimmed);
  if (bareUrl) {
    return { label: trimmed, url: bareUrl[0].trim() };
  }
  return { label: trimmed, url: '' };
}

const MAX_CELL_CHARS = 2000;

function splitMarkdownTableRows(markdown: string): string[][] {
  const rows: string[][] = [];
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('|')) continue;
    // Strip leading & trailing pipes
    const inner = line.replace(/^\|/, '').replace(/\|$/, '');
    // Cells are capped before any pattern runs on them.
    const cells = inner.split('|').map((c) => c.trim().slice(0, MAX_CELL_CHARS));
    // Skip separator rows like | --- | --- |
    if (cells.every((c) => /^[-:\s]*$/.test(c))) continue;
    rows.push(cells);
  }
  // Drop header row if present
  if (rows.length > 0) {
    const first = rows[0].join(' ').toLowerCase();
    if (
      first.includes('name') ||
      first.includes('status') ||
      first.includes('telegram') ||
      first.includes('vendor') ||
      first.includes('cve')
    ) {
      return rows.slice(1);
    }
  }
  return rows;
}

function makeSourceId(category: DarkSourceCategory, key: string): string {
  const hash = crypto.createHash('sha1').update(`${category}:${key}`).digest('hex').slice(0, 14).toUpperCase();
  return `DD-${category.slice(0, 4).toUpperCase()}-${hash}`;
}

/** The largest catalog has about 1,100 rows. Every row is stored and read for each dashboard. */
const MAX_ROWS = 3000;
const MAX_CELL = 1000;

export function parseDeepDarkMarkdown(
  markdown: string,
  category: DarkSourceCategory,
  nowIso: string = new Date().toISOString()
): { entries: DarkSourceEntry[]; cvePocs: Map<string, string[]> } {
  const rows = splitMarkdownTableRows(markdown)
    .slice(0, MAX_ROWS)
    .map((cols) => cols.map((cell) => cell.slice(0, MAX_CELL)));
  const entries: DarkSourceEntry[] = [];
  const cvePocs = new Map<string, string[]>();

  for (const cols of rows) {
    if (cols.length < 2) continue;

    if (category === 'cve_poc') {
      // |Vendor|CVE|Type|PoC|
      const vendor = (cols[0] ?? '').trim();
      const cveMatch = /\bCVE-\d{4}-\d{4,7}\b/.exec((cols[1] ?? '').toUpperCase());
      if (!cveMatch) continue;
      const cveId = cveMatch[0];
      const attackType = (cols[2] ?? '').trim();
      const pocCell = parseMarkdownLink(cols[3] ?? '');
      const rawUrl = pocCell.url || (cols[3] ?? '').trim();
      const safeClickable = clickableDarkUrl(rawUrl, category);

      if (safeClickable) {
        const list = cvePocs.get(cveId) ?? [];
        if (!list.includes(safeClickable)) list.push(safeClickable);
        cvePocs.set(cveId, list);
      }

      entries.push({
        id: makeSourceId(category, `${cveId}:${rawUrl}`),
        category,
        name: `${vendor || 'Unknown'} — ${cveId}`,
        status: 'ONLINE',
        url_raw: rawUrl,
        url_defanged: defangUrl(rawUrl),
        clickable_url: safeClickable,
        is_onion: isOnionUrl(rawUrl),
        actor_name: null,
        attack_type: attackType || null,
        cve_id: cveId,
        vendor: vendor || null,
        description: attackType || 'Actively exploited CVE with public PoC',
        updated_at: nowIso,
      });
      continue;
    }

    if (category === 'telegram_actor') {
      // |Telegram|Status|Threat Actor Name|Type of attacks|
      const link = parseMarkdownLink(cols[0] ?? '');
      const status = normalizeDarkStatus(cols[1]);
      const actor = (cols[2] ?? '').trim() || link.label;
      const attackType = (cols[3] ?? '').trim();
      if (!link.url && !actor) continue;

      entries.push({
        id: makeSourceId(category, `${actor}:${link.url || link.label}`),
        category,
        name: actor || 'Telegram Actor Channel',
        status,
        url_raw: link.url || link.label,
        url_defanged: defangUrl(link.url || link.label),
        clickable_url: '',
        is_onion: false,
        actor_name: actor || null,
        attack_type: attackType || null,
        cve_id: null,
        vendor: null,
        description: attackType || 'Telegram threat actor channel',
        updated_at: nowIso,
      });
      continue;
    }

    if (category === 'telegram_infostealer') {
      // |Telegram|Status|Name|
      const link = parseMarkdownLink(cols[0] ?? '');
      const status = normalizeDarkStatus(cols[1]);
      const name = (cols[2] ?? '').trim() || link.label;
      if (!link.url && !name) continue;

      entries.push({
        id: makeSourceId(category, `${name}:${link.url || link.label}`),
        category,
        name: name || 'Infostealer Channel',
        status,
        url_raw: link.url || link.label,
        url_defanged: defangUrl(link.url || link.label),
        clickable_url: '',
        is_onion: false,
        actor_name: null,
        attack_type: 'Infostealer Logs',
        cve_id: null,
        vendor: null,
        description: 'Telegram infostealer / credential log channel',
        updated_at: nowIso,
      });
      continue;
    }

    if (category === 'ransomware_gang') {
      // |Name|Status|User:Password|Tox ID or other channel|RSS Feed|
      const link = parseMarkdownLink(cols[0] ?? '');
      if (!link.label) continue;
      const status = normalizeDarkStatus(cols[1]);
      const channelNote = (cols[3] ?? '').trim();
      const rawUrl = link.url;
      const cleanActor = link.label.replace(/\s{0,20}\([^()]{0,200}\)\s{0,20}$/, '').trim();

      entries.push({
        id: makeSourceId(category, `${link.label}:${rawUrl}`),
        category,
        name: link.label,
        status,
        url_raw: rawUrl,
        url_defanged: defangUrl(rawUrl),
        clickable_url: clickableDarkUrl(rawUrl, category),
        is_onion: isOnionUrl(rawUrl),
        actor_name: cleanActor || null,
        attack_type: 'Ransomware DLS',
        cve_id: null,
        vendor: null,
        description: channelNote ? `Channel: ${channelNote}` : 'Ransomware leak site / monitor',
        updated_at: nowIso,
      });
      continue;
    }

    // forum | market | exploit | maas => |Name|Status|Description|
    const link = parseMarkdownLink(cols[0] ?? '');
    if (!link.label) continue;
    const status = normalizeDarkStatus(cols[1]);
    const description = (cols[2] ?? '').trim();
    const rawUrl = link.url;

    entries.push({
      id: makeSourceId(category, `${link.label}:${rawUrl}`),
      category,
      name: link.label,
      status,
      url_raw: rawUrl,
      url_defanged: defangUrl(rawUrl),
      clickable_url: clickableDarkUrl(rawUrl, category),
      is_onion: isOnionUrl(rawUrl),
      actor_name: null,
      attack_type: category.toUpperCase(),
      cve_id: null,
      vendor: null,
      description,
      updated_at: nowIso,
    });
  }

  return { entries, cvePocs };
}

export async function fetchDeepDarkCti(): Promise<{
  entries: DarkSourceEntry[];
  cvePocs: Map<string, string[]>;
  catalogErrors: string[];
}> {
  const entries: DarkSourceEntry[] = [];
  const cvePocs = new Map<string, string[]>();
  const catalogErrors: string[] = [];
  const nowIso = new Date().toISOString();

  await Promise.all(
    DEEPDARK_CATALOGS.map(async (cat) => {
      const url = `${DEEPDARK_RAW_BASE}/${cat.file}`;
      try {
        const md = await fetchTextWithTimeout(url, { timeoutMs: 15000, maxBytes: MAX_DARK_FEED_BYTES });
        const parsed = parseDeepDarkMarkdown(md, cat.category, nowIso);
        entries.push(...parsed.entries);
        for (const [cveId, urls] of parsed.cvePocs.entries()) {
          const existing = cvePocs.get(cveId) ?? [];
          for (const u of urls) {
            if (!existing.includes(u)) existing.push(u);
          }
          cvePocs.set(cveId, existing);
        }
      } catch (err) {
        catalogErrors.push(`${cat.file}: ${err instanceof Error ? err.message : String(err)}`);
      }
    })
  );

  if (entries.length === 0 && catalogErrors.length > 0) {
    throw new Error(`deepdarkCTI failed: ${catalogErrors[0]}`);
  }

  return { entries, cvePocs, catalogErrors };
}
