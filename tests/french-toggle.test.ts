import { describe, expect, it } from 'vitest';
import { textFor } from '@/components/terminal/useText';
import { chooseLang, formatNumber, translate, translateKnown } from '@/lib/i18n';
import { FR } from '@/lib/i18n/fr';

describe('french-toggle texts', () => {
  it('french-toggle-AC5 every text has French with the same slots', () => {
    const slots = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
    for (const [en, fr] of Object.entries(FR)) {
      expect(fr.trim(), en).not.toBe('');
      expect(slots(fr), en).toEqual(slots(en));
    }
    // @ts-expect-error a text without French fails the type check
    expect(translate('en', 'A text without French')).toBe('A text without French');
    // @ts-expect-error so does a forgotten value
    expect(translate('en', '{age} ago')).toBe('{age} ago');
  });

  it('french-toggle-AC3 the stored choice wins, then the browser', () => {
    expect(chooseLang('en', 'fr-CA')).toBe('en');
    expect(chooseLang('fr', 'en')).toBe('fr');
    expect(chooseLang(undefined, 'fr-CA,fr;q=0.9,en;q=0.8')).toBe('fr');
    expect(chooseLang(undefined, 'en-CA,fr;q=0.9')).toBe('en');
    expect(chooseLang(undefined, 'de, en;q=0.5, fr;q=0.7')).toBe('fr');
    expect(chooseLang('<x>', 'fr;q=0')).toBe('en');
    expect(chooseLang(undefined, null)).toBe('en');
  });

  it('french-toggle-AC4 numbers and ages follow Canadian French, English is unchanged', () => {
    const twoHours = new Date(Date.now() - 2 * 3_600_000 - 5000).toISOString();
    expect(textFor('fr').t('{age} ago', { age: textFor('fr').age(twoHours) })).toBe('il y a 2 h');
    expect(textFor('en').t('{age} ago', { age: textFor('en').age(twoHours) })).toBe('2h ago');
    expect(formatNumber('fr', 47.25, 1)).toMatch(/^47,[23]$/);
    expect(formatNumber('en', 47.2, 1)).toBe('47.2');
  });

  it('french-toggle-AC9 an unknown text stays English and says so', () => {
    expect(translateKnown('fr', 'NEVER')).toEqual({ text: 'JAMAIS', english: false });
    expect(translateKnown('fr', 'Something new')).toEqual({ text: 'Something new', english: true });
    expect(translateKnown('fr', 'toString').english).toBe(true);
  });

  it('french-toggle-AC4 a server text with values in it gets French values too', () => {
    const fr = (text: string) => translateKnown('fr', text).text.replaceAll('\u00a0', ' ');
    expect(fr('VS 2025: 41,234')).toBe('2025 : 41 234');
    expect(fr('1,234 (56.7%) · 90.1% ASSESSED')).toBe('1 234 (56,7 %) · 90,1 % ÉVALUÉES');
    expect(fr('MATCHED YTD WINDOW: JAN 1 – DEC 3 (2026 VS 2025)')).toBe('MÊME PÉRIODE : 1 JAN – 3 DÉC (2026 ET 2025)');
    expect(fr('No successful check for 51m')).toBe('Aucune vérification réussie depuis 51 min');
    expect(fr('Failing: last check failed')).toBe('En échec : la dernière vérification a échoué');
    expect(fr('CVE-2026-1234')).toBe('CVE-2026-1234');
    // Hostile text never takes long.
    const start = performance.now();
    translateKnown('fr', '/' + 'a '.repeat(50_000));
    expect(performance.now() - start).toBeLessThan(500);
  });
});
