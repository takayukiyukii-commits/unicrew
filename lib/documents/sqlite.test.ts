// @vitest-environment node
import initSqlJs, { type SqlJsStatic } from "sql.js";
import { beforeAll, expect, it } from "vitest";
import { documentType } from "./format";
import { readerError } from "./reader";
import { databaseReader, readDatabase } from "./sqlite";

let sql: SqlJsStatic;
beforeAll(async () => { sql = await initSqlJs(); });

it("SQLiteの3つの拡張子に限り、ファイルの先頭も確かめる", () => {
  for (const ext of ["db", "SQLITE", "sQLite3"]) expect(documentType("a.b." + ext)).toBe("sqlite");
  for (const name of ["db", "a.db-wal", "a.sql", "b.sqlite3-shm"]) expect(documentType(name)).toBeNull();
  for (const size of [0, 128]) expect(() => readDatabase(sql, new ArrayBuffer(size))).toThrow("REVIEW_FILE");
  expect(readerError(Error("database-too-many-tables"), "sqlite")).toBe("fileLimits.sqlite");
});

it("原本の写しを読み取り専用にし、計算式やビューを使わない", () => {
  const db = new sql.Database();
  db.run(`CREATE TABLE "A ""旅""" ("列 ""一""" INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, size INT AS (length(name)));
    INSERT INTO "A ""旅""" (name) VALUES ('冬');
    CREATE VIEW v AS SELECT * FROM "A ""旅""";`);
  const bytes = db.export().slice().buffer;
  db.close();
  const copy = bytes.slice(0);
  const opened = readDatabase(sql, bytes);
  expect(opened.index.items).toEqual([{ name: 'A "旅"', count: 1 }]);
  expect(opened.read(0, 0)).toMatchObject({ columns: ['列 "一"', "name"], rows: [["1", "冬"]], clipped: true });
  opened.close();
  expect(Buffer.compare(Buffer.from(bytes), Buffer.from(copy))).toBe(0);
});

it("照会後の書き込みも拒否し、元の定義を信頼しない", () => {
  const db = new sql.Database();
  db.run("CREATE TABLE t(a TEXT)");
  const session = databaseReader(db);
  expect(session.read(0, 0).rows).toEqual([]);
  expect(db.exec("PRAGMA trusted_schema")[0].values[0][0]).toBe(0);
  expect(() => db.run("INSERT INTO t VALUES ('winter')")).toThrow();
  session.close();
});

it("兼用の表でも数の桁と欠損を保ち、画像は大きさだけ、長い文字は末尾を明記する", () => {
  const db = new sql.Database();
  const text = "𠮷".repeat(1024);
  db.run("CREATE TABLE data(a,b,c,d,e,f)");
  db.run("INSERT INTO data VALUES (9223372036854775807,NULL,X'0001',X'20',?,?)", [text, text + "春"]);
  const session = databaseReader(db);
  expect(session.read(0, 0)).toMatchObject({
    rows: [["9223372036854775807", "NULL", "[blob: 2 bytes]", "[blob: 1 byte]", text, text + "…"]], clipped: true,
  });
  session.close();
});

it("途中で途切れる文字を全文のように表示しない", () => {
  const db = new sql.Database();
  db.run("CREATE TABLE t(v); INSERT INTO t VALUES('A' || char(0) || 'B')");
  const session = databaseReader(db);
  expect(session.read(0, 0).rows).toEqual([["[text: 3 bytes]"]]);
  session.close();
});

it("表示の上限より先の行・列や、指定していないページは読まない", () => {
  const db = new sql.Database();
  db.run(`CREATE TABLE wide (${Array.from({ length: 51 }, (_, n) => "c" + n).join(",")});
    WITH RECURSIVE cnt(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM cnt WHERE n<501)
    INSERT INTO wide(c0) SELECT n FROM cnt;`);
  const session = databaseReader(db);
  const last = session.read(0, 9);
  expect(last).toMatchObject({ total: 501, pageSize: 50, clipped: true });
  expect(last.columns).toHaveLength(50);
  expect(last.rows).toHaveLength(50);
  expect(last.rows[49][0]).toBe("500");
  for (const i of [1, 0.1, -1, NaN]) expect(() => session.read(i, 0)).toThrow();
  for (const i of [10, 0.1, -1, NaN]) expect(() => session.read(0, i)).toThrow();
  session.close();
});

it("100表までは開き、超えた場合は件数を案内する", () => {
  const db = new sql.Database();
  db.run(Array.from({ length: 100 }, (_, n) => "CREATE TABLE t" + n + "(v);").join("\n"));
  const copy = db.export().slice().buffer;
  const session = readDatabase(sql, copy);
  expect(session.index.items).toHaveLength(100);
  session.close();
  db.run("CREATE TABLE extra (v)");
  expect(() => databaseReader(db)).toThrow("database-too-many-tables");
  db.close();
});
