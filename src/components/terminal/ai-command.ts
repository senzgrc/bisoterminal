export function isAiCommand(raw: string): boolean {
  return raw.trim().toUpperCase() === 'AI';
}

export function filterAiWire<T extends { id: string }>(wire: T[], ids: string[]): T[] {
  const wanted = new Set(ids);
  return wire.filter((i) => wanted.has(i.id));
}
