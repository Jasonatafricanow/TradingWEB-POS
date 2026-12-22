#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ISSUE_KINDS = [
  'dependencies',
  'devDependencies',
  'optionalPeerDependencies',
  'unlisted',
  'binaries',
  'unresolved',
  'exports',
  'types',
  'nsExports',
  'nsTypes',
  'duplicates',
  'enumMembers',
];

function parseArgs(argv) {
  const opts = {
    baselinePath: resolve(process.cwd(), 'scripts/knip-baseline.json'),
    reportPath: null,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--baseline') opts.baselinePath = resolve(process.cwd(), argv[++i]);
    else if (argv[i] === '--report') opts.reportPath = resolve(process.cwd(), argv[++i]);
  }
  return opts;
}

function loadKnipReport(baseline, reportPath) {
  if (reportPath) return JSON.parse(readFileSync(reportPath, 'utf8'));
  const args = ['--yes', `knip@${baseline.knipVersion}`, '--no-progress', '--reporter', 'json'];
  const cmd = process.platform === 'win32' ? 'cmd.exe' : 'npx';
  const cmdArgs = process.platform === 'win32' ? ['/d', '/c', 'npx', ...args] : args;
  const res = spawnSync(cmd, cmdArgs, {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  const raw = (res.stdout || '').trim();
  if (!raw.startsWith('{')) {
    console.error('[knip-baseline] FAIL: invalid knip JSON output:', res.stderr || raw);
    process.exit(1);
  }
  return JSON.parse(raw);
}

const opts = parseArgs(process.argv.slice(2));
const baseline = JSON.parse(readFileSync(opts.baselinePath, 'utf8'));
const report = loadKnipReport(baseline, opts.reportPath);

const failures = [];
const unusedFiles = (report.files || []).map((f) => f.replace(/\\/g, '/'));
if (unusedFiles.length > (baseline.unusedFiles ?? 0)) {
  failures.push(`unusedFiles: ${unusedFiles.length} > baseline ${baseline.unusedFiles ?? 0} (${unusedFiles.join(', ')})`);
}

function extractItems(val) {
  if (Array.isArray(val)) return val;
  if (val && typeof val === 'object') {
    return Object.entries(val).flatMap(([parent, list]) =>
      Array.isArray(list) ? list.map((x) => ({ name: `${parent}.${x.name || x.symbol || String(x)}` })) : [],
    );
  }
  return [];
}

let totalFindings = unusedFiles.length;
for (const entry of report.issues || []) {
  const file = entry.file.replace(/\\/g, '/');
  const allowedByKind = baseline.issues[file] || {};
  for (const kind of ISSUE_KINDS) {
    const items = extractItems(entry[kind]);
    const count = items.length;
    if (count === 0) continue;
    totalFindings += count;
    const allowed = allowedByKind[kind] ?? 0;
    if (count > allowed) {
      const names = items.map((x) => x.name || x.symbol || String(x)).slice(0, 5).join(', ');
      failures.push(`${file} [${kind}]: ${count} > baseline ${allowed} (${names})`);
    }
  }
}

const baselineTotal =
  (baseline.unusedFiles ?? 0) +
  Object.values(baseline.issues).reduce(
    (sum, kinds) => sum + Object.values(kinds).reduce((s, n) => s + n, 0),
    0,
  );

if (failures.length > 0) {
  console.error(`[knip-baseline] FAIL (${failures.length} regression(s)):`);
  for (const msg of failures.slice(0, 50)) console.error(`  - ${msg}`);
  process.exit(1);
}

console.log(
  `[knip-baseline] PASS: ${totalFindings} finding(s) <= baseline ${baselineTotal} (knip@${baseline.knipVersion})`,
);
