import { nameSearchKey } from "../../display-names/store";
import type { Reads } from "../../remote/desk/contract";
import { matchesLabels } from "../conversation-list";
import { bodyLines, findBody, MIN_BODY_QUERY, splitOffices, wholeBody, type BodyCache } from "../conversation-search";
import { savedConversation } from "../store";
import { placeOf } from "./places";
import { listChats, titleOf } from "./rows";
import type { DeskSource } from "./source";
import { clean, count } from "./text";

type Found = Reads["list.find"]["data"];
/** 画面の手が引っかからないよう、この時間ごとに一度手を離す。 */
const SLICE_MS = 12;
/** 端末が待つのは15秒まで。続きは cursor から探す。 */
const TOTAL_MS = 8000;
const KEEP_MS = 60_000;

const cache: BodyCache = new Map();
let timer: ReturnType<typeof setTimeout> | undefined;
/** 打ち直しのたびに全部を読み直さない。使わなくなったら、読んだ本文を手放す。 */
function keep() {
  clearTimeout(timer);
  timer = setTimeout(() => cache.clear(), KEEP_MS);
}

/** 題と本文から探す。PC の一覧の検索と同じ物を、端末に出せる文だけで。 */
export async function findChats(source: DeskSource, args: Partial<Reads["list.find"]["args"]>, still: () => boolean): Promise<Found> {
  const needle = nameSearchKey(typeof args.q === "string" ? args.q.slice(0, 200) : ""), limit = count(args.limit, 100);
  const rows: Found["rows"] = [];
  if (!needle || !limit) return { rows };
  const all = listChats(source).filter(({ office }) => !args.project || placeOf(office) === args.project);
  const from = args.cursor ? all.findIndex(({ office }) => office.id === args.cursor) + 1 : 0;
  const split = await splitOffices(), start = performance.now();
  let since = start;
  keep();
  for (const [i, { office, activity, revision }] of all.entries()) {
    if (i < from) continue;
    const now = performance.now();
    if (now - since > SLICE_MS) {
      await new Promise<void>((done) => { setTimeout(done, 0); });
      if (!still()) return { rows: [] };
      since = performance.now();
    }
    if (now - start > TOTAL_MS) return { rows, cursor: all[i - 1].office.id };
    const title = titleOf(office, activity);
    let hit: { row?: string; text: string; at: number } | undefined;
    if (needle.length >= MIN_BODY_QUERY) {
      const stamp = [office.createdAt, activity.latest, activity.messageAt].join();
      let known = cache.get(office.id);
      if (known?.stamp !== stamp) {
        const raw = savedConversation(office);
        // 古い行を読めなければ本体だけで探し、その結果は覚えない（stamp を空にして、次の検索で読み直す）
        known = await wholeBody(raw, office.id, split).then((lines) => ({ stamp, lines }), () => ({ stamp: "", lines: bodyLines(raw, office.id) }));
        cache.set(office.id, known);
      }
      const line = known.lines?.find((item) => item.key.includes(needle) && !item.quote && clean(office, item.text));
      const body = line && findBody([line], needle);
      if (line && body) hit = { ...(line.id ? { row: line.id } : {}), text: body.before + body.hit + body.after, at: line.at };
    }
    if (!hit && !nameSearchKey(title).includes(needle) && !matchesLabels(revision.value, needle)) continue;
    if (rows.length >= limit) return { rows, cursor: rows[rows.length - 1].id };
    rows.push({ id: office.id, title, text: "", at: activity.latest, ...hit });
  }
  return { rows };
}
