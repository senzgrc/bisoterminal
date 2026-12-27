import { readSpentMicros, readStop, resumeApi, stopApi } from './budget';
import type { ChatData } from './data';
import { isCallRunning } from './engine';
import { suggestedPrompts } from './local';
import { largestCallMicros } from './pricing';
import type { ChatSettings } from './settings';
import { STOP_TEXT } from './stop-text';
import type { ChatStatus } from './types';

export function readChatStatus(data: ChatData, settings: ChatSettings): ChatStatus {
  const spent = readSpentMicros();
  const cap = settings.capMicros;
  // A running call's reservation must not stop the API on its own.
  if (!settings.unavailable && cap !== null && spent !== null && spent >= cap && !isCallRunning()) {
    stopApi('cap');
  }
  const stopped = spent === null ? 'unreadable' : readStop();
  const usd = (micros: number | null) => (micros === null ? null : micros / 1_000_000);
  return {
    api: {
      state: settings.unavailable ? 'UNAVAILABLE' : stopped ? 'STOPPED' : 'ACTIVE',
      reason: settings.unavailable ?? (stopped ? STOP_TEXT[stopped] : null),
      spent_usd: usd(spent),
      remaining_usd: usd(spent === null || cap === null ? null : Math.max(cap - spent, 0)),
      cap_usd: usd(cap),
    },
    suggested: suggestedPrompts(data),
  };
}

/** Returns why the API stays stopped, or `null` when it is active again. */
export function resumeChat(settings: ChatSettings): string | null {
  if (settings.unavailable || settings.capMicros === null) return settings.unavailable;
  const stopped = readStop();
  const needed = largestCallMicros([settings.simpleModel, settings.analysisModel]);
  if (resumeApi(settings.capMicros, needed)) return null;
  if (readSpentMicros() === null) return STOP_TEXT.unreadable;
  const raise = stopped === 'no_credit' ? 'Add credit at Anthropic first. Then raise' : 'Raise';
  return `Not resumed: the remaining budget does not cover the largest call. ${raise} CHAT_BUDGET_USD and restart, then press RESUME API again.`;
}
