import type { RegulatoryRules } from './config/sector-schema';
import type { RegulatoryView } from './regulatory';
export type ItemType = 'cve' | 'advisory' | 'news' | 'dark_leak' | 'regulation';

/** Personal data that is always looked for: it cannot be switched off in the sector file. */
export type PersonalDataType = 'sin' | 'health_id' | 'bank_account' | 'birth_date';

export type AilArtifactType =
  | PersonalDataType
  | 'credentials'
  | 'api_keys'
  | 'credit_cards'
  | 'iban'
  | 'crypto'
  | 'onion'
  | 'emails'
  | 'pgp'
  | 'cves'
  | 'phones';

export interface AilArtifact {
  type: AilArtifactType;
  label: string;
  masked_value: string;
  context?: string;
}

export interface AilScanResult {
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  artifacts: AilArtifact[];
  summary_counts: Partial<Record<AilArtifactType, number>>;
  leak_watch_hits: string[];
  matched_regulations: string[];
  redacted_excerpt: string;
}

export interface LeakWatchConfig {
  org_names: string[];
  domains: string[];
  third_party_watch: string[];
  custom_regex: string[];
  enabled_detectors: AilArtifactType[];
}

/** What a leak can hold; `leak_watch` is a hit on the sector's own watch lists. */
export type LeakedData = AilArtifactType | 'leak_watch';

export interface DarkIntelConfig {
  sector_activities: string[];
  leak_watch: LeakWatchConfig;
  /** Rule code -> the leaked data that makes it apply. */
  leak_rules?: Record<string, LeakedData[]>;
}

export type DarkSourceCategory =
  | 'ransomware_gang'
  | 'cve_poc'
  | 'telegram_actor'
  | 'telegram_infostealer'
  | 'forum'
  | 'market'
  | 'exploit'
  | 'maas';

export type DarkSourceStatus = 'ONLINE' | 'OFFLINE' | 'VALID' | 'EXPIRED' | 'UNKNOWN';

export interface DarkSourceEntry {
  id: string;
  category: DarkSourceCategory;
  name: string;
  status: DarkSourceStatus;
  url_raw: string;
  url_defanged: string;
  clickable_url: string;
  is_onion: boolean;
  actor_name: string | null;
  attack_type: string | null;
  cve_id: string | null;
  vendor: string | null;
  description: string;
  updated_at: string;
}

export interface DarkTriageScanRecord {
  id: string;
  label: string;
  scanned_at: string;
  char_count: number;
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  artifacts: AilArtifact[];
  leak_watch_hits: string[];
  matched_regulations: string[];
  redacted_excerpt: string;
}

export interface AilBridgeStatus {
  configured: boolean;
  status: 'connected' | 'unconfigured' | 'error';
  last_error?: string | null;
}

export interface DarkStats {
  dark_leaks_7d: number;
  sector_victims_7d: number;
  dark_poc_cves: number;
  leak_watch_hits: number;
  online_gangs: number;
  total_sources: number;
}

export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';

export type BriefProvider = 'deterministic' | 'claude-cli' | 'gemini-cli' | 'manual-import';

export interface FeedDefinition {
  id: string;
  name: string;
  url: string;
  category: 'news' | 'research' | 'advisory' | 'sector-news' | 'regulatory';
  /** How a regulatory source that is not plain RSS or Atom is read. */
  format?: 'cai' | 'federal-register' | 'bills' | 'esma';
  filter_keywords?: string[];
  /** Set on research feeds: the publisher shown in the research list. */
  publisher?: string;
  /** Id of the publisher's main feed, on a second feed of the same publisher. */
  topic_of?: string;
  /** Reports from this feed are marked THREAT RESEARCH. */
  research_label?: boolean;
  /** Own check interval, instead of the one its category gets. */
  interval_minutes?: number;
}

export interface RegulationRule {
  code: string;
  name: string;
  reporting_window: string;
  description?: string;
  keywords: string[];
  /** Filled from `dark_intel.leak_rules`. */
  leaked_data?: LeakedData[];
}

export interface ScoringWeights {
  kev_bonus: number;
  cvss_max: number;
  epss_max: number;
  vendor_critical: number;
  vendor_high: number;
  keyword_critical: number;
  keyword_high: number;
  keyword_medium: number;
  threat_actor: number;
  regulatory: number;
  recency_24h: number;
  recency_72h: number;
}

export interface SectorProfile {
  key: string;
  name: string;
  short_code: string;
  accent_color: string;
  biso_persona: string;
  sla_targets: {
    kev_days: number;
    critical_days: number;
    high_days: number;
  };
  regulations: RegulationRule[];
  vendors_and_tech: {
    critical: string[];
    high: string[];
  };
  keywords: {
    critical: string[];
    high: string[];
    medium: string[];
  };
  threat_actors: string[];
  cwe_focus: string[];
  scoring_weights: ScoringWeights;
  feeds: {
    include_global_feeds: boolean;
    sector_rss: FeedDefinition[];
    exclude_feeds: string[];
  };
  dark_intel?: DarkIntelConfig;
}

export type AiTopicId = 'ai_attacks' | 'ai_tools' | 'frontier' | 'ai_targets' | 'ai_governance';

export interface AiRecommendedAction {
  action: string;
  owner: string;
}

export interface AiRadarRules {
  ai_terms: string[];
  /** Always all five topics, in display order. */
  topics: Array<{
    id: AiTopicId;
    terms: string[];
    terms_with_ai: string[];
    recommended: AiRecommendedAction | null;
  }>;
}

export type AiRadarRow = Pick<
  IntelItem,
  'id' | 'title' | 'url' | 'source_name' | 'published_at' | 'sector_fit_score'
>;

export interface AiRadarGroup {
  id: AiTopicId;
  label: string;
  recommended: AiRecommendedAction | null;
  items: AiRadarRow[];
}

export interface LoadedSectorConfig {
  /** Present only for a sector with a regulatory watch. */
  regulatory_watch?: RegulatoryRules;
  activeSectorKey: string;
  availableSectors: Array<{ key: string; name: string; short_code: string; accent_color: string }>;
  profile: SectorProfile;
  ai_radar: AiRadarRules | null;
  configPath: string;
  configHash: string;
  mtimeMs: number;
}

export interface RawIntelItem {
  id: string;
  item_type: ItemType;
  source_id: string;
  source_name: string;
  title: string;
  summary: string;
  url: string;
  published_at: string;
  updated_at: string;
  /** The source gave no readable date and `published_at` is the fetch time. */
  date_missing?: boolean;
  cve_id?: string | null;
  cvss_score?: number | null;
  cvss_vector?: string | null;
  severity?: Severity | null;
  epss_score?: number | null;
  epss_percentile?: number | null;
  cwe_ids?: string[];
  vendors?: string[];
  products?: string[];
  is_kev?: boolean;
  kev_date_added?: string | null;
  kev_due_date?: string | null;
  kev_ransomware_use?: string | null;
  kev_required_action?: string | null;
  raw_json?: Record<string, unknown> | null;
  has_dark_poc?: boolean;
  poc_urls?: string[];
  leak_watch_hit?: boolean;
  dark_group?: string | null;
  dark_sector?: string | null;
  dark_country?: string | null;
  artifacts?: AilArtifact[];
}

export interface IntelItem {
  id: string;
  item_type: ItemType;
  source_id: string;
  source_name: string;
  title: string;
  summary: string;
  url: string;
  published_at: string;
  updated_at: string;
  ingested_at: string;
  cve_id: string | null;
  cvss_score: number | null;
  cvss_vector: string | null;
  severity: Severity;
  epss_score: number | null;
  epss_percentile: number | null;
  cwe_ids: string[];
  vendors: string[];
  products: string[];
  is_kev: boolean;
  kev_date_added: string | null;
  kev_due_date: string | null;
  kev_ransomware_use: string | null;
  kev_required_action: string | null;
  sector_hash: string;
  sector_fit_score: number;
  biso_priority_score: number;
  matched_vendors: string[];
  matched_regulations: string[];
  matched_actors: string[];
  matched_keywords: string[];
  tags: string[];
  has_dark_poc?: boolean;
  poc_urls?: string[];
  leak_watch_hit?: boolean;
  dark_group?: string | null;
  dark_sector?: string | null;
  dark_country?: string | null;
  artifacts?: AilArtifact[];
}

export interface FeedStatus {
  source_id: string;
  source_name: string;
  source_type: string;
  last_attempt_at: string | null;
  last_success_at: string | null;
  status: 'ok' | 'error' | 'pending';
  items_fetched: number;
  duration_ms: number;
  error_message: string | null;
  /** Newest item as dated by the source. */
  newest_at?: string | null;
  /** Why the source counts as behind or failing. */
  warning?: string | null;
}

export interface BackupHealth {
  /** The last good backup. */
  last_at: string | null;
  failing: boolean;
}

/** What stopped working, for the header. */
export interface TerminalHealth {
  /** The last time any source was checked, when that is too long ago. */
  sync_stopped_since: string | null;
  stopped_feeds: string[];
  backup: BackupHealth | null;
}

export interface BriefActionItem {
  priority: 'P0' | 'P1' | 'P2';
  action: string;
  owner: string;
  timeline: string;
  related_ids: string[];
}

export interface BriefRegulatoryAlert {
  code: string;
  window: string;
  trigger: string;
}

export interface BriefWatchItem {
  id: string;
  title: string;
  why_it_matters: string;
}

export interface BisoBrief {
  id: string;
  sector_code: string;
  sector_hash: string;
  provider: BriefProvider;
  model_label: string;
  generated_at: string;
  headline: string;
  threat_level: 'GUARDED' | 'ELEVATED' | 'HIGH' | 'CRITICAL';
  executive_summary: string;
  top_actions: BriefActionItem[];
  board_talking_points: string[];
  regulatory_alerts: BriefRegulatoryAlert[];
  watch_items: BriefWatchItem[];
}

export interface VendorExposure {
  vendor: string;
  tier: 'critical' | 'high';
  kev_count: number;
  critical_cve_count: number;
  wire_count: number;
  total_count: number;
  max_priority: number;
}

export interface RegulatorTrigger {
  code: string;
  name: string;
  reporting_window: string;
  description: string;
  match_count: number;
  kev_count: number;
  recent_24h: number;
}

export interface ActorMention {
  actor: string;
  count: number;
  recent_7d: number;
  latest_at: string | null;
  dls_status?: 'ONLINE' | 'OFFLINE' | 'UNKNOWN';
  telegram_active?: number;
  victims_30d?: number;
}

export interface ThreatIndexComponent {
  id: 'top_priority' | 'recent_kev' | 'sector_kev' | 'sector_news';
  /** null for top_priority when no item matches the sector, so a fixed average is used. */
  value: number | null;
  points: number;
  max: number;
}

export interface ThreatIndex {
  score: number;
  level: 'GUARDED' | 'ELEVATED' | 'HIGH' | 'CRITICAL';
  delta_24h: number;
  kev_total: number;
  kev_sector_matched: number;
  critical_cves_7d: number;
  high_epss_count: number;
  sector_wire_24h: number;
  total_items: number;
  components: ThreatIndexComponent[];
}

export interface MustReadItem {
  id: string;
  title: string;
  url: string;
  source_name: string;
  published_at: string;
  reason: string;
}

export type ResearchReport = Pick<
  IntelItem,
  | 'id'
  | 'cve_id'
  | 'title'
  | 'summary'
  | 'url'
  | 'source_name'
  | 'published_at'
  | 'sector_fit_score'
  | 'vendors'
  | 'matched_vendors'
  | 'matched_regulations'
  | 'matched_actors'
  | 'tags'
> & { publisher: string; is_new: boolean; threat_research: boolean };

export type WatchlistEntry = { id: string; created_at: string } & (
  | { kind: 'item'; item_id: string; title: string; available: boolean }
  | { kind: 'term'; term: string; match_count: number; matches: Array<Pick<IntelItem, 'id' | 'title'>> }
);

export interface CveMonthRow {
  /** 1 to 12 */
  month: number;
  this_year: number | null;
  /** For the current month, last year's figure up to the same date. */
  last_year: number | null;
  last_year_full: number | null;
  change_pct: number | null;
}

export interface CveYearSeries {
  months: CveMonthRow[];
  ytd: {
    this_year: number | null;
    last_year: number | null;
    change_pct: number | null;
    incomplete: boolean;
  };
  /** Last day counted in the current month, YYYY-MM-DD. */
  through: string | null;
  loaded: number;
  expected: number;
  updated_at: string | null;
  failed_at: string | null;
}

export interface CveYearComparison {
  year: number;
  /** 1 to 12 */
  current_month: number;
  all: CveYearSeries;
  exploited: CveYearSeries;
}

export interface CvssEpssPoint {
  id: string;
  title: string;
  cvss: number;
  epss: number;
  isKev: boolean;
  isSector: boolean;
  vendor: string;
}

export interface CvssEpssQuadrantData {
  points: CvssEpssPoint[];
  counts: {
    urgent: number;
    stealth: number;
    highCvssLowEpss: number;
    low: number;
  };
  /** Stored CVEs, and how many of them lack a CVSS or EPSS score. */
  stored?: number;
  unscored?: number;
}

export interface TimeToExploitBucket {
  id: 'zero_day' | 'd1_7' | 'd8_30' | 'd31_90' | 'd91_365' | 'over_1y';
  label: string;
  count: number;
}

export interface TechSurfaceBucket {
  id: string;
  label: string;
  cves: number;
  kevs: number;
}

export interface RansomwareVelocityPoint {
  date: string;
  label: string;
  total: number;
  sector: number;
}

export interface TerminalChartsData {
  sparkline_14d: Array<{ date: string; count: number }>;
  cve_year?: CveYearComparison;
  /** When the NVD data on KEV entries was fetched; null if there is none. */
  kev_facts_at?: string | null;
  cvss_epss: CvssEpssQuadrantData;
  time_to_exploit: {
    buckets: TimeToExploitBucket[];
    median_days: number | null;
    measured_count: number;
    not_measured_count?: number;
  };
  tech_surface: TechSurfaceBucket[];
  ransomware_velocity: {
    series: RansomwareVelocityPoint[];
    top_groups: Array<{ name: string; count: number }>;
  };
}

export interface DashboardPayload {
  sector: {
    key: string;
    name: string;
    short_code: string;
    accent_color: string;
    biso_persona: string;
    config_hash: string;
    sla_targets: SectorProfile['sla_targets'];
    available_sectors: LoadedSectorConfig['availableSectors'];
  };
  threat_index: ThreatIndex;
  brief: BisoBrief;
  must_read: MustReadItem[];
  ticker: IntelItem[];
  wire: IntelItem[];
  research: ResearchReport[];
  vulns: IntelItem[];
  /** The most recently published CVEs, whatever their priority. */
  vulns_newest?: IntelItem[];
  advisories: IntelItem[];
  vendors: VendorExposure[];
  regulators: RegulatorTrigger[];
  actors: ActorMention[];
  feeds: FeedStatus[];
  watchlist: WatchlistEntry[];
  ai_radar: { groups: AiRadarGroup[]; wire_ids: string[] } | null;
  charts?: TerminalChartsData;
  dark_leaks?: IntelItem[];
  dark_stats?: DarkStats;
  ail_bridge_status?: AilBridgeStatus;
  regulatory?: RegulatoryView;
  /** Every stored leak with country CA, whatever its score. */
  ca_leaks?: IntelItem[];
  leaks_without_country?: number;
  last_sync_at: string | null;
  health?: TerminalHealth;
}

export interface DarkDeskPayload {
  sector_code: string;
  sector_name: string;
  leaks: IntelItem[];
  ca_leaks?: IntelItem[];
  leaks_without_country?: number;
  sources: DarkSourceEntry[];
  recent_scans: DarkTriageScanRecord[];
  stats: DarkStats;
  ail_bridge_status: AilBridgeStatus;
  leak_watch_summary: {
    org_count: number;
    domain_count: number;
    third_party_count: number;
    regex_count: number;
    enabled_detectors: AilArtifactType[];
  };
}

export interface Note {
  id: string;
  body: string;
  revision: number;
  created_at: string;
  updated_at: string;
  item_id: string | null;
  item_title: string | null;
  /** Whether the item is still stored; `null` on a free note. */
  available: boolean | null;
}

export interface Task {
  id: string;
  text: string;
  priority: BriefActionItem['priority'] | null;
  owner: string | null;
  timeline: string | null;
  related_ids: string[] | null;
  done: boolean;
  created_at: string;
  done_at: string | null;
}

export interface TaskList {
  tasks: Task[];
  suggestions: BriefActionItem[];
}
