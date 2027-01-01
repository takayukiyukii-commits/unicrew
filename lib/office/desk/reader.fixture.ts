// 端末の画面と同じ読み方。いちばん新しい所から、最初の1通までさかのぼる。
import { expect } from "vitest";
import type { ChatHead, ChatRow, Table } from "../../remote/desk/contract";
import type { deskFixture } from "./desk.fixture";

type Fixture = Pick<ReturnType<typeof deskFixture>, "desk">;
export const chat = ({ desk }: Fixture, id: string, limit = 40) => desk.table({ ch: "chat", id, limit }) as Table<ChatHead, ChatRow>;

export async function everyRow(f: Fixture, id: string, step = 40) {
  const now = chat(f, id, step);
  let { order } = now, { older } = now.head, rows = now.rows;
  while (older) {
    const found = await f.desk.read("chat.older", { id, before: order[0], limit: step }, () => true) as { data: { order: string[]; rows: Record<string, ChatRow>; older: boolean } };
    expect(found.data.order.length).toBeGreaterThan(0);
    order = [...found.data.order, ...order];
    rows = { ...found.data.rows, ...rows };
    ({ older } = found.data);
  }
  expect(new Set(order).size).toBe(order.length);
  return order.map((key) => rows[key]);
}
export const said = (rows: ChatRow[]) => rows.filter((row) => row.kind === "me" || row.kind === "say") as Extract<ChatRow, { kind: "me" | "say" }>[];
