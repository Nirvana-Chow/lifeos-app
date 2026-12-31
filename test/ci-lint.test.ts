import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { ESLint } from 'eslint';
import { compareDiagnostics, lintReports, sourcePaths } from '../scripts/ci/lint-source.mjs';

test('scan only first-party tracked JavaScript and TypeScript', () => {
  const files = ['non-code.md', 'app/page.tsx', 'src/panel.ts', 'path with spaces.mjs',
    'next-env.d.ts', 'test/unit.test.ts', 'third-party/vendor.js', 'app/entry.js', 'types.d.ts'];
  assert.deepEqual(sourcePaths(files), ['app/page.tsx', 'src/panel.ts', 'path with spaces.mjs',
    'test/unit.test.ts', 'app/entry.js', 'types.d.ts']);
});

test('new findings are blocked even when the count stays constant', async () => {
  const eslint = new ESLint({ allowInlineConfig: false });
  const lint = async (source: string) =>
    (await eslint.lintText(source, { filePath: 'src/sample.ts' }))[0]!;
  const original = await lint('export const a: any = 1;');
  const moved = await lint('\nexport const a: any = 1;');
  const replaced = await lint('export const b: any = 1;');
  const additional = await lint('export const a: any = 1;\nexport const b: any = 1;');
  const fixed = await lint('export const a: number = 1;');
  const disabled = await lint('// eslint-disable-next-line @typescript-eslint/no-explicit-any\nexport const b: any = 1;');
  assert.deepEqual(original.messages.map(m => m.ruleId), ['@typescript-eslint/no-explicit-any']);
  assert.equal(compareDiagnostics(original, moved).length, 0);
  assert.equal(compareDiagnostics(original, replaced).length, 1);
  assert.equal(compareDiagnostics(original, additional).length, 1);
  assert.equal(compareDiagnostics(original, fixed).length, 0);
  assert.equal(compareDiagnostics(original, disabled).length, 1);
  assert.equal(compareDiagnostics(null, original).length, 1);
  const invalid = await lint('export const = ;');
  assert.equal(invalid.fatalErrorCount, 1);
  assert.equal(compareDiagnostics(invalid, invalid).length, 1);
});

test('the same diagnostic cannot move to another file or be counted twice', () => {
  const message = { ruleId: 'no-empty', severity: 2, message: 'Empty block.', line: 1, column: 7 };
  const prior = { filePath: 'a.js', source: 'if(x) {}', messages: [message] };
  assert.equal(compareDiagnostics(prior, { ...prior, filePath: 'b.js' }).length, 1);
  assert.equal(compareDiagnostics(prior, { ...prior, messages: [message, message] }).length, 1);
  assert.equal(compareDiagnostics(prior, { ...prior, messages: [{ ...message, severity: 1 }] }).length, 1);
});

test('the Git baseline must be a real ancestor and CI stays in the existing read-only job', async () => {
  await assert.rejects(lintReports('main'), /baseline/);
  await assert.rejects(lintReports('0'.repeat(40)), /baseline/);
  await assert.rejects(lintReports('1'.repeat(40)), /baseline/);
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const checks = workflow.split('\n  checks:\n')[1]!.split('\n  platform:\n')[0]!;
  assert.match(checks, /fetch-depth: 0/);
  assert.match(checks, /npm run lint -- --since "\$LINT_BASE"/);
  assert.match(checks, /LINT_BASE: 'f86b0252a830cfb956c8dc454a0b5fa9a75f5046'/);
  assert.match(checks, /"\$LINT_PREVIOUS"/);
  assert.match(checks, /github\.event\.before/);
  assert.match(checks, /npm test/);
  assert.match(checks, /npm run typecheck/);
});

test('a failed push cannot convert its new issue into an accepted historical one', () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'lifeos-ci-lint-')));
  try {
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    const git = (...args: string[]) => execFileSync('git', [
      '-c', 'user.name=Synthetic', '-c', 'user.email=test@example.invalid', ...args,
    ], { cwd, env, encoding: 'utf8' }).trim();
    const commit = (code: string) => {
      writeFileSync(join(cwd, 'sample.ts'), code);
      git('add', 'sample.ts');
      git('commit', '-qm', 'Synthetic lint baseline');
      return git('rev-parse', 'HEAD');
    };
    git('init', '-q', '-b', 'main');
    const config = pathToFileURL(resolve('eslint.config.mjs')).href;
    writeFileSync(join(cwd, 'eslint.config.mjs'), 'export { default } from ' + JSON.stringify(config));
    const first = commit('export const a: any = 1;');
    const second = commit('export const b: any = 1;');
    commit('// eslint-disable-next-line @typescript-eslint/no-explicit-any\nexport const b: any = 1;');
    const summary = join(cwd, 'summary');
    const run = (...refs: string[]) => spawnSync(process.execPath, [
      resolve('scripts/ci/lint-source.mjs'), '--since', ...refs,
    ], { cwd, env: { ...env, GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary }, timeout: 20000, encoding: 'utf8' });
    assert.equal(run(second).status, 0);
    const compared = run(first, second);
    assert.equal(compared.status, 1);
    assert.match(compared.stdout, /"status":"blocking"/);
    assert.match(readFileSync(summary, 'utf8'), /1 findings, 1 blocking/);
    assert.equal(run(git('rev-parse', 'HEAD')).status, 2);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
