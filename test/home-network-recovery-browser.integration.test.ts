import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {cp, mkdir, mkdtemp, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import test from 'node:test';
import {chromium, expect, type Browser, type BrowserServer} from '@playwright/test';
import {cleanupAuthThemeFixture, trackAuthThemeProcess, type FixtureProcess} from './helpers/auth-theme-fixture-lifecycle.ts';

const snapshotPath = '/api/platform/personal/todo/workspace-snapshot';
const availabilityPath = '/api/platform/personal/availability';
const memoPath = '/api/platform/personal/journal/recent-memos';
const owner = {
  scope:'personal-manual-candidate', ownerId:'synthetic-home-network-owner',
  spaceId:'synthetic-home-network-space', storageVerified:true, allowedTypes:['todo','journal'], writable:false,
};
const observedAt = '2030-11-26T00:00:00.000Z';
const memoTitle = '合成断网恢复思考';

test('personal overview coalesces reconnect retry with foreground recovery and clears loading', {
  skip:process.env.RUN_HOME_NETWORK_RECOVERY_BROWSER!=='1' && 'Requires isolated Next and Chromium',
  timeout:120_000,
}, async t => {
  const source = resolve(import.meta.dirname, '..');
  const root = await mkdtemp(join(tmpdir(), 'lifeos-auth-theme-home-network-'));
  let server:FixtureProcess|undefined, browserProcess:FixtureProcess|undefined;
  let browser:Browser|undefined, browserServer:BrowserServer|undefined;
  t.diagnostic('Synthetic fixture '+root);
  t.after(() => cleanupAuthThemeFixture({root, server, browserProcess, browser, browserServer}));
  await mkdir(join(root, 'app', 'personal'), {recursive:true});
  await Promise.all([
    ...['layout.tsx','globals.css','theme.css','personal/layout.tsx','personal/page.tsx'].map(file =>
      cp(join(source, 'app', file), join(root, 'app', file))),
    cp(join(source, 'src'), join(root, 'src'), {recursive:true}),
    cp(join(source, 'postcss.config.mjs'), join(root, 'postcss.config.mjs')),
    ...['node_modules','components'].map(name => symlink(join(source, name), join(root, name))),
  ]);
  await writeFile(join(root, 'next.config.mjs'), 'export default {devIndicators:false};\n');
  await writeFile(join(root, 'src', 'platform', 'runtime.ts'), `
    export const readPlatformLoginCapability=async()=>({mode:'personal',enabled:true,sessionDuration:true,ownerAlias:'owner'});
    export const readPlatformPasswordCapability=async()=>false;
    export const readPlatformPagePrincipal=async(headers:Headers)=>headers.get('cookie')?.includes('synthetic-home-network=1')
      ?{userId:${JSON.stringify(owner.ownerId)}}:null;
  `);
  const child = spawn(process.execPath, [
    join(source, 'node_modules/next/dist/bin/next'), 'dev', '--webpack', '--hostname', '127.0.0.1', '--port', '0',
  ], {
    cwd:root, detached:true, env:{PATH:process.env.PATH, NODE_ENV:'development', NEXT_TELEMETRY_DISABLED:'1'},
    stdio:['ignore','pipe','pipe'],
  });
  server = trackAuthThemeProcess(child, true);
  t.diagnostic('Synthetic Next PID '+child.pid);
  const origin = await new Promise<string>((accept, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(Error('Fixture startup timeout '+output)), 30_000);
    child.once('exit', () => {clearTimeout(timer); reject(Error('Fixture exited '+output));});
    const collect = (chunk:Buffer) => {
      output = (output+String(chunk)).slice(-4000);
      const match = output.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      if (match && /Ready in\b/.test(output)) {clearTimeout(timer); accept(match);}
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
  });
  t.diagnostic('Synthetic Next origin '+origin);
  browserServer = await chromium.launchServer({
    executablePath:process.env.LIFEOS_TEST_CHROMIUM_PATH, host:'127.0.0.1',
    args:['--disable-background-networking','--no-proxy-server'],
  });
  browserProcess = trackAuthThemeProcess(browserServer.process());
  t.diagnostic('Synthetic Chromium PID '+browserServer.process().pid);
  browser = await chromium.connect(browserServer.wsEndpoint());
  const context = await browser.newContext({serviceWorkers:'block'});
  const page = await context.newPage();
  await context.addCookies([{name:'synthetic-home-network', value:'1', url:origin}]);
  const writes:string[] = [];
  const requests:string[] = [];
  let offline = false;
  let holdSnapshot:Promise<void>|undefined;
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path===snapshotPath || path===availabilityPath) requests.push(path);
  });
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin!==origin) return route.abort();
    if (!url.pathname.startsWith('/api/platform/')) return route.continue();
    if (request.method()!=='GET') {
      writes.push(url.pathname);
      return route.fulfill({status:405, json:{}});
    }
    if (offline) return route.abort('internetdisconnected');
    switch (url.pathname) {
      case '/api/platform/auth/get-session':
        return route.fulfill({json:{user:{id:owner.ownerId},session:{
          mfaVerified:true,sessionDurationMode:'fixed',sessionDurationSeconds:1800,expiresAt:new Date(Date.now()+600_000).toISOString(),
        }}});
      case '/api/platform/status':
      case '/api/platform/personal/status':
        return route.fulfill({json:owner});
      case availabilityPath:
        return route.fulfill({json:{configured:true,loginAllowed:true,transport:'ssh-loopback',origin}});
      case memoPath:
        return route.fulfill({json:{
          scope:'recent-memos-v1',ownerId:owner.ownerId,spaceId:owner.spaceId,classificationPending:false,
          rows:[{id:'11111111-1111-4111-8111-111111111111',title:memoTitle,text:'仅用于合成回归',occurredOn:null,recordedAt:observedAt}],
        }});
      case snapshotPath:
        await holdSnapshot;
        return route.fulfill({json:{
          access:owner,scope:'task-workspace-current-snapshot',truncated:false,total:0,items:[],
          today:url.searchParams.get('today'),observedAt,
        }}).catch(error => {
          if (!request.failure()) throw error;
        });
      default:
        return route.fulfill({status:404,json:{}});
    }
  });
  const retry = page.getByRole('button',{name:'重新读取',exact:true});
  const loading = page.getByRole('region',{name:'数据区域',exact:true});
  const memo = page.getByRole('link',{name:memoTitle,exact:true});
  const resume = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.goto(origin+'/personal',{waitUntil:'domcontentloaded',timeout:65_000});
  await expect(memo).toBeVisible({timeout:30_000});

  async function reconnectAfterFailedRead() {
    offline = true;
    await context.setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    const failed = page.waitForEvent('requestfailed', request => new URL(request.url()).pathname===snapshotPath);
    await resume();
    t.diagnostic('Offline snapshot failure: '+(await failed).failure()?.errorText);
    await expect(page.getByText('数据读取失败',{exact:true})).toHaveCount(1);
    await expect(memo).toHaveCount(0);
    offline = false;
    await context.setOffline(false);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
    await expect(retry).toBeVisible();
  }

  await reconnectAfterFailedRead();
  const first = Promise.withResolvers<void>();
  const before = requests.length;
  holdSnapshot = first.promise;
  try {
    await retry.click();
    await expect(loading).toHaveAttribute('aria-busy','true');
    await expect.poll(() => requests.slice(before).filter(path => path===snapshotPath).length).toBe(1);
    await resume();
    await resume();
  } finally {
    holdSnapshot = undefined;
    first.resolve();
  }
  await expect(memo).toBeVisible();
  await expect(loading).toHaveCount(0);
  const overlap = requests.slice(before);
  t.diagnostic('Recovered retry: '+JSON.stringify({
    snapshots:overlap.filter(path => path===snapshotPath).length,
    availability:overlap.filter(path => path===availabilityPath).length,
    loadingCleared:true,
  }));

  await reconnectAfterFailedRead();
  const stalled = Promise.withResolvers<void>();
  holdSnapshot = stalled.promise;
  try {
    await retry.click();
    await expect(loading).toHaveAttribute('aria-busy','true');
    await expect(page.getByText('本人空间读取超时，请重试。',{exact:true})).toBeVisible({timeout:12_000});
    await expect(loading).toHaveCount(0);
  } finally {
    holdSnapshot = undefined;
    stalled.resolve();
  }
  await retry.click();
  await expect(memo).toBeVisible();
  await expect(loading).toHaveCount(0);
  t.diagnostic('Stalled retry: timeout presented, loading cleared, next retry recovered');
  assert.deepEqual(writes, []);
  assert.deepEqual(overlap, [availabilityPath,snapshotPath], 'manual retry and overlapping foreground reads share one request pair');
});
