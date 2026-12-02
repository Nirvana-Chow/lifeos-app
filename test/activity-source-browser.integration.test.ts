import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { journalFixture, journalStatus } from './helpers/journal-history.ts';

test('OPT-IN daily activity opens the exact source revision and returns to its focused location', {
  skip: process.env.RUN_ACTIVITY_SOURCE_BROWSER !== '1' && 'Requires isolated Next and Chromium',
  timeout: 150_000,
}, async t => {
  const source = resolve(import.meta.dirname, '..');
  const root = await mkdtemp(join(tmpdir(), 'lifeos-activity-source-'));
  let closeBrowser: (() => Promise<void>) | undefined;
  let stopServer: (() => Promise<void>) | undefined;
  t.after(async () => {
    try { await closeBrowser?.(); }
    finally {
      try { await stopServer?.(); }
      finally { await rm(root, { recursive: true, force: true }); }
    }
  });
  await mkdir(join(root, 'app/personal'), { recursive: true });
  await mkdir(join(root, 'app/login'), { recursive: true });
  await Promise.all([
    cp(join(source, 'src'), join(root, 'src'), { recursive: true }),
    cp(join(source, 'app/personal/activity'), join(root, 'app/personal/activity'), { recursive: true }),
    cp(join(source, 'app/personal/layout.tsx'), join(root, 'app/personal/layout.tsx')),
    ...['layout.tsx', 'globals.css', 'theme.css'].map(name => cp(join(source, 'app', name), join(root, 'app', name))),
    cp(join(source, 'postcss.config.mjs'), join(root, 'postcss.config.mjs')),
    ...['node_modules', 'components'].map(name => symlink(join(source, name), join(root, name))),
  ]);
  await writeFile(join(root, 'app/login/page.tsx'), 'export default function Page(){return <h1>Synthetic sign-in</h1>}');
  await writeFile(join(root, 'src/platform/runtime.ts'), `
    export async function readPlatformLoginCapability() { return { sessionDuration: false }; }
    export async function readPlatformPagePrincipal(headers: Headers) {
      return headers.get('cookie')?.split(';').some(value => value.trim() === 'source-fixture=owner') ? { userId: 'synthetic-owner' } : null;
    }
  `);

  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>(done => probe.close(() => done()));
  const origin = 'http://127.0.0.1:' + address.port;
  const server = spawn(process.execPath, [join(source, 'node_modules/next/dist/bin/next'), 'dev', '--webpack',
    '--hostname', '127.0.0.1', '--port', String(address.port)], {
    cwd: root, env: { PATH: process.env.PATH, NODE_ENV: 'development', NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stopped = once(server, 'exit');
  stopServer = async () => { if (server.exitCode === null) server.kill('SIGTERM'); await stopped; };
  let output = '';
  server.stderr.on('data', chunk => { output += String(chunk); });
  await new Promise<void>((ready, fail) => {
    const deadline = setTimeout(() => fail(Error(output || 'Next fixture timed out')), 30_000);
    server.once('exit', () => { clearTimeout(deadline); fail(Error(output || 'Next fixture exited')); });
    server.stdout.on('data', chunk => {
      output += String(chunk);
      if (String(chunk).includes('Ready')) { clearTimeout(deadline); ready(); }
    });
  });

  const browser = await chromium.launch({ executablePath: process.env.LIFEOS_TEST_CHROMIUM_PATH });
  closeBrowser = () => browser.close();
  const context = await browser.newContext({ viewport: { width: 390, height: 850 }, colorScheme: 'dark' });
  const page = await context.newPage();
  const navigate = (path: string) => page.goto(origin + path, { waitUntil: 'domcontentloaded', timeout: 90_000 })
    .catch(cause => { throw Error('Next navigation failed.\n' + output, { cause }); });
  const original = journalFixture(1, '2026-11-24', 'Synthetic earlier body');
  assert.ok('text' in original.draft);
  const selected = { ...original, revision: 2, draft: { ...original.draft, text: 'Synthetic pinned body' } };
  const current = {
    ...selected, revision: 3, draft: { ...selected.draft, title: 'Synthetic diary after correction', text: 'Synthetic current body' },
  };
  const reference = '/personal/activity/source?record=' + original.id + '&source=' + original.source.id + '&revision=2&date=2026-11-24';
  const history = '/api/platform/personal/journal/' + original.id + '/history';
  let updated = false, historyStatus = 200, historyReads = 0, truncated = false;
  let holdHistory: Promise<void> | undefined;
  const documents: string[] = [];
  const methods: string[] = [];
  const readPaths: string[] = [];
  const errors: string[] = [];
  const browserErrors: string[] = [];
  page.on('request', request => { if (request.resourceType() === 'document') documents.push(request.url()); });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') browserErrors.push(message.text()); });
  await page.route('**/api/platform/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    methods.push(request.method());
    readPaths.push(path);
    if (path === '/api/platform/status') return route.fulfill({ json: {} });
    if (path === '/api/platform/personal/status') return route.fulfill({ json: journalStatus });
    if (path === '/api/platform/personal/journal/snapshot') {
      return route.fulfill({ json: {
        scope: 'full-current-snapshot', truncated: false, total: 1, observedAt: '2026-11-25T16:00:00.000Z',
        items: [updated ? current : selected],
      } });
    }
    if (path === history) {
      historyReads++;
      const response = historyStatus !== 200
        ? { status: historyStatus, json: { text: 'Synthetic denied body' } }
        : { json: { scope: 'bounded-record-history', truncated, items: truncated ? [current, selected] : [current, selected, original] } };
      if (holdHistory) await holdHistory;
      return route.fulfill(response);
    }
    return route.fulfill({ status: 404, json: {} });
  });

  await navigate(reference);
  await expect(page.getByRole('heading', { name: 'Synthetic sign-in' })).toBeVisible();
  assert.equal(historyReads, 0);
  await context.addCookies([{ name: 'source-fixture', value: 'owner', url: origin }]);
  await navigate('/personal/activity?date=2026-11-24');
  await page.getByRole('button', { name: '周', exact: true }).click().catch(cause => {
    throw Error('Activity did not hydrate.\n' + [...errors, ...browserErrors, output].join('\n'), { cause });
  });
  const sourceLink = page.getByRole('link', { name: '查看来源 · 日记 · 修订 2 · Synthetic diary 1', exact: true });
  await expect(sourceLink).toHaveAttribute('href', reference + '&period=week');
  await expect(page.getByRole('link', { name: '打开日记原记录', exact: true })).toHaveAttribute('href', '/personal/journal?record=' + original.id);
  const bodies = page.getByText(/Synthetic (earlier|pinned|current|denied) body/);
  await expect(bodies).toHaveCount(0);
  assert.doesNotMatch(await page.content(), /Synthetic (earlier|pinned|current) body/);
  assert.equal(historyReads, 0);

  updated = true;
  historyStatus = 503;
  await sourceLink.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('暂时无法核对来源修订。', { exact: true })).toBeVisible();
  await expect(bodies).toHaveCount(0);
  const retry = page.getByRole('button', { name: '重新读取来源修订', exact: true });
  const failedReads = historyReads;
  const priorDocuments = documents.length;
  const retryRequestOffset = readPaths.length;
  const pendingHistory = Promise.withResolvers<void>();
  try {
    historyStatus = 200;
    holdHistory = pendingHistory.promise;
    await retry.focus({ timeout: 2500 });
    await page.keyboard.press('Enter');
    await expect.poll(() => historyReads).toBe(failedReads + 1);
    await expect(retry).toBeDisabled();
    await page.keyboard.press('Enter');
    await expect(bodies).toHaveCount(0);
  } finally {
    holdHistory = undefined;
    pendingHistory.resolve();
  }
  const panel = page.getByRole('article', { name: '所选修订' });
  await expect(panel.getByText('Synthetic pinned body', { exact: true })).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Synthetic diary 1', exact: true })).toBeFocused();
  await expect(page).toHaveURL(origin + reference + '&period=week');
  assert.equal(documents.length, priorDocuments);
  assert.equal(historyReads, failedReads + 1);
  const statusPath = '/api/platform/personal/status';
  assert.deepEqual(readPaths.slice(retryRequestOffset).filter(path => path === statusPath || path === history), [statusPath, history, statusPath]);
  await expect(panel.getByText('当前已更新到修订 3。')).toBeVisible();
  assert.doesNotMatch(await page.content(), /Synthetic (earlier|current) body/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.ok(historyReads > 0);

  const close = page.getByRole('link', { name: '关闭来源并返回每日活动', exact: true });
  await close.press('Enter');
  const returnedLink = page.getByRole('link', { name: '查看来源 · 日记 · 修订 3 · Synthetic diary after correction', exact: true });
  await expect(returnedLink).toBeFocused();
  await expect(returnedLink).toBeInViewport();
  await expect(page.getByRole('button', { name: '周', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('跳到日期')).toHaveValue('2026-11-24');
  await expect(bodies).toHaveCount(0);
  assert.doesNotMatch(await page.content(), /Synthetic (earlier|pinned|current) body/);

  for (const denied of [401, 403, 404]) {
    historyStatus = denied;
    await returnedLink.click();
    await expect(page.getByText('来源修订不可用。', { exact: true })).toBeVisible();
    await expect(retry).toHaveCount(0);
    await expect(bodies).toHaveCount(0);
    assert.doesNotMatch(await page.content(), /Synthetic (earlier|pinned|current|denied) body/);
    await close.click();
    await expect(returnedLink).toBeFocused();
  }
  historyStatus = 200;
  truncated = true;
  await navigate(reference.replace('revision=2', 'revision=1'));
  await expect(page.getByText('所选修订超出本次可读取的历史范围。', { exact: true })).toBeVisible();
  await expect(retry).toHaveCount(0);
  await expect(bodies).toHaveCount(0);
  assert.deepEqual(errors, []);
  assert.ok(methods.length > 0 && methods.every(method => method === 'GET'));
});
