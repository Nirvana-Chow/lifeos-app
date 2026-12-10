import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const source = resolve(process.argv[2] ?? '/workspace/lifeos-app');
const fromRepo = (path) => import(pathToFileURL(join(source, path)).href);
const { chromium, expect: baseExpect } = await fromRepo('node_modules/@playwright/test/index.mjs');
const expect = baseExpect.configure({ timeout: 20000 });
const { MemoryPort } = await fromRepo('test/helpers/platform.ts');
const { createPersonalPlatformHandler, requirePersonalBusinessWrite } = await fromRepo('src/personal-candidate/runtime-http.ts');
const root = await mkdtemp(join(tmpdir(), 'lifeos-manual-todo-review-'));
console.log(`resource ${root}`);
let server, stopped, browserServer, browser, origin, shutdown;
const log = [];
const halt = () => shutdown ??= (async () => {
  try { await browser?.close(); } finally {
    try { await browserServer?.close(); } finally {
      if (server?.pid && server.exitCode === null && server.signalCode === null) {
        server.kill('SIGTERM');
        const timer = setTimeout(() => server.kill('SIGKILL'), 5000).unref();
        try { await stopped; } finally { clearTimeout(timer); }
      }
      await rm(root, { recursive: true, force: true });
      console.log(`cleanup ${root} devPid=${server?.pid} chromiumPid=${browserServer?.process().pid} origin=${origin}`);
    }
  }
})();
for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130]]) process.once(signal, () => void halt().finally(() => process.exit(code)));

try {
  await mkdir(join(root, 'app/personal'), { recursive: true });
  const files = ['app/layout.tsx', 'app/globals.css', 'app/theme.css', 'app/personal/page.tsx', 'app/personal/layout.tsx', 'app/personal/requirements', 'postcss.config.mjs', 'src'];
  await Promise.all([
    ...files.map(file => cp(join(source, file), join(root, file), { recursive: true })),
    ...['node_modules', 'components'].map(dir => symlink(join(source, dir), join(root, dir))),
    writeFile(join(root, 'next.config.mjs'), 'export default { devIndicators: false };'),
  ]);
  await writeFile(join(root, 'src/platform/runtime.ts'), `
    export const readPlatformMfaState = async () => ({kind:'ready'});
    export const readPlatformPagePrincipal = async () => ({userId:'synthetic-todo-review-owner'});
    export const readPlatformPasswordCapability = async () => true;
    export const readPlatformRecipeSelectionCapability = async () => false;
    export const readPlatformLoginCapability = async () => ({sessionDuration:false});
  `);
  server = spawn(process.execPath, [join(source, 'node_modules/next/dist/bin/next'), 'dev', '--webpack', '--hostname', '127.0.0.1', '--port', '0'], {
    cwd: root, env: { PATH: process.env.PATH, NODE_ENV: 'development', NEXT_TELEMETRY_DISABLED: '1', NODE_OPTIONS: '--max-old-space-size=4096' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  stopped = once(server, 'exit');
  server.stdout.on('data', chunk => log.push(String(chunk)));
  server.stderr.on('data', chunk => log.push(String(chunk)));
  console.log(`devPid=${server.pid}`);
  await expect.poll(() => log.join('').includes('Ready in'), { timeout: 30000 }).toBe(true);
  origin = log.join('').match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  console.log(`origin=${origin}`);
  const url = origin + '/personal?page=tasks';
  const html = await fetch(url, { signal: AbortSignal.timeout(100000) });
  assert.equal(html.status, 200);
  assert.match(await html.text(), /id="personal-main"/);
  browserServer = await chromium.launchServer({ executablePath: process.env.LIFEOS_TEST_CHROMIUM_PATH ?? '/usr/bin/chromium', host: '127.0.0.1' });
  console.log(`chromiumPid=${browserServer.process().pid}`);
  browser = await chromium.connect(browserServer.wsEndpoint());
  const page = await browser.newPage({ viewport: { width: 1365, height: 900 }, locale: 'zh-CN' });
  page.setDefaultTimeout(20000);
  const ownerId = 'synthetic-todo-review-owner';
  const email = 'todo-review@example.invalid';
  const spaceId = 'synthetic-todo-review-space';
  const repository = new MemoryPort();
  repository.readTaskWorkspaceSnapshot = async (owner, space) => [...repository.rows.values()]
    .filter(row => row.ownerId === owner && row.source.original.spaceId === space).map(row => structuredClone(row));
  const config = { ownerId, ownerEmail: email, spaceId, databaseName: 'synthetic', baseURL: origin, approval: 'personal-manual-v1', transport: 'ssh-loopback', allowedTypes: ['todo'], businessWriteMode: 'owner-managed' };
  const handler = createPersonalPlatformHandler({ repository, config, storageVerified: true,
    sessions: { read: async headers => headers.get('cookie') === 'synthetic-todo-review=1' ? { userId: ownerId, email } : null },
    assertWritable: async () => requirePersonalBusinessWrite(config, 'synthetic') });
  await page.context().addCookies([{ name: 'synthetic-todo-review', value: '1', url: origin }]);
  const requests = [], pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  let errorMode = null;
  await page.route('**/*', async route => {
    const incoming = route.request();
    const target = new URL(incoming.url());
    if (target.origin !== origin) return route.abort();
    if (!target.pathname.startsWith('/api/')) return route.continue();
    const method = incoming.method();
    if (!target.pathname.startsWith('/api/platform/personal/') && target.pathname !== '/api/platform/status') return route.fulfill({ status: 404, json: {} });
    const headers = new Headers(await incoming.allHeaders());
    headers.set('host', target.host);
    const body = incoming.postData();
    const todoPost = method === 'POST' && target.pathname === '/api/platform/personal/todo';
    const sample = { method, path: target.pathname, ...(todoPost ? { key: headers.get('idempotency-key'), body: JSON.parse(body) } : {}) };
    requests.push(sample);
    if (todoPost && errorMode === 'invalid') {
      // Pass a deliberately invalid command to the real handler after recording the browser's original command.
      const invalid = { ...sample.body, fields: { ...sample.body.fields, title: ' ' } };
      const response = await handler(new Request(target, { method, headers, body: JSON.stringify(invalid) }));
      sample.status = response.status;
      sample.error = (await response.clone().json()).error;
      return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
    }
    const response = await handler(new Request(target, { method, headers, ...(body === null ? {} : { body }) }));
    sample.status = response.status;
    if (todoPost && errorMode === 'drop') {
      assert.equal(response.status, 201);
      return route.abort('failed');
    }
    return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
  });
  const writes = () => requests.filter(request => request.method !== 'GET');
  const post = '/api/platform/personal/todo';
  const snapshotPath = post + '/workspace-snapshot';
  const button = page.getByRole('button', { name: '新建待办', exact: true });
  const editor = page.getByRole('dialog', { name: '新建待办', exact: true });
  const title = editor.getByRole('textbox', { name: '标题', exact: true });
  const notes = editor.getByRole('textbox', { name: '正文', exact: true });
  const save = editor.getByRole('button', { name: '保存待办', exact: true });
  const cancel = editor.getByRole('button', { name: '取消', exact: true });
  const snapshot = () => requests.filter(request => request.path === snapshotPath).length;
  async function open() { await button.click(); await expect(editor).toBeVisible(); }
  async function discard(confirm) {
    const dialog = page.waitForEvent('dialog').then(async prompt => {
      assert.equal(prompt.type(), 'confirm');
      assert.equal(prompt.message(), '放弃尚未保存的修改？');
      await (confirm ? prompt.accept() : prompt.dismiss());
    });
    await Promise.all([dialog, cancel.click()]);
  }
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await expect(button).toBeEnabled();
  await page.getByRole('button', {name:'列表', exact:true}).click();
  await open();
  await title.fill('合成待办 · 取消');
  await notes.fill('合成未保存正文');
  await discard(false);
  await expect(title).toHaveValue('合成待办 · 取消');
  await expect(notes).toHaveValue('合成未保存正文');
  await discard(true);
  await expect(editor).toHaveCount(0);
  assert.equal(writes().length, 0);
  assert.equal(repository.rows.size, 0);
  console.log('PASS 取消：放弃尚未保存的修改？；拒绝保留标题及正文，确认后关闭；零写请求、零记录。');

  await open();
  await expect(title).toHaveValue('');
  await save.click();
  assert.equal(await title.evaluate(input => input.validity.valueMissing), true);
  const nativeCopy = await title.evaluate(input => input.validationMessage);
  assert.ok(nativeCopy);
  await title.fill('   ');
  await save.click();
  await expect(editor.getByRole('alert')).toHaveText('文字为空、过长或格式无效。');
  assert.equal(writes().length, 0);
  console.log(`PASS 标题校验：空标题由 Chromium 拦截（${nativeCopy}）；纯空格显示「文字为空、过长或格式无效。」；零写请求。`);

  await title.fill('合成待办 · 拒绝');
  await notes.fill('合成错误后应保留的正文');
  errorMode = 'invalid';
  await save.click();
  await expect(editor.getByRole('alert')).toHaveText('请求未被接受，请重新核对本人身份、内容或版本。');
  await expect(title).toHaveValue('合成待办 · 拒绝');
  await expect(notes).toHaveValue('合成错误后应保留的正文');
  assert.equal(writes()[0].status, 400);
  assert.equal(repository.rows.size, 0);
  console.log(`PASS 明确拒绝：注入纯空格标题，真实处理器 HTTP 400 ${writes()[0].error.code}「${writes()[0].error.message}」；界面显示「请求未被接受，请重新核对本人身份、内容或版本。」并保留草稿。`);

  errorMode = null;
  const createdTitle = '合成待办 · 创建';
  const createdNotes = '合成创建正文';
  await title.fill(createdTitle);
  await notes.fill(createdNotes);
  await save.click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByText(createdTitle, {exact:true}).first()).toBeVisible();
  assert.equal(writes()[1].status, 201);
  assert.equal(repository.rows.size, 1);
  const created = [...repository.rows.values()][0];
  assert.equal(created.revision, 1);
  assert.equal(created.draft.title, createdTitle);
  assert.equal(created.draft.notes, createdNotes);
  assert.ok(requests.some(request => request.method === 'GET' && request.path === `${post}/${created.id}` && request.status === 200));
  const beforeReload = snapshot();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByText(createdTitle, {exact:true}).first()).toBeVisible();
  assert.ok(snapshot() > beforeReload);
  assert.equal(writes().length, 2);
  console.log(`PASS 创建：POST 201 → GET 200；ID ${created.id}，版本 1；列表刷新仍可见。`);

  await open();
  const lostTitle = '合成待办 · 回执中断';
  await title.fill(lostTitle);
  await notes.fill('合成回执中断正文');
  errorMode = 'drop';
  await save.click();
  const uncertainty = '保存结果尚未确认。请保留原请求，恢复当前本人身份后重试同一内容。';
  await expect(editor.getByText(uncertainty, {exact:true})).toBeVisible();
  await expect(editor.getByRole('alert').filter({hasText:'结果尚未确认'})).toHaveCount(1, {timeout:3000});
  await expect(editor.getByRole('alert').filter({hasText:'结果尚未确认'})).toHaveText(uncertainty);
  await expect(page.locator('[role=alert]').filter({hasText:'结果尚未确认'})).toHaveCount(1, {timeout:3000});
  await expect(title).toHaveValue(lostTitle);
  await expect(notes).toHaveValue('合成回执中断正文');
  assert.equal(repository.rows.size, 2);
  errorMode = null;
  await editor.getByRole('button', {name:'重试同一请求', exact:true}).click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByText(lostTitle, {exact:true}).first()).toBeVisible();
  assert.equal(writes().length, 4);
  assert.deepEqual(writes()[2].body, writes()[3].body);
  assert.equal(writes()[2].key, writes()[3].key);
  assert.ok(writes()[2].key, 'first submission has an idempotency key');
  assert.equal(writes()[3].status, 200);
  assert.ok(requests.some(request => request.method === 'GET' && request.path === `${post}/${[...repository.rows.values()].find(row => row.draft.title === lostTitle).id}` && request.status === 200));
  await expect(page.locator('[role=alert]').filter({hasText:'结果尚未确认'})).toHaveCount(0);
  assert.equal(repository.rows.size, 2);
  assert.deepEqual(pageErrors, []);
  console.log('PASS 回执中断：提交后丢弃 201 回执，界面只有一条 role=alert 未确认提示并保留标题和正文；重试复用原请求体及幂等键，200，未重复创建。');
} catch (error) {
  console.error(log.join('').slice(-4500));
  throw error;
} finally {
  await halt();
}
