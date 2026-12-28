// @vitest-environment node
import { expect, it } from "vitest";
import { claudeCounts, readClaudeBaseline } from "./claude-counts";
import { emptyRun, step } from "./engine";
import { repairRun } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { recentUsage, resultTokens } from "./usage";
import type { OfficeAgentEvent } from "./types";

const result = (fresh: boolean, counts: number[] | null, input: number, output: number) => ({
  claudeTotals: { fresh, counts }, input_tokens: input, output_tokens: output,
});
const first = { id:"a", counts:[4, 13953, 19158, 120] as [number,number,number,number], usd:0.0590726 };

it("同じ会話では2回目の増分だけが残り、再利用、作成と出力は二重に足さない", () => {
  const second = claudeCounts("a", first, result(false, [8,14339,35832,130], 4,10), 0.062392)!;
  expect(second.reported).toBeCloseTo(0.0033194, 9);
  expect(resultTokens(second.raw)).toEqual({ input:17064, output:10 });
  expect(second.raw).toMatchObject({ cache_creation_input_tokens:386, cache_read_input_tokens:16674 });
  expect(claudeCounts("a", first, result(true,[1,2,3,4],1,4),0.02)?.reported).toBe(0.02);
});

it("繰越や初期化を区別できない回は本体の使用量だけ使い、次の基準にする", () => {
  const raw = result(false,[2,3,9,5],2,5);
  for (const old of [undefined, first, {...first, id:"other"}]) {
    const next = claudeCounts("a", old, raw, 0.008)!;
    expect(next.raw).toBe(raw);
    expect(next.reported).toBeNull();
    const last=claudeCounts("a", next.next, result(false,[3,4,14,7],1,2),0.01)!;
    expect(last.reported).toBeCloseTo(0.002);
    expect(resultTokens(last.raw)).toEqual({input:7,output:2});
  }
  expect(claudeCounts("a", first, result(false,null,4,5), undefined)?.reported).toBeNull();
  expect(claudeCounts("a", first, { input_tokens:1 },0.4)).toBeUndefined();
  expect(claudeCounts("a", first, result(false,[5,13953,19159,120],4,2),0.07)?.reported).toBeNull();
  expect(readClaudeBaseline({...first, secret:"stub"})).toEqual(first);
  for (const counts of [[1,0,0],[-1,0,2,0],[Number.MAX_SAFE_INTEGER,1,1,2],[0,1,0.1,1]]) {
    expect(readClaudeBaseline({ ...first, counts, usd:Infinity })).toEqual({ id:"a", counts:null, usd:null });
  }
});

it("保存・再開をまたいで別の担当を含む累計を1回ずつ加算し、中心の単価は当てはめない", () => {
  const office=buildOffice({template:OFFICE_TEMPLATES[0],name:"試験",workspace:"D:/work",now:1});
  const lead=office.staff.find(s=>s.lead)!;
  lead.provider="claude";
  let run=emptyRun(office);
  function send(ev:OfficeAgentEvent) {
    run=step(run,office,{t:"agent",staffId:lead.id,ev,at:1000}).run;
  }
  for (const turn of [0,1]) {
    run=step(run,office,{t:"boss",text:"計算" + turn, at:500}).run;
    send({kind:"cli_session_id",cli_session_id:"a"});
    send({kind:"usage_delta",input_tokens:4,output_tokens:2});
    send({kind:"assistant_text",text:"回答 [[完了]]"});
    send({kind:"result",subtype:"success",cost_usd:turn ? 0.14 : 0.1,
      usage:result(!turn,turn ? [14,20,40,20] : [7,10,20,10],4,5)});
    run=repairRun(JSON.parse(JSON.stringify(run)),office)!;
  }
  expect(run.history).toHaveLength(2);
  expect(run.history?.[1].model).toBeUndefined();
  expect(run.history?.[1].cache).toEqual({read:20,write:10});
  expect(recentUsage(run.history,2000,1)).toEqual({input:74,output:20,usd:0.14});
});

it("契約内の実機4回分を通す。2回目の後に接続し直しても、補助モデルを含む最後の累計と一致する", () => {
  const values = [
    [[2,13417,1710,6], [1213,13417,1710,21], 0.0540316],
    [[4,402,14745,6], [1217,13819,16455,27], 0.0571821],
    [[4,21,15147,6], [1221,13840,31602,33], 0.0588488],
    [[4,21,15168,6], [1225,13861,46770,39], 0.0605176],
  ] as const;
  let previous: ReturnType<typeof readClaudeBaseline>;
  let total = 0, input = 0, output = 0;
  for (const [[i,w,r,o], counts, usd] of values) {
    const raw = {...result(!previous, [...counts], i, o), cache_creation_input_tokens:w, cache_read_input_tokens:r};
    const current = claudeCounts("same", previous, raw, usd)!;
    const tokens = resultTokens(current.raw);
    input += tokens.input;
    output += tokens.output;
    expect(current.reported).not.toBeNull();
    total += current.reported!;
    previous = readClaudeBaseline(JSON.parse(JSON.stringify(current.next)));
  }
  expect([input,output]).toEqual([61856,39]);
  expect(total).toBeCloseTo(0.0605176, 9);
});
