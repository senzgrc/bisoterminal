import { cvssText, isUnscored } from '../scoring/score-text';
import { AI_TOPICS, findAiItems } from '../ai-radar';
import { computeSectorAggregates } from '../db/repository';
import { changeActions, JURISDICTIONS, topChanges, type RegulatoryChange } from '../regulatory';
import { computeThreatIndex } from '../scoring/sector-scorer';
import type {
  BisoBrief,
  BriefActionItem,
  BriefRegulatoryAlert,
  BriefWatchItem,
  IntelItem,
  LoadedSectorConfig,
} from '../types';

export function generateDeterministicBrief(
  items: IntelItem[],
  config: LoadedSectorConfig,
  nowMs: number = Date.now(),
  changes: RegulatoryChange[] = []
): BisoBrief {
  const { profile, configHash } = config;
  const idx = computeThreatIndex(items, nowMs);
  const { vendors, regulators, actors } = computeSectorAggregates(items, profile, nowMs);

  const sectorKevs = items
    .filter((i) => i.is_kev && i.sector_fit_score >= 20)
    .sort((a, b) => b.biso_priority_score - a.biso_priority_score);

  const topKevs = sectorKevs.length > 0 ? sectorKevs : items.filter((i) => i.is_kev).slice(0, 5);

  const topCritCves = items
    .filter((i) => i.item_type === 'cve' && !i.is_kev && (i.severity === 'CRITICAL' || (i.epss_score ?? 0) >= 0.4))
    .sort((a, b) => b.biso_priority_score - a.biso_priority_score);

  const topWire = items
    .filter((i) => i.item_type === 'news' && i.sector_fit_score >= 20)
    .sort((a, b) => b.biso_priority_score - a.biso_priority_score);

  const darkLeaks = items
    .filter((i) => i.item_type === 'dark_leak')
    .sort((a, b) => b.biso_priority_score - a.biso_priority_score);
  const directHits = darkLeaks.filter((i) => i.leak_watch_hit);
  const sectorVictims = darkLeaks.filter((i) => i.sector_fit_score >= 20);

  const activeVendors = vendors.filter((v) => v.total_count > 0).slice(0, 4);
  const activeActors = actors.filter((a) => a.recent_7d > 0).slice(0, 3);
  const activeRegs = regulators.filter((r) => r.match_count > 0).slice(0, 4);

  const headline =
    items.length === 0
      ? `${profile.short_code} Terminal Online — Run SYNC to ingest live CISA KEV, NVD CVE & News Wire`
      : `${profile.short_code} Threat Index ${idx.score.toFixed(1)} (${idx.level}): ${idx.kev_sector_matched} Sector-Aligned KEVs, ${idx.critical_cves_7d} Critical CVEs (7d), ${idx.sector_wire_24h} Wire Alerts (24h)`;

  const vendorSummary =
    activeVendors.length > 0
      ? `Highest stack exposure observed across ${activeVendors
          .map((v) => `${v.vendor.toUpperCase()} (${v.kev_count} KEV / ${v.total_count} total)`)
          .join(', ')}.`
      : `No critical watched vendors triggered in the current ingestion window.`;

  const actorSummary =
    activeActors.length > 0
      ? `Active threat actor chatter in the past 7 days includes ${activeActors
          .map((a) => `${a.actor} (${a.recent_7d})`)
          .join(', ')}.`
      : `No elevated mentions of tracked sector threat actors in the past 7 days.`;

  const executive_summary =
    items.length === 0
      ? `The ${profile.name} BISO Threat Intelligence Terminal is initialized with sector configuration hash ${configHash}. Trigger SYNC (F8) or allow the scheduled sync daemon to complete initial ingestion.`
      : `For ${profile.name}, composite sector risk stands at ${idx.score.toFixed(
          1
        )}/100 (${idx.level}). ${idx.kev_sector_matched} CISA Known Exploited Vulnerabilities intersect your configured ${
          profile.short_code
        } technology stack and threat profile. ${vendorSummary} ${actorSummary}`;

  const top_actions: BriefActionItem[] = [];

  if (topKevs.length > 0) {
    const primary = topKevs.slice(0, 3);
    top_actions.push({
      priority: 'P0',
      action: `Verify patch / mitigation status for ${primary
        .map((k) => `${k.id}${k.matched_vendors[0] ? ` (${k.matched_vendors[0]})` : ''}`)
        .join(', ')} against CISA KEV due dates.`,
      owner: 'Vulnerability Mgmt / Infra Ops',
      timeline: `Within ${profile.sla_targets.kev_days}d (or CISA Due Date)`,
      related_ids: primary.map((k) => k.id),
    });
  }

  if (topCritCves.length > 0) {
    const cves = topCritCves.slice(0, 2);
    top_actions.push({
      priority: 'P1',
      action: `Triage high-severity / high-EPSS CVEs (${cves
        .map((c) => `${c.id} CVSS ${cvssText(c)}`)
        .join(', ')}) for internet-facing & third-party exposure.`,
      owner: 'AppSec / Cloud & Perimeter Team',
      timeline: `Within ${profile.sla_targets.critical_days}d SLA`,
      related_ids: cves.map((c) => c.id),
    });
  }

  if (topWire.length > 0) {
    const wire = topWire[0];
    top_actions.push({
      priority: 'P1',
      action: `Brief business & SOC leads on breaking ${profile.short_code} intelligence: "${wire.title.slice(
        0,
        120
      )}".`,
      owner: 'BISO / Threat Intel & SOC',
      timeline: 'Today (Daily Standup)',
      related_ids: [wire.id],
    });
  }

  if (activeRegs.length > 0) {
    top_actions.push({
      priority: 'P2',
      action: `Confirm incident escalation playbooks & evidence readiness for ${activeRegs
        .slice(0, 3)
        .map((r) => `${r.code} (${r.reporting_window})`)
        .join(', ')}.`,
      owner: 'BISO / GRC & Legal',
      timeline: 'This Week',
      related_ids: [],
    });
  }

  if (top_actions.length === 0) {
    top_actions.push({
      priority: 'P2',
      action: `Run initial feed synchronization (F8 SYNC) to populate live CISA KEV, NVD CVE, EPSS, and cybersecurity wire feeds for ${profile.name}.`,
      owner: 'BISO Operations',
      timeline: 'Immediate',
      related_ids: [],
    });
  }

  const board_talking_points: string[] = [
    `Current ${profile.name} external threat posture is rated ${idx.level} (${idx.score.toFixed(
      1
    )}/100) across ${idx.total_items} tracked vulnerabilities, advisories, and threat reports.`,
    activeVendors.length > 0
      ? `Primary technology exposure concentrates on ${activeVendors
          .slice(0, 3)
          .map((v) => v.vendor.toUpperCase())
          .join(', ')}; active patching is tracked against our ${profile.sla_targets.kev_days}-day KEV and ${
          profile.sla_targets.critical_days
        }-day Critical SLAs.`
      : `Core watched enterprise and ${profile.short_code} vendors show stable exposure with no new unmitigated KEV clusters.`,
    activeRegs.length > 0
      ? `Regulatory watchpoints currently intersecting live threat activity: ${activeRegs
          .slice(0, 3)
          .map((r) => `${r.code} (${r.reporting_window} clock)`)
          .join(', ')}.`
      : `No immediate statutory breach-notification triggers identified across external feeds.`,
  ];

  // Added after the fallback action above, so that an AI action does not replace it.
  if (config.ai_radar) {
    const aiItems = findAiItems(items, config.ai_radar, nowMs, 7);

    const lead = aiItems.find((a) => a.item.sector_fit_score >= 20);
    const recommended = lead && config.ai_radar.topics.find((t) => t.id === lead.topics[0])?.recommended;
    if (lead && recommended) {
      top_actions.splice(top_actions.filter((a) => a.priority === 'P0').length, 0, {
        priority: 'P1',
        action: recommended.action,
        owner: recommended.owner,
        timeline: 'This Week',
        related_ids: [lead.item.id],
      });
    }

    if (aiItems.length === 0) {
      board_talking_points.push('AI threat watch (7d): no matching items.');
    } else {
      const counts = AI_TOPICS.map(({ id, label }) => ({
        label,
        count: aiItems.filter((a) => a.topics.includes(id)).length,
      }))
        .filter((c) => c.count > 0)
        .map((c) => `${c.label} ${c.count}`)
        .join(', ');
      const top = aiItems[0].item;
      const title = top.title.replace(/[\s\u0085]+/g, ' ').slice(0, 120);
      board_talking_points.push(
        `AI threat watch (7d): ${aiItems.length} item${aiItems.length === 1 ? '' : 's'} (${counts}). Top: "${title}" (${top.source_name}).`
      );
    }
  }

  if (directHits.length > 0) {
    top_actions.unshift({
      priority: 'P0',
      action: `Investigate ${directHits.length} dark-web leak watch direct hit${
        directHits.length === 1 ? '' : 's'
      } immediately and verify credential/domain exposure.`,
      owner: 'BISO / Incident Response',
      timeline: 'Immediate (0-4h)',
      related_ids: directHits.slice(0, 3).map((d) => d.id),
    });
  } else if (sectorVictims.length > 0) {
    const leadVictim = sectorVictims[0];
    top_actions.push({
      priority: 'P1',
      action: `Review dark-web extortion activity targeting ${profile.short_code} peers (${sectorVictims.length} recent claim${
        sectorVictims.length === 1 ? '' : 's'
      }, latest: ${leadVictim.dark_group?.slice(0, 80).toUpperCase() || 'ransomware group'}) and verify third-party exposure.`,
      owner: 'BISO / Third-Party Risk & SOC',
      timeline: 'This Week',
      related_ids: sectorVictims.slice(0, 2).map((d) => d.id),
    });
  }

  if (darkLeaks.length > 0) {
    const topDark = sectorVictims[0] ?? darkLeaks[0];
    board_talking_points.push(
      `Dark extortion watch: ${darkLeaks.length} ransomware/leak claims tracked (${sectorVictims.length} in ${
        profile.short_code
      }${directHits.length > 0 ? `, ${directHits.length} DIRECT HIT` : ''}). Top: "${topDark.title
        .replace(/[\s\u0085]+/g, ' ')
        .slice(0, 120)}".`
    );
  }

  if (config.regulatory_watch && changes.length > 0) {
    top_actions.push(
      ...changeActions(changes, config.regulatory_watch, nowMs)
        .filter((a) => a.priority !== 'P2')
        .slice(0, 2)
    );
    const recent = changes.filter((c) => nowMs - Date.parse(c.published_at) <= 30 * 24 * 60 * 60 * 1000);
    const [top] = topChanges(recent, nowMs, 1);
    if (top) {
      const counts = JURISDICTIONS.map((j) => `${j} ${recent.filter((c) => c.jurisdictions.includes(j)).length}`);
      const title = top.title.replace(/[\s\u0085]+/g, ' ').slice(0, 120);
      board_talking_points.push(
        `Regulatory watch (30d): ${counts.join(', ')}. Most important: "${title}" (${top.type}, ${top.source_name}).`
      );
    }
  }

  const regulatory_alerts: BriefRegulatoryAlert[] = activeRegs.map((r) => ({
    code: r.code,
    window: r.reporting_window,
    trigger: `${r.match_count} intelligence items (${r.kev_count} KEVs, ${r.recent_24h} in last 24h) align with ${r.name} exposure criteria.`,
  }));

  const watchCandidates = [
    ...directHits.slice(0, 2),
    ...topKevs.slice(0, 2),
    ...topCritCves.slice(0, 2),
    ...sectorVictims.slice(0, 1),
    ...topWire.slice(0, 2),
  ];
  const seenWatch = new Set<string>();
  const watch_items: BriefWatchItem[] = [];
  for (const item of watchCandidates) {
    if (seenWatch.has(item.id)) continue;
    seenWatch.add(item.id);
    const reasons: string[] = [];
    if (item.is_kev) reasons.push(`CISA KEV${item.kev_due_date ? ` (due ${item.kev_due_date})` : ''}`);
    if (item.cvss_score || isUnscored(item)) reasons.push(`CVSS ${cvssText(item)}`);
    if (item.epss_score) reasons.push(`EPSS ${(item.epss_score * 100).toFixed(1)}%`);
    if (item.matched_vendors.length > 0) reasons.push(`Stack: ${item.matched_vendors.slice(0, 2).join(', ')}`);
    if (item.matched_regulations.length > 0)
      reasons.push(`Reg: ${item.matched_regulations.slice(0, 2).join(', ')}`);

    watch_items.push({
      id: item.id,
      title: item.title.slice(0, 140),
      why_it_matters: reasons.join(' · ') || `Sector fit ${item.sector_fit_score}/100`,
    });
    if (watch_items.length >= 5) break;
  }

  return {
    id: `det-${profile.short_code}-${configHash}`,
    sector_code: profile.short_code,
    sector_hash: configHash,
    provider: 'deterministic',
    model_label: 'LOCAL ENGINE ($0)',
    generated_at: new Date(nowMs).toISOString(),
    headline,
    threat_level: idx.level,
    executive_summary,
    top_actions,
    board_talking_points,
    regulatory_alerts,
    watch_items,
  };
}
