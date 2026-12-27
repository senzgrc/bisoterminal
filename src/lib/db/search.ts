import { countryCode } from '../country';
import { isUnscored } from '../scoring/score-text';
import type { ItemType, Severity } from '../types';
import { getDb, type SQLiteDatabase } from './client';

export type SearchScope = 'all' | 'cve' | 'kev' | 'news' | 'leaks';

/** Only what a result row shows. */
export interface SearchRow {
  id: string;
  cve_id: string | null;
  item_type: ItemType;
  title: string;
  source_name: string;
  severity: Severity | null;
  is_kev: boolean;
  published_at: string;
  dark_country: string | null;
}

// Named, so that a later item type does not appear by accident. The `+` keeps SQLite on one
// scan instead of thousands of index lookups.
const SCOPES: Record<SearchScope, string> = {
  all: "+item_type IN ('cve', 'advisory', 'news', 'dark_leak')",
  cve: "+item_type = 'cve'",
  kev: "+item_type = 'cve' AND is_kev = 1",
  news: "+item_type = 'news'",
  leaks: "+item_type = 'dark_leak'",
};
const TEXT_COLUMNS = ['title', 'summary', 'id', 'cve_id', 'source_name', 'dark_group', 'dark_country'];
const JSON_COLUMNS = ['vendors_json', 'matched_vendors_json', 'matched_actors_json', 'tags_json'];

/** Lower case for A-Z only, as SQLite compares. */
const fold = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** The words to look for, longest first; a word inside another one adds nothing. */
function searchWords(q: string): string[] {
  const words = [...new Set(fold(q).split(/[\s\p{Cc}]+/u).filter(Boolean))].sort(
    (a, b) => b.length - a.length
  );
  return words.filter((w, i) => !words.slice(0, i).some((longer) => longer.includes(w)));
}

/** At most 160 characters on one line, without half of a split character. */
const cutTitle = (title: string) =>
  title.replace(/[\s\p{Cc}]+/gu, ' ').slice(0, 160).replace(/\p{Cs}/gu, '');

export function searchItems(q: string, scope: SearchScope, db: SQLiteDatabase = getDb()): SearchRow[] {
  const text = q.trim();
  const country = scope === 'leaks' ? countryCode(text) : null;
  // A two-letter country code matches the country only; a country name also matches as text.
  const words = country && text.length === 2 ? [] : searchWords(text);
  if (!country && words.length === 0) return [];

  const params: unknown[] = [];
  const bind = (value: unknown) => `?${params.push(value)}`;
  const inTitle: string[] = [];
  const everyWord = words.map((word) => {
    const p = bind(`%${word.replace(/[\\%_]/g, '\\$&')}%`);
    const like = (column: string) => `${column} LIKE ${p} ESCAPE '\\'`;
    inTitle.push(like('title'));
    // Stored lists contain JSON punctuation, so a word with such a character reads their values.
    const lists = JSON_COLUMNS.map((column) =>
      /["\\[\],]/.test(word)
        ? `EXISTS (SELECT 1 FROM json_each(${column}) WHERE ${like('value')})`
        : like(column)
    );
    return `(${[...TEXT_COLUMNS.map(like), ...lists].join(' OR ')})`;
  });

  const matches: string[] = [];
  if (country) matches.push(`dark_country = ${bind(country)}`);
  if (everyWord.length > 0) matches.push(`(${everyWord.join(' AND ')})`);
  const exact = bind(text);
  const limit = bind(scope === 'all' ? 3 : 8);

  // Rank only row ids and sort keys, then read the few rows that win.
  const sql = `
    SELECT i.id, i.cve_id, i.item_type, i.title, i.source_name, i.severity, i.cvss_score,
           i.is_kev, i.published_at, i.dark_country
    FROM (
      SELECT row, ROW_NUMBER() OVER (
        PARTITION BY kind ORDER BY rank, priority DESC, published DESC
      ) AS n
      FROM (
        SELECT rowid AS row, item_type AS kind, biso_priority_score AS priority, published_at AS published,
          CASE
            WHEN id = ${exact} COLLATE NOCASE OR cve_id = ${exact} COLLATE NOCASE THEN 0
            ${inTitle.length > 0 ? `WHEN ${inTitle.join(' AND ')} THEN 1` : ''}
            ELSE 2
          END AS rank
        FROM intel_items
        WHERE ${SCOPES[scope]} AND (${matches.join(' OR ')})
      )
    )
    JOIN intel_items i ON i.rowid = row
    WHERE n <= ${limit}
    ORDER BY CASE i.item_type WHEN 'cve' THEN 0 WHEN 'advisory' THEN 1 WHEN 'news' THEN 2 ELSE 3 END, n
  `;

  return db
    .prepare(sql)
    .all(...params)
    .map((r) => {
      const item_type = r.item_type as ItemType;
      const cvss_score = typeof r.cvss_score === 'number' ? r.cvss_score : null;
      const is_kev = Number(r.is_kev) === 1;
      return {
        id: String(r.id),
        cve_id: r.cve_id ? String(r.cve_id) : null,
        item_type,
        title: cutTitle(String(r.title)),
        source_name: String(r.source_name),
        severity: isUnscored({ item_type, cvss_score }) && !is_kev ? null : (r.severity as Severity),
        is_kev,
        published_at: String(r.published_at),
        dark_country: r.dark_country ? String(r.dark_country) : null,
      };
    });
}
