import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { checkRequest } from '@/lib/security/request-guard';
import { middleware } from '@/middleware';

const LOCAL = 'localhost:3000';
const JSON_TYPE = { 'content-type': 'application/json' };
const check = (method: string, path: string, headers: Record<string, string>) =>
  checkRequest(method, path, new Headers(headers))?.status ?? 200;

describe('request guard', () => {
  it('allows the UI, the brief script and the sync container', () => {
    expect(check('GET', '/', { host: LOCAL })).toBe(200);
    expect(check('GET', '/', { host: '[::1]:3000' })).toBe(200);
    expect(check('POST', '/api/brief', { host: LOCAL, ...JSON_TYPE })).toBe(200);
    expect(check('POST', '/api/sync', { host: 'threatintel-web:3000', ...JSON_TYPE })).toBe(200);
    expect(
      check('POST', '/api/brief', {
        host: LOCAL,
        origin: 'http://localhost:3000',
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json; charset=utf-8',
      })
    ).toBe(200);
    // The UI reloads the sector config without a body or content type.
    expect(check('POST', '/api/sector', { host: LOCAL, origin: 'http://localhost:3000' })).toBe(200);
  });

  it('rejects unknown hosts on reads and writes', () => {
    for (const host of ['evil.example:3000', '192.168.1.20:3000', 'localhost.evil.example', '']) {
      expect(check('GET', '/api/sector', { host })).toBe(403);
      expect(check('POST', '/api/brief', { host, ...JSON_TYPE })).toBe(403);
    }
  });

  it('rejects other origins on every POST route', () => {
    for (const path of ['/api/brief', '/api/sync', '/api/sector']) {
      for (const origin of ['https://evil.example', 'http://localhost:4000', 'null']) {
        expect(check('POST', path, { host: LOCAL, origin, ...JSON_TYPE })).toBe(403);
      }
      for (const site of ['cross-site', 'same-site']) {
        expect(check('POST', path, { host: LOCAL, 'sec-fetch-site': site, ...JSON_TYPE })).toBe(403);
      }
    }
  });

  it('requires JSON on the brief and sync routes', () => {
    for (const path of ['/api/brief', '/api/brief/', '/api/sync']) {
      expect(check('POST', path, { host: LOCAL, 'content-type': 'text/plain' })).toBe(415);
      expect(check('POST', path, { host: LOCAL })).toBe(415);
    }
  });

  it('user-watchlist-AC7 guards the watchlist route', () => {
    const path = '/api/watchlist';
    for (const method of ['POST', 'DELETE']) {
      expect(check(method, path, { host: LOCAL, ...JSON_TYPE })).toBe(200);
      expect(check(method, path, { host: 'evil.example', ...JSON_TYPE })).toBe(403);
      expect(check(method, path, { host: LOCAL, origin: 'https://evil.example', ...JSON_TYPE })).toBe(403);
      expect(check(method, path, { host: LOCAL, 'sec-fetch-site': 'cross-site', ...JSON_TYPE })).toBe(403);
      for (const url of [path, `${path}/`]) {
        expect(check(method, url, { host: LOCAL, 'content-type': 'text/plain' })).toBe(415);
        expect(check(method, url, { host: LOCAL })).toBe(415);
      }
      const res = middleware(
        new NextRequest(`http://localhost:3000${path}`, {
          method,
          headers: { host: LOCAL, 'content-type': 'text/plain' },
          body: '{}',
        })
      );
      expect(res.status).toBe(415);
    }
    expect(check('GET', path, { host: LOCAL })).toBe(200);
    expect(check('GET', path, { host: 'evil.example' })).toBe(403);
  });

  it('user-watchlist-AC7 also covers encoded and broken paths', () => {
    const text = { host: LOCAL, 'content-type': 'text/plain' };
    for (const url of ['/api/%77atchlist', '/api/%62rief', '/api/sync%2F', '/api/%E0%A4%A']) {
      expect(check('POST', url, text)).toBe(415);
    }
    expect(check('POST', '/api/%77atchlist', { host: LOCAL, ...JSON_TYPE })).toBe(200);
    expect(check('GET', '/api/%77atchlist', { host: LOCAL })).toBe(200);
  });

  it('biso-notes-AC8 guards the notes and tasks routes', () => {
    for (const path of ['/api/notes', '/api/tasks']) {
      for (const method of ['POST', 'PATCH', 'DELETE']) {
        expect(check(method, path, { host: LOCAL, ...JSON_TYPE })).toBe(200);
        expect(check(method, path, { host: 'evil.example', ...JSON_TYPE })).toBe(403);
        expect(check(method, path, { host: LOCAL, origin: 'https://evil.example', ...JSON_TYPE })).toBe(403);
        expect(check(method, path, { host: LOCAL, 'sec-fetch-site': 'cross-site', ...JSON_TYPE })).toBe(403);
        for (const url of [path, `${path}/`, path.replace('s', '%73')]) {
          expect(check(method, url, { host: LOCAL, 'content-type': 'text/plain' })).toBe(415);
          expect(check(method, url, { host: LOCAL })).toBe(415);
        }
        const res = middleware(
          new NextRequest(`http://localhost:3000${path}`, {
            method,
            headers: { host: LOCAL, 'content-type': 'text/plain' },
            body: '{}',
          })
        );
        expect(res.status).toBe(415);
      }
      expect(check('GET', path, { host: LOCAL })).toBe(200);
      expect(check('GET', path, { host: 'evil.example' })).toBe(403);
    }
  });

  it('biso-chat-AC17 rejects cross-site and non-JSON requests to the chat routes', () => {
    for (const path of ['/api/chat', '/api/chat/control']) {
      expect(check('POST', path, { host: LOCAL, ...JSON_TYPE })).toBe(200);
      expect(check('POST', path, { host: 'evil.example', ...JSON_TYPE })).toBe(403);
      expect(check('POST', path, { host: LOCAL, origin: 'https://evil.example', ...JSON_TYPE })).toBe(403);
      expect(check('POST', path, { host: LOCAL, 'sec-fetch-site': 'cross-site', ...JSON_TYPE })).toBe(403);
      for (const url of [path, `${path}/`, path.replace('chat', '%63hat')]) {
        expect(check('POST', url, { host: LOCAL, 'content-type': 'text/plain' })).toBe(415);
        expect(check('POST', url, { host: LOCAL })).toBe(415);
      }
      const res = middleware(
        new NextRequest(`http://localhost:3000${path}`, {
          method: 'POST',
          headers: { host: LOCAL, 'content-type': 'text/plain' },
          body: '{"action":"resume"}',
        })
      );
      expect(res.status).toBe(415);
    }
  });

  it('is enforced by the middleware', () => {
    const post = (type: string) =>
      middleware(
        new NextRequest('http://localhost:3000/api/brief', {
          method: 'POST',
          headers: { host: LOCAL, 'content-type': type },
          body: '{}',
        })
      ).status;
    expect(post('text/plain')).toBe(415);
    expect(post('application/json')).toBe(200);
  });
});
