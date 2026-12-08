import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
// The shared Atomic workflow runs this spec inside the upstream e2e checkout.
let fixtures: typeof import('./test-utils');

let server: Server;
let directory: string;
let app: string;

test.beforeAll(async () => {
  // The host runs from a prebuilt image. Build the JS SDK that the upstream
  // Playwright fixture imports from this source checkout.
  execFileSync('pnpm', ['--filter', '@tomic/lib...', 'build'], {
    cwd: resolve(process.cwd(), '..'), stdio: 'inherit',
  });
  fixtures = require('./test-utils');
  directory = await mkdtemp(join(tmpdir(), 'tablepage-e2e-'));
  execFileSync('tar', ['-xf', process.env.APP_BUNDLE!, '-C', directory]);
  const mime: Record<string, string> = {
    '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css',
    '.wasm': 'application/wasm',
  };
  server = createServer(async (request, response) => {
    const path = new URL(request.url!, 'http://localhost').pathname;
    const file = resolve(directory, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(directory + sep) || !(await stat(file).catch(() => undefined))?.isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.setHeader('content-type', mime[extname(file)] ?? 'application/octet-stream');
    createReadStream(file).pipe(response);
  });
  await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready));
  app = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>(done => server.close(() => done()));
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function connectToDrive(page: Page, drive: string, testInfo: TestInfo) {
  const { SERVER_URL } = fixtures;
  await page.goto(app);
  await page.getByRole('button', { name: 'Atomic', exact: true }).click();
  const field = page.getByRole('textbox', { name: 'Atomic drive URL', exact: true });
  await expect(field).toBeFocused();
  await expect(field).toHaveAccessibleDescription('Paste the drive URL. Make sure the drive is synced to that server.');
  await expect(page.getByLabel('Atomic server URL')).toHaveCount(0);
  await testInfo.attach(`Atomic connection form ${page.viewportSize()?.width}px`, {
    body: await page.screenshot(), contentType: 'image/png',
  });
  const driveLink = new URL('/app/show', SERVER_URL);
  driveLink.searchParams.set('subject', drive);
  await field.fill(driveLink.href);
  await page.getByRole('button', { name: 'Create app key' }).click();
  const link = page.getByRole('link', { name: 'Open Atomic to approve' });
  await expect(link).toBeVisible();
  expect(new URL((await link.getAttribute('href'))!).origin).toBe(SERVER_URL);
  const popup = page.context().waitForEvent('page');
  await link.click();
  const approval = await popup;
  try {
    await approval.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect(page.getByRole('button', { name: 'New table' })).toBeVisible({ timeout: 45_000 });
    await expect(approval.getByRole('heading', { name: 'Connected', exact: true })).toBeVisible();
  } catch (error) {
    console.error('Atomic consent:', await approval.locator('body').innerText({ timeout: 2000 }).catch(() => '[closed]'));
    console.error('TablePage:', await page.locator('body').innerText({ timeout: 2000 }).catch(() => '[closed]'));
    throw error;
  } finally {
    await approval.close();
  }
}

async function createOwnerDrive(serverURL: string) {
  // The production host image omits /app/dev-drive. Bootstrap via the same
  // signed HTTP commits a real client sends and use native consent in Chrome.
  const { Agent, Client, Store, agentSubjectFromPublicKey, enableLoro } =
    require('@tomic/lib') as typeof import('@tomic/lib');
  await enableLoro();
  const { privateKey, publicKey } = await Agent.generateKeyPair();
  const { subject } = agentSubjectFromPublicKey(publicKey);
  const agent = Agent.fromSecret(Agent.buildSecret(privateKey, subject), 'js');
  const client = new Client();
  const endpoint = new URL('/commit', serverURL).href;
  const store = new Store({
    agent, serverUrl: serverURL, noServer: true, requireOnlineWrites: true,
    commitTransport: commit => client.postCommit(commit, endpoint),
  });
  const drive = await store.createDrive('Private TablePage acceptance drive');
  return { drive: drive.subject, secret: Agent.buildSecret(privateKey, subject, drive.subject), agent };
}

async function signInOwner(page: Page, secret: string) {
  await page.goto(new URL('/app/welcome', fixtures.SERVER_URL).href);
  await fixtures.signIn(page, secret);
}

test('creates and reopens a table through a private drive on a separate Atomic Server', async ({ page, context, browser }, testInfo) => {
  test.setTimeout(180_000);
  const { drive, secret, agent } = await createOwnerDrive(fixtures.SERVER_URL);
  await signInOwner(page, secret);
  const first = await context.newPage();
  await connectToDrive(first, drive, testInfo);
  await first.getByRole('textbox', { name: 'New table name' }).fill('Atomic storage check');
  await first.getByRole('button', { name: 'New table' }).click();
  await expect(first.getByRole('grid')).toBeVisible({ timeout: 65_000 });
  await expect(first.getByRole('heading', { name: 'Atomic storage check', exact: true })).toBeVisible();
  await testInfo.attach('Atomic table desktop', { body: await first.screenshot(), contentType: 'image/png' });

  // The subject must be a native resource, readable by the drive owner without
  // using the Ponder Source app or replaying its revision files.
  const tableSubject = new URL(first.url()).searchParams.get('subject')!;
  expect(tableSubject).toMatch(/^atomic:/);
  const { Client, Store, core, dataBrowser } = require('@tomic/lib') as typeof import('@tomic/lib');
  const node = fixtures.SERVER_URL;
  const client = new Client();
  const ownerStore = new Store({
    agent, serverUrl: node, connect: false, requireOnlineWrites: true,
    commitTransport: commit => client.postCommit(commit, new URL('/commit', node).href),
  });
  const table = await ownerStore.fetchResourceFromServer(tableSubject, { noWebSocket: true });
  expect(table.error).toBeUndefined();
  expect(table.hasClasses(dataBrowser.classes.table)).toBe(true);
  expect(table.get(core.properties.parent)).toBe(drive);
  expect(table.get(core.properties.name)).toBe('Atomic storage check');
  await table.set(core.properties.name, 'Native owner edit');
  expect(await table.save()).toBe('persisted');
  const query = new URL('/query', node);
  query.search = new URLSearchParams({
    drive, property: core.properties.parent, value: drive,
    filters: JSON.stringify([{ property: core.properties.name, value: 'Ponder Source documents v1 ' + new URL(app).host }]),
  }).toString();
  const { resource: revisions } = await client.fetchResourceHTTP(query.href, {
    serverURL: node, signInfo: { agent, serverURL: node },
  });
  expect(revisions.error).toBeUndefined();
  expect(revisions.get('https://atomicdata.dev/properties/collection/totalMembers')).toBe(0);

  // Independent browser storage and a new App Key. A successful read here
  // has to come from the Atomic drive, since the local index starts empty.
  const second = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const owner = await second.newPage();
    await signInOwner(owner, secret);
    const reopened = await second.newPage();
    await connectToDrive(reopened, drive, testInfo);
    await expect(reopened.getByRole('heading', { name: 'Native owner edit', exact: true })).toBeVisible({ timeout: 45_000 });
    await expect(reopened.getByRole('grid')).toBeVisible();
    await testInfo.attach('Atomic table mobile', { body: await reopened.screenshot(), contentType: 'image/png' });
  } finally {
    await second.close();
  }
});
