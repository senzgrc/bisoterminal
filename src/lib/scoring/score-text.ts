import type { IntelItem } from '../types';

export const NOT_SCORED = 'not scored yet';

type Scored = Pick<IntelItem, 'item_type' | 'cvss_score' | 'severity' | 'is_kev'>;

export function isUnscored(item: Pick<IntelItem, 'item_type' | 'cvss_score'>): boolean {
  return item.item_type === 'cve' && item.cvss_score === null;
}

/** A CVE without a score has no severity to show, except a KEV, which is at least HIGH. */
export function severityText(item: Scored): string {
  return isUnscored(item) && !item.is_kev ? NOT_SCORED : item.severity;
}

export function cvssText(item: Pick<IntelItem, 'item_type' | 'cvss_score'>): string {
  if (typeof item.cvss_score === 'number') return item.cvss_score.toFixed(1);
  return isUnscored(item) ? NOT_SCORED : 'N/A';
}
