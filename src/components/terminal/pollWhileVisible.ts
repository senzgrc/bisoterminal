/** Repeats `load` while the tab is shown, and at once when it is shown again. Returns the stop function. */
export function pollWhileVisible(load: () => Promise<void>, everyMs: number): () => void {
  const loadIfShown = () => {
    if (!document.hidden) void load();
  };
  const timer = setInterval(loadIfShown, everyMs);
  document.addEventListener('visibilitychange', loadIfShown);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', loadIfShown);
  };
}
