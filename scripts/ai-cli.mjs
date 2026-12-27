import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * The brief prompt contains text from public feeds, so treat it as hostile:
 * the AI gets no tools and runs in an empty folder, not in this repository.
 */
const GEMINI_DENY_ALL_POLICY = `[[rule]]
toolName = "*"
decision = "deny"
priority = 999
`;

// Gemini CLI ignores --admin-policy when any .toml file exists in its system policy folder.
const GEMINI_SYSTEM_POLICY_DIRS = [
  '/etc/gemini-cli/policies',
  '/Library/Application Support/GeminiCli/policies',
  'C:\\ProgramData\\gemini-cli\\policies',
];

export function assertGeminiPolicyApplies(dirs = GEMINI_SYSTEM_POLICY_DIRS) {
  for (const dir of dirs) {
    let names;
    try {
      names = readdirSync(dir);
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') continue;
      throw new Error(`Cannot check the Gemini policy folder ${dir}: ${err.message}`);
    }
    if (names.some((n) => n.toLowerCase().endsWith('.toml'))) {
      throw new Error(
        `Gemini policies in ${dir} override the no-tools policy, so the brief will not run with Gemini. ` +
          'Use --provider=claude or [AI PROMPT] in the UI.'
      );
    }
  }
}

export function buildCliArgs(bin, policyPath) {
  if (bin === 'claude') {
    return ['-p', '--output-format', 'text', '--tools', '', '--strict-mcp-config'];
  }
  if (bin === 'gemini') {
    return [
      '-p', 'Respond only with the JSON object requested in the input.',
      '--extensions', 'none',
      '--admin-policy', policyPath,
      '--skip-trust',
    ];
  }
  throw new Error(`Unsupported AI CLI: ${bin}`);
}

export function runIsolatedCli(bin, prompt, spawn = spawnSync) {
  if (bin === 'gemini') assertGeminiPolicyApplies();
  const root = mkdtempSync(path.join(tmpdir(), 'biso-brief-'));
  try {
    const cwd = mkdtempSync(path.join(root, 'empty-'));
    const policyPath = path.join(root, 'deny-all.toml');
    if (bin === 'gemini') writeFileSync(policyPath, GEMINI_DENY_ALL_POLICY);
    return spawn(bin, buildCliArgs(bin, policyPath), {
      cwd,
      input: prompt,
      encoding: 'utf-8',
      maxBuffer: 10 * 1024 * 1024,
      timeout: 180000,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
