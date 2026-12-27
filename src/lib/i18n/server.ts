import { cookies, headers } from 'next/headers';
import { chooseLang, LANG_COOKIE, type Lang } from './index';

/** The language of this request, so that the first drawing is already right. */
export async function requestLang(): Promise<Lang> {
  const [jar, head] = await Promise.all([cookies(), headers()]);
  return chooseLang(jar.get(LANG_COOKIE)?.value, head.get('accept-language'));
}
