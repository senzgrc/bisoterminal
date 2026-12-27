import { z } from 'zod';

const FeedDefinitionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  url: z.url(),
  category: z.enum(['news', 'research', 'advisory', 'sector-news']).default('sector-news'),
  filter_keywords: z.array(z.string().min(1)).optional(),
});

const RegulationRuleSchema = z.object({
  code: z.string().min(1),
  name: z.string().min(1),
  reporting_window: z.string().min(1),
  description: z.string().optional(),
  keywords: z.array(z.string().min(1)).default([]),
});

const ScoringWeightsSchema = z.object({
  kev_bonus: z.number().min(0).max(100).default(35),
  cvss_max: z.number().min(0).max(100).default(25),
  epss_max: z.number().min(0).max(100).default(20),
  vendor_critical: z.number().min(0).max(100).default(28),
  vendor_high: z.number().min(0).max(100).default(16),
  keyword_critical: z.number().min(0).max(100).default(20),
  keyword_high: z.number().min(0).max(100).default(11),
  keyword_medium: z.number().min(0).max(100).default(5),
  threat_actor: z.number().min(0).max(100).default(22),
  regulatory: z.number().min(0).max(100).default(10),
  recency_24h: z.number().min(0).max(100).default(10),
  recency_72h: z.number().min(0).max(100).default(5),
});

const AiTopicSchema = z
  .object({
    terms: z.array(z.string().min(1)).default([]),
    terms_with_ai: z.array(z.string().min(1)).default([]),
    recommended_action: z
      .object({
        action: z.string().trim().min(1).max(320),
        owner: z.string().trim().min(1).max(100),
      })
      .strict()
      .optional(),
  })
  .strict();

const AiRadarSectionSchema = z
  .object({
    ai_terms: z.array(z.string().min(1)).default([]),
    topics: z
      .object({
        ai_attacks: AiTopicSchema.optional(),
        ai_tools: AiTopicSchema.optional(),
        frontier: AiTopicSchema.optional(),
        ai_targets: AiTopicSchema.optional(),
        ai_governance: AiTopicSchema.optional(),
      })
      .strict()
      .default({}),
  })
  .strict();

export type AiRadarSection = z.infer<typeof AiRadarSectionSchema>;

const ALL_AIL_DETECTORS = [
  'credentials',
  'api_keys',
  'credit_cards',
  'iban',
  'crypto',
  'onion',
  'emails',
  'pgp',
  'cves',
  'phones',
] as const;

const AilDetectorSchema = z.enum(ALL_AIL_DETECTORS);

const LeakWatchSchema = z
  .object({
    org_names: z.array(z.string().min(1)).default([]),
    domains: z.array(z.string().min(1)).default([]),
    third_party_watch: z.array(z.string().min(1)).default([]),
    custom_regex: z.array(z.string().min(1)).default([]),
    enabled_detectors: z.array(AilDetectorSchema).default([...ALL_AIL_DETECTORS]),
  })
  .strict();

const LeakedDataSchema = z.enum([
  ...ALL_AIL_DETECTORS, 'sin', 'health_id', 'bank_account', 'birth_date', 'leak_watch',
]);

const DarkIntelSectionSchema = z
  .object({
    sector_activities: z.array(z.string().min(1)).default([]),
    leak_watch: LeakWatchSchema.prefault({}),
    leak_rules: z.record(z.string().min(1).max(40), z.array(LeakedDataSchema).min(1)).optional(),
  })
  .strict();

const word = z.string().min(1);
const words = z.array(word).default([]);
const jurisdiction = z.enum(['QUEBEC', 'CANADA', 'EU', 'US']);
const actionSchema = z.object({ text: word.max(300), owner: word.max(100) }).strict();
const ruleSchema = z
  .object({
    code: word,
    name: word,
    jurisdiction,
    /** Names of the rule, also in a question. */
    terms: words,
    /** Other words that link a change to the rule. */
    topics: words,
    status: word,
    since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    facts: words,
    source: z.object({ name: word, url: z.url().startsWith('https://').optional() }).strict(),
    checked: word,
    secondary: z.boolean().optional(),
    link: z.url().startsWith('https://').optional(),
  })
  .strict();

const RegulatoryWatchSchema = z
  .object({
    jurisdictions: z.object({ QUEBEC: words, CANADA: words, EU: words, US: words }).strict(),
    /** Places whose legal news LOCAL gives for a question about news. */
    news_places: z.object({ QUEBEC: words, CANADA: words, EU: words, US: words }).strict(),
    relevance: words,
    sources: z.record(
      z.string(),
      z
        .object({
          jurisdiction: jurisdiction.optional(),
          kind: z.enum(['official', 'law_firm']),
          hosts: z.array(word).min(1),
        })
        .strict()
    ),
    type_words: z
      .object({
        enforcement: words,
        proposed: words,
        adopted: words,
        in_force: words,
        final_rule: words,
        guidance: words,
        royal_assent: words,
      })
      .strict(),
    deadline_words: words,
    card_jurisdictions: z.record(z.string(), jurisdiction).default({}),
    actions: z
      .object({
        'IN FORCE': actionSchema,
        'FINAL RULE': actionSchema,
        ADOPTED: actionSchema,
        PROPOSED: actionSchema,
        GUIDANCE: actionSchema,
        ENFORCEMENT: actionSchema,
        COMMENTARY: actionSchema,
        NOTICE: actionSchema,
      })
      .strict(),
    monthly_check: z
      .object({ text: word.max(300), owner: word.max(100), url: z.url().startsWith('https://') })
      .strict(),
    rules: z.array(ruleSchema).default([]),
    pending: z.array(ruleSchema).default([]),
  })
  .strict();

export type RegulatoryRules = z.infer<typeof RegulatoryWatchSchema>;
export type RegulatoryRule = z.infer<typeof ruleSchema>;

const SectorProfileSchema = z.object({
  regulatory_watch: RegulatoryWatchSchema.optional(),
  name: z.string().min(1),
  short_code: z.string().min(1).max(16),
  accent_color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#FF9900'),
  biso_persona: z.string().min(10),
  sla_targets: z
    .object({
      kev_days: z.number().int().positive().default(14),
      critical_days: z.number().int().positive().default(7),
      high_days: z.number().int().positive().default(30),
    })
    .default({ kev_days: 14, critical_days: 7, high_days: 30 }),
  regulations: z.array(RegulationRuleSchema).default([]),
  vendors_and_tech: z
    .object({
      critical: z.array(z.string().min(1)).default([]),
      high: z.array(z.string().min(1)).default([]),
    })
    .default({ critical: [], high: [] }),
  keywords: z
    .object({
      critical: z.array(z.string().min(1)).default([]),
      high: z.array(z.string().min(1)).default([]),
      medium: z.array(z.string().min(1)).default([]),
    })
    .default({ critical: [], high: [], medium: [] }),
  threat_actors: z.array(z.string().min(1)).default([]),
  cwe_focus: z.array(z.string().min(1)).default([]),
  scoring_weights: ScoringWeightsSchema.prefault({}),
  feeds: z
    .object({
      include_global_feeds: z.boolean().default(true),
      sector_rss: z.array(FeedDefinitionSchema).default([]),
      exclude_feeds: z.array(z.string()).default([]),
    })
    .default({ include_global_feeds: true, sector_rss: [], exclude_feeds: [] }),
  ai_radar: AiRadarSectionSchema.optional(),
  dark_intel: DarkIntelSectionSchema.optional(),
});

export const SectorConfigFileSchema = z
  .object({
    active_sector: z.string().min(1),
    ai_radar: AiRadarSectionSchema.optional(),
    sectors: z.record(z.string(), SectorProfileSchema),
  })
  .refine((data) => Boolean(data.sectors[data.active_sector]), {
    message: 'active_sector must match one of the keys defined under sectors:',
    path: ['active_sector'],
  })
  .superRefine((data, ctx) => {
    for (const [key, sector] of Object.entries(data.sectors)) {
      const sections = [data.ai_radar, sector.ai_radar];
      const topics = new Set(sections.flatMap((s) => Object.keys(s?.topics ?? {}))) as Set<
        keyof AiRadarSection['topics']
      >;
      for (const id of topics) {
        const rules = sections.map((s) => s?.topics[id]);
        const hasTerms = rules.some((r) => r && (r.terms.length > 0 || r.terms_with_ai.length > 0));
        if (hasTerms && !rules.some((r) => r?.recommended_action)) {
          ctx.addIssue({
            code: 'custom',
            message: 'A topic with terms needs a recommended_action',
            path: ['sectors', key, 'ai_radar', 'topics', id],
          });
        }
      }
    }
  });

export type ParsedSectorConfigFile = z.infer<typeof SectorConfigFileSchema>;
