// @vitest-environment node
import { expect, it } from "vitest";
import { remember, viewReply, type Snapshot } from "./view-delta";

const line = (text:string) => ({ name:"A", text });
const view = (texts:string[], extra={}):Snapshot => ({ ok:true, stamp:"s", lines:texts.map(line), title:"会話", tools:["t"], ...extra });

// UNIHUB の merge と同じ組み立て方で、元の全体に戻ることを確かめる。
function rebuild(before:Snapshot, raw:object) {
  const { since, skip, keep, same, mark, unchanged, ...rest } = raw as Record<string,unknown> & { lines:object[] };
  if (unchanged) return before;
  if (!since) return rest;
  const kept = Object.fromEntries((same as string[]).map(key => [key, before[key]]));
  return { ...kept, ...rest, lines:[...before.lines.slice(skip as number, (skip as number)+(keep as number)), ...rest.lines] };
}

it("前の表示を持たない相手と、印が違う相手には全体を返す", () => {
  const a = remember(view(["1"])), b = remember(view(["1","2"]));
  for (const seen of [undefined, "", "0".repeat(32), 1]) expect(viewReply(b, a, seen)).toEqual({ ...b.view, mark:b.mark });
  expect(viewReply(b, undefined, a.mark)).toEqual({ ...b.view, mark:b.mark });
});

it("どんな変わり方でも、差分から同じ表示に戻る", () => {
  const states = [
    view([]), view(["1"]), view(["1","2"]), view(["1","2","書きかけ"]), view(["1","2","書きかけの続き"]),
    view(["2","書きかけの続き","3"]), view(["2","2","2"]), view(["2","2"]), view(["別の会話"]),
    view(["別の会話"], { question:{ id:"q", text:"許可しますか" } }), view(["別の会話"], { terminal:"$ ls", title:"改名" }),
    view(["別の会話"], { terminal:undefined }),
  ].map(remember);
  for (const before of states) for (const next of states)
    expect(rebuild(before.view, viewReply(next, before, before.mark))).toEqual(next.view);
});

it("長い会話でも、変わらない間は約100バイト、1行増えたときは増えた分だけを送る", () => {
  const texts = Array.from({ length:40 }, (_, i) => i+"あ".repeat(900));
  const a = remember(view(texts)), b = remember(view([...texts.slice(1), "新しい返事"]));
  const size = (v:object) => new TextEncoder().encode(JSON.stringify(v)).length;
  expect(size(viewReply(a, undefined, undefined))).toBeGreaterThan(100_000);
  expect(size(viewReply(a, a, a.mark))).toBeLessThan(100);
  expect(size(viewReply(b, a, a.mark))).toBeLessThan(400);
});
