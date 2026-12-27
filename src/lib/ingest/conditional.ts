import { getMeta, setMeta } from '../db/repository';
import { fetchConditional, type Validators } from './http';

type Stored = Validators & { url: string; config_hash: string };

function readAll(): Record<string, Stored> {
  try {
    const value: unknown = JSON.parse(getMeta('http_validators') ?? '{}');
    return value && typeof value === 'object' ? (value as Record<string, Stored>) : {};
  } catch {
    return {};
  }
}

/** How a source asks: `force` always asks for the full file. */
export interface CheckMode {
  force: boolean;
  configHash: string;
}

/**
 * Asks for a file only if it changed since it was last stored. Call `commit` after the
 * items were stored; until then the next check asks for the full file.
 */
export async function fetchIfChanged(
  sourceId: string,
  url: string,
  mode: CheckMode,
  options: Parameters<typeof fetchConditional>[1]
): Promise<{ notModified: true } | { notModified: false; text: string; commit: () => void }> {
  const known = readAll()[sourceId];
  const usable = !mode.force && known?.url === url && known.config_hash === mode.configHash;
  const res = await fetchConditional(url, { ...options, validators: usable ? known : undefined });
  if (res.notModified) return res;

  const save = (entry?: Stored) => {
    const all = readAll();
    if (entry) all[sourceId] = entry;
    else delete all[sourceId];
    setMeta('http_validators', JSON.stringify(all));
  };
  save();
  const { etag, last_modified } = res.validators;
  return {
    notModified: false,
    text: res.text,
    commit: () => {
      if (etag || last_modified) save({ url, config_hash: mode.configHash, etag, last_modified });
    },
  };
}
