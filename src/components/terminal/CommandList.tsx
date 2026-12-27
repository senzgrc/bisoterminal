import React from 'react';
import type { SearchRow } from '@/lib/db/search';
import type { ItemType } from '@/lib/types';
import { NOT_SCORED } from '@/lib/scoring/score-text';
import { severityBadgeClass } from './format';
import {
  COMMANDS,
  completeName,
  findCommand,
  matchNames,
  MAX_SEARCH,
  parseSlash,
  searchText,
  UNKNOWN_COMMAND,
  type SlashCommand,
} from './slash-commands';
import { useText } from './useText';

export type CommandRow = { key: string } & (
  | { kind: 'command'; command: SlashCommand }
  | { kind: 'name'; list: 'vendor' | 'actor'; name: string }
  | { kind: 'item'; item: SearchRow }
);

export interface CommandListModel {
  groups: Array<{ label: string; rows: CommandRow[] }>;
  /** The rows of all groups, in the order shown. */
  rows: CommandRow[];
  notes: string[];
}

const HEADINGS: Array<[ItemType, string]> = [
  ['cve', 'CVE'],
  ['advisory', 'ADVISORIES'],
  ['news', 'NEWS'],
  ['dark_leak', 'LEAKS'],
];
const TOO_SHORT = 'Type 2 or more characters to search.';
const TOO_LONG = `The text is too long to search: ${MAX_SEARCH} characters at most.`;
const ENTER_LINE = 'Enter runs a command or filters the panes by the exact text.';
const HELP_LINES = [
  'Typed commands: CLEAR, SYNC, RELOAD, BRIEF, WIRE, KEV, CRIT, POC, DARK, SECTOR, CHARTS, AI, WATCH <term>, a CVE id, a regulator code, or any text to filter.',
  'Keys: / search, Up and Down choose, Enter run, Tab complete, Esc close, F1-F9 views, Shift+A ASK, Shift+C CHARTS, Shift+D DARK.',
];

export function buildList(
  text: string,
  tried: boolean,
  search: { rows: SearchRow[] | null; failed: boolean },
  vendors: string[],
  actors: string[]
): CommandListModel {
  const groups: CommandListModel['groups'] = [];
  const notes: string[] = [];
  const add = (label: string, rows: CommandRow[]) => {
    if (rows.length > 0) groups.push({ label, rows });
  };
  const commands = (list: SlashCommand[]) =>
    add('COMMANDS', list.map((command) => ({ kind: 'command', key: `command:${command.name}`, command })));
  const names = (list: 'vendor' | 'actor', all: string[], q: string, limit: number): CommandRow[] =>
    matchNames(all, q, limit).map((name) => ({ kind: 'name', key: `${list}:${name}`, list, name }));
  const items = (rows: SearchRow[]): CommandRow[] =>
    rows.map((item) => ({ kind: 'item', key: `item:${item.id}`, item }));
  /** The one line about the state of a search. */
  const state = (found: number) => {
    if (search.failed) notes.push('The search failed.');
    else if (!search.rows) notes.push('Searching...');
    else if (found === 0) notes.push('Nothing stored matches.');
  };
  const done = () => ({ groups, rows: groups.flatMap((g) => g.rows), notes });

  if (text.startsWith('/')) {
    const parsed = parseSlash(text)!;
    const listed = completeName(text);
    if (parsed.kind === 'run' && parsed.name === 'help' && tried) {
      commands(COMMANDS);
      notes.push(...HELP_LINES);
    } else if (listed) {
      commands(listed);
      if (listed.length === 0) notes.push(UNKNOWN_COMMAND);
      else if (tried && parsed.kind === 'problem') notes.push(parsed.text);
    } else {
      const [, name, rest] = /^\/(\S*)\s([\s\S]*)$/.exec(text)!;
      const command = findCommand(name);
      const arg = searchText(rest);
      if (parsed.kind === 'problem' && (tried || !command || arg)) notes.push(parsed.text);
      else if (command) notes.push(`/${command.name} ${command.arg} : ${command.help}, for example ${command.example}`);
      if (command && parsed.kind === 'run' && (command.scope || command.name === 'vendor' || command.name === 'actor')) {
        if (arg.length === 1) notes.push(TOO_SHORT);
        else if (arg.length > MAX_SEARCH) notes.push(TOO_LONG);
        else if (arg && command.scope) {
          add('RESULTS', items(search.rows ?? []));
          state(search.rows?.length ?? 0);
        } else if (arg) {
          const list = command.name === 'vendor' ? 'vendor' : 'actor';
          const found = names(list, list === 'vendor' ? vendors : actors, arg, 8);
          add(list === 'vendor' ? 'VENDORS' : 'ACTORS', found);
          if (found.length === 0) notes.push('Nothing stored matches.');
        }
      }
    }
    return done();
  }

  const q = searchText(text);
  if (q.length < 2) notes.push(TOO_SHORT);
  else if (q.length > MAX_SEARCH) notes.push(TOO_LONG);
  else {
    const found = [...names('vendor', vendors, q, 3), ...names('actor', actors, q, 3)].slice(0, 3);
    add('VENDORS AND ACTORS', found);
    for (const [type, label] of HEADINGS) {
      add(label, items((search.rows ?? []).filter((r) => r.item_type === type)));
    }
    state((search.rows?.length ?? 0) + found.length);
  }
  notes.push(ENTER_LINE);
  return done();
}

const chip = 'px-1 text-[9px] font-bold';

function RowContent({ row }: Readonly<{ row: CommandRow }>) {
  const { ago, en, known } = useText();
  if (row.kind === 'command') {
    const { name, arg, help } = row.command;
    return (
      <>
        <span className="font-bold text-[#ffb020]">
          /{name} {known(arg)}
        </span>
        <span className="text-[#9aa8ba]">{known(help)}</span>
      </>
    );
  }
  if (row.kind === 'name') {
    return (
      <>
        <span className={`${chip} bg-[#00d4ff]/15 text-[#00d4ff]`}>{known(row.list.toUpperCase())}</span>
        <span className="text-[#e6edf3]">{row.name}</span>
      </>
    );
  }
  const { item } = row;
  return (
    <>
      <span lang={en} className="w-full text-[#e6edf3] leading-snug">{item.title}</span>
      <span className="flex flex-wrap items-center gap-1.5 text-[10px] text-[#7d8b9d]">
        {item.is_kev && <span className={`${chip} bg-[#ff3b30] text-white`}>KEV</span>}
        <span className={`${chip} ${severityBadgeClass(item.severity ?? 'INFO')}`}>{known(item.severity ?? NOT_SCORED)}</span>
        {item.cve_id && <span className="text-[#ffb020]">{item.cve_id}</span>}
        <span>{item.source_name}</span>
        {item.dark_country && <span>{item.dark_country}</span>}
        <span>{ago(item.published_at)}</span>
      </span>
    </>
  );
}

interface CommandListProps {
  model: CommandListModel;
  activeKey: string | null;
  onChoose: (row: CommandRow) => void;
  onPointerMove: (key: string, e: React.PointerEvent) => void;
  onPointerLeave: (e: React.PointerEvent) => void;
}

export function CommandList({ model, activeKey, onChoose, onPointerMove, onPointerLeave }: Readonly<CommandListProps>) {
  const { t, known, say } = useText();
  let index = 0;
  return (
    <div
      // Keeps the focus in the input, so that a tap chooses at the first touch.
      onMouseDown={(e) => e.preventDefault()}
      onPointerLeave={onPointerLeave}
      className="absolute left-0 top-full z-40 w-[540px] max-w-[calc(100vw-1.5rem)] max-h-[60vh] overflow-y-auto overflow-x-hidden bg-black border border-[#2d3849] shadow-xl text-xs [overflow-wrap:anywhere]"
    >
      <div id="command-list" role="listbox" aria-label={t('Results and commands')}>
        {model.groups.map((group) => (
          <div key={group.label} role="group" aria-label={known(group.label)}>
            <div aria-hidden="true" className="px-2 py-0.5 bg-[#0a0e15] text-[10px] text-[#6d7c90] tracking-wider">
              {known(group.label)}
            </div>
            {group.rows.map((row) => (
              <div
                key={row.key}
                id={`command-row-${index++}`}
                role="option"
                aria-selected={row.key === activeKey}
                onClick={() => onChoose(row)}
                onPointerMove={(e) => onPointerMove(row.key, e)}
                className={`min-h-[36px] px-2 py-1 flex flex-wrap items-center content-center gap-x-2 cursor-pointer border-l-2 ${
                  row.key === activeKey ? 'bg-[#1a2433] border-l-[var(--accent)]' : 'border-l-transparent'
                }`}
              >
                <RowContent row={row} />
              </div>
            ))}
          </div>
        ))}
      </div>
      {model.notes.map((note) => (
        <p key={note} className="px-2 py-1 border-t border-[#161d28] text-[11px] text-[#9aa8ba]">
          {say(note)}
        </p>
      ))}
    </div>
  );
}
