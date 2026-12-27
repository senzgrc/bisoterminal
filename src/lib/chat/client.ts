import Anthropic from '@anthropic-ai/sdk';

export interface ChatClient {
  messages: {
    create(params: Anthropic.MessageCreateParamsNonStreaming): PromiseLike<Anthropic.Message>;
  };
}

/** Server only. No retries: one question is one call. Logging is off so no request is printed. */
export function createChatClient(apiKey: string): ChatClient {
  return new Anthropic({
    apiKey,
    baseURL: 'https://api.anthropic.com',
    maxRetries: 0,
    timeout: 60_000,
    logLevel: 'off',
  });
}
