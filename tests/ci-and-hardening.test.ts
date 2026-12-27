import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/* eslint-disable @typescript-eslint/no-explicit-any */
const read = (file: string) => fs.readFileSync(file, 'utf-8');
const workflow = read('.github/workflows/ci.yml');
const ci = parse(workflow) as Record<string, any>;
const jobs = Object.values(ci.jobs) as Array<Record<string, any>>;
const steps = jobs.flatMap((job) => job.steps as Array<Record<string, any>>);

describe('ci-and-hardening', () => {
  it('ci-and-hardening-AC1 runs every check as its own job on pull requests and main', () => {
    expect(ci.on).toHaveProperty('pull_request');
    expect(ci.on.push.branches).toEqual(['main']);
    const commands = jobs.map((job) => job.steps.map((s: any) => s.run ?? '').join('\n'));
    for (const check of ['npm run typecheck', 'npm test', 'npm audit --audit-level=high', '"$GITLEAKS" git', '--exit-code 1']) {
      expect(commands.filter((c) => c.includes(check)), check).toHaveLength(1);
    }
    expect(jobs).toHaveLength(5);
    // In parallel, and no job may fail quietly.
    expect(jobs.some((job) => job.needs)).toBe(false);
    expect(workflow).not.toMatch(/continue-on-error|\|\| true/);
  });

  it('ci-and-hardening-AC2 reads only, uses no secret and pins everything it runs', () => {
    expect(ci.permissions).toEqual({ contents: 'read' });
    expect(jobs.some((job) => job.permissions)).toBe(false);
    expect(workflow).not.toMatch(/secrets\.|pull_request_target/);
    const used = steps.flatMap((s) => (s.uses ? [String(s.uses)] : []));
    expect(used.length).toBeGreaterThan(0);
    for (const action of used) expect(action).toMatch(/@[0-9a-f]{40}$/);
    for (const image of [ci.jobs.secrets.env.GITLEAKS, ci.jobs.image.env.TRIVY]) expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
  });

  it('ci-and-hardening-AC1 a pull request cannot hide a secret from the scan', () => {
    const { env, steps: scan } = ci.jobs.secrets;
    expect(env.GITLEAKS_CONFIG_TOML).toContain('useDefault = true');
    const commands = scan.map((s: any) => s.run ?? '').join('\n');
    for (const part of ['-e GITLEAKS_CONFIG_TOML', '--ignore-gitleaks-allow', 'test ! -e .gitleaksignore', 'test ! -L .gitleaksignore', '--text --diff-merges=first-parent']) expect(commands).toContain(part);
  });

  it('ci-and-hardening-AC3 Dependabot covers packages, actions and the base image', () => {
    const updates = (parse(read('.github/dependabot.yml')) as any).updates.map((u: any) => u['package-ecosystem']);
    expect(updates.sort()).toEqual(['docker', 'github-actions', 'npm']);
    expect(read('Dockerfile')).toMatch(/^FROM node:24-slim@sha256:[0-9a-f]{64} AS base$/m);
  });

  it('Dependabot skips only new major versions of Node.js, never fixes', () => {
    const updates = (parse(read('.github/dependabot.yml')) as any).updates as any[];
    expect(updates.flatMap((u) => u.ignore ?? [])).toEqual(
      ['@types/node', 'node'].map((name) => ({ 'dependency-name': name, 'update-types': ['version-update:semver-major'] }))
    );
  });

  it('ci-and-hardening-AC4 both containers are read-only and limited', () => {
    const { services } = parse(read('docker-compose.yml'), { merge: true }) as any;
    expect(Object.keys(services)).toHaveLength(2);
    for (const service of Object.values(services) as any[]) {
      expect(service).toMatchObject({ read_only: true, cap_drop: ['ALL'], security_opt: ['no-new-privileges:true'] });
      expect(service.pids_limit).toBeGreaterThan(0);
      expect(service.mem_limit).toMatch(/^\d+[mg]$/);
    }
    expect(services['threatintel-web'].ports).toEqual(['127.0.0.1:3000:3000']);
  });

  it('ci-and-hardening-AC5 SECURITY.md says how to report, what is supported and that there is no login', () => {
    const text = read('SECURITY.md');
    for (const part of ['Report a vulnerability', 'privately', 'newest commit on `main`', 'no login']) expect(text).toContain(part);
  });

  it('ci-and-hardening-AC6 the guide leaves privacy and residency to the operator', () => {
    const section = read('docs/GUIDE.md').split('## Privacy and data residency')[1].split('\n## ')[0];
    for (const part of ['Whoever runs the terminal must judge', 'employer', 'Anthropic', 'outside Canada', 'ANTHROPIC_API_KEY', 'EXPLAIN WITH CLAUDE']) {
      expect(section).toContain(part);
    }
  });

  it('ci-and-hardening-AC6 the telemetry of Next.js is off wherever it runs', () => {
    const { scripts } = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    const next = Object.values(scripts).filter((s) => /\bnext (dev|build|start)\b/.test(s));
    expect(next).toHaveLength(3);
    for (const script of next) expect(script).toMatch(/^NEXT_TELEMETRY_DISABLED=1 /);
    expect(read('Dockerfile')).toContain('NEXT_TELEMETRY_DISABLED=1');
  });

  it('ci-and-hardening-AC7 no text says that data must stay in Canada', () => {
    const files = execFileSync('git', ['ls-files', '*.md', '*.yml', '*.yaml', '*.ts', '*.tsx', '*.mjs', '.env.example'], { encoding: 'utf-8' })
      .split('\n')
      .filter((f) => f && !f.startsWith('tests/') && fs.existsSync(f));
    expect(files.length).toBeGreaterThan(50);
    const claim = /canada[- ]only|(?:stay|remain|kept|stored|hosted)\s+(?:only\s+)?in\s+(?:canada|quebec)/i;
    expect(files.filter((f) => claim.test(read(f)))).toEqual([]);
  });
});
