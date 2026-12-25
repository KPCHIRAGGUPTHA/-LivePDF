// Starts the real server process with and without JWT_SECRET.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const entry = path.join(__dirname, '../src/index.js');

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

// Runs in an empty directory so a developer's .env is not picked up.
// Resolves to { started, code, output } once the server listens or exits.
async function start(t, secretEnv) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'livepdf-start-'));
  const { JWT_SECRET, JWT_SECRET_FILE, SENTRY_DSN, ...env } = process.env;
  const child = spawn(process.execPath, [entry], {
    cwd,
    env: { ...env, NODE_ENV: 'test', PORT: '0', REDIS_URL: 'redis://127.0.0.1:1', DB_HOST: '127.0.0.1', DB_PORT: '1', ...secretEnv },
  });
  const closed = new Promise((resolve) => child.on('close', resolve));
  t.after(async () => {
    child.kill();
    await closed;
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  let output = '';
  return new Promise((resolve) => {
    const read = (chunk) => {
      output += chunk;
      if (output.includes('server running')) resolve({ started: true, output });
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    closed.then((code) => resolve({ started: false, code, output }));
  });
}

for (const [name, env] of [['unset', {}], ['empty', { JWT_SECRET: '' }]]) {
  test(`refuses to start when JWT_SECRET is ${name}`, { timeout: 30_000 }, async (t) => {
    const { started, code, output } = await start(t, env);
    assert.equal(started, false);
    assert.equal(code, 1);
    assert.match(output, /JWT_SECRET is not set/);
  });
}

test('starts with JWT_SECRET and never prints it', { timeout: 30_000 }, async (t) => {
  const { started, output } = await start(t, { JWT_SECRET: 'startup-test-value' });
  assert.equal(started, true, output);
  assert.ok(!output.includes('startup-test-value'));
});

test('serves the document collaboration routes, behind the access check', { timeout: 30_000 }, async (t) => {
  const port = String(await freePort());
  const { started, output } = await start(t, { JWT_SECRET: 'startup-test-value', PORT: port });
  assert.equal(started, true, output);
  // No database here, so access is denied. An unmounted route would be a 404.
  const doc = `http://127.0.0.1:${port}/api/documents/00000000-0000-4000-8000-000000000000`;
  const headers = { 'X-Share-Token': 'x' };
  for (const [route, status] of [['comments', 403], ['comments/users-for-mention', 403], ['comments/export', 403],
    ['redlines', 403], ['approval/history', 401]]) {
    assert.equal((await fetch(`${doc}/${route}`, { headers })).status, status, route);
  }
  const edit = await fetch(`http://127.0.0.1:${port}/api/comments/x`, { method: 'PATCH' });
  assert.equal(edit.status, 401);
});

test('starts with JWT_SECRET_FILE', { timeout: 30_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'livepdf-secret-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'jwt');
  fs.writeFileSync(file, 'startup-test-value\n');
  const { started, output } = await start(t, { JWT_SECRET_FILE: file });
  assert.equal(started, true, output);
});
