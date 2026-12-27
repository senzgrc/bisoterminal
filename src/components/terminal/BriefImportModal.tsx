'use client';

import React, { useEffect, useState } from 'react';
import { Check, Copy, Sparkles, Upload, X } from 'lucide-react';
import type { BisoBrief } from '@/lib/types';
import { useText } from './useText';

interface BriefImportModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (brief: BisoBrief) => void;
}

export function BriefImportModal({ open, onClose, onImported }: Readonly<BriefImportModalProps>) {
  const { t, en, say } = useText();
  const [prompt, setPrompt] = useState<string>('');
  const [loadingPrompt, setLoadingPrompt] = useState(false);
  const [copied, setCopied] = useState(false);
  const [rawInput, setRawInput] = useState('');
  const [modelLabel, setModelLabel] = useState('CLAUDE PRO WEB ($0)');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLoadingPrompt(true);
    setError(null);
    fetch('/api/brief/prompt')
      .then((r) => r.json())
      .then((data: { prompt?: string }) => {
        setPrompt(data.prompt ?? '');
      })
      .catch(() => setError('Failed to load sector prompt'))
      .finally(() => setLoadingPrompt(false));
  }, [open]);

  if (!open) return null;

  const handleCopy = async () => {
    await navigator.clipboard.writeText(prompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const handleSubmit = async (e: React.SubmitEvent) => {
    e.preventDefault();
    if (!rawInput.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/brief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          raw_text: rawInput,
          provider: 'manual-import',
          model_label: modelLabel,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; brief?: BisoBrief; error?: string; issues?: string[] };
      if (!res.ok || !json.brief) {
        setError(
          json.issues?.length
            ? `${json.error}: ${json.issues.join(' | ')}`
            : json.error || 'Failed to validate brief JSON'
        );
        return;
      }
      onImported(json.brief);
      setRawInput('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={onClose}>
      <div
        className="w-full max-w-[760px] bg-[#080c12] border border-[var(--accent)] shadow-2xl flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-2.5 bg-[#0c111a] border-b border-[#1e2633] flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-bold text-[var(--accent)]">
            <Sparkles className="w-4 h-4" />
            <span>{t('ZERO-EXTRA-COST AI BRIEF IMPORT (CLAUDE PRO / GEMINI PRO)')}</span>
          </div>
          <button type="button" onClick={onClose} className="terminal-btn p-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-4">
          <div className="bg-[#0d121a] border border-[#1e2633] p-3 text-[11px] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-[#00d4ff]">{t('STEP 1 // COPY LIVE SECTOR PROMPT')}</span>
              <button
                type="button"
                onClick={handleCopy}
                disabled={loadingPrompt || !prompt}
                className="terminal-btn terminal-btn-accent flex items-center gap-1 font-bold"
              >
                {copied ? (
                  <>
                    <Check className="w-3 h-3" />
                    <span>{t('COPIED TO CLIPBOARD')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>{t('COPY PROMPT')}</span>
                  </>
                )}
              </button>
            </div>
            <p className="font-prose text-[#9eb0c7]">
              {t('Paste this prompt into')}{' '}<strong className="text-white">claude.ai</strong>{' '}{t('(Claude Pro) or')}{' '}
              <strong className="text-white">gemini.google.com</strong>{' '}{t('(Gemini Pro) — or automate from your host/WSL terminal with')}{' '}<code className="text-[#ff9900] font-terminal">npm run brief</code>{' '}{t('using your Pro CLI login.')}
            </p>
            <textarea
              readOnly
              lang={loadingPrompt ? undefined : en}
              value={loadingPrompt ? t('Building live sector digest prompt...') : prompt}
              rows={5}
              className="w-full bg-black border border-[#232d3d] p-2 text-[10px] text-[#8fa1b8] focus:outline-none"
            />
          </div>

          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-bold text-[#00e676]">{t('STEP 2 // PASTE AI JSON RESPONSE')}</span>
              <select
                value={modelLabel}
                onChange={(e) => setModelLabel(e.target.value)}
                className="bg-black border border-[#2d3849] text-[#e6edf3] px-2 py-1 text-[11px]"
              >
                <option value="CLAUDE PRO WEB ($0)">CLAUDE PRO WEB ($0)</option>
                <option value="GEMINI PRO WEB ($0)">GEMINI PRO WEB ($0)</option>
              </select>
            </div>

            <textarea
              value={rawInput}
              onChange={(e) => setRawInput(e.target.value)}
              placeholder={t('Paste the JSON response from Claude Pro or Gemini Pro here (markdown ```json fences are automatically stripped)...')}
              rows={8}
              className="w-full bg-black border border-[#2d3849] focus:border-[var(--accent)] p-2.5 text-[11px] text-[#e6edf3] focus:outline-none"
            />

            {error && (
              <div className="p-2 bg-[#ff3b30]/15 border border-[#ff3b30]/60 text-[11px] text-[#ff6b63]">
                {say(error)}
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button type="button" onClick={onClose} className="terminal-btn px-3 py-1.5">
                {t('CANCEL')}
              </button>
              <button
                type="submit"
                disabled={submitting || !rawInput.trim()}
                className="terminal-btn terminal-btn-accent flex items-center gap-1.5 px-3 py-1.5 font-bold disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{submitting ? t('VALIDATING...') : t('VALIDATE & LOAD INTO TERMINAL')}</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
