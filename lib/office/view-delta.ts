// スマホの通信量を減らす。相手が前回の表示を持っているときは、変わった所だけを返す。
// 受け側は UNIHUB の src/app/connect/unicrew/view-delta.ts。形を変えるときは両方を直す。
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

type Line = { name:string; text:string };
export type Snapshot = { ok:true; stamp:string; lines:Line[] } & Record<string,unknown>;
export type Sent = { mark:string; view:Snapshot };
const own = ["ok","stamp","lines"];

export function remember(view:Snapshot):Sent {
  // undefined の項目は送られないので、数える前に落とす。
  const plain = JSON.parse(JSON.stringify(view)) as Snapshot;
  return { mark:bytesToHex(sha256(utf8ToBytes(JSON.stringify(plain)))).slice(0,32), view:plain };
}

// 前の一覧の skip 件目から keep 件が、新しい一覧の先頭と同じ。残りだけを送る。
function overlap(before:Line[], after:Line[]) {
  let best = { skip:0, keep:0 };
  for (let skip=0; skip<before.length; skip++) {
    let keep = 0;
    while (keep<after.length && skip+keep<before.length && before[skip+keep].text===after[keep].text &&
      before[skip+keep].name===after[keep].name) keep++;
    if (keep>best.keep) best = { skip, keep };
  }
  return best;
}

export function viewReply(next:Sent, before:Sent|undefined, seen:unknown):object {
  if (!before || typeof seen!=="string" || seen!==before.mark) return { ...next.view, mark:next.mark };
  if (seen===next.mark) return { ok:true, mark:next.mark, unchanged:true };
  const { skip, keep } = overlap(before.view.lines, next.view.lines);
  const same = Object.keys(next.view).filter(key => !own.includes(key) && key in before.view &&
    JSON.stringify(next.view[key])===JSON.stringify(before.view[key]));
  const rest = Object.fromEntries(Object.entries(next.view).filter(([key]) => !same.includes(key)));
  return { ...rest, lines:next.view.lines.slice(keep), mark:next.mark, since:seen, skip, keep, same };
}
