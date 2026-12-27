/** Country names and codes from the built-in `Intl` data. */
const NAMES = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** The current code for two letters (UK becomes GB), or null when they are no country. */
function region(code: string): string | null {
  const current = new Intl.Locale(`und-${code}`).region;
  return current && current !== 'ZZ' && NAMES.of(current) ? current : null;
}

/** The code for a two-letter code or a full English country name, else null. */
export function countryCode(arg: string): string | null {
  const text = arg.trim().toLowerCase();
  if (/^[a-z]{2}$/.test(text)) return region(text.toUpperCase());
  for (const a of LETTERS) {
    for (const b of LETTERS) {
      const code = region(a + b);
      if (code && NAMES.of(code)!.toLowerCase() === text) return code;
    }
  }
  return null;
}
