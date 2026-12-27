'use client';

import React, { useContext } from 'react';
import type { Task } from '@/lib/types';
import { NoteRow } from './NoteRow';
import { NotesContext } from './NotesProvider';
import { exportNotesMarkdown, filterNotes, filterTasks } from './notes-logic';
import { QuickNote } from './QuickNote';
import { useText } from './useText';

const HEADING = 'text-[10px] uppercase tracking-widest text-[#7d8b9d] mb-1.5';
const FIELD =
  'flex-1 min-w-0 bg-black border border-[#2d3849] focus:border-[var(--accent)] outline-none px-2 py-1 text-[11px] text-[#e6edf3]';

/** Shown by both the NOTES tab and the side panel. */
export function NotesView({ onInspectId }: Readonly<{ onInspectId: (id: string) => void }>) {
  const { t, en } = useText();
  const notes = useContext(NotesContext);
  const { entries, tasks, query, newTask } = notes;
  const shown = filterNotes(entries, query);
  const suggestions = filterTasks(notes.suggestions, query, (s) => s.action);
  const found = filterTasks(tasks, query, (task) => task.text);
  const archived = found.filter((task) => task.done);

  const handleExport = () => {
    const saved = entries.flatMap((e) => (e.saved ? [e.saved] : []));
    const md = exportNotesMarkdown(saved, tasks);
    const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `biso-notes-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const meta = (owner: string | null, timeline: string | null, related: string[] | null) => (
    <div className="flex flex-wrap items-center gap-2 text-[10px] text-[#7d8b9d]">
      {owner && <span>{t('OWNER:')}{' '}<span lang={en}>{owner}</span></span>}
      {timeline && <span>{t('SLA:')}{' '}<span lang={en}>{timeline}</span></span>}
      {related?.map((id) => (
        <button
          key={id}
          type="button"
          onClick={() => onInspectId(id)}
          className="text-[#00d4ff] hover:underline cursor-pointer"
        >
          [{id}]
        </button>
      ))}
    </div>
  );

  const taskRow = (task: Task) => (
    <li key={task.id} className="flex items-start gap-2 bg-[#0d121a] border border-[#1d2634] px-2 py-1">
      <input
        type="checkbox"
        aria-label={t('Done: {task}', { task: task.text })}
        checked={task.done}
        onChange={(e) => notes.setDone(task.id, e.target.checked)}
        className="mt-1 accent-[var(--accent)]"
      />
      <details className="group flex-1 min-w-0">
        <summary
          className={`font-prose text-[12px] cursor-pointer truncate group-open:whitespace-pre-wrap ${
            task.done ? 'line-through text-[#6d7c90]' : 'text-[#e6edf3]'
          }`}
        >
          {task.priority && <span className="text-[10px] font-bold text-[#ffb020] mr-1.5">{task.priority}</span>}
          {task.text}
        </summary>
        {meta(task.owner, task.timeline, task.related_ids)}
      </details>
      <button
        type="button"
        aria-label={t('Delete task {task}', { task: task.text })}
        className="terminal-btn text-[10px] shrink-0"
        onClick={() => {
          if (window.confirm(t('Delete this task?'))) notes.deleteTask(task.id);
        }}
      >
        {t('DELETE')}
      </button>
    </li>
  );

  return (
    <div className="space-y-3 [overflow-wrap:anywhere]">
      <input
        type="search"
        aria-label={t('Search notes and tasks')}
        placeholder={t('Search notes and tasks')}
        value={query}
        onChange={(e) => notes.setQuery(e.target.value)}
        className={`${FIELD} w-full`}
      />

      <div>
        <div className={HEADING}>{t('SUGGESTED')}</div>
        {suggestions.length === 0 && <p className="text-[11px] text-[#6d7c90]">{query ? t('No suggestions match.') : t('No suggestions.')}</p>}
        <ul className="space-y-1">
          {suggestions.map((s) => (
            <li key={s.action} className="flex items-start gap-2 bg-[#0d121a] border border-[#1d2634] px-2 py-1">
              <details className="group flex-1 min-w-0">
                <summary className="font-prose text-[12px] text-[#e6edf3] cursor-pointer truncate group-open:whitespace-normal">
                  <span className="text-[10px] font-bold text-[#ffb020] mr-1.5">{s.priority}</span>
                  <span lang={en}>{s.action}</span>
                </summary>
                {meta(s.owner, s.timeline, s.related_ids)}
              </details>
              <div className="flex gap-1 shrink-0">
                <button
                  type="button"
                  aria-label={t('Accept {action}', { action: s.action })}
                  className="terminal-btn text-[10px]"
                  onClick={() => notes.acceptSuggestion(s)}
                >
                  {t('ACCEPT')}
                </button>
                <button
                  type="button"
                  aria-label={t('Dismiss {action}', { action: s.action })}
                  className="terminal-btn text-[10px]"
                  onClick={() => notes.dismissSuggestion(s)}
                >
                  {t('DISMISS')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div>
        <div className={HEADING}>{t('MY TASKS')}</div>
        <ul className="space-y-1">
          {found.filter((task) => !task.done).map(taskRow)}
        </ul>
        <form
          className="flex gap-1 mt-1"
          onSubmit={(e) => {
            e.preventDefault();
            notes.addTask();
          }}
        >
          <input
            type="text"
            aria-label={t('New task')}
            placeholder={t('New task')}
            value={newTask}
            onChange={(e) => notes.setNewTask(e.target.value)}
            className={FIELD}
          />
          <button type="submit" className="terminal-btn text-[10px]">
            {t('ADD')}
          </button>
        </form>
        {/* A search opens the archive, so that a match in it is seen. */}
        <details key={query ? 'search' : 'all'} open={query && archived.length > 0 ? true : undefined} className="mt-2">
          <summary className="text-[10px] uppercase tracking-widest text-[#7d8b9d] cursor-pointer">
            {t('TASK ARCHIVE ({n})', { n: archived.length })}
          </summary>
          <p className="text-[11px] text-[#6d7c90] my-1">
            {t('Finished tasks go here, and the latest 50 are kept. Untick one to reopen it.')}
          </p>
          <ul className="space-y-1">{archived.map(taskRow)}</ul>
        </details>
      </div>

      <div>
        <div className={HEADING}>{t('QUICK NOTE')}</div>
        <QuickNote />
      </div>

      <div>
        <div className={HEADING}>{t('NOTES')}</div>
        <div className="flex gap-1 mb-1">
          <button
            type="button"
            className="terminal-btn text-[10px]"
            title={t('For a longer text, up to 5,000 characters')}
            onClick={() => notes.addNote(null)}
          >
            {t('LONG NOTE')}
          </button>
          <button
            type="button"
            className="terminal-btn text-[10px]"
            title={t('Export notes and tasks as Markdown')}
            onClick={handleExport}
          >
            {t('EXPORT')}
          </button>
        </div>
        {shown.length === 0 && (
          <p className="text-[11px] text-[#6d7c90]">{query ? t('No notes match.') : t('No notes yet.')}</p>
        )}
        <ul className="space-y-1">
          {shown.map((e) => (
            <NoteRow key={e.id} entry={e} />
          ))}
        </ul>
      </div>
    </div>
  );
}
