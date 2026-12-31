import { execFileSync } from 'node:child_process';
import { appendFileSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

function git(...args) {
  return execFileSync('git', ['--no-replace-objects', ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
  });
}

export function sourcePaths(files) {
  return files.filter(file => /\.(?:[cm]?[jt]s|[jt]sx)$/.test(file)
    && file !== 'next-env.d.ts' && !file.startsWith('third-party/'));
}

// Allow only exact existing diagnostics on the same source text. A moved line
// can retain a finding. A new duplicate or a changed line must be reviewed.
function signatures(report) {
  const lines = (report.source ?? '').split(/\r?\n/);
  return report.messages.map(m => {
    if (m.fatal || !m.ruleId || !m.line || !lines[m.line - 1]) return null;
    return JSON.stringify([report.filePath, m.ruleId, m.message, m.severity, m.column,
      m.endColumn, lines.slice(m.line - 1, m.endLine ?? m.line)]);
  });
}

export function compareDiagnostics(previous, current) {
  const available = new Map();
  for (const key of previous ? signatures(previous) : []) {
    if (key !== null) available.set(key, (available.get(key) ?? 0) + 1);
  }
  const keys = signatures(current);
  return current.messages.filter((_message, i) => {
    const remaining = available.get(keys[i]) ?? 0;
    if (!remaining) return true;
    available.set(keys[i], remaining - 1);
    return false;
  });
}

export async function lintReports(...bases) {
  const ancestors = new Map();
  for (const base of new Set(bases)) {
    if (!/^[a-f0-9]{40}$/.test(base) || /^0+$/.test(base)) throw Error('Invalid lint baseline');
    if (process.env.GITHUB_ACTIONS === 'true' && base === git('rev-parse', 'HEAD').trim()) {
      throw Error('The CI lint baseline cannot be its own head');
    }
    try {
      git('merge-base', '--is-ancestor', base, 'HEAD');
      ancestors.set(base, new Set(git('ls-tree', '-r', '--name-only', '-z', base).split('\0')));
    } catch { throw Error('Missing or unrelated lint baseline'); }
  }
  const files = sourcePaths(git('ls-files', '-z').split('\0'));
  if (!files.length) throw Error('No tracked source files');
  const eslint = new ESLint({ concurrency: 'off', allowInlineConfig: false });
  const reports = [];
  for (const file of files) {
    if (!lstatSync(file).isFile() || realpathSync(file) !== resolve(file)) throw Error('Invalid source path');
    const source = readFileSync(file, 'utf8');
    const [report] = await eslint.lintText(source, { filePath: file, warnIgnored: true });
    if (!report) throw Error('Missing lint result');
    if (!report.messages.length) continue;
    const blocking = new Set(ancestors.size ? [] : report.messages);
    for (const [base, paths] of ancestors) {
      let previous;
      if (paths.has(file)) {
        const old = git('cat-file', 'blob', base + ':' + file);
        [previous] = old === source ? [report] : await eslint.lintText(old, { filePath: file });
      }
      for (const problem of compareDiagnostics(previous, report)) blocking.add(problem);
    }
    reports.push({ file, report, blocking });
  }
  return { files: files.length, reports };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (![2, 3].includes(args.length) || args[0] !== '--since')) {
    throw Error('Expected no arguments or --since <full ancestor commit> [previous commit]');
  }
  const { files, reports } = await lintReports(...args.slice(1));
  let total = 0, failures = 0;
  for (const { file, report, blocking } of reports) {
    for (const m of report.messages) {
      total++;
      if (blocking.has(m)) failures++;
      console.log(JSON.stringify({ file, line: m.line, column: m.column, rule: m.ruleId,
        status: blocking.has(m) ? 'blocking' : 'existing', message: m.message }));
    }
  }
  const summary = `ESLint scanned ${files} tracked files. ${total} findings, ${failures} blocking.`;
  console.log(summary);
  if (process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + ' See the ESLint step for the full report.\n');
  }
  if (failures) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(() => { console.error('ESLint could not verify the source or its baseline.'); process.exitCode = 2; });
}
