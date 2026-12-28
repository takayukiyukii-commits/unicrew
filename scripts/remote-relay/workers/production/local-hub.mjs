// 結合試験用。実際の鍵、接続先、ファイルを受け付けない。標準入力を閉じたら終了する。
import { createInterface } from "node:readline";
import { localRelay } from "./local-fixture.mjs";

let relay;
try {
  if (!process.env.UC_WRANGLER || process.argv.length !== 2) throw new Error();
  relay = await localRelay(40, { loopback: true, budget: 1_000_000 });
  console.log("手元の中継", relay.origin, "終了は quit");
  for await (const line of createInterface({ input: process.stdin })) if (line === "quit") break;
} catch {
  console.error("手元の中継を起動できません。UC_WRANGLER を確認してください。");
  process.exitCode = 1;
} finally {
  await relay?.dispose();
}
