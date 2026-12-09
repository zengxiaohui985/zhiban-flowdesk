import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { after, before, test } from 'node:test';
import { createPreviewServer } from './preview.mjs';

let server;
let port;

before(async () => {
  server = createPreviewServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  port = server.address().port;
});

after(async () => {
  if (server?.listening) await new Promise(resolve => server.close(resolve));
});

function read(path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

test('serves the current prototype and keeps the historical preview available', async () => {
  const home = await read('/');
  assert.equal(home.status, 200);
  assert.match(home.body, /智办工作台/);
  assert.match(home.body, /v0\.3\/index\.html/);
  assert.match(home.headers['content-type'], /text\/html/);
  const current = await read('/v0.3/');
  assert.equal(current.status, 200);
  assert.match(current.body, /智办工作台/);
  assert.match(current.body, /app\.js/);
  assert.equal((await read('/v0.3/app.js')).status, 200);
  assert.equal((await read('/v0.3/cases-fixtures.js')).status, 200);
  assert.equal((await read('/v0.3/certificates-fixtures.js')).status, 200);
  assert.equal((await read('/v0.3/assets/certificate-demo.svg')).status, 200);
  assert.equal((await read('/v0.2/')).status, 200);
  const preview = await read('/v0.1/');
  assert.equal(preview.status, 200);
  assert.match(preview.body, /<iframe/);
});

test('does not expose files outside the prototype directory', async () => {
  const outside = await read('/%2e%2e%2fREADME.md');
  assert.equal(outside.status, 403);
  assert.doesNotMatch(outside.body, /全栈 TypeScript|工程标识/);
  assert.equal((await read('/package.json')).status, 404);
});

test('rejects malformed paths and non-read requests', async () => {
  assert.equal((await read('/%ZZ')).status, 400);
  assert.equal((await read('/', 'POST')).status, 405);
});

test('supports HEAD without returning a body', async () => {
  const response = await read('/', 'HEAD');
  assert.equal(response.status, 200);
  assert.equal(response.body, '');
});
