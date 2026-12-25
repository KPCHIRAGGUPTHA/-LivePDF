// Starts the real server process with and without JWT_SECRET.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const entry = path.join(__dirname, '../src/index.js');

// Runs in an empty directory so a developer's .env is not picked up.
// Resolves to { started, code, output } once the server listens or exits.
async function start(t, secretEnv) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'livepdf-start-'));
  const { JWT_SECRET, JWT_SECRET_FILE, SENTRY_DSN, ...env } = process.env;
  const child = spawn(process.execPath, [entry], {
    cwd,
    env: { ...env, NODE_ENV: 'test', PORT: '0', REDIS_URL: 'redis://127.0.0.1:1', ...secretEnv },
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

test('starts with JWT_SECRET_FILE', { timeout: 30_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'livepdf-secret-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'jwt');
  fs.writeFileSync(file, 'startup-test-value\n');
  const { started, output } = await start(t, { JWT_SECRET_FILE: file });
  assert.equal(started, true, output);
});
