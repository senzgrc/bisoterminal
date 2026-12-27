import { useSyncExternalStore } from 'react';

const neverChanges = () => () => {};

/**
 * 'UTC' on the server and in the first draw, then undefined: the browser's own zone. Without this
 * the server's times differ from the browser's, and React throws the page away and draws it again.
 */
export function useBrowserZone(): string | undefined {
  return useSyncExternalStore<string | undefined>(
    neverChanges,
    () => undefined,
    () => 'UTC'
  );
}
