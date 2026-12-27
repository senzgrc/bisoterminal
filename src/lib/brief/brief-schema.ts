import { z } from 'zod';

export const ImportedBriefPayloadSchema = z.object({
  headline: z.string().min(6).max(240),
  threat_level: z.enum(['GUARDED', 'ELEVATED', 'HIGH', 'CRITICAL']),
  executive_summary: z.string().min(20).max(2500),
  top_actions: z
    .array(
      z.object({
        priority: z.enum(['P0', 'P1', 'P2']),
        action: z.string().min(4).max(320),
        owner: z.string().min(2).max(100),
        timeline: z.string().min(2).max(80),
        related_ids: z.array(z.string()).default([]),
      })
    )
    .min(1)
    .max(8),
  board_talking_points: z.array(z.string().min(8).max(400)).min(1).max(6),
  regulatory_alerts: z
    .array(
      z.object({
        code: z.string().min(1).max(40),
        window: z.string().min(1).max(60),
        trigger: z.string().min(4).max(320),
      })
    )
    .default([]),
  watch_items: z
    .array(
      z.object({
        id: z.string().min(1).max(60),
        title: z.string().min(3).max(200),
        why_it_matters: z.string().min(5).max(320),
      })
    )
    .default([]),
});

export type ImportedBriefPayload = z.infer<typeof ImportedBriefPayloadSchema>;

/**
 * Extracts and parses JSON even if the LLM wrapped it in ```json ... ``` fences
 * or added a brief preamble/postscript.
 */
export function extractJsonFromLlmOutput(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('Could not locate valid JSON object in AI output.');
  }
}
