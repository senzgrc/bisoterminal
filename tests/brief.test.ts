import { describe, expect, it } from 'vitest';
import { loadSectorConfig } from '@/lib/config/sector-loader';
import { generateDeterministicBrief } from '@/lib/brief/deterministic-brief';
import { buildBisoBriefPrompt } from '@/lib/brief/prompt-builder';
import { extractJsonFromLlmOutput, ImportedBriefPayloadSchema } from '@/lib/brief/brief-schema';

describe('BISO briefing engine & zero-cost AI import validation', () => {
  it('generates a deterministic brief & structured prompt for the active sector', () => {
    const config = loadSectorConfig({ forceReload: true });
    const brief = generateDeterministicBrief([], config);
    expect(brief.sector_code).toBe('FIN-P&C');
    expect(brief.provider).toBe('deterministic');
    expect(brief.top_actions.length).toBeGreaterThan(0);

    const prompt = buildBisoBriefPrompt([], config);
    expect(prompt).toContain('Financial Services & P&C Insurance');
    expect(prompt).toContain('NYDFS-500');
    expect(prompt).toContain('NAIC-668');
  });

  it('extracts and validates markdown-fenced JSON returned by Claude Pro / Gemini Pro', () => {
    const llmOutput = `Here is today's brief:\n\`\`\`json\n${JSON.stringify({
      headline: 'FIN-P&C Elevated Risk: Active Fortinet & MOVEit Exploitation',
      threat_level: 'HIGH',
      executive_summary:
        'Perimeter VPN and managed file transfer flaws pose immediate risk to claims operations and policyholder NPI.',
      top_actions: [
        {
          priority: 'P0',
          action: 'Patch FortiOS perimeter gateways against CVE-2026-99999.',
          owner: 'Infra & Perimeter Ops',
          timeline: '48 hours',
          related_ids: ['CVE-2026-99999'],
        },
      ],
      board_talking_points: [
        'External threat posture for P&C insurers is HIGH due to active perimeter exploitation.',
      ],
      regulatory_alerts: [
        {
          code: 'NYDFS-500',
          window: '72 hours',
          trigger: 'Ransomware activity targeting insurance file transfer infrastructure.',
        },
      ],
      watch_items: [
        {
          id: 'CVE-2026-99999',
          title: 'FortiOS Auth Bypass',
          why_it_matters: 'Direct perimeter exposure on carrier VPN gateways.',
        },
      ],
    })}\n\`\`\``;

    const extracted = extractJsonFromLlmOutput(llmOutput);
    const parsed = ImportedBriefPayloadSchema.safeParse(extracted);
    expect(parsed.success).toBe(true);
  });
});
