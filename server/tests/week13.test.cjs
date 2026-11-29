const assert = require('node:assert/strict');
const { test } = require('node:test');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

// Integration tests use the real Express session middleware and route stack,
// but replace MySQL operations with an in-memory test fixture.
test('week 13: session lifecycle, CSRF, privacy, configuration', async (t) => {
  process.env.SESSION_SECRET = 'week13-test-secret-not-for-production-123456789';
  process.env.DB_PASSWORD = 'test-only-not-a-real-database-password';
  process.env.NODE_ENV = 'test';
  const { createApp } = require('../dist/app.js');
  const { pool } = require('../dist/db/pool.js');
  const { hashPassword } = require('../dist/auth/password.js');
  const validPassword = 'student1234';
  const student = { id: 2, email: 'student1@school.test', name: '학생1', role: 'USER', password_hash: await hashPassword(validPassword) };
  const posts = new Map([[4, { id: 4, user_id: 2, title: '기존 게시물', content: '본문' }]]);
  let nextPostId = 10;
  let throwSecret = false;
  const secretText = 'DB_SECRET_PASSWORD_MUST_NOT_APPEAR';
  const originalExecute = pool.execute;
  pool.execute = async (sql, values = []) => {
    if (throwSecret && sql.includes('FROM posts p JOIN users')) throw new Error(secretText + ' SQL SELECT * FROM secret');
    if (sql.startsWith('SELECT id, email, name, role, password_hash FROM users WHERE')) {
      return [[student].filter(user => user.email === values[0])];
    }
    if (sql.startsWith('INSERT INTO posts')) {
      const id = nextPostId++;
      posts.set(id, { id, user_id: values[0], title: values[1], content: values[2] });
      return [{ insertId: id }];
    }
    if (sql.includes('FROM posts p JOIN users')) {
      if (sql.includes('WHERE p.id=')) {
        return [[posts.get(values[0])].filter(Boolean)];
      }
      return [[...posts.values()]];
    }
    if (sql.startsWith('SELECT id, original_name, stored_name, size')) return [[]];
    if (sql.startsWith('SELECT user_id FROM posts WHERE id=')) {
      const post = posts.get(values[0]);
      return [post ? [{ user_id: post.user_id }] : []];
    }
    if (sql.startsWith('UPDATE posts SET')) {
      const post = posts.get(values[2]);
      if (post) Object.assign(post, { title: values[0], content: values[1] });
      return [{ affectedRows: post ? 1 : 0 }];
    }
    if (sql.startsWith('DELETE FROM posts WHERE')) return [{ affectedRows: posts.delete(values[0]) ? 1 : 0 }];
    if (sql.startsWith('SELECT id, email, name, role FROM users')) return [[student]];
    throw new Error('Unhandled test-only query');
  };

  const observed = [];
  const oldInfo = console.info;
  const oldError = console.error;
  console.info = (...args) => observed.push(args.join(' '));
  console.error = (...args) => observed.push(args.join(' '));
  const server = createApp().listen(0, '127.0.0.1');
  t.after(async () => {
    pool.execute = originalExecute;
    console.info = oldInfo;
    console.error = oldError;
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  });
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;

  function cookieFrom(response) {
    const setCookies = response.headers.getSetCookie();
    const sessionCookie = setCookies.find(value => value.startsWith('connect.sid='));
    return sessionCookie && sessionCookie.split(';')[0];
  }
  async function send(path, method = 'GET', cookie, csrf, data) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (csrf !== undefined) headers['X-CSRF-Token'] = csrf;
    if (data !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(url + path, { method, headers, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    const text = await response.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: response.status, body, response, cookie: cookieFrom(response) };
  }
  async function csrfFor(cookie) {
    const res = await send('/api/auth/csrf', 'GET', cookie);
    assert.equal(res.status, 200);
    assert.match(res.body.csrfToken, /^[a-f0-9]{64}$/);
    assert.equal(res.response.headers.get('cache-control'), 'no-store');
    return { token: res.body.csrfToken, cookie: res.cookie ?? cookie };
  }

  let initialCookie;
  let loginCookie;
  let oldToken;
  let newToken;
  await t.test('R13-8 health only reports ok=true', async () => {
    const res = await send('/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });
  });
  await t.test('R13-3/4/5 anonymous session & CSRF for login', async () => {
    let seed = await csrfFor();
    initialCookie = seed.cookie;
    oldToken = seed.token;
    assert.ok(initialCookie);
    const rawCookie = (await send('/api/auth/csrf', 'GET', initialCookie)).response.headers.get('set-cookie');
    // Whether an unchanged session sends another Set-Cookie is up to express-session.
    if (rawCookie) assert.equal(rawCookie.includes('lastLoginUser='), false);
    const registrationWithoutToken = await send('/api/auth/register', 'POST', initialCookie, undefined,
      { email: 'new@school.test', password: '12345678', name: '새 사용자' });
    assert.equal(registrationWithoutToken.status, 403);
    const loginWithoutToken = await send('/api/auth/login', 'POST', initialCookie, undefined,
      { email: student.email, password: validPassword });
    assert.equal(loginWithoutToken.status, 403);
    const badToken = await send('/api/auth/login', 'POST', initialCookie, '0'.repeat(64),
      { email: student.email, password: validPassword });
    assert.equal(badToken.status, 403);
  });
  await t.test('R13-1 session ID rotates on login; old session denied', async () => {
    const login = await send('/api/auth/login', 'POST', initialCookie, oldToken,
      { email: student.email, password: validPassword });
    assert.equal(login.status, 200);
    loginCookie = login.cookie;
    assert.ok(loginCookie);
    assert.notEqual(loginCookie, initialCookie, 'session ID must rotate');
    assert.equal((await send('/api/auth/me', 'GET', initialCookie)).status, 401);
    assert.equal((await send('/api/auth/me', 'GET', loginCookie)).status, 200);
    const newHeader = login.response.headers.getSetCookie().find(x => x.startsWith('connect.sid='));
    assert.match(newHeader, /HttpOnly/);
    assert.match(newHeader, /SameSite=Lax/i);
    assert.equal(login.response.headers.getSetCookie().some(c => c.startsWith('lastLoginUser=' ) && !/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c)), false);
  });
  await t.test('R13-5 token is rotated; missing/wrong tokens are 403 before DB write', async () => {
    const before = posts.size;
    const content = { title: '새 게시물', content: '내용' };
    assert.equal((await send('/api/posts', 'POST', loginCookie, undefined, content)).status, 403);
    assert.equal((await send('/api/posts', 'POST', loginCookie, oldToken, content)).status, 403);
    assert.equal(posts.size, before);
    const refreshed = await csrfFor(loginCookie);
    newToken = refreshed.token;
    assert.notEqual(newToken, oldToken);
    assert.equal((await send('/api/posts', 'POST', loginCookie, 'a'.repeat(64), content)).status, 403);
    assert.equal((await send('/api/posts/4', 'PUT', loginCookie, undefined, content)).status, 403);
    assert.equal((await send('/api/posts/4', 'DELETE', loginCookie, undefined)).status, 403);
    assert.equal((await send('/api/files/upload', 'POST', loginCookie, undefined)).status, 403);
    assert.equal(posts.size, before);
    const valid = await send('/api/posts', 'POST', loginCookie, newToken, content);
    assert.equal(valid.status, 200);
    assert.equal(posts.get(valid.body.id).user_id, student.id);
    assert.equal((await send('/api/posts?q=', 'GET', loginCookie)).status, 200);
    assert.equal((await send('/api/posts', 'POST', undefined, undefined, content)).status, 401);
  });
  await t.test('R13-6/7 errors and logs do not expose internals or secrets', async () => {
    throwSecret = true;
    const r = await send('/api/posts?q=');
    throwSecret = false;
    assert.equal(r.status, 500);
    assert.deepEqual(r.body, { message: 'Internal server error' });
    assert.equal(JSON.stringify(r.body).includes(secretText), false);
    const logText = observed.join('\n');
    for (const forbidden of [secretText, validPassword, oldToken, newToken, initialCookie, loginCookie]) {
      assert.equal(logText.includes(forbidden), false);
    }
  });
  await t.test('R13-2 server session and cookie are destroyed on logout', async () => {
    const logout = await send('/api/auth/logout', 'POST', loginCookie, newToken);
    assert.equal(logout.status, 200);
    const cleared = logout.response.headers.getSetCookie().find(x => x.startsWith('connect.sid='));
    assert.ok(cleared && /Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(cleared));
    assert.equal((await send('/api/auth/me', 'GET', loginCookie)).status, 401);
    assert.equal((await send('/api/posts', 'POST', loginCookie, newToken, { title: '불가', content: '불가' })).status, 401);
    assert.equal((await send('/api/auth/logout', 'POST')).status, 401);
  });
  await t.test('R13-9 missing required environment prevents startup', () => {
    const saveSecret = process.env.SESSION_SECRET;
    const saveDb = process.env.DB_PASSWORD;
    try {
      delete process.env.SESSION_SECRET;
      assert.throws(() => createApp(), /Required configuration missing/);
      process.env.SESSION_SECRET = saveSecret;
      delete process.env.DB_PASSWORD;
      assert.throws(() => createApp(), /Required configuration missing/);
    } finally {
      process.env.SESSION_SECRET = saveSecret;
      process.env.DB_PASSWORD = saveDb;
    }
  });
  await t.test('client mutation and upload helpers fetch and forward X-CSRF-Token', () => {
    const source = readFileSync(resolve(__dirname, '../../client/src/api.ts'), 'utf8');
    assert.match(source, /\/api\/auth\/csrf/);
    assert.match(source, /X-CSRF-Token/);
    assert.match(source, /await csrfHeaders\(\)/);
  });
});
