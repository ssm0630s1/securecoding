const assert = require('node:assert/strict');
const { test } = require('node:test');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

// Real Express, session, Multer and filesystem. MySQL is replaced with a fixture.
test('week 14: upload/download and prior security controls', async (t) => {
  const previousCwd = process.cwd();
  const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), 'secure-board-week14-'));
  process.chdir(sandbox); // fileRouter takes its upload directory at import time.
  process.env.NODE_ENV = 'test';
  process.env.SESSION_SECRET = 'week14-local-test-secret-not-for-production';
  process.env.DB_PASSWORD = 'week14-local-test-value';

  const { createApp } = require('../dist/app.js');
  const { pool } = require('../dist/db/pool.js');
  const bcrypt = require('bcrypt');
  const password = 'student1234';
  const hash = await bcrypt.hash(password, 4);
  const people = [
    { id: 2, email: 'student1@school.test', name: '학생1', role: 'USER', password_hash: hash },
    { id: 3, email: 'student2@school.test', name: '학생2', role: 'USER', password_hash: hash }
  ];
  const posts = new Map([[4, { id: 4, user_id: 2, title: '공개 글' }]]);
  const attachments = [];
  const statements = [];
  let secretFailure = false;
  const originalExecute = pool.execute;
  pool.execute = async (sql, values = []) => {
    statements.push({ sql, values });
    if (secretFailure && sql.includes('FROM attachments a JOIN posts')) {
      throw new Error('SENSITIVE_SQL_FILE_PATH_DO_NOT_LEAK /server/.env');
    }
    if (sql.startsWith('SELECT id, email, name, role, password_hash FROM users WHERE')) {
      return [people.filter(p => p.email === values[0])];
    }
    if (sql.startsWith('INSERT INTO attachments')) {
      if (!posts.has(values[0])) throw new Error('FOREIGN_KEY_REJECTED_FILE_PATH_DO_NOT_LEAK');
      const item = { id: attachments.length + 1, post_id: values[0], user_id: values[1], original_name: values[2], stored_name: values[3], mime_type: values[4], size: values[5] };
      attachments.push(item);
      return [{ insertId: item.id }];
    }
    if (sql.includes('FROM attachments a JOIN posts p ON p.id = a.post_id')) {
      return [attachments.filter(a => a.stored_name === values[0] && posts.has(a.post_id))];
    }
    if (sql.includes('FROM posts p JOIN users')) return [[{ id: 4, user_id: 2, title: '공개 글', content: '본문', authorName: '학생1' }]];
    if (sql.startsWith('SELECT id, original_name, stored_name, size')) return [[...attachments]];
    throw new Error('Unhandled mock SQL');
  };

  const server = createApp().listen(0, '127.0.0.1');
  t.after(async () => {
    pool.execute = originalExecute;
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    process.chdir(previousCwd);
    await fs.rm(sandbox, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(endpoint, opts = {}) {
    const headers = {};
    if (opts.cookie) headers.Cookie = opts.cookie;
    if (opts.csrf !== undefined) headers['X-CSRF-Token'] = opts.csrf;
    if (opts.json !== undefined) headers['Content-Type'] = 'application/json';
    const body = opts.form ?? (opts.json === undefined ? undefined : JSON.stringify(opts.json));
    return fetch(base + endpoint, { method: opts.method ?? 'GET', headers, body });
  }
  const sessionCookie = (response) => response.headers.getSetCookie().find(x => x.startsWith('connect.sid='))?.split(';')[0];
  async function login(email) {
    const seed = await request('/api/auth/csrf');
    const seedToken = (await seed.json()).csrfToken;
    const response = await request('/api/auth/login', { method: 'POST', cookie: sessionCookie(seed), csrf: seedToken, json: { email, password } });
    assert.equal(response.status, 200);
    const cookie = sessionCookie(response);
    assert.ok(cookie);
    const tokenRes = await request('/api/auth/csrf', { cookie });
    return { cookie, csrf: (await tokenRes.json()).csrfToken };
  }
  function formFor(name, contents = 'test data', postId = '4') {
    const form = new FormData();
    form.append('postId', postId);
    form.append('file', new Blob([contents], { type: 'application/octet-stream' }), name);
    return form;
  }
  const fileCount = async () => (await fs.readdir(path.join(sandbox, 'uploads'))).length;

  let student1;
  let storedA;
  await t.test('R14-6/13: anonymous operations are 401; missing CSRF is 403', async () => {
    assert.equal((await request('/api/files/download?name=any.txt')).status, 401);
    assert.equal((await request('/api/files/upload', { method: 'POST', form: formFor('x.txt') })).status, 401);
    student1 = await login('student1@school.test');
    const before = statements.length;
    assert.equal((await request('/api/files/upload', { method: 'POST', cookie: student1.cookie, form: formFor('x.txt') })).status, 403);
    assert.equal(statements.length, before);
    assert.equal(await fileCount(), 0);
  });

  await t.test('R14-1 exact 5MiB accepted; larger rejected with 413', async () => {
    const exact = await request('/api/files/upload', { method: 'POST', ...student1, form: formFor('max.txt', Buffer.alloc(5 * 1024 * 1024, 65)) });
    assert.equal(exact.status, 200);
    assert.equal((await exact.json()).message, 'uploaded');
    assert.equal(attachments[0].size, 5 * 1024 * 1024);
    const count = await fileCount();
    const oversized = await request('/api/files/upload', { method: 'POST', ...student1, form: formFor('huge.txt', Buffer.alloc(5 * 1024 * 1024 + 1, 65)) });
    assert.equal(oversized.status, 413);
    assert.equal((await oversized.text()).includes('stack'), false);
    assert.equal(await fileCount(), count);
    assert.equal(attachments.length, 1);
  });

  await t.test('R14-2/3/4 allowlist, unique server names, path-free response', async () => {
    for (const name of ['bad.html', 'bad.js', 'bad.exe']) {
      const response = await request('/api/files/upload', { method: 'POST', ...student1, form: formFor(name) });
      assert.equal(response.status, 400, name);
    }
    const first = await request('/api/files/upload', { method: 'POST', ...student1, form: formFor('same.JPG', 'jpg A') });
    assert.equal(first.status, 200);
    const bodyA = await first.json();
    assert.deepEqual(Object.keys(bodyA).sort(), ['fileId', 'message']);
    const second = await request('/api/files/upload', { method: 'POST', ...student1, form: formFor('same.JPG', 'jpg B') });
    assert.equal(second.status, 200);
    assert.equal((await second.json()).message, 'uploaded');
    const a = attachments.at(-2);
    const b = attachments.at(-1);
    storedA = a.stored_name;
    assert.notEqual(a.stored_name, b.stored_name);
    assert.match(a.stored_name, /^[0-9a-f-]{36}\.jpg$/);
    assert.equal(a.original_name, 'same.JPG');
    assert.doesNotMatch(JSON.stringify(bodyA), /[\\/]|uploads|destination|path|stored_name/);
    assert.equal((await request('/api/files/upload', { method: 'POST', ...student1, form: formFor('nope.txt', 'x', '0') })).status, 400);
    assert.equal((await request('/api/files/upload', { method: 'POST', ...student1, form: formFor('orphan.txt', 'x', '9999') })).status, 500);
    assert.equal((await fileCount()), attachments.length);
  });

  await t.test('R14-5/6/7 authorized download is attachment; IDs and traversal blocked', async () => {
    const ok = await request('/api/files/download?name=' + encodeURIComponent(storedA), { cookie: student1.cookie });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-disposition'), /^attachment;/i);
    assert.equal(Buffer.from(await ok.arrayBuffer()).toString(), 'jpg A');
    assert.equal((await request('/api/files/download?name=missing.txt', { cookie: student1.cookie })).status, 404);
    assert.equal((await request('/api/files/download?name=../../.env', { cookie: student1.cookie })).status, 404);
    assert.equal((await request('/api/files/download?name=x&name=y', { cookie: student1.cookie })).status, 400);
    // The project has public posts: another authenticated student may download.
    const student2 = await login('student2@school.test');
    const other = await request('/api/files/download?name=' + encodeURIComponent(storedA), { cookie: student2.cookie });
    assert.equal(other.status, 200);
    assert.match(other.headers.get('content-disposition'), /^attachment;/i);
    await other.arrayBuffer();
  });

  await t.test('R14-5 symbolic-link escape does not expose files outside uploads', async () => {
    const outside = path.join(sandbox, 'outside.txt');
    await fs.writeFile(outside, 'SECRET_OUTSIDE_UPLOADS');
    try {
      await fs.symlink(outside, path.join(sandbox, 'uploads', 'external-link.txt'));
    } catch (err) {
      if (['EPERM', 'ENOSYS', 'EACCES'].includes(err.code)) return t.diagnostic('symlinks unavailable on this machine');
      throw err;
    }
    attachments.push({ id: 1000, post_id: 4, user_id: 2, original_name: 'external-link.txt', stored_name: 'external-link.txt', mime_type: 'text/plain', size: 22 });
    const result = await request('/api/files/download?name=external-link.txt', { cookie: student1.cookie });
    assert.equal(result.status, 404);
    assert.doesNotMatch(await result.text(), /SECRET_OUTSIDE_UPLOADS/);
  });

  await t.test('R14-8/13-6 server errors never expose SQL, stack or paths', async () => {
    secretFailure = true;
    const response = await request('/api/files/download?name=' + encodeURIComponent(storedA), { cookie: student1.cookie });
    secretFailure = false;
    assert.equal(response.status, 500);
    const body = await response.text();
    assert.doesNotMatch(body, /SENSITIVE_SQL_FILE_PATH|\.env|stack|sql|\/server\//i);
    const health = await request('/api/health');
    assert.deepEqual(await health.json(), { ok: true });
  });
});
