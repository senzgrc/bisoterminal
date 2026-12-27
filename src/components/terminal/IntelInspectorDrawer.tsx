'use client';

import React, { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, ShieldAlert, X } from 'lucide-react';
import { buildFallbackMemoPrompt } from '@/lib/brief/prompt-builder';
import type { IntelItem } from '@/lib/types';
import type { CveV5Enrichment } from '@/lib/ingest/cve-detail';
import { cvssText, severityText } from '@/lib/scoring/score-text';
import { fmtDueCountdown, severityBadgeClass } from './format';
import { PinButton } from './PinButton';
import { NoteMark } from './NoteMark';
import { ItemNotes } from './ItemNotes';
import { RegulatoryDetail, type ChangeDetail } from './RegulatoryDetail';
import { useText } from './useText';

interface IntelInspectorDrawerProps {
  item: IntelItem | null;
  sectorCode: string;
  onClose: () => void;
}

export function IntelInspectorDrawer({ item, sectorCode, onClose }: Readonly<IntelInspectorDrawerProps>) {
  const { t, lang, num, en, known, say } = useText();
  const [cveV5, setCveV5] = useState<CveV5Enrichment | null>(null);
  const [memoPrompt, setMemoPrompt] = useState<string | null>(null);
  const [regulatory, setRegulatory] = useState<ChangeDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [copiedMemo, setCopiedMemo] = useState(false);

  useEffect(() => {
    if (!item) {
      setCveV5(null);
      setMemoPrompt(null);
      return;
    }

    let cancelled = false;
    setLoadingDetail(true);
    setCveV5(null);
    setMemoPrompt(null);
    setRegulatory(null);

    fetch(`/api/cve/${encodeURIComponent(item.id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { cve_v5?: CveV5Enrichment | null; memo_prompt?: string | null; regulatory?: ChangeDetail | null } | null) => {
        if (cancelled || !json) return;
        setRegulatory(json.regulatory ?? null);
        setCveV5(json.cve_v5 ?? null);
        setMemoPrompt(json.memo_prompt ?? null);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });

    return () => {
      cancelled = true;
    };
    // Not on every refresh of the same item: only when it changes or gets its score.
  }, [item?.id, item?.cvss_score]);

  if (!item) return null;

  const due = item.is_kev ? fmtDueCountdown(item.kev_due_date, lang) : null;
  // A legal change has no scores or CVE data.
  const isChange = item.item_type === 'regulation';

  const handleCopyMemoPrompt = async () => {
    const text = memoPrompt ?? buildFallbackMemoPrompt(item, sectorCode);
    await navigator.clipboard.writeText(text);
    setCopiedMemo(true);
    setTimeout(() => setCopiedMemo(false), 2500);
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/70" onClick={onClose}>
      <aside
        className="w-full max-w-[600px] h-full bg-[#080c12] border-l border-[#ff9900]/60 flex flex-col shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="px-4 py-3 bg-[#0c111a] border-b border-[#1e2633] flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-[#00d4ff]">{item.id}</span>
              {!isChange && (
                <span className={`px-1.5 py-0.5 text-[10px] font-bold ${severityBadgeClass(item.severity)}`}>
                  {known(severityText(item))}
                </span>
              )}
              {item.is_kev && (
                <span className="px-1.5 py-0.5 text-[10px] font-bold bg-[#ff3b30] text-white">
                  {t('CISA KEV')}
                </span>
              )}
              {item.has_dark_poc && (
                <span className="px-1.5 py-0.5 text-[10px] font-bold bg-[#a855f7] text-white">
                  {t('DARK PoC')}
                </span>
              )}
              {item.leak_watch_hit && (
                <span className="px-1.5 py-0.5 text-[10px] font-bold bg-[#ff3b30] text-white">
                  {t('DIRECT HIT')}
                </span>
              )}
              <span className="text-[10px] text-[#7d8b9d] uppercase">{item.source_name}</span>
              <NoteMark id={item.id} />
            </div>
            <h3 className="text-[13px] font-bold text-[#f2f6fa] mt-1.5 leading-snug" lang={en}>{item.title}</h3>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <PinButton id={item.id} label={item.title} />
            <button
              type="button"
              onClick={onClose}
              className="terminal-btn p-1.5"
              aria-label={t('Close inspector')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <ItemNotes item={item} />

          {isChange && regulatory?.change.id === item.id && <RegulatoryDetail key={item.id} {...regulatory} />}

          {/* Quantitative Metrics Strip */}
          <div className={isChange ? 'hidden' : 'grid grid-cols-4 gap-2'}>
            <div className="bg-black border border-[#1e2633] p-2">
              <div className="text-[9px] text-[#7d8b9d] uppercase">{t('BISO PRIORITY')}</div>
              <div className="text-base font-bold text-[#ff9900]">{num(item.biso_priority_score, 1)}</div>
            </div>
            <div className="bg-black border border-[#1e2633] p-2">
              <div className="text-[9px] text-[#7d8b9d] uppercase">{sectorCode}{' '}{t('FIT')}</div>
              <div className="text-base font-bold text-[#00e676]">{num(item.sector_fit_score, 1)}</div>
            </div>
            <div className="bg-black border border-[#1e2633] p-2">
              <div className="text-[9px] text-[#7d8b9d] uppercase">{t('CVSS SCORE')}</div>
              <div className="text-base font-bold text-[#ffb020]">
                {typeof item.cvss_score === 'number' ? num(item.cvss_score, 1) : known(cvssText(item))}
              </div>
            </div>
            <div className="bg-black border border-[#1e2633] p-2">
              <div className="text-[9px] text-[#7d8b9d] uppercase">{t('EPSS 30D PROB')}</div>
              <div className="text-base font-bold text-[#00d4ff]">
                {typeof item.epss_score === 'number' ? `${num(item.epss_score * 100, 2)}${t('%')}` : t('N/A')}
              </div>
            </div>
          </div>

          {/* CISA KEV Action Alert Box */}
          {item.is_kev && (
            <div className="bg-[#ff3b30]/10 border border-[#ff3b30]/60 p-3 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-bold text-[#ff5c52]">
                <span className="flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4" />
                  {t('CISA KNOWN EXPLOITED VULNERABILITY (BOD 22-01)')}
                </span>
                {due && <span>{due.label}</span>}
              </div>
              {item.kev_required_action && (
                <p lang={en} className="font-prose text-[12px] text-[#f2d6d5]">{item.kev_required_action}</p>
              )}
              <div className="flex flex-wrap gap-4 text-[10px] text-[#ffb8b4] pt-1">
                <span>{t('ADDED:')}{' '}{item.kev_date_added ?? t('N/A')}</span>
                <span>{t('DUE:')}{' '}{item.kev_due_date ?? t('N/A')}</span>
                <span>{t('RANSOMWARE USE:')}{' '}{known(item.kev_ransomware_use ?? 'Unknown')}</span>
              </div>
            </div>
          )}

          {/* deepdarkCTI Weaponized Exploit PoCs */}
          {item.has_dark_poc && (item.poc_urls?.length ?? 0) > 0 && (
            <div className="bg-[#a855f7]/10 border border-[#a855f7]/50 p-3 space-y-1.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[#d8b4fe]">
                {t('ACTIVELY EXPLOITED PoC REFERENCES (DEEPDARKCTI)')}
              </div>
              <ul className="space-y-1">
                {item.poc_urls!.slice(0, 6).map((url, idx) => (
                  <li key={idx} className="truncate">
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] text-[#00d4ff] hover:underline"
                    >
                      {url}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Dark Leak Metadata & Masked AIL Artifacts */}
          {(item.item_type === 'dark_leak' || (item.artifacts?.length ?? 0) > 0) && (
            <div className="bg-[#120d16] border border-[#3d234a] p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-wider text-[#ff5c52]">
                <span>{t('DARK LEAK & MASKED AIL ARTIFACTS')}</span>
                <span className="text-[#ffbe42]">
                  {[item.dark_group, item.dark_sector && known(item.dark_sector), item.dark_country].filter(Boolean).join(' · ') || t('DARK INTEL')}
                </span>
              </div>
              {(item.artifacts?.length ?? 0) === 0 ? (
                <div className="text-[11px] text-[#8d9cb0]">
                  {t('No structured credentials, secrets, cards, IBANs, or crypto wallets extracted in the public claim excerpt.')}
                </div>
              ) : (
                <div className="space-y-1">
                  {item.artifacts!.slice(0, 12).map((a, idx) => (
                    <div
                      key={`${a.type}-${idx}`}
                      className="flex items-center justify-between gap-2 bg-black border border-[#241b2c] px-2 py-1 text-[10px]"
                    >
                      <span className="text-[#ffbe42] font-bold shrink-0">{say(a.label)}</span>
                      <span className="text-[#e6edf3] truncate">{a.masked_value}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Sector Explainability Box */}
          <div className={isChange ? 'hidden' : 'bg-[#0d121a] border border-[#1e2633] p-3 space-y-2'}>
            <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--accent)]">
              {t('WHY THIS SCORED FOR')}{' '}{sectorCode}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
              <div>
                <span className="text-[#7d8b9d] text-[10px] block">{t('MATCHED VENDORS / STACK')}</span>
                <span className="text-[#00d4ff]">
                  {item.matched_vendors.length > 0 ? item.matched_vendors.join(', ').toUpperCase() : t('None')}
                </span>
              </div>
              <div>
                <span className="text-[#7d8b9d] text-[10px] block">{t('REGULATORY TRIGGERS')}</span>
                <span className="text-[#ffbe42]">
                  {item.matched_regulations.length > 0 ? item.matched_regulations.join(', ') : t('None')}
                </span>
              </div>
              <div>
                <span className="text-[#7d8b9d] text-[10px] block">{t('TRACKED THREAT ACTORS')}</span>
                <span className="text-[#ff6b63]">
                  {item.matched_actors.length > 0 ? item.matched_actors.join(', ') : t('None')}
                </span>
              </div>
              <div>
                <span className="text-[#7d8b9d] text-[10px] block">{t('SECTOR KEYWORDS')}</span>
                <span className="text-[#cfd9e6]">
                  {item.matched_keywords.length > 0 ? <span lang={en}>{item.matched_keywords.join(', ')}</span> : t('None')}
                </span>
              </div>
            </div>
          </div>

          {/* Summary */}
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[#7d8b9d] mb-1">
              {t('INTELLIGENCE SUMMARY')}
            </div>
            <p
              lang={cveV5?.description || item.summary ? en : undefined}
              className="font-prose text-[13px] text-[#dce4ee] leading-relaxed"
            >
              {cveV5?.description || item.summary || t('No description available.')}
            </p>
            {item.cvss_vector && (
              <div className="mt-2 text-[10px] text-[#7d8b9d]">
                {t('CVSS VECTOR:')}{' '}<code className="text-[#9eb0c7]">{item.cvss_vector}</code>
              </div>
            )}
          </div>

          {/* Live CVEListV5 Official Enrichment */}
          {loadingDetail && !isChange && (
            <div className="text-[11px] text-[#7d8b9d] animate-pulse">
              {t('Querying official CVE Program (CVEListV5) for CNA/SSVC enrichment...')}
            </div>
          )}

          {cveV5 && (
            <div className="bg-[#0d121a] border border-[#232d3d] p-3 space-y-2.5">
              <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-[#00d4ff]">
                <span>{t('OFFICIAL CVE PROGRAM (CVELISTV5) ENRICHMENT')}</span>
                <span className="text-[#7d8b9d]">{t('CNA:')}{' '}{cveV5.assigner}</span>
              </div>

              {(cveV5.cisaExploitation || cveV5.cisaAutomatable || cveV5.cisaTechnicalImpact) && (
                <div className="flex flex-wrap gap-2 text-[10px]">
                  {cveV5.cisaExploitation && (
                    <span className="px-1.5 py-0.5 bg-black border border-[#2d3849] text-[#ffbe42]">
                      {t('SSVC EXPLOITATION:')}{' '}{say(cveV5.cisaExploitation)}
                    </span>
                  )}
                  {cveV5.cisaAutomatable && (
                    <span className="px-1.5 py-0.5 bg-black border border-[#2d3849] text-[#00d4ff]">
                      {t('AUTOMATABLE:')}{' '}{say(cveV5.cisaAutomatable)}
                    </span>
                  )}
                  {cveV5.cisaTechnicalImpact && (
                    <span className="px-1.5 py-0.5 bg-black border border-[#2d3849] text-[#ff5c52]">
                      {t('IMPACT:')}{' '}{say(cveV5.cisaTechnicalImpact)}
                    </span>
                  )}
                </div>
              )}

              {cveV5.affected.length > 0 && (
                <div>
                  <div className="text-[10px] text-[#7d8b9d] mb-1">{t('AFFECTED PRODUCTS')}</div>
                  <div className="space-y-1 text-[11px]">
                    {cveV5.affected.slice(0, 5).map((a, idx) => (
                      <div key={idx} className="text-[#cfd9e6]">
                        <strong className="text-[#ffbe42]">{a.vendor}</strong> {a.product}{' '}
                        {a.versions.length > 0 && (
                          <span className="text-[#7d8b9d]">({a.versions.join(', ')})</span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {cveV5.references.length > 0 && (
                <div>
                  <div className="text-[10px] text-[#7d8b9d] mb-1">{t('OFFICIAL REFERENCES')}</div>
                  <ul className="space-y-1">
                    {cveV5.references.slice(0, 6).map((ref, idx) => (
                      <li key={idx} className="truncate">
                        <a
                          href={ref.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] text-[#00d4ff] hover:underline"
                        >
                          {ref.url}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Drawer Footer Actions */}
        <div className="px-4 py-2.5 bg-[#0c111a] border-t border-[#1e2633] flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleCopyMemoPrompt}
            className="terminal-btn terminal-btn-accent flex items-center gap-1.5 px-3 py-1.5 font-bold"
          >
            {copiedMemo ? (
              <>
                <Check className="w-3.5 h-3.5" />
                <span>{t('COPIED FOR CLAUDE/GEMINI PRO')}</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>{t('COPY BISO RISK MEMO PROMPT ($0)')}</span>
              </>
            )}
          </button>

          {item.url && (
            <a
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              className="terminal-btn flex items-center gap-1.5 px-3 py-1.5"
            >
              <span>{t('OPEN SOURCE')}</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      </aside>
    </div>
  );
}
