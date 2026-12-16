// T3 Code 64fe9a63 apps/web/src/components/files/binaryPreview.worker.ts のSQLiteの読込とページ移動。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import type { Database, SqlJsStatic } from "sql.js";
import { TABLE_COLUMNS, TABLE_ROWS } from "../table-copy";
import type { ReaderGrid } from "./reader";

const PAGE_SIZE = 50;
const MAX_CELL = 1024;
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

function tableNames(database: Database) {
  const list = database.exec("PRAGMA main.table_list")[0]?.values ?? [];
  // 全文検索用の部品がない環境では、SQLiteが補助表も通常の表として返す。
  const virtual = new Set(list.filter((r) => r[2] === "virtual").map((r) => String(r[1]).toLowerCase()));
  const names: string[] = [];
  for (const [schema, id, type] of list) {
    const name = String(id);
    if (schema !== "main" || type !== "table" || /^sqlite_/i.test(name)) continue;
    const shadow = name.match(/^(.+)_(?:data|idx|content|docsize|config|segments|segdir|stat|node|rowid|parent)$/is);
    if (shadow && virtual.has(shadow[1].toLowerCase())) continue;
    if (name.length > MAX_CELL) throw Error("database-too-large");
    if (names.length === 100) throw Error("database-too-many-tables");
    names.push(name);
  }
  return names.sort();
}

function fieldExpression(column: string) {
  const field = quote(column);
  // 数値は文字にしてから渡し、64ビット整数の桁落ちを避ける。バイナリーは長さだけ。
  return `CASE WHEN typeof(${field}) = 'blob' THEN '[blob: ' || length(${field}) ||
    CASE length(${field}) WHEN 1 THEN ' byte]' ELSE ' bytes]' END
    WHEN typeof(${field}) = 'text' AND instr(${field}, char(0)) > 0
      THEN '[text: ' || length(CAST(${field} AS BLOB)) || ' bytes]'
    ELSE substr(CAST(${field} AS TEXT), 1, ${MAX_CELL + 1}) END`;
}

export function databaseReader(database: Database) {
  database.run("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;");
  const tables = tableNames(database).map((name) => ({
    name,
    count: Number(database.exec(`SELECT count(*) FROM main.${quote(name)}`)[0].values[0][0]),
  }));
  function read(index: number, page: number): ReaderGrid {
    const table = tables[index];
    if (!Number.isSafeInteger(index) || !table || !Number.isSafeInteger(page) || page < 0 ||
      page * PAGE_SIZE >= Math.max(1, Math.min(TABLE_ROWS, table.count))) throw Error("REVIEW_FILE");
    const target = quote(table.name);
    // 非表示列と、表示時に計算が必要な列を除く。表名と列名は一覧から取得したものに限る。
    const fields = database.exec(`PRAGMA main.table_xinfo(${target})`)[0]?.values ?? [];
    const actual = fields.filter((r) => r[6] === 0);
    const columns = actual.slice(0, TABLE_COLUMNS).map((r) => String(r[1]));
    if (!columns.length || columns.some((name) => name.length > MAX_CELL)) throw Error("database-too-large");
    const values = database.exec(
      `SELECT ${columns.map(fieldExpression).join(",")} FROM main.${target} LIMIT ${PAGE_SIZE} OFFSET ${page * PAGE_SIZE}`,
    )[0]?.values ?? [];
    let clipped = fields.length > columns.length || table.count > TABLE_ROWS;
    const rows = values.map((row) => row.map((cell) => {
      const value = cell === null ? "NULL" : String(cell);
      if (value.length <= MAX_CELL) return value;
      const chars = Array.from(value);
      if (chars.length <= MAX_CELL) return value;
      clipped = true;
      return chars.slice(0, MAX_CELL).join("") + "…";
    }));
    return { type: "grid", columns, rows, clipped, total: table.count, pageSize: PAGE_SIZE };
  }
  return { index: { items: tables }, read, close: () => database.close() };
}

// 元のファイル名も作業フォルダも使わず、選んだデータの写しだけを開く。
export function readDatabase(sql: SqlJsStatic, file: ArrayBuffer) {
  if (file.byteLength > 50 * 1024 * 1024) throw Error("database-too-large");
  const bytes = new Uint8Array(file);
  if (file.byteLength < 100 || new TextDecoder().decode(bytes.subarray(0, 16)) !== "SQLite format 3\0") {
    throw Error("REVIEW_FILE");
  }
  const database = new sql.Database(bytes);
  try { return databaseReader(database); }
  catch (error) { database.close(); throw error; }
}
