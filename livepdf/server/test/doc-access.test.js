// The real share, comment, approval and redline routers against the real schema in PGlite.
process.env.JWT_SECRET = 'test-only-secret';
process.env.NODE_ENV = 'test';
process.env.PYTHON_SERVICE_URL = 'http://127.0.0.1:1'; // nothing listens: export falls back to JSON
delete process.env.AWS_ACCESS_KEY_ID; // mock storage

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const express = require('express');
const bcrypt = require('bcryptjs');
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

let server, url, owner, member, recipient, stranger, docId;

// Same claims as signToken in authController.
const login = (user) => jwt.sign({ id: user.id, email: user.email, fullName: user.full_name }, process.env.JWT_SECRET);

async function addUser(email) {
  const { rows } = await db.query(
    `INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', $2) RETURNING id, email, full_name`,
    [email, email.split('@')[0]]
  );
  return rows[0];
}

// A document with one comment, one redline proposal and one approval record.
async function addDoc() {
  const doc = (await db.query(`INSERT INTO documents (owner_id, title) VALUES ($1, 'Doc') RETURNING id`, [owner.id])).rows[0].id;
  const version = (await db.query(
    `INSERT INTO versions (document_id, version_number, s3_key, uploaded_by) VALUES ($1, 1, 'k', $2) RETURNING id`,
    [doc, owner.id]
  )).rows[0].id;
  await db.query('UPDATE documents SET current_version_id = $1 WHERE id = $2', [version, doc]);
  await db.query(
    `INSERT INTO comments (document_id, version_id, user_id, author_name, content) VALUES ($1, $2, $3, 'Test', 'secret note')`,
    [doc, version, owner.id]
  );
  await db.query(
    `INSERT INTO redline_proposals (document_id, version_id, user_id, author_name, original_text) VALUES ($1, $2, $3, 'Test', 'secret clause')`,
    [doc, version, owner.id]
  );
  await db.query(
    `INSERT INTO document_approvals (document_id, version_id, reviewer_id, feedback, round) VALUES ($1, $2, $3, 'secret feedback', 1)`,
    [doc, version, owner.id]
  );
  return doc;
}

async function addLink(type, { expiresAt = null, password = null, emails = [], doc = docId, allowComments = true } = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  const { rows } = await db.query(
    `INSERT INTO share_links (document_id, token, link_type, password_hash, expires_at, created_by, allow_comments)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [doc, token, type, password && bcrypt.hashSync(password, 4), expiresAt, owner.id, allowComments]
  );
  for (const email of emails) {
    await db.query('INSERT INTO share_link_recipients (share_link_id, email) VALUES ($1, $2)', [rows[0].id, email]);
  }
  return { id: rows[0].id, token };
}

async function request(route, { method = 'GET', body, user, link, ticket } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (user) headers.Authorization = `Bearer ${login(user)}`;
  if (link) headers['X-Share-Token'] = link.token;
  if (ticket) headers['X-Unlock-Ticket'] = ticket;
  const res = await fetch(url + route, { method, headers, body: body && JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, text, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null };
}

// Every guarded route, with text that must appear when allowed.
const comment = { method: 'POST', body: { content: 'hello', guestName: 'Guest' } };
const redline = { method: 'POST', body: { originalText: 'old', proposedText: 'new', guestName: 'Guest' } };
const guestRoutes = {
  'GET comments': { route: '/comments', ok: 200, shows: 'secret note' },
  'POST comments': { route: '/comments', ...comment, ok: 201, shows: 'hello' },
  'GET users-for-mention': { route: '/comments/users-for-mention', ok: 200, shows: '"fullName":"owner"' },
  'GET comments/export': { route: '/comments/export', ok: 200, shows: 'secret feedback' },
  'GET redlines': { route: '/redlines', ok: 200, shows: 'secret clause' },
  'POST redlines': { route: '/redlines', ...redline, ok: 201, shows: 'old' },
};
const history = { route: '/approval/history', ok: 200, shows: 'secret feedback' }; // login always required

const call = ({ route, method, body }, viewer) => request(`/api/documents/${docId}${route}`, { method, body, ...viewer });

async function assertAllowed(target, viewer) {
  const res = await call(target, viewer);
  assert.equal(res.status, target.ok, res.text);
  assert.ok(res.text.includes(target.shows));
}

async function assertDenied(target, viewer) {
  const before = await countRows();
  const res = await call(target, viewer);
  assert.equal(res.status, 403, res.text);
  assert.deepEqual(Object.keys(res.body), ['error']);
  assert.equal(await countRows(), before, 'a denied request must not write');
}

async function countRows() {
  const { rows } = await db.query(
    `SELECT (SELECT COUNT(*) FROM comments) + (SELECT COUNT(*) FROM redline_proposals) AS n`
  );
  return Number(rows[0].n);
}

before(async () => {
  db = new PGlite();
  for (const file of ['schema', 'phase3', 'phase8', 'phase9', 'phase10', 'phase10_6']) {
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
  app.use('/api/documents/:docId/comments', require('../src/routes/comments'));
  app.use('/api/comments', require('../src/routes/comments'));
  app.use('/api/documents/:docId/redlines', require('../src/routes/redlines'));
  app.use('/api/documents/:docId/approval', require('../src/routes/approvals'));
  app.use('/api/documents', require('../src/routes/documents'));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  url = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(async () => {
  docId = await addDoc();
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

// ─── Share link PDF ───────────────────────────────────────────

test('a live public link returns the PDF URL', async () => {
  const link = await addLink('public');
  const res = await request(`/api/share/${link.token}`);
  assert.equal(res.status, 200);
  assert.ok(res.body.signedUrl);
});

test('no share route returns the PDF URL when the link rules deny it', async () => {
  const past = new Date(Date.now() - 60_000);
  const reviewDoc = await addDoc();
  await db.query(`UPDATE documents SET approval_status = 'Pending Review' WHERE id = $1`, [reviewDoc]);
  const cases = [
    [await addLink('protected', { password: 'pw' }), 401],
    [await addLink('private', { emails: [recipient.email] }), 401],
    [await addLink('public', { expiresAt: past }), 410],
    [await addLink('public', { doc: reviewDoc }), 403],
  ];
  for (const [link, status] of cases) {
    const res = await request(`/api/share/${link.token}`);
    assert.equal(res.status, status);
    assert.ok(!res.text.includes('signedUrl'));
    const latest = await request(`/api/share/${link.token}/latest`);
    assert.equal(latest.status, 404);
    assert.ok(!latest.text.includes('signedUrl'));
  }
});

// ─── Document routes ──────────────────────────────────────────

for (const [name, target] of Object.entries(guestRoutes)) {
  test(`${name}: allowed with a live share link`, async () => {
    await assertAllowed(target, { link: await addLink('public') });
  });

  test(`${name}: denied without document access`, async () => {
    const other = await addLink('public', { doc: await addDoc() });
    await assertDenied(target, {});
    await assertDenied(target, { user: stranger });
    await assertDenied(target, { link: other });
  });
}

test('approval history: allowed for the owner and private link recipients', async () => {
  const link = await addLink('private', { emails: [recipient.email] });
  await assertAllowed(history, { user: owner });
  await assertAllowed(history, { user: recipient, link });
});

test('approval history: denied for other users and guests', async () => {
  const link = await addLink('private', { emails: [recipient.email] });
  await assertDenied(history, { user: stranger });
  await assertDenied(history, { user: stranger, link });
  assert.equal((await call(history, { link })).status, 401);
});

test('owner and organisation members need no share link', async () => {
  const org = await db.query(`INSERT INTO organisations (name, owner_id) VALUES ('Org', $1) RETURNING id`, [owner.id]);
  await db.query('INSERT INTO organisation_members (organisation_id, user_id) VALUES ($1, $2)', [org.rows[0].id, member.id]);
  const comments = guestRoutes['GET comments'];
  await assertAllowed(comments, { user: owner });
  await assertDenied(comments, { user: member });
  await db.query('INSERT INTO organisation_documents (organisation_id, document_id) VALUES ($1, $2)', [org.rows[0].id, docId]);
  await assertAllowed(comments, { user: member });
});

test('comments and redlines from a logged-in user carry their name', async () => {
  for (const target of [guestRoutes['POST comments'], guestRoutes['POST redlines']]) {
    const res = await call(target, { user: owner });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body.authorName, 'owner');
  }
});

test('approval notifications name the submitter and the reviewer', async () => {
  const link = await addLink('private', { emails: [recipient.email] });
  const submit = await call({ route: '/approval/submit', method: 'POST', body: { reviewerIds: [recipient.id] } }, { user: owner });
  assert.equal(submit.status, 200, submit.text);
  await assertAllowed(history, { user: recipient, link });
  const decision = await call({ route: '/approval/decision', method: 'POST', body: { decision: 'approved' } }, { user: recipient, link });
  assert.equal(decision.status, 200, decision.text);
  assert.equal(decision.body.approvalStatus, 'Approved');
  const { rows } = await db.query('SELECT user_id, message FROM notifications WHERE document_id = $1', [docId]);
  assert.match(rows.find((r) => r.user_id === recipient.id).message, /^owner submitted/);
  assert.match(rows.find((r) => r.user_id === owner.id).message, /^recipient approved/);
});

test('only the author can edit a comment, and nobody can edit a guest comment', async () => {
  const link = await addLink('public');
  const edit = (id, user) => request(`/api/comments/${id}`, { method: 'PATCH', body: { content: 'changed' }, user });
  const guest = await call(guestRoutes['POST comments'], { link });
  assert.equal((await edit(guest.body.id, stranger)).status, 403);
  assert.equal((await edit(guest.body.id, owner)).status, 403);
  const own = await call(guestRoutes['POST comments'], { user: stranger, link });
  assert.equal((await edit(own.body.id, recipient)).status, 403);
  assert.equal((await edit(own.body.id, stranger)).status, 200);
  const { rows } = await db.query('SELECT content FROM comments WHERE id = $1', [guest.body.id]);
  assert.equal(rows[0].content, 'hello');
});

test('a link with comments off can read but not post comments or redlines', async () => {
  const pub = await addLink('public', { allowComments: false });
  const priv = await addLink('private', { allowComments: false, emails: [recipient.email] });
  const prot = await addLink('protected', { allowComments: false, password: 'pw' });
  const { body } = await request(`/api/share/${prot.token}/unlock`, { method: 'POST', body: { password: 'pw' } });
  assert.equal(body.allowComments, false);
  const viewers = [{ link: pub }, { link: pub, user: stranger }, { link: priv, user: recipient }, { link: prot, ticket: body.unlockTicket }];
  for (const viewer of viewers) {
    await assertAllowed(guestRoutes['GET comments'], viewer);
    await assertDenied(guestRoutes['POST comments'], viewer);
    await assertDenied(guestRoutes['POST redlines'], viewer);
  }
  await assertAllowed(guestRoutes['POST comments'], { user: owner, link: pub });
});

test('guests see names but no email addresses; logged-in viewers still see them', async () => {
  const link = await addLink('public');
  await addLink('private', { emails: [recipient.email] });
  for (const name of ['GET comments', 'GET users-for-mention', 'GET comments/export', 'GET redlines']) {
    const guest = await call(guestRoutes[name], { link });
    assert.equal(guest.status, 200);
    assert.ok(!guest.text.includes('@example.com'), name);
    const loggedIn = await call(guestRoutes[name], { link, user: recipient });
    assert.ok(loggedIn.text.includes('owner@example.com'), name);
  }
});

test('share responses name the owner, who can decide on redlines; others cannot', async () => {
  const pub = await addLink('public');
  const prot = await addLink('protected', { password: 'pw' });
  assert.equal((await request(`/api/share/${pub.token}`)).body.ownerId, owner.id);
  const unlocked = await request(`/api/share/${prot.token}/unlock`, { method: 'POST', body: { password: 'pw' } });
  assert.equal(unlocked.body.ownerId, owner.id);
  const { body } = await call(guestRoutes['POST redlines'], { link: pub });
  const decide = { route: `/redlines/${body.id}/decision`, method: 'PATCH', body: { decision: 'accepted' } };
  assert.equal((await call(decide, { user: stranger, link: pub })).status, 403);
  assert.equal((await call(decide, { user: owner })).status, 200);
});

test('protected link: comments need the ticket from a correct unlock', async () => {
  const link = await addLink('protected', { password: 'open-sesame' });
  const comments = guestRoutes['GET comments'];
  await assertDenied(comments, { link });
  await assertDenied(comments, { link, ticket: 'nonsense' });
  const { body } = await request(`/api/share/${link.token}/unlock`, { method: 'POST', body: { password: 'open-sesame' } });
  await assertAllowed(comments, { link, ticket: body.unlockTicket });
});

test('expired links, and public links under review, do not open comments', async () => {
  const comments = guestRoutes['GET comments'];
  await assertDenied(comments, { link: await addLink('public', { expiresAt: new Date(Date.now() - 60_000) }) });
  const link = await addLink('public');
  await assertAllowed(comments, { link });
  await db.query(`UPDATE documents SET approval_status = 'Pending Review' WHERE id = $1`, [docId]);
  await assertDenied(comments, { link });
});

test('the document list includes the approval status the dashboard shows', async () => {
  await db.query(`UPDATE documents SET approval_status = 'Approved' WHERE id = $1`, [docId]);
  const { body } = await request('/api/documents', { user: owner });
  assert.equal(body.find((d) => d.id === docId).approval_status, 'Approved');
});

test('an unknown document looks the same as a forbidden one', async () => {
  for (const id of [crypto.randomUUID(), 'not-a-uuid']) {
    assert.equal((await request(`/api/documents/${id}/comments`, { user: owner })).status, 403);
  }
});

test('a database error denies access, even to the owner', async () => {
  failQueries = true;
  try {
    assert.equal((await call(guestRoutes['GET comments'], { user: owner })).status, 403);
  } finally {
    failQueries = false;
  }
});
