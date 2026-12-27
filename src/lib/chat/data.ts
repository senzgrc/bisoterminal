import { loadSectorConfig } from '../config/sector-loader';
import { loadCurrentBrief } from '../dashboard';
import { ensureCurrentSectorScores, getAllIntelItems } from '../db/repository';
import { listChanges } from '../db/regulatory';
import type { RegulatoryChange } from '../regulatory';
import type { BisoBrief, IntelItem, LoadedSectorConfig } from '../types';

export interface ChatData {
  config: LoadedSectorConfig;
  items: IntelItem[];
  brief: BisoBrief;
  /** Legal changes, on a sector with a regulatory watch. */
  changes?: RegulatoryChange[];
  /** When set, a question sends only these lines. */
  only?: string[];
}

/** Stored data only: no network request. Notes, tasks and the watchlist are never read. */
export function loadChatData(): ChatData {
  const config = loadSectorConfig();
  const rescored = ensureCurrentSectorScores(config);
  const items = getAllIntelItems();
  return {
    config,
    items,
    brief: loadCurrentBrief(config, items, rescored),
    ...(config.regulatory_watch ? { changes: listChanges() } : {}),
  };
}
