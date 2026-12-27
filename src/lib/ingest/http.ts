import { fetchFollowingPublic } from './redirects';

/** The text helpers have their own file because the browser uses them too. */
export * from './text';

const DEFAULT_USER_AGENT =
  'BISO-ThreatIntel-Terminal/1.0 (+https://localhost; security-research-aggregator)';

export const MAX_DARK_FEED_BYTES = 10_000_000;
/** For every source without its own limit. Counts bytes after decompression. */
const DEFAULT_MAX_BYTES = 10_000_000;

interface FetchOptions {
  timeoutMs?: number;
  headers?: Record<string, string>;
  redirect?: RequestRedirect;
  maxBytes?: number;
  /** Keep the first `maxBytes` of a larger answer instead of failing. */
  truncate?: boolean;
}

export async function readCapped(res: Response, maxBytes: number, truncate = false): Promise<string> {
  if (!res.body) {
    const whole = await res.text();
    if (Buffer.byteLength(whole) <= maxBytes) return whole;
    if (truncate) return Buffer.from(whole).subarray(0, maxBytes).toString();
    throw new Error('Response too large');
  }
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  const reader = res.body.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      if (truncate) return text + decoder.decode(value.subarray(0, value.byteLength - (size - maxBytes)));
      throw new Error('Response too large');
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export interface Validators {
  etag?: string;
  last_modified?: string;
}

export type ConditionalResponse =
  | { notModified: true }
  | { notModified: false; text: string; validators: Validators };

/** A request that sends the conditions of an earlier answer, if given. */
export async function fetchConditional(
  url: string,
  options?: FetchOptions & { validators?: Validators }
): Promise<ConditionalResponse> {
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? 15000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const { etag, last_modified } = options?.validators ?? {};

  try {
    const init = { signal: controller.signal, cache: 'no-store' as const };
    const headers = {
      'User-Agent': DEFAULT_USER_AGENT,
      Accept: 'application/json, application/xml, application/rss+xml, application/atom+xml, text/xml, */*',
      ...(etag ? { 'If-None-Match': etag } : {}),
      ...(last_modified ? { 'If-Modified-Since': last_modified } : {}),
    };
    const res = options?.redirect
      ? await fetch(url, { ...init, headers: { ...headers, ...options.headers }, redirect: options.redirect })
      : await fetchFollowingPublic(url, init, headers, options?.headers);

    if (res.status === 304 && (etag || last_modified)) return { notModified: true };
    if (!res.ok) {
      throw new HttpError(`HTTP ${res.status} ${res.statusText} from ${url}`, res.status);
    }
    const text = await readCapped(res, options?.maxBytes ?? DEFAULT_MAX_BYTES, options?.truncate);
    return {
      notModified: false,
      text,
      validators: {
        etag: res.headers?.get('etag') ?? undefined,
        last_modified: res.headers?.get('last-modified') ?? undefined,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchTextWithTimeout(url: string, options?: FetchOptions): Promise<string> {
  const res = await fetchConditional(url, options);
  // No conditions were sent, so the answer has a body.
  return res.notModified ? '' : res.text;
}

export async function fetchJsonWithTimeout<T>(url: string, options?: FetchOptions): Promise<T> {
  const text = await fetchTextWithTimeout(url, {
    ...options,
    timeoutMs: options?.timeoutMs ?? 20000,
    headers: {
      Accept: 'application/json',
      ...options?.headers,
    },
  });
  return JSON.parse(text) as T;
}
