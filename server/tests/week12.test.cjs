const assert = require('node:assert/strict');
const { test } = require('node:test');
const { once } = require('node:events');
const express = require('express');
const { pool } = require('../dist/db/pool.js');

// No MySQL connection, real Express routes and middleware with a local mock DB.
// Ids mirror the seed: ADMIN=1, student1=2, student2=3.
test('week 12: ownership, session-based admin checks, safe user response', async (t) => {
  const accounts = [
    { id: 1, email: 'admin@school.test', name: '관리자', role: 'ADMIN', password_hash: 'should-never-leak' },
    { id: 2, email: 'student1@school.test', name: '학생1', role: 'USER', password_hash: 'should-never-leak' },
    { id: 3, email: 'student2@school.test', name: '학생2', role: 'USER', password_hash: 'should-never-leak' }
  ];
  const posts = new Map([
    [1, { id: 1, user_id: 2, title: '학생1 글', content: '본문' }],
    [2, { id: 2, user_id: 3, title: '학생2 글', content: '본문' }],
    [3, { id: 3, user_id: 2, title: '세 번째 글', content: '본문' }]
  ]);
  const comments = new Map([
    [1, { id: 1, user_id: 2, post_id: 1 }],
    [2, { id: 2, user_id: 3, post_id: 1 }]
  ]);
  const calls = [];
  let nextPostId = 10;
  const originalExecute = pool.execute;
  pool.execute = async (sql, values = []) => {
    calls.push({ sql, values });
    if (sql.startsWith('SELECT user_id FROM posts WHERE id=')) {
      const post = posts.get(values[0]);
      return [post ? [{ user_id: post.user_id }] : []];
    }
    if (sql.startsWith('SELECT user_id FROM comments WHERE id=')) {
      const comment = comments.get(values[0]);
      return [comment && comment.post_id === values[1] ? [{ user_id: comment.user_id }] : []];
    }
    if (sql.startsWith('SELECT id, email, name, role FROM users')) {
      return [accounts.map(({ id, email, name, role }) => ({ id, email, name, role }))];
    }
    if (sql.startsWith('UPDATE users SET role=')) {
      const user = accounts.find(a => a.id === values[1]);
      if (user) user.role = values[0];
      return [{ affectedRows: user ? 1 : 0 }];
    }
    if (sql.startsWith('INSERT INTO posts')) {
      const id = nextPostId++;
      posts.set(id, { id, user_id: values[0], title: values[1], content: values[2] });
      return [{ insertId: id }];
    }
    if (sql.startsWith('UPDATE posts')) {
      const post = posts.get(values[2]);
      if (post) { post.title = values[0]; post.content = values[1]; }
      return [{ affectedRows: post ? 1 : 0 }];
    }
    if (sql.startsWith('DELETE FROM posts')) {
      return [{ affectedRows: posts.delete(values[0]) ? 1 : 0 }];
    }
    if (sql.startsWith('DELETE FROM comments')) {
      const comment = comments.get(values[0]);
      if (comment && comment.post_id === values[1]) comments.delete(values[0]);
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('FROM posts p JOIN users')) {
      if (sql.includes('WHERE p.id=')) {
        const post = posts.get(values[0]);
        return [post ? [{ ...post, authorName: '작성자' }] : []];
      }
      return [[...posts.values()].map(p => ({ ...p, authorName: '작성자' }))];
    }
    if (sql.startsWith('SELECT id, original_name')) return [[]];
    if (sql.includes('FROM comments c JOIN users')) return [[]];
    throw new Error('Unhandled mock SQL: ' + sql);
  };

  const app = express();
  app.use(express.json());
  // Test-only session fixture: simulate each authenticated actor, not a production header.
  app.use((req, _res, next) => {
    const id = Number(req.headers['x-test-actor']);
    const actor = accounts.find(a => a.id === id);
    req.session = { user: actor ? { id: actor.id, email: actor.email, name: actor.name, role: actor.role } : undefined };
    next();
  });
  app.use('/api/posts/:postId/comments', require('../dist/routes/comments.js').commentRouter);
  app.use('/api/posts', require('../dist/routes/posts.js').postRouter);
  app.use('/api/admin', require('../dist/routes/admin.js').adminRouter);
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    pool.execute = originalExecute;
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;
  async function send(actor, method, path, data) {
    const headers = actor ? { 'x-test-actor': String(actor) } : {};
    if (data !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    let body;
    try { body = await response.json(); } catch { body = null; }
    return { status: response.status, body };
  }
  function writeCount() { return calls.filter(c => /^(UPDATE|DELETE|INSERT)/.test(c.sql)).length; }
  const validPost = { title: '안전한 제목', content: '본문' };

  await t.test('R12-1: only author and admin may update/delete posts', async () => {
    assert.equal((await send(2, 'PUT', '/posts/1', validPost)).status, 200);
    const before = writeCount();
    assert.equal((await send(2, 'PUT', '/posts/2', validPost)).status, 403);
    assert.equal((await send(2, 'DELETE', '/posts/2')).status, 403);
    assert.equal(writeCount(), before, 'forbidden requests must never write');
    assert.equal((await send(1, 'PUT', '/posts/2', validPost)).status, 200);
    assert.equal((await send(1, 'DELETE', '/posts/2')).status, 200);
    assert.equal((await send(2, 'PUT', '/posts/999', validPost)).status, 404);
    assert.equal((await send(2, 'DELETE', '/posts/999')).status, 404);
    assert.equal((await send(2, 'DELETE', '/posts/3')).status, 200);
    assert.equal((await send(null, 'PUT', '/posts/1', validPost)).status, 401);
    assert.equal((await send(null, 'DELETE', '/posts/1')).status, 401);
  });

  await t.test('R12-1: comment owner, administrator, parent post binding', async () => {
    assert.equal((await send(2, 'DELETE', '/posts/1/comments/1')).status, 200);
    const before = writeCount();
    assert.equal((await send(2, 'DELETE', '/posts/1/comments/2')).status, 403);
    assert.equal(writeCount(), before);
    assert.equal((await send(1, 'DELETE', '/posts/999/comments/2')).status, 404);
    assert.equal((await send(1, 'DELETE', '/posts/1/comments/2')).status, 200);
    assert.equal((await send(1, 'DELETE', '/posts/1/comments/2')).status, 404);
    assert.equal((await send(null, 'DELETE', '/posts/1/comments/1')).status, 401);
  });

  await t.test('R12-2: forged userId ignored for post creation', async () => {
    const response = await send(2, 'POST', '/posts', { ...validPost, userId: 3 });
    assert.equal(response.status, 200);
    assert.equal(posts.get(response.body.id).user_id, 2);
    assert.equal((await send(2, 'POST', '/posts', { ...validPost, userId: 'evil' })).status, 200);
    assert.equal(posts.get(nextPostId - 1).user_id, 2);
    assert.equal((await send(null, 'POST', '/posts', { ...validPost, userId: 2 })).status, 401);
  });

  await t.test('R12-3/4/5/6: admin endpoints use session, never query/body role', async () => {
    assert.equal((await send(null, 'GET', '/admin/users?role=ADMIN')).status, 401);
    assert.equal((await send(2, 'GET', '/admin/users?role=ADMIN')).status, 403);
    assert.equal((await send(2, 'GET', '/admin/users')).status, 403);
    const before = writeCount();
    assert.equal((await send(2, 'POST', '/admin/users/2/role', { role: 'ADMIN' })).status, 403);
    assert.equal(writeCount(), before);
    assert.equal((await send(null, 'POST', '/admin/users/2/role', { role: 'ADMIN' })).status, 401);
    const adminResult = await send(1, 'GET', '/admin/users?role=USER');
    assert.equal(adminResult.status, 200);
    assert.equal(adminResult.body.length, 3);
    for (const user of adminResult.body) {
      assert.deepEqual(Object.keys(user).sort(), ['email', 'id', 'name', 'role']);
      assert.equal('password_hash' in user, false);
    }
    assert.equal((await send(1, 'POST', '/admin/users/3/role', { role: 'USER' })).status, 200);
    assert.equal((await send(1, 'POST', '/admin/users/3/role', { role: 'ROOT' })).status, 400);
    assert.equal((await send(1, 'POST', '/admin/users/0/role', { role: 'ADMIN' })).status, 400);
    assert.equal((await send(1, 'GET', '/posts/1')).status, 200);
    assert.equal((await send(null, 'GET', '/posts/1')).status, 200);
  });
});
