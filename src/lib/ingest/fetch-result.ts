import type { RawIntelItem } from '../types';

export interface FetchResult {
  items: RawIntelItem[];
  /** The source has nothing new; this counts as a successful check. */
  unchanged?: boolean;
  /** Date of the source's newest item, if the items do not show it. */
  newest?: string | null;
  /** Items the fetcher stored itself. */
  stored?: number;
  /** Remembers the position. Called only after the items were stored. */
  commit?: () => void;
}
