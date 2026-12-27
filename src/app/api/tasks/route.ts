import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { listChanges } from '@/lib/db/regulatory';
import { regulatorySuggestions } from '@/lib/regulatory';
import { getLatestBrief } from '@/lib/db/repository';
import {
  acceptAction,
  addManualTask,
  deleteTask,
  dismissAction,
  handledKeys,
  listTasks,
  OPEN_TASK_LIMIT,
  setTaskDone,
  suggestionKey,
  type TaskResult,
} from '@/lib/db/tasks';
import { supportSuggestions } from '@/lib/support';
import type { BriefActionItem } from '@/lib/types';
import { logError } from '@/lib/security/server-error';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// No NUL or lone surrogates: SQLite would not return them unchanged.
const STORABLE = /^[^\0\p{Cs}]*$/u;
const notBlank = (s: string) => s.trim().length > 0;
const DetailSchema = z
  .string()
  .max(200)
  .regex(STORABLE)
  .nullish()
  .transform((s) => (s && notBlank(s) ? s : null));

const ActionSchema = z.object({
  priority: z.enum(['P0', 'P1', 'P2']),
  action: z.string().max(1000).refine(notBlank),
  owner: z.string().max(200),
  timeline: z.string().max(200),
  related_ids: z.array(z.string()).default([]),
});

const AddSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('manual'),
    text: z.string().max(1000).regex(STORABLE).refine(notBlank),
    owner: DetailSchema,
    timeline: DetailSchema,
  }),
  z.object({ kind: z.literal('accept'), action: ActionSchema }),
  z.object({ kind: z.literal('dismiss'), action: ActionSchema }),
]);

const DoneSchema = z.object({ id: z.string().min(1), done: z.boolean() });
const RemoveSchema = z.object({ id: z.string().min(1) });

// Fixed texts only: errors never repeat the request or a parser message.
const fail = (status: number, error: string) => NextResponse.json({ error }, { status });
const readBody = (req: NextRequest): Promise<unknown> => req.json().catch(() => undefined);

/** A broken sector file means no suggestions; it must not fail a write that already happened. */
function currentActions(): BriefActionItem[] {
  try {
    const config = loadSectorConfig();
    const brief = getLatestBrief(config.profile.short_code, config.configHash);
    const actions = brief?.top_actions ?? [];
    const rules = config.regulatory_watch;
    if (!rules) return actions;
    const handled = handledKeys();
    const nowMs = Date.now();
    return [
      // The free brief's copies can be out of date, so they are built again here.
      ...(brief?.provider === 'deterministic'
        ? actions.filter((a) => !a.related_ids.some((id) => id.startsWith('REG-')))
        : actions),
      ...regulatorySuggestions(listChanges(nowMs), rules, (a) => handled.has(suggestionKey(a)), nowMs),
    ];
  } catch {
    return [];
  }
}

const list = () => NextResponse.json(listTasks([...supportSuggestions(), ...currentActions()]));

function answer(result: TaskResult) {
  if (result === 'duplicate') return fail(409, 'That suggestion was already handled');
  if (result === 'limit') return fail(409, `Open tasks are limited to ${OPEN_TASK_LIMIT}`);
  if (result === 'not_found') return fail(404, 'No task has that id');
  return list();
}

export async function GET() {
  try {
    return list();
  } catch (err) {
    logError('GET /api/tasks', err);
    return fail(500, 'Tasks could not be read');
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = AddSchema.safeParse(await readBody(req));
    if (!body.success) {
      return fail(400, 'Invalid request: a task needs 1 to 1,000 characters; owner and timeline at most 200');
    }
    if (body.data.kind === 'manual') return answer(addManualTask(body.data));
    if (body.data.kind === 'accept') return answer(acceptAction(body.data.action));
    dismissAction(body.data.action);
    return list();
  } catch (err) {
    logError('POST /api/tasks', err);
    return fail(500, 'The task could not be saved');
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const body = DoneSchema.safeParse(await readBody(req));
    if (!body.success) return fail(400, 'Invalid request: send the id of a task and done');
    return answer(setTaskDone(body.data.id, body.data.done));
  } catch (err) {
    logError('PATCH /api/tasks', err);
    return fail(500, 'The task could not be saved');
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const body = RemoveSchema.safeParse(await readBody(req));
    if (!body.success) return fail(400, 'Invalid request: send the id of a task');
    deleteTask(body.data.id);
    return list();
  } catch (err) {
    logError('DELETE /api/tasks', err);
    return fail(500, 'The task could not be deleted');
  }
}
