import Anthropic from '@anthropic-ai/sdk';
import { logError } from '@/lib/security/server-error';
import { readStop, reserve, settle, stopApi } from './budget';
import type { ChatClient } from './client';
import type { ChatData } from './data';
import { chooseModel } from './model-choice';
import { costMicros, MAX_INPUT_TOKENS, worstCaseMicros } from './pricing';
import { buildChatRequest, estimateInputTokens } from './prompt';
import type { ChatSettings } from './settings';
import { STOP_TEXT } from './stop-text';
import type { ChatAnswer, ChatTurn, ModelChoice } from './types';

export interface ApiQuestion {
  /** Names the caller in the server log. */
  route: string;
  question: string;
  choice: ModelChoice;
  history: ChatTurn[];
  analysisLocked: boolean;
}

export type ApiResult =
  | { ok: true; answer: ChatAnswer; analysisUsed: boolean }
  | { ok: false; status: number; error: string };

// One call at a time in this server process. The budget itself is guarded in the database.
let running = false;
export const isCallRunning = () => running;

const fail = (status: number, error: string): ApiResult => ({ ok: false, status, error });

const NO_CREDIT_CODES = ['enforced_spend_limit_reached', 'contract_spend_limit_reached'];

/**
 * A spending limit set in the console, and an empty balance, come without a code of their own.
 * Anthropic documents these openings; a match can only stop the API, never allow a call.
 */
const NO_CREDIT_TEXT = /^(You have reached your specified|Your credit balance is too low)/;

function apiMessage(err: InstanceType<typeof Anthropic.APIError>): string {
  const body = err.error as { error?: { message?: unknown } } | undefined;
  return typeof body?.error?.message === 'string' ? body.error.message : '';
}

/** Fixed texts only: an error from the client can repeat the key or the request. */
function describeError(err: unknown): { error: string; noCredit?: boolean } {
  if (err instanceof Anthropic.APIConnectionTimeoutError) {
    return { error: 'Claude did not answer within 60 seconds. The reserved cost is counted as spent.' };
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return { error: 'The connection to Anthropic was lost. The reserved cost is counted as spent.' };
  }
  if (err instanceof Anthropic.APIError) {
    if (
      err.status === 402 ||
      err.type === 'billing_error' ||
      NO_CREDIT_CODES.includes(err.errorCode ?? '') ||
      (err.status === 400 && NO_CREDIT_TEXT.test(apiMessage(err)))
    ) {
      return { error: STOP_TEXT.no_credit, noCredit: true };
    }
    if (err.status === 401) return { error: 'Anthropic rejected the API key. Check ANTHROPIC_API_KEY.' };
    if (err.status === 429) return { error: 'Anthropic rate limit reached. Wait a moment and ask again.' };
    if (typeof err.status === 'number' && err.status >= 400 && err.status < 500) {
      return {
        error: 'Anthropic rejected the request. Check the model names and the spending limit in the Anthropic console.',
      };
    }
    return { error: 'Anthropic had a server error. The reserved cost is counted as spent.' };
  }
  return { error: 'The question failed for an unknown reason. The reserved cost is counted as spent.' };
}

export async function askApi(
  asked: ApiQuestion,
  data: ChatData,
  settings: ChatSettings,
  createClient: (apiKey: string) => ChatClient
): Promise<ApiResult> {
  const { capMicros } = settings;
  if (settings.unavailable || capMicros === null) return fail(409, settings.unavailable ?? '');
  if (running) return fail(409, 'One question at a time: wait for the running CLAUDE API answer.');
  const stopped = readStop();
  if (stopped) return fail(409, STOP_TEXT[stopped]);

  const model = chooseModel(
    asked.choice,
    asked.question,
    asked.analysisLocked,
    data.config.profile,
    settings
  );
  const { params, suppliedIds } = buildChatRequest(model, asked.question, asked.history, data);
  const inputTokens = estimateInputTokens(params);
  if (inputTokens > MAX_INPUT_TOKENS) {
    return fail(413, 'The request is too large to send. Start a new conversation.');
  }
  const reserved = worstCaseMicros(model, inputTokens);
  const reservation = reserve(reserved, capMicros);
  if (!reservation.ok) return fail(409, STOP_TEXT[reservation.reason]);

  running = true;
  try {
    let message: Anthropic.Message;
    try {
      message = await createClient(settings.apiKey).messages.create(params);
    } catch (err) {
      const { error, noCredit } = describeError(err);
      // A 4xx answer is not billed. Any other outcome is unknown, so the reservation stays.
      const status = err instanceof Anthropic.APIError ? err.status : undefined;
      if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408) {
        settle(reserved, 0, capMicros);
      }
      if (noCredit) stopApi('no_credit');
      return fail(502, error);
    }

    const tokens = {
      input: message.usage?.input_tokens,
      cacheWrite: message.usage?.cache_creation_input_tokens ?? 0,
      cacheRead: message.usage?.cache_read_input_tokens ?? 0,
      output: message.usage?.output_tokens,
    };
    const counted = Object.values(tokens).every((n) => Number.isInteger(n) && n >= 0);
    const cost = counted ? costMicros(model, tokens) : reserved;
    settle(reserved, cost, capMicros);

    if (message.stop_reason === 'refusal') {
      return fail(502, 'Claude declined to answer this question. Try wording it differently.');
    }
    const complete = message.stop_reason === 'end_turn' || message.stop_reason === 'stop_sequence';
    if (!complete && message.stop_reason !== 'max_tokens') {
      return fail(502, 'Claude returned an unexpected result. Ask again.');
    }
    return {
      ok: true,
      analysisUsed: asked.choice === 'AUTO' && model === settings.analysisModel,
      answer: {
        engine: 'API',
        text: message.content.map((block) => (block.type === 'text' ? block.text : '')).join(''),
        ids: suppliedIds,
        model,
        cost_usd: cost / 1_000_000,
        cached_tokens: counted ? tokens.cacheRead : 0,
        ...(complete ? {} : { incomplete: 'INCOMPLETE: the answer reached the length limit.' }),
      },
    };
  } catch (err) {
    // Client errors, which can repeat the key or the request, are handled above and never get here.
    logError(asked.route, err);
    return fail(500, 'The question could not be completed');
  } finally {
    running = false;
  }
}
