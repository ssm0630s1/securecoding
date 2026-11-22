const assert = require("node:assert/strict");
const { readFile, mkdtemp, readdir, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { once } = require("node:events");
const { test } = require("node:test");
const bcrypt = require("bcrypt");
const express = require("express");
const session = require("express-session");
const { pool } = require("../dist/db/pool.js");

test("week 11: account, login and authentication requirements", async (t) => {
  const cwd = process.cwd();
  const schema = await readFile(join(cwd, "..", "db", "schema.sql"), "utf8");
  const sandbox = await mkdtemp(join(tmpdir(), "secure-board-week11-"));
  process.chdir(sandbox);
  const seedAccounts = Array.from(
    schema.matchAll(/\('([^']+@school\.test)',\s*'(\$2b\$12\$[./A-Za-z0-9]{53})',\s*'([^']+)',\s*'(ADMIN|USER)'\)/g),
    ([, email, password_hash, name, role], i) => ({ id: i + 1, email, password_hash, name, role })
  );
  const users = new Map(seedAccounts.map(user => [user.email, user]));
  const statements = [];
  const execute = pool.execute;
  pool.execute = async (sql, values) => {
    statements.push({ sql, values });
    if (sql.startsWith("INSERT INTO users")) {
      const [email, password_hash, name] = values;
      users.set(email.toLowerCase(), { id: 10 + users.size, email, name, password_hash, role: "USER" });
      return [{ insertId: 20 }];
    }
    if (sql.includes("FROM users WHERE email=?")) {
      const user = users.get(values[0]);
      return [user ? [user] : []];
    }
    if (sql.startsWith("INSERT INTO posts")) return [{ insertId: 12 }];
    if (sql.includes("WHERE p.id=")) return [[{ id: values[0], title: "테스트" }]];
    if (sql.startsWith("SELECT user_id FROM posts WHERE id=")) return [[{ user_id: 2 }]];
    if (sql.startsWith("SELECT user_id FROM comments WHERE id=")) return [[{ user_id: 2 }]];
    return [[]];
  };

  const app = express();
  app.use(express.json());
  app.use(session({ secret: "local-week11-test-fixture", resave: false, saveUninitialized: false }));
  app.use("/api/auth", require("../dist/routes/auth.js").authRouter);
  app.use("/api/posts/:postId/comments", require("../dist/routes/comments.js").commentRouter);
  app.use("/api/posts", require("../dist/routes/posts.js").postRouter);
  app.use("/api/files", require("../dist/routes/files.js").fileRouter);

  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    pool.execute = execute;
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    process.chdir(cwd);
    await rm(sandbox, { recursive: true, force: true });
  });
  await once(server, "listening");

  const base = "http://127.0.0.1:" + server.address().port + "/api";
  function request(method, path, data, cookie) {
    const headers = cookie ? { cookie } : {};
    const body = data instanceof FormData ? data : data === undefined ? undefined : JSON.stringify(data);
    if (typeof body === "string") headers["content-type"] = "application/json";
    return fetch(base + path, { method, headers, body });
  }
  const login = (email, password) => request("POST", "/auth/login", { email, password });
  const generic = { message: "이메일 또는 비밀번호가 올바르지 않습니다" };

  await t.test("registration rejects 7 characters, stores an 8-character password as bcrypt", async () => {
    const email = "test@example.test";
    const name = "테스트";
    assert.equal((await request("POST", "/auth/register", { email, name, password: "1234567" })).status, 400);
    assert.equal(users.has(email), false);
    assert.equal((await request("POST", "/auth/register", { email, name, password: "12345678" })).status, 200);
    const hash = users.get(email).password_hash;
    assert.match(hash, /^\$2b\$12\$/);
    assert.equal(await bcrypt.compare("12345678", hash), true);
    const response = await login(email, "12345678");
    assert.equal(response.status, 200);
    assert.deepEqual(Object.keys(await response.json()).sort(), ["email", "id", "name", "role"]);
  });

  await t.test("long passwords are not silently truncated", async () => {
    const { hashPassword, verifyPassword } = require("../dist/auth/password.js");
    const prefix = "가".repeat(24);
    const hash = await hashPassword(prefix + "first");
    assert.equal(await verifyPassword(prefix + "first", hash), true);
    assert.equal(await verifyPassword(prefix + "different", hash), false);
  });

  await t.test("all three reset seeds work and have independent salts", async () => {
    assert.equal(seedAccounts.length, 3);
    assert.equal(new Set(seedAccounts.map(user => user.password_hash)).size, 3);
    for (const account of seedAccounts) {
      const password = account.role === "ADMIN" ? "admin1234" : "student1234";
      const response = await login(account.email, password);
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.email, account.email);
      assert.equal(result.role, account.role);
      assert.equal("password_hash" in result, false);
      assert.equal(response.headers.get("set-cookie").includes(account.password_hash), false);
    }
  });

  await t.test("wrong password and nonexistent email return the same 401 body", async () => {
    for (const email of ["student1@school.test", "unknown@example.test"]) {
      const response = await login(email, "wrong");
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), generic);
    }
    assert.equal((await login("student1@school.test", "student1234")).status, 200);
  });

  await t.test("5th failure is 401, next is 429, the lock lasts 5 minutes, and success clears failures", async () => {
    let now = Date.now();
    const realNow = Date.now;
    Date.now = () => now;
    try {
      for (let i = 0; i < 5; i++) {
        const r = await login(i % 2 ? " STUDENT1@SCHOOL.TEST " : "student1@school.test", "wrong");
        assert.equal(r.status, 401);
        assert.deepEqual(await r.json(), generic);
      }
      const blocked = await login("student1@school.test", "student1234");
      assert.equal(blocked.status, 429);
      assert.equal(blocked.headers.get("retry-after"), "300");
      assert.equal((await login("student2@school.test", "student1234")).status, 200);
      now += 299_999;
      assert.equal((await login("student1@school.test", "student1234")).status, 429);
      now += 1;
      assert.equal((await login("student1@school.test", "student1234")).status, 200);
      for (let i = 0; i < 4; i++) assert.equal((await login("student1@school.test", "wrong")).status, 401);
      assert.equal((await login("student1@school.test", "student1234")).status, 200);
      assert.equal((await login("student1@school.test", "wrong")).status, 401);
      assert.equal((await login("student1@school.test", "student1234")).status, 200);
    } finally {
      Date.now = realNow;
    }
  });

  await t.test("simultaneous failures for a missing account cannot skip the lock", async () => {
    const responses = await Promise.all(
      Array.from({ length: 6 }, () => login("missing-concurrent@example.test", "wrong"))
    );
    assert.deepEqual(responses.map(response => response.status).sort(), [401, 401, 401, 401, 401, 429]);
  });

  await t.test("six unauthenticated mutations return 401 before writes, and a real session restores them", async () => {
    const upload = () => {
      const form = new FormData();
      form.append("postId", "4");
      form.append("file", new Blob(["test"], { type: "text/plain" }), "week11-test.txt");
      return form;
    };
    const post = { title: "제목", content: "본문" };
    const routes = [
      ["POST", "/posts", () => post],
      ["PUT", "/posts/4", () => post],
      ["DELETE", "/posts/4", () => undefined],
      ["POST", "/posts/4/comments", () => ({ content: "댓글" })],
      ["DELETE", "/posts/4/comments/2", () => undefined],
      ["POST", "/files/upload", upload],
    ];
    const before = statements.length;
    for (const [method, path, data] of routes) {
      const result = await request(method, path, data());
      assert.equal(result.status, 401, method + " " + path);
    }
    assert.equal(statements.length, before);
    assert.deepEqual(await readdir(join(sandbox, "uploads")), []);
    assert.equal((await request("GET", "/posts")).status, 200);
    assert.equal((await request("GET", "/posts/4")).status, 200);
    assert.equal((await request("GET", "/posts/4/comments")).status, 200);

    const response = await login("student1@school.test", "student1234");
    assert.equal(response.status, 200);
    const cookie = response.headers.getSetCookie().find(value => value.startsWith("connect.sid=")).split(";")[0];
    assert.equal((await request("GET", "/auth/me", undefined, cookie)).status, 200);
    for (const [method, path, data] of routes) {
      assert.equal((await request(method, path, data(), cookie)).status, 200, method + " " + path);
    }
    assert.equal((await readdir(join(sandbox, "uploads"))).length, 1);
    assert.equal((await request("POST", "/posts", { title: [], content: "본문" }, cookie)).status, 400);
    assert.equal((await request("POST", "/auth/logout", undefined, cookie)).status, 200);
    assert.equal((await request("POST", "/posts", post, cookie)).status, 401);
  });
});
