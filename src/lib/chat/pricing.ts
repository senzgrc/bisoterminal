/**
 * Prices in nano-dollars per token (US dollars per million tokens x 1000).
 * Source: https://platform.claude.com/docs/en/about-claude/pricing, checked 2026-12-25.
 * Model ids: https://platform.claude.com/docs/en/models/overview, checked 2026-12-25.
 * Haiku costs more for prompts over 100,000 tokens; MAX_INPUT_TOKENS keeps every request below that.
 * The prices are for global processing, which every request asks for.
 */
export interface ModelPrice {
  input: number;
  cacheWrite5m: number;
  cacheRead: number;
  output: number;
}

export const MODEL_PRICES: Record<string, ModelPrice> = {
  'claude-haiku-5-5': { input: 100, cacheWrite5m: 125, cacheRead: 10, output: 500 },
  'claude-sonnet-5-6': { input: 2000, cacheWrite5m: 2500, cacheRead: 100, output: 10000 },
};

export const MAX_OUTPUT_TOKENS = 4000;
export const MAX_INPUT_TOKENS = 90_000;

export interface TokenCounts {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

/** Millionths of a dollar, rounded up. */
export function costMicros(model: string, tokens: TokenCounts): number {
  const p = MODEL_PRICES[model];
  const nano =
    tokens.input * p.input +
    tokens.cacheWrite * p.cacheWrite5m +
    tokens.cacheRead * p.cacheRead +
    tokens.output * p.output;
  return Math.ceil(nano / 1000);
}

/** All input written to the cache, none read from it, and the full output limit used. */
export function worstCaseMicros(model: string, inputTokens: number): number {
  return costMicros(model, { input: 0, cacheWrite: inputTokens, cacheRead: 0, output: MAX_OUTPUT_TOKENS });
}

export function largestCallMicros(models: string[]): number {
  return Math.max(...models.map((m) => worstCaseMicros(m, MAX_INPUT_TOKENS)));
}
