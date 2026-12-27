import type { SectorProfile } from '../types';
import { classifyQuestion } from './local';
import type { ChatSettings } from './settings';
import type { ModelChoice } from './types';

const NEEDS_ANALYSIS = [
  /\b(compare[sd]?|comparing|comparison|versus|vs|difference|differ)\b/i,
  /\b(why|reasons?)\b/i,
  /\b(recommend\w*|should (we|i)|advise|advice)\b/i,
  /\bdraft\b/i,
  /\bpoints?\b.*\b(ciso|board)\b|\b(ciso|board)\b.*\bpoints?\b/i,
];

/** Fixed rules, without an API call. AUTO stays on the analysis model once it has used it. */
export function chooseModel(
  choice: ModelChoice,
  question: string,
  analysisLocked: boolean,
  profile: SectorProfile,
  settings: Pick<ChatSettings, 'simpleModel' | 'analysisModel'>
): string {
  if (choice === 'HAIKU') return settings.simpleModel;
  if (choice === 'SONNET') return settings.analysisModel;
  if (analysisLocked || question.length > 200 || NEEDS_ANALYSIS.some((re) => re.test(question))) {
    return settings.analysisModel;
  }
  const type = classifyQuestion(question, profile)?.type;
  return type && type !== 'summary' ? settings.simpleModel : settings.analysisModel;
}
