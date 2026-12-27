import type { StopReason } from './budget';

export const STOP_TEXT: Record<StopReason, string> = {
  user: 'Stopped with STOP API. Press RESUME API to start again.',
  budget: 'Stopped: the next question could cost more than the remaining budget.',
  cap: 'Stopped: the spending cap is reached.',
  no_credit:
    'Stopped: Anthropic reports no credit or a reached spending limit. Add credit at Anthropic, then press RESUME API.',
  unreadable: 'Stopped: the stored state or spend cannot be read.',
};
