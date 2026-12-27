import { getDb } from '../db/client';

const KEY = 'chosen_sector';

/**
 * The sector picked in the terminal, or else the one of the settings file. The choice also keeps what the file
 * said at that moment: when somebody changes the file later, the file counts again.
 */
export function resolveSector(fileSector: string, available: string[]): string {
  try {
    const row = getDb().prepare('SELECT value FROM app_meta WHERE key = ?').get(KEY);
    const choice = JSON.parse(String(row?.value ?? 'null')) as { key?: unknown; file?: unknown } | null;
    if (choice?.file === fileSector && typeof choice.key === 'string' && available.includes(choice.key)) return choice.key;
  } catch {
    // no readable choice: the file counts
  }
  return fileSector;
}

export function saveChosenSector(key: string, fileSector: string): void {
  getDb()
    .prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(KEY, JSON.stringify({ key, file: fileSector }));
}
