// Real Socket.IO server and clients against the real schema in an in-memory Postgres (PGlite).
process.env.JWT_SECRET = 'test-only-secret';
process.env.NODE_ENV = 'test';

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const express = require('express');
const bcrypt = require('bcryptjs');
const { io: connect } = require('socket.io-client');
const { PGlite } = require('@electric-sql/pglite');

let db;
let failQueries = false;
const pool = {
  query: async (sql, params) => {
    if (failQueries) throw new Error('database unavailable');
    return db.query(sql, params);
  },
};
const dbPath = require.resolve('../src/config/db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: pool };

const { initSocket, emitDocUpdated } = require('../src/socket');

let server, io, url, owner, member, recipient, stranger, docId;
const clients = [];

const login = (user) => jwt.sign({ id: user.id, email: user.email }, process.env.JWT_SECRET);

async function addUser(email) {
  const { rows } = await db.query(
    `INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Test') RETURNING id, email`,
    [email]
  );
  return rows[0];
}

async function addDoc() {
  const { rows } = await db.query(
    `INSERT INTO documents (owner_id, title) VALUES ($1, 'Doc') RETURNING id`,
    [owner.id]
  );
  const version = await db.query(
    `INSERT INTO versions (document_id, version_number, s3_key, uploaded_by)
     VALUES ($1, 1, 'k', $2) RETURNING id`,
    [rows[0].id, owner.id]
  );
  await db.query('UPDATE documents SET current_version_id = $1 WHERE id = $2', [version.rows[0].id, rows[0].id]);
  return rows[0].id;
}

async function addLink(type, { expiresAt = null, password = null, emails = [], doc = docId } = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  const { rows } = await db.query(
    `INSERT INTO share_links (document_id, token, link_type, password_hash, expires_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [doc, token, type, password && bcrypt.hashSync(password, 4), expiresAt, owner.id]
  );
  for (const email of emails) {
    await db.query('INSERT INTO share_link_recipients (share_link_id, email) VALUES ($1, $2)', [rows[0].id, email]);
  }
  return { id: rows[0].id, token };
}

// Resolves to 'joined' or 'denied', and checks the server really put the socket in the room (or not).
async function join(payload, token) {
  const socket = connect(url, { auth: { token: token || null }, transports: ['websocket'], forceNew: true });
  clients.push(socket);
  const result = await new Promise((resolve, reject) => {
    socket.on('connect', () => socket.emit('join:doc', payload));
    socket.on('joined:doc', () => resolve('joined'));
    socket.on('error', () => resolve('denied'));
    socket.on('connect_error', reject);
  });
  const inRoom = [...io.sockets.adapter.rooms.keys()].some(
    (room) => room.startsWith('doc:') && io.sockets.adapter.rooms.get(room).has(socket.id)
  );
  assert.equal(inRoom, result === 'joined');
  return result;
}

async function unlock(link, password) {
  const res = await fetch(`${url}/api/share/${link.token}/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  return { status: res.status, body: await res.json() };
}

before(async () => {
  db = new PGlite();
  for (const file of ['schema', 'phase3', 'phase8', 'phase9', 'phase10']) {
    const sql = fs.readFileSync(path.join(__dirname, `../migrations/${file}.sql`), 'utf8');
    await db.exec(sql.replace(/CREATE EXTENSION[^;]*;/g, '').replaceAll('uuid_generate_v4()', 'gen_random_uuid()'));
  }
  owner = await addUser('owner@example.com');
  member = await addUser('member@example.com');
  recipient = await addUser('recipient@example.com');
  stranger = await addUser('stranger@example.com');

  const app = express();
  app.use(express.json());
  app.use('/api/share', require('../src/routes/share'));
  server = http.createServer(app);
  io = initSocket(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(async () => {
  docId = await addDoc();
});

after(async () => {
  clients.forEach((c) => c.disconnect());
  await io.close();
  await db.close();
});

test('owner joins without a share link', async () => {
  assert.equal(await join({ docId }, login(owner)), 'joined');
});

test('organisation member joins, as in the REST API', async () => {
  const org = await db.query(`INSERT INTO organisations (name, owner_id) VALUES ('Org', $1) RETURNING id`, [owner.id]);
  await db.query('INSERT INTO organisation_members (organisation_id, user_id) VALUES ($1, $2)', [org.rows[0].id, member.id]);
  await db.query('INSERT INTO organisation_documents (organisation_id, document_id) VALUES ($1, $2)', [org.rows[0].id, docId]);
  assert.equal(await join({ docId }, login(member)), 'joined');
  assert.equal(await join({ docId }, login(stranger)), 'denied');
});

test('public link: anyone with the token joins', async () => {
  const link = await addLink('public');
  assert.equal(await join({ docId, shareToken: link.token }), 'joined');
});

test('public link is denied while the document is under review', async () => {
  const link = await addLink('public');
  await db.query(`UPDATE documents SET approval_status = 'Pending Review' WHERE id = $1`, [docId]);
  assert.equal(await join({ docId, shareToken: link.token }), 'denied');
});

test('a linkType of "public" from the client does not open a private document', async () => {
  const link = await addLink('private', { emails: [recipient.email] });
  assert.equal(await join({ docId, linkType: 'public' }), 'denied');
  assert.equal(await join({ docId, linkType: 'public', shareToken: link.token }), 'denied');
  assert.equal(await join({ docId, linkType: 'public', shareToken: link.token }, login(stranger)), 'denied');
});

test('private link: a listed recipient joins, whatever the case of their email', async () => {
  const link = await addLink('private', { emails: [recipient.email] });
  assert.equal(await join({ docId, shareToken: link.token }, login(recipient)), 'joined');
  const upper = { ...recipient, email: recipient.email.toUpperCase() };
  assert.equal(await join({ docId, shareToken: link.token }, login(upper)), 'joined');
});

test('private link: a forged or expired login is denied', async () => {
  const link = await addLink('private', { emails: [recipient.email] });
  const payload = { id: recipient.id, email: recipient.email };
  const forged = jwt.sign(payload, 'wrong-secret');
  const expired = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: -10 });
  assert.equal(await join({ docId, shareToken: link.token }, forged), 'denied');
  assert.equal(await join({ docId, shareToken: link.token }, expired), 'denied');
});

test('protected link: joins only with the ticket from a correct unlock', async () => {
  const link = await addLink('protected', { password: 'open-sesame' });
  const wrong = await unlock(link, 'guess');
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.unlockTicket, undefined);
  assert.equal(await join({ docId, shareToken: link.token }), 'denied');
  assert.equal(await join({ docId, shareToken: link.token, unlockTicket: 'nonsense' }), 'denied');

  const { status, body } = await unlock(link, 'open-sesame');
  assert.equal(status, 200);
  assert.equal(await join({ docId, shareToken: link.token, unlockTicket: body.unlockTicket }), 'joined');

  const other = await addLink('protected', { password: 'different' });
  assert.equal(await join({ docId, shareToken: other.token, unlockTicket: body.unlockTicket }), 'denied');
  assert.throws(() => jwt.verify(body.unlockTicket, process.env.JWT_SECRET), 'a ticket is not a login token');
});

test('expired links are denied, future expiry is allowed', async () => {
  const past = new Date(Date.now() - 60_000);
  const future = new Date(Date.now() + 60_000);
  const expiredPublic = await addLink('public', { expiresAt: past });
  const expiredPrivate = await addLink('private', { expiresAt: past, emails: [recipient.email] });
  const live = await addLink('public', { expiresAt: future });
  assert.equal(await join({ docId, shareToken: expiredPublic.token }), 'denied');
  assert.equal(await join({ docId, shareToken: expiredPrivate.token }, login(recipient)), 'denied');
  assert.equal(await join({ docId, shareToken: live.token }), 'joined');
});

test('revoked link is denied, including with an earlier unlock ticket', async () => {
  const link = await addLink('protected', { password: 'pw' });
  const { body } = await unlock(link, 'pw');
  const res = await fetch(`${url}/api/share/${link.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${login(owner)}` },
  });
  assert.equal(res.status, 200);
  assert.equal(await join({ docId, shareToken: link.token, unlockTicket: body.unlockTicket }), 'denied');
});

test('a link to one document does not open another', async () => {
  const link = await addLink('public', { doc: await addDoc() });
  assert.equal(await join({ docId, shareToken: link.token }), 'denied');
});

test('missing or malformed input is denied and does not crash the server', async () => {
  for (const payload of [undefined, null, {}, { docId }, { docId: 'not-a-uuid' }, { docId: { a: 1 } },
    { docId: crypto.randomUUID(), shareToken: 'x' }, { docId, shareToken: ['x'] }]) {
    assert.equal(await join(payload), 'denied');
  }
});

test('a database error denies access, even to the owner', async () => {
  failQueries = true;
  try {
    assert.equal(await join({ docId }, login(owner)), 'denied');
  } finally {
    failQueries = false;
  }
});

test('live updates reach joined viewers but not denied ones', async () => {
  const link = await addLink('private', { emails: [recipient.email] });
  await join({ docId, shareToken: link.token }, login(recipient));
  const allowed = clients.at(-1);
  await join({ docId, linkType: 'public' });
  const denied = clients.at(-1);

  let leaked = false;
  denied.on('doc:updated', () => { leaked = true; });
  const received = new Promise((resolve) => allowed.on('doc:updated', resolve));
  emitDocUpdated(docId, { versionNumber: 2 });
  assert.equal((await received).versionNumber, 2);

  // A round trip on the denied socket proves anything sent earlier has arrived.
  const roundTrip = new Promise((resolve) => denied.on('error', resolve));
  denied.emit('join:doc', {});
  await roundTrip;
  assert.equal(leaked, false);
});
