#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { ESLint } from 'eslint';

function parseArgs(argv) {
  const opts = {
    baselinePath: resolve(process.cwd(), 'scripts/eslint-baseline.json'),
    reportPath: null,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--baseline') opts.baselinePath = resolve(process.cwd(), argv[++i]);
    else if (argv[i] === '--report') opts.reportPath = resolve(process.cwd(), argv[++i]);
  }
  return opts;
}

async function loadEslintReport(rules, reportPath) {
  if (reportPath) return JSON.parse(readFileSync(reportPath, 'utf8'));
  const tsRules = rules.filter((r) => r.startsWith('@typescript-eslint/'));
  const baseRules = rules.filter((r) => !r.startsWith('@typescript-eslint/'));
  const overrideConfig = [];
  if (baseRules.length > 0) {
    overrideConfig.push({ rules: Object.fromEntries(baseRules.map((rule) => [rule, 'error'])) });
  }
  if (tsRules.length > 0) {
    overrideConfig.push({
      files: ['**/*.{ts,tsx,d.ts}'],
      rules: Object.fromEntries(tsRules.map((rule) => [rule, 'error'])),
    });
  }
  const eslint = new ESLint({ overrideConfig });
  return eslint.lintFiles(['app', 'src']);
}

const opts = parseArgs(process.argv.slice(2));
const baseline = JSON.parse(readFileSync(opts.baselinePath, 'utf8'));
const trackedRules = new Set(baseline.rules || []);
const report = await loadEslintReport([...trackedRules], opts.reportPath);
const root = process.cwd();

const unbudgeted = [];
const counts = new Map();
let totalTracked = 0;

for (const fileResult of report) {
  const rel = relative(root, fileResult.filePath).replace(/\\/g, '/');
  for (const msg of fileResult.messages || []) {
    const rule = msg.ruleId || 'parse-error';
    if (!trackedRules.has(rule)) {
      unbudgeted.push(`${rel}:${msg.line ?? 0} [${rule}] ${msg.message}`);
      continue;
    }
    totalTracked++;
    const byRule = counts.get(rel) || {};
    byRule[rule] = (byRule[rule] || 0) + 1;
    counts.set(rel, byRule);
  }
}

const regressions = [];
for (const [rel, rules] of [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  const allowedByRule = baseline.files[rel] || {};
  for (const [rule, count] of Object.entries(rules).sort((a, b) => a[0].localeCompare(b[0]))) {
    const allowed = allowedByRule[rule] ?? 0;
    if (count > allowed) regressions.push(`${rel} [${rule}]: ${count} > baseline ${allowed}`);
  }
}

const baselineTotal = Object.values(baseline.files).reduce(
  (sum, rules) => sum + Object.values(rules).reduce((s, n) => s + n, 0),
  0,
);

if (unbudgeted.length > 0 || regressions.length > 0) {
  console.error(
    `[eslint-baseline] FAIL: ${unbudgeted.length} unbudgeted issue(s), ${regressions.length} baseline regression(s)`,
  );
  for (const msg of unbudgeted.slice(0, 50)) console.error(`  [ERROR] ${msg}`);
  for (const msg of regressions.slice(0, 50)) console.error(`  [REGRESSION] ${msg}`);
  process.exit(1);
}

console.log(
  `[eslint-baseline] PASS: 0 unbudgeted issues | ${totalTracked} tracked <= baseline ${baselineTotal} across ${counts.size} files`,
);
