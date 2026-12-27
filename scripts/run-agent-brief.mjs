#!/usr/bin/env node
/**
 * Zero-Extra-Cost BISO AI Brief Runner
 * ----------------------------------------------------------------------------
 * Uses your EXISTING Claude Pro (`claude` CLI) or Gemini Pro (`gemini` CLI)
 * subscription via official OAuth login — $0 extra API cost!
 *
 * Usage:
 *   npm run brief                    # Auto-detect claude or gemini CLI
 *   npm run brief -- --provider=claude
 *   npm run brief -- --provider=gemini
 *   THREATINTEL_URL=http://localhost:3000 npm run brief
 */

import { spawnSync } from 'node:child_process';
import { runIsolatedCli } from './ai-cli.mjs';

const baseUrl = (process.env.THREATINTEL_URL || 'http://localhost:3000').replace(/\/$/, '');
const argProvider = process.argv.find((a) => a.startsWith('--provider='))?.split('=')[1];
const requestedProvider = (argProvider || process.env.BRIEF_PROVIDER || 'auto').toLowerCase();

function isCliAvailable(bin) {
  const check = spawnSync(process.platform === 'win32' ? 'where' : 'which', [bin], {
    encoding: 'utf-8',
  });
  return check.status === 0;
}

function chooseProvider() {
  if (requestedProvider === 'claude' || requestedProvider === 'claude-cli') {
    if (!isCliAvailable('claude')) {
      throw new Error('Claude CLI (`claude`) not found on PATH. Install Claude Code CLI or use [COPY AI PROMPT] in the UI.');
    }
    return { bin: 'claude', provider: 'claude-cli', label: 'CLAUDE PRO CLI ($0)' };
  }
  if (requestedProvider === 'gemini' || requestedProvider === 'gemini-cli') {
    if (!isCliAvailable('gemini')) {
      throw new Error('Gemini CLI (`gemini`) not found on PATH. Install Gemini CLI or use [COPY AI PROMPT] in the UI.');
    }
    return { bin: 'gemini', provider: 'gemini-cli', label: 'GEMINI PRO CLI ($0)' };
  }
  if (isCliAvailable('claude')) {
    return { bin: 'claude', provider: 'claude-cli', label: 'CLAUDE PRO CLI ($0)' };
  }
  if (isCliAvailable('gemini')) {
    return { bin: 'gemini', provider: 'gemini-cli', label: 'GEMINI PRO CLI ($0)' };
  }
  throw new Error(
    'Neither `claude` nor `gemini` CLI was found on PATH.\n' +
      'Options (all $0 extra cost):\n' +
      '  1. Install & sign in to Claude Code CLI (Claude Pro) or Gemini CLI (Gemini Pro) in WSL/host\n' +
      '  2. Open http://localhost:3000 -> click [COPY AI PROMPT] -> paste into claude.ai or gemini.google.com -> [IMPORT BRIEF]'
  );
}

async function main() {
  const target = chooseProvider();
  console.log(`[biso-brief] Fetching live sector digest prompt from ${baseUrl}/api/brief/prompt ...`);

  const promptRes = await fetch(`${baseUrl}/api/brief/prompt`);
  if (!promptRes.ok) {
    throw new Error(`Failed to fetch brief prompt: HTTP ${promptRes.status}`);
  }
  const { prompt, sector_code } = await promptRes.json();
  console.log(`[biso-brief] Running ${target.label} for sector [${sector_code}]...`);

  const proc = runIsolatedCli(target.bin, prompt);

  if (proc.error) {
    throw proc.error;
  }
  if (proc.status !== 0) {
    throw new Error(`${target.bin} exited with code ${proc.status}:\n${proc.stderr || proc.stdout}`);
  }

  const rawOutput = (proc.stdout || '').trim();
  if (!rawOutput) {
    throw new Error(`${target.bin} returned empty output.`);
  }

  console.log(`[biso-brief] Posting structured brief back to ${baseUrl}/api/brief ...`);
  const postRes = await fetch(`${baseUrl}/api/brief`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      raw_text: rawOutput,
      provider: target.provider,
      model_label: target.label,
    }),
  });

  const result = await postRes.json();
  if (!postRes.ok) {
    throw new Error(`Brief validation/save failed: ${JSON.stringify(result)}`);
  }

  console.log(`[biso-brief] SUCCESS! Stored ${target.label} brief: "${result.brief.headline}"`);
}

main().catch((err) => {
  console.error('[biso-brief] ERROR:', err instanceof Error ? err.message : err);
  process.exit(1);
});
