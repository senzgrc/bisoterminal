'use client';

import { createContext, createElement, useContext, type ReactNode } from 'react';
import { formatNumber, translate, translateKnown, type Lang, type TextArgs, type TextKey } from '@/lib/i18n';
import { fmtRelativeAge } from './format';

export const LangContext = createContext<Lang>('en');

const MONTHS = {
  en: ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'],
  fr: ['JAN', 'FÉV', 'MAR', 'AVR', 'MAI', 'JUN', 'JUL', 'AOÛ', 'SEP', 'OCT', 'NOV', 'DÉC'],
};

export function textFor(lang: Lang) {
  const t = <K extends TextKey>(key: K, ...args: TextArgs<K>) => translate(lang, key, ...args);
  const num = (value: number, digits?: number) => formatNumber(lang, value, digits);
  const age = (iso: string | null | undefined) => fmtRelativeAge(iso, lang);
  return {
    lang,
    t,
    num,
    age,
    ago: (iso: string | null | undefined) => t('{age} ago', { age: age(iso) }),
    /** The `lang` of text that stays English. Unset in English, where the page already says it. */
    en: lang === 'fr' ? 'en' : undefined,
    /** A text only known while running, as plain text. */
    known: (text: string) => translateKnown(lang, text).text,
    /** The same to show: what stays English is marked as English. */
    say: (text: string | null | undefined): ReactNode => {
      if (!text || lang === 'en') return text;
      const known = translateKnown(lang, text);
      return known.english ? createElement('span', { lang: 'en' }, known.text) : known.text;
    },
    int: (value: number | null) => (value === null ? '—' : value.toLocaleString(lang === 'fr' ? 'fr-CA' : 'en-US')),
    pct: (value: number | null) => (value === null ? '—' : `${value > 0 ? '+' : ''}${num(value, 1)}${t('%')}`),
    monthName: (month: number) => MONTHS[lang][month - 1],
  };
}

export function useText() {
  return textFor(useContext(LangContext) === 'fr' ? 'fr' : 'en');
}
