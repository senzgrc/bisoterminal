import type { SearchScope } from '@/lib/db/search';

export interface SlashCommand {
  name: string;
  /** `<...>` is an argument, `[...]` an optional one. */
  arg: string;
  help: string;
  example: string;
  /** Set for a command that shows stored items while its argument is typed. */
  scope?: SearchScope;
}

export const COMMANDS: SlashCommand[] = [
  { name: 'cve', arg: '<id or words>', help: 'Open a CVE, or filter the vulnerability view', example: '/cve CVE-2024-3400', scope: 'cve' },
  { name: 'kev', arg: '[words]', help: 'Show the CISA KEV list', example: '/kev fortinet', scope: 'kev' },
  { name: 'vendor', arg: '<name>', help: 'Filter the grid by a vendor', example: '/vendor Microsoft' },
  { name: 'actor', arg: '<name>', help: 'Filter the grid by a threat actor', example: '/actor LockBit' },
  { name: 'news', arg: '<words>', help: 'Filter the news wire', example: '/news ransomware', scope: 'news' },
  { name: 'leaks', arg: '[words or country]', help: 'Open the dark desk leaks', example: '/leaks canada', scope: 'leaks' },
  { name: 'ask', arg: '<question>', help: 'Put a question in ASK, without sending it', example: '/ask What should I patch first?' },
  { name: 'note', arg: '', help: 'Open the notes panel', example: '/note' },
  { name: 'clear', arg: '', help: 'Clear the filter and return to the grid', example: '/clear' },
  { name: 'help', arg: '', help: 'Show commands and keys', example: '/help' },
];

export const MAX_SEARCH = 100;
const MAX_QUESTION = 500;
export const UNKNOWN_COMMAND = 'Unknown command. Type / for the commands, or remove the / to search.';

export type Slash =
  | { kind: 'run'; name: string; arg: string }
  | { kind: 'problem'; text: string };

/** A command needs its argument when it is chosen; `/ask` alone still opens the panel. */
export const takesArgument = (command: SlashCommand) => command.arg.startsWith('<');

export const findCommand = (name: string) => COMMANDS.find((c) => c.name === name.toLowerCase());

export function parseSlash(raw: string): Slash | null {
  if (!raw.startsWith('/')) return null;
  const [, name, rest = ''] = /^\/(\S*)(?:\s([\s\S]*))?$/.exec(raw)!;
  const command = findCommand(name);
  if (!command) return { kind: 'problem', text: UNKNOWN_COMMAND };
  // A question stays exactly as typed.
  const arg = command.name === 'ask' && rest.trim() ? rest : rest.trim();
  if (command.name === 'ask' && arg.length > MAX_QUESTION) {
    return { kind: 'problem', text: `The question is too long: ${MAX_QUESTION} characters at most.` };
  }
  if (!arg && takesArgument(command) && command.name !== 'ask') {
    return { kind: 'problem', text: `Use /${command.name} ${command.arg}, for example ${command.example}` };
  }
  // Text after these would be lost.
  if (arg && (command.name === 'note' || command.name === 'clear')) {
    return { kind: 'problem', text: `/${command.name} takes no text, for example ${command.example}` };
  }
  return { kind: 'run', name: command.name, arg };
}

/** The text as it is searched: trimmed, with single spaces. */
export const searchText = (s: string) => s.trim().replace(/\s+/g, ' ');

/** What to ask the server for the text in the bar, or null when nothing is asked. */
export function searchRequest(text: string): { q: string; scope: SearchScope } | null {
  let q = text;
  let scope: SearchScope = 'all';
  if (text.startsWith('/')) {
    const parsed = parseSlash(text);
    const command = parsed?.kind === 'run' ? findCommand(parsed.name) : undefined;
    if (parsed?.kind !== 'run' || !command?.scope) return null;
    q = parsed.arg;
    scope = command.scope;
  }
  q = searchText(q);
  return q.length >= 2 && q.length <= MAX_SEARCH ? { q, scope } : null;
}

export function matchNames(names: string[], text: string, limit: number): string[] {
  const q = searchText(text).toLowerCase();
  return names.filter((n) => n.toLowerCase().includes(q)).slice(0, limit);
}

/** The commands listed while only a name is typed, or null once the text is more than that. */
export function completeName(text: string): SlashCommand[] | null {
  if (!/^\/\S*$/.test(text)) return null;
  const start = text.slice(1).toLowerCase();
  return COMMANDS.filter((c) => c.name.startsWith(start));
}
