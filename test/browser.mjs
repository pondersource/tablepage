import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { preview } from 'vite';

// The protocol fixture exercises the real rs.js client and OAuth redirect.
// Live provider acceptance belongs in Ponder Source's shared test suite.
const origin = 'https://storage.example.test';
const files = new Map();
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, PUT, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, if-match, if-none-match',
  'access-control-expose-headers': 'ETag',
};
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
const app = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch();

async function openConnectedPage() {
  const page = await browser.newPage({ locale: 'en-US' });
  page.on('pageerror', error => console.error(error));
  page.on('console', message => { if (message.type() === 'error') console.error(message.text()); });
  await page.route(/https:\/\/storage\.example\.test\//, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const fulfill = options => route.fulfill({ ...options, headers: { ...cors, ...options.headers } });
    if (request.method() === 'OPTIONS') return fulfill({ status: 204 });
    if (url.pathname === '/.well-known/webfinger') {
      return fulfill({ json: {
        subject: 'acct:tester@storage.example.test',
        links: [{
          rel: 'remotestorage',
          href: `${origin}/store`,
          type: 'https://www.w3.org/community/rww/wiki/read-write-web-00#simple',
          properties: { 'http://tools.ietf.org/html/rfc6749#section-4.2': `${origin}/authorize` },
        }],
      }});
    }
    if (url.pathname === '/authorize') {
      assert.equal(url.searchParams.get('scope'), 'tablepage:rw');
      const redirect = new URL(url.searchParams.get('redirect_uri'));
      redirect.hash = new URLSearchParams({
        access_token: 'fixture-token',
        scope: 'tablepage:rw',
        ...(url.searchParams.get('state') ? { state: url.searchParams.get('state') } : {}),
      }).toString();
      return fulfill({ status: 302, headers: { location: redirect.href } });
    }
    assert.equal(request.headers().authorization, 'Bearer fixture-token');
    assert.ok(url.pathname.startsWith('/store/tablepage/'), request.url());
    const path = url.pathname;
    if (request.method() === 'PUT') {
      files.set(path, request.postData());
      return fulfill({ status: 201, headers: { etag: '"saved"' } });
    }
    if (path.endsWith('/')) {
      const items = Object.fromEntries([...files.keys()]
        .filter(key => key.startsWith(path))
        .map(key => [key.slice(path.length), { ETag: 'saved' }]));
      return fulfill({ json: {
        '@context': 'http://remotestorage.io/spec/folder-description', items,
      }});
    }
    if (!files.has(path)) return fulfill({ status: 404 });
    return fulfill({ contentType: 'application/json', body: files.get(path), headers: { etag: '"saved"' } });
  });

  await page.goto(app);
  await page.getByRole('button', { name: 'Atomic', exact: true }).waitFor();
  await page.getByRole('button', { name: 'RemoteStorage', exact: true }).click();
  await page.getByPlaceholder('user@provider.com').fill('tester@storage.example.test');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  try {
    await page.getByRole('button', { name: 'New table' }).waitFor();
  } catch (error) {
    console.error(await page.locator('body').innerText());
    throw error;
  }
  return page;
}

try {
  const page = await openConnectedPage();
  await page.getByRole('textbox', { name: 'New table name' }).fill('Garden');
  await page.getByRole('button', { name: 'New table' }).click();
  await page.getByRole('grid').waitFor();
  await page.getByRole('heading', { name: 'Garden', exact: true }).waitFor();
  assert.ok(files.size > 0, 'Table creation produced a remoteStorage PUT');
  await page.close();

  const reopened = await openConnectedPage();
  await reopened.getByRole('heading', { name: 'Garden', exact: true }).waitFor();
  await reopened.getByRole('grid').waitFor();
  console.log('Created a table through OAuth and reopened the same table in a fresh browser context.');
} finally {
  await browser.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
