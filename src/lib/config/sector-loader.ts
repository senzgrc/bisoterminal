import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import YAML from 'yaml';
import { SectorConfigFileSchema } from './sector-schema';
import { resolveSector, saveChosenSector } from './chosen-sector';
import { AI_TOPICS, buildAiRadarRules } from '../ai-radar';
import type { LoadedSectorConfig } from '../types';

/** Its message names the wrong field but never a value or a path, so it may be shown. */
export class SectorConfigError extends Error {}

let cachedConfig: LoadedSectorConfig | null = null;
/** What the file itself names, also when another sector was picked in the terminal. */
let cachedFileSector = '';

// Unknown keys are file content, so report only the names that are allowed there.
function allowedSectionKeys(path: PropertyKey[]): string {
  const last = path.at(-1)!;
  if (path.includes('regulatory_watch')) {
    return 'jurisdictions, relevance, sources, type_words, deadline_words, card_jurisdictions, actions, monthly_check, rules, pending and their documented fields';
  }
  if (last === 'ai_radar') return 'ai_terms, topics';
  if (last === 'topics') return AI_TOPICS.map((t) => t.id).join(', ');
  if (last === 'recommended_action') return 'action, owner';
  if (last === 'dark_intel') return 'sector_activities, leak_watch, leak_rules';
  if (last === 'leak_watch') {
    return 'org_names, domains, third_party_watch, custom_regex, enabled_detectors';
  }
  return 'terms, terms_with_ai, recommended_action';
}

export function resolveSectorConfigPath(overridePath?: string): string {
  const configured = overridePath ?? process.env.SECTOR_CONFIG_PATH ?? './sector.config.yaml';
  return path.isAbsolute(configured) ? configured : path.resolve(/* turbopackIgnore: true */ process.cwd(), configured);
}

export function loadSectorConfig(options?: { configPath?: string; forceReload?: boolean }): LoadedSectorConfig {
  const configPath = resolveSectorConfigPath(options?.configPath);

  // These errors are returned by the API, so they must not carry the path or file content.
  let stat: fs.Stats;
  try {
    stat = fs.statSync(configPath);
  } catch {
    throw new SectorConfigError('Sector settings not found or not readable');
  }

  if (
    !options?.forceReload &&
    cachedConfig &&
    cachedConfig.configPath === configPath &&
    cachedConfig.mtimeMs === stat.mtimeMs &&
    cachedConfig.activeSectorKey === resolveSector(cachedFileSector, cachedConfig.availableSectors.map((s) => s.key))
  ) {
    return cachedConfig;
  }

  let rawYaml: string;
  try {
    rawYaml = fs.readFileSync(configPath, 'utf-8');
  } catch {
    throw new SectorConfigError('Sector settings could not be read');
  }

  let parsedYaml: unknown;
  try {
    parsedYaml = YAML.parse(rawYaml);
  } catch (err) {
    const line = err instanceof YAML.YAMLParseError ? err.linePos?.[0].line : undefined;
    throw new SectorConfigError(`Sector settings have a syntax error${line ? ` on line ${line}` : ''}`);
  }
  const validated = SectorConfigFileSchema.safeParse(parsedYaml);

  if (!validated.success) {
    const details = validated.error.issues
      .map((issue) => {
        // Sector keys and rejected enum values are file content.
        const where = issue.path.map((part, i) => (i === 1 && issue.path[0] === 'sectors' ? '*' : part));
        const message =
          issue.code === 'invalid_value'
            ? `Expected one of: ${issue.values.join(', ')}`
            : issue.code === 'unrecognized_keys'
              ? `Unknown key. Allowed: ${allowedSectionKeys(issue.path)}`
              : issue.message;
        return `${where.join('.') || 'root'}: ${message}`;
      })
      .join('; ');
    throw new SectorConfigError(`Invalid sector settings: ${details}`);
  }

  const { active_sector: fileSector, sectors } = validated.data;
  const active_sector = options?.configPath ? fileSector : resolveSector(fileSector, Object.keys(sectors));
  const sharedAi = validated.data.ai_radar;
  // The regulatory section stays out of the profile, so that it cannot change the hash or any score.
  const { ai_radar: sectorAi, regulatory_watch, ...activeProfileRaw } = sectors[active_sector];

  const leakRules = activeProfileRaw.dark_intel?.leak_rules ?? {};
  const profile = {
    key: active_sector,
    ...activeProfileRaw,
    regulations: activeProfileRaw.regulations.map((r) =>
      Object.hasOwn(leakRules, r.code) ? { ...r, leaked_data: leakRules[r.code] } : r
    ),
  };

  // Hash only the active sector key + profile (plus the AI sections that apply to it) so
  // switching active_sector or editing those fields immediately invalidates stored scores.
  const hashInput = sharedAi || sectorAi ? [profile, sharedAi ?? null, sectorAi ?? null] : profile;
  const configHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(hashInput))
    .digest('hex')
    .slice(0, 16);

  const availableSectors = Object.entries(sectors).map(([key, s]) => ({
    key,
    name: s.name,
    short_code: s.short_code,
    accent_color: s.accent_color,
  }));

  const loaded: LoadedSectorConfig = {
    activeSectorKey: active_sector,
    availableSectors,
    profile,
    ai_radar: buildAiRadarRules(sharedAi, sectorAi),
    ...(regulatory_watch ? { regulatory_watch } : {}),
    configPath,
    configHash,
    mtimeMs: stat.mtimeMs,
  };

  // Only update process-wide cache when loading default path
  if (!options?.configPath) {
    cachedConfig = loaded;
    cachedFileSector = fileSector;
  }

  return loaded;
}

/** Makes a sector the active one, for all visitors and the scheduled sync. False when it does not exist. */
export function chooseSector(key: string): boolean {
  const { availableSectors } = loadSectorConfig({ forceReload: true });
  if (!availableSectors.some((s) => s.key === key)) return false;
  saveChosenSector(key, cachedFileSector);
  return true;
}

export function clearSectorConfigCache(): void {
  cachedConfig = null;
}
