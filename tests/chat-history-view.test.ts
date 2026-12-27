/** The HISTORY menu itself, called without a DOM. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { ChatHistory } from '@/components/terminal/ChatHistory';
import { getDb, resetSingletonDbForTests } from '@/lib/db/client';
import { browser, insert, rows, uuid, type Doc } from './chat-history.helpers';
import { runInStore, type Store } from './search-suggestions.react';

vi.mock('react', async (importOriginal) =>
  (await import('./search-suggestions.react')).patchReact(await importOriginal())
);

let dir: string;
let onKey: ((e: unknown) => void) | null;
let confirm: ReturnType<typeof vi.fn>;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-history-view-'));
  vi.stubEnv('DATA_DIR', path.join(dir, 'data'));
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network disabled in tests')));
  onKey = null;
  confirm = vi.fn(() => true);
  vi.stubGlobal('window', {
    confirm,
    addEventListener: (_t: string, fn: typeof onKey) => (onKey = fn),
    removeEventListener: () => (onKey = null),
  });
  vi.stubGlobal('document', { addEventListener: () => {}, removeEventListener: () => {} });
  resetSingletonDbForTests();
});
afterEach(() => {
  resetSingletonDbForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

function elements(node: unknown): React.ReactElement<Doc>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!React.isValidElement<Doc>(node)) return [];
  return [node, ...elements(node.props.children)];
}
const textOf = (node: unknown): string => {
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (React.isValidElement<Doc>(node)) return textOf(node.props.children);
  return typeof node === 'string' || typeof node === 'number' ? String(node) : '';
};
const tick = () => new Promise((r) => setTimeout(r, 0));

function menu(b = browser()) {
  const store: Store = { slots: [], index: 0, pending: [] };
  const focus = { trigger: vi.fn(), region: vi.fn() };
  const render = () => {
    const tree = elements(runInStore(store, () => ChatHistory({ chat: b.chat })));
    for (const e of tree) {
      const ref = (e.props as Doc).ref;
      if (!ref) continue;
      const label = textOf(e);
      ref.current =
        e.type === 'button'
          ? { focus: focus.trigger }
          : e.props.role === 'region'
            ? { focus: focus.region }
            : { contains: () => true, querySelector: () => ({ focus: focus.trigger }), label };
    }
    return tree;
  };
  const buttons = () => render().filter((e) => e.type === 'button');
  const name = (e: React.ReactElement<Doc>): string => e.props['aria-label'] ?? textOf(e);
  const click = async (label: string) => {
    buttons().find((e) => name(e) === label)!.props.onClick();
    for (let i = 0; i < 4; i++) await tick();
    render();
  };
  const region = () => render().find((e) => e.props.role === 'region');
  const text = () => textOf(region());
  return { b, render, buttons, name, click, region, text, focus };
}

describe('HISTORY menu', () => {
  it('chat-history-AC1 shows each entry, the keeping rule, and reads the list on every opening', async () => {
    const m = menu();
    m.render();
    expect(m.b.sent).toEqual([]);
    await m.click('HISTORY');
    expect(m.text()).toContain('kept for 30 days on this computer, at most 500');
    expect(m.text()).toContain('No saved conversations.');
    await m.click('HISTORY');
    expect(m.region()).toBeUndefined();

    await m.b.ask('one turn only');
    m.b.chat.newConversation();
    await m.b.ask('two turns');
    await m.b.ask('second');
    await m.click('HISTORY');
    const listed = await m.b.list();
    expect(listed).toHaveLength(2);
    const entries = m.buttons().filter((e) => m.name(e).startsWith('Open conversation'));
    expect(entries.map(m.name)).toEqual(['Open conversation: two turns', 'Open conversation: one turn only']);
    expect(textOf(entries[0])).toContain(new Date(listed[0].updated_at).toLocaleString());
    expect(textOf(entries[0])).toContain('LOCAL · 2 TURNS');
    expect(textOf(entries[1])).toContain('LOCAL · 1 TURN');
    expect(m.b.sent.filter((s) => s.url === '/api/chat/history')).toHaveLength(3);
  });

  it('chat-history-AC1 shows an error when the list cannot be read', async () => {
    getDb().exec('ALTER TABLE chat_conversations RENAME TO broken');
    const m = menu();
    await m.click('HISTORY');
    const alert = m.render().find((e) => e.props.role === 'alert')!;
    expect(textOf(alert)).toBe('The history could not be read');
    expect(m.text()).not.toContain('No saved conversations.');
  });

  it('chat-history-AC3 a conversation that is gone: a message, the menu and other entries stay', async () => {
    insert(uuid(1), 1000);
    insert(uuid(2), 2000);
    const m = menu();
    await m.click('HISTORY');
    getDb().prepare('DELETE FROM chat_conversations WHERE id = ?').run(uuid(1));
    await m.click(`Open conversation: Q ${uuid(1)}`);
    expect(textOf(m.render().find((e) => e.props.role === 'alert'))).toBe('This conversation no longer exists');
    await m.click(`Open conversation: Q ${uuid(2)}`);
    expect(m.region()).toBeUndefined();
    expect(m.b.shown()).toEqual([`Q ${uuid(2)}`]);
  });

  it.each([`Delete conversation: Q ${uuid(1)}`, 'DELETE ALL'])(
    'chat-history-AC9 %s asks first; Cancel changes nothing',
    async (label) => {
      insert(uuid(1), 1000);
      insert(uuid(2), 2000);
      const m = menu();
      await m.click('HISTORY');
      confirm.mockReturnValueOnce(false);
      await m.click(label);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(rows()).toHaveLength(2);
      expect(m.b.sent.filter((s) => s.method === 'DELETE')).toEqual([]);
      await m.click(label);
      expect(rows()).toHaveLength(label === 'DELETE ALL' ? 0 : 1);
      expect(m.text()).not.toContain(`Q ${uuid(1)}`);
      if (label === 'DELETE ALL') expect(m.text()).toContain('No saved conversations.');
    }
  );

  it('chat-history-AC9 a failed delete shows an error and keeps the entry', async () => {
    insert(uuid(1), 1000);
    getDb().exec("CREATE TRIGGER no_delete BEFORE DELETE ON chat_conversations BEGIN SELECT RAISE(ABORT, 'no'); END");
    const m = menu();
    await m.click('HISTORY');
    await m.click('DELETE ALL');
    expect(textOf(m.render().find((e) => e.props.role === 'alert'))).toBe('The history could not be deleted');
    expect(m.text()).toContain(`Q ${uuid(1)}`);
  });

  it('chat-history-AC14 native named buttons, focus follows, nothing has a fixed width', async () => {
    insert(uuid(1), 1000);
    const m = menu();
    // The harness sets refs after effects, so the focus on opening is checked the second time.
    await m.click('HISTORY');
    await m.click('HISTORY');
    await m.click('HISTORY');
    expect(m.focus.region).toHaveBeenCalled();
    for (const button of m.buttons()) {
      expect(button.props.type).toBe('button');
      expect(m.name(button).trim()).not.toBe('');
      expect(button.props.tabIndex).toBeUndefined();
    }
    const classes = m.render().map((e) => String(e.props.className ?? '')).join(' ');
    expect(classes).not.toMatch(/(^| )(w|min-w)-\[\d+px\]|whitespace-nowrap/);
    expect(classes).toContain('truncate');
    expect(classes).toContain('min-w-0');
    expect(m.buttons()[0].props['aria-expanded']).toBe(true);
    await m.click(`Open conversation: Q ${uuid(1)}`);
    expect(m.region()).toBeUndefined();
    expect(m.focus.trigger).toHaveBeenCalled();
    expect(m.buttons()[0].props['aria-expanded']).toBe(false);
  });

  it('chat-history-AC14 Escape closes only the menu and returns the focus to HISTORY', async () => {
    const m = menu();
    await m.click('HISTORY');
    const event = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() };
    onKey!(event);
    expect(event.stopPropagation).toHaveBeenCalled();
    expect(event.preventDefault).toHaveBeenCalled();
    expect(m.focus.trigger).toHaveBeenCalled();
    expect(m.region()).toBeUndefined();
    // Closed: Escape belongs to the panel, pane and inspector again.
    expect(onKey).toBeNull();
  });
});
