import fs from "node:fs";
import path from "node:path";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "../src/db/pool.js";

const legacyDefaults = [
  ["admin@school.test", "c93ccd78b2076528346216b3b2f701e6"],
  ["student1@school.test", "2ddbd05acce1d3ffeb322e3a8ae65b23"],
  ["student2@school.test", "2ddbd05acce1d3ffeb322e3a8ae65b23"],
] as const;

async function main() {
  const schema = fs.readFileSync(path.join(process.cwd(), "..", "db", "schema.sql"), "utf8");
  const seeds = new Map(Array.from(
    schema.matchAll(/\('([^']+@school\.test)',\s*'(\$2b\$12\$[./A-Za-z0-9]{53})',/g),
    match => [match[1], match[2]]
  ));
  if (legacyDefaults.some(([email]) => !seeds.has(email))) {
    throw new Error("schema.sql에서 기본 계정의 bcrypt 해시를 찾지 못했습니다.");
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    let changed = 0;
    for (const [email, oldHash] of legacyDefaults) {
      const [result] = await connection.execute<ResultSetHeader>(
        "UPDATE users SET password_hash=? WHERE BINARY email=? AND BINARY password_hash=?",
        [seeds.get(email)!, email, oldHash]
      );
      changed += result.affectedRows;
    }
    const [rows] = await connection.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS count FROM users WHERE password_hash REGEXP '^[0-9a-fA-F]{32}$'"
    );
    await connection.commit();
    console.log(`기존 기본 계정 ${changed}개를 갱신했습니다. 글, 댓글, 첨부파일은 변경하지 않았습니다.`);
    if (Number(rows[0]?.count) > 0) {
      console.log(`이전 해시가 남은 계정 ${rows[0].count}개는 이 스크립트의 자동 갱신 대상이 아닙니다.`);
    }
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

main().catch((error: unknown) => {
  console.error("11주차 기본 계정 갱신 실패:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}).finally(() => pool.end());
