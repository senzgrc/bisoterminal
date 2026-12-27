import { MODEL_PRICES } from './pricing';

export interface ChatSettings {
  /** Why CLAUDE API cannot be used; `null` when it can. */
  unavailable: string | null;
  apiKey: string;
  simpleModel: string;
  analysisModel: string;
  capMicros: number | null;
}

/** Read from the server environment on every request. A blank value counts as unset. */
export function readChatSettings(env: Record<string, string | undefined> = process.env): ChatSettings {
  const read = (name: string) => (env[name] ?? '').trim();
  const apiKey = read('ANTHROPIC_API_KEY');
  const simpleModel = read('CHAT_MODEL_SIMPLE') || 'claude-haiku-5-5';
  const analysisModel = read('CHAT_MODEL_ANALYSIS') || 'claude-sonnet-5-6';
  const cap = read('CHAT_BUDGET_USD') || '5';
  const capMicros =
    /^\d{1,6}(\.\d{1,6})?$/.test(cap) && Number(cap) > 0 ? Math.round(Number(cap) * 1_000_000) : null;

  // The reasons never repeat a configured value, which could be a misplaced key.
  let unavailable: string | null = null;
  if (!apiKey) unavailable = 'No ANTHROPIC_API_KEY is set on the server.';
  else if (!Object.hasOwn(MODEL_PRICES, simpleModel)) {
    unavailable = 'No price is known for the model in CHAT_MODEL_SIMPLE.';
  } else if (!Object.hasOwn(MODEL_PRICES, analysisModel)) {
    unavailable = 'No price is known for the model in CHAT_MODEL_ANALYSIS.';
  } else if (capMicros === null) {
    unavailable = 'CHAT_BUDGET_USD is not a positive dollar amount.';
  }
  return { unavailable, apiKey, simpleModel, analysisModel, capMicros };
}
