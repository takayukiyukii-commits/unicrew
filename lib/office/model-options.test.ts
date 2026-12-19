import { expect, it } from "vitest";
import { setLocale } from "../i18n";
import {
  cliSelection, isModelChoice, modelLabel, modelRows, modelTitle, readCatalog, selectable,
  setStaffChoice, staffChoice,
} from "./model-options";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { parseStash, pushStash, stashChoice } from "./stash";

it("手入力でも接続先の一覧と同じく不正な区切りや認証情報のような名前を除外", () => {
  for (const id of ["a..b", "a//b", "sk-example", "vendor/ghp_example", "vendor:github_pat_example", "m" + "2".repeat(32)]) {
    expect(isModelChoice({ model: `qwen:${id}` }, "qwen")).toBe(false);
  }
});

it.each(["gemini", "cursor"] as const)("%s のモデル指定の保存、再読込、既定への復帰", (provider) => {
  const base = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/demo", now: 1 });
  const target = { ...base.staff[0], provider };
  const chosen = setStaffChoice(target, { model: `${provider}:demo-1.0` });
  expect(cliSelection(JSON.parse(JSON.stringify(chosen)))).toEqual({ model: "demo-1.0" });
  expect(cliSelection(setStaffChoice(chosen, { model: `${provider}:` }))).toEqual({ model: "" });
  expect(isModelChoice({ model: `${provider}:demo`, effort: "high" }, provider)).toBe(false);
  for (const id of ["--foo", "two words", "../file", "a:b", "x".repeat(101)]) {
    expect(isModelChoice({ model: `${provider}:${id}` }, provider)).toBe(false);
  }
});

it.each(["goose", "kiro", "kimi", "qwen", "grok", "codex-acp", "antigravity", "opencode"] as const)(
  "%s の指定は接続先と組にして保存し、別の AI に使い回さない", (provider) => {
    const base = buildOffice({ template: OFFICE_TEMPLATES[0], name: "会話", workspace: "D:/demo", now: 1 });
    const target = { ...base.staff[0], provider };
    expect(cliSelection(target)).toEqual({ model: "" });
    const chosen = setStaffChoice(target, { model: `${provider}:vendor/test:1` });
    expect(cliSelection(chosen)).toEqual({ model: "uc-acp:vendor/test:1" });
    expect(cliSelection(setStaffChoice(target, { model: `${provider}:vendor:` }))).toEqual({ model: "uc-acp:vendor:" });
    expect(modelLabel(staffChoice(chosen)!)).toBe("vendor/test:1");
    expect(() => cliSelection({ ...chosen, provider: "cursor" })).toThrow("MODEL_UNSUPPORTED");
    expect(isModelChoice({ model: `${provider}:new`, effort: "high" }, provider)).toBe(["antigravity","codex-acp","goose"].includes(provider));
    expect(cliSelection(setStaffChoice(chosen, { model: `${provider}:` }))).toEqual({ model: "" });
  },
);

it.each(["goose","codex-acp"] as const)("%s の強さは選んだ接続のモデル以外に引き継がない",provider=>{
  const base=buildOffice({template:OFFICE_TEMPLATES[0],name:"確認",workspace:"D:/fixture",now:1});
  const target={...base.staff[0],provider};
  const chosen=setStaffChoice(target,{model:`${provider}:qa/test`,effort:"high"});
  expect(cliSelection(JSON.parse(JSON.stringify(chosen)))).toEqual({model:"uc-acp:qa/test",effort:"high"});
  expect(isModelChoice(chosen.modelChoice,provider==="goose"?"codex-acp":"goose")).toBe(false);
  for(const effort of ["off","none","persistent"]){
    expect(isModelChoice({model:`${provider}:qa`,effort})).toBe(effort===(provider==="goose"?"off":"none"));
    expect(isModelChoice({model:`${provider}:`,effort})).toBe(false);
  }
});

it("Qwenの接続方式を保存して、同じ識別子のままCLIに渡す",()=>{
  const base=buildOffice({template:OFFICE_TEMPLATES[0],name:"確認",workspace:"D:/fixture",now:1});
  const target={...base.staff[0],provider:"qwen" as const};
  for (const destination of ["qwen-oauth","openai","anthropic","gemini","vertex-ai"]) {
    const id=`qa-demo(${destination})`;
    const chosen=setStaffChoice(target,{model:`qwen:${id}`});
    expect(cliSelection(JSON.parse(JSON.stringify(chosen)))).toEqual({model:"uc-acp:"+id});
    expect(isModelChoice({model:`kimi:${id}`},"kimi")).toBe(false);
  }
  for (const id of ["(openai)","name(other)","x((openai))","x(openai)(openai)","x\n(openai)","sk-test(openai)","a".repeat(97)+"(gemini)"]) {
    expect(isModelChoice({model:"qwen:"+id},"qwen")).toBe(false);
  }
});

it("Antigravityの強さは選択したモデルと組で保存し、ほかのACPには渡さない", () => {
  const base = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/demo", now: 1 });
  const target = { ...base.staff[0], provider: "antigravity" as const };
  for (const effort of ["none","low","medium","high","xhigh","max"] as const) {
    const chosen = setStaffChoice(target,{model:"antigravity:demo-4", effort});
    expect(cliSelection(JSON.parse(JSON.stringify(chosen)))).toEqual({model:"uc-acp:demo-4",effort});
    expect(isModelChoice(chosen.modelChoice,"kiro")).toBe(false);
    expect(isModelChoice({model:"antigravity:", effort})).toBe(false);
  }
  expect(isModelChoice({model:"antigravity:demo-4", effort:"ultra"})).toBe(false);
});

const astra = { model: "gpt-6.3-astra", effort: "persistent" } as const;
const opus = { model: "claude-opus-5-5", effort: "max" } as const;
const data = { version: "0.177.3", models: [
  { id: astra.model, efforts: ["persistent", "unknown", "low", "low"], default_effort: "low" },
  { id: "gpt-5.5", efforts: ["low", "xhigh"], default_effort: "high" },
  { id: "claude-opus-5-5", efforts: ["low"] },
  { id: "not-a-model", efforts: ["low"] },
] };

it("端末の一覧をモデル別に絞る。別の版の強さや別の AI の指定を混ぜない", () => {
  const catalog = readCatalog("codex", data);
  expect(catalog?.models).toEqual([
    { id: astra.model, efforts: ["low", "persistent"], defaultEffort: "low" },
    { id: "gpt-5.5", efforts: ["low", "xhigh"] },
  ]);
  const rows = modelRows("codex", catalog);
  expect(selectable(rows, astra)).toBe(true);
  expect(selectable(rows, { model: "gpt-5.5", effort: "persistent" })).toBe(false);
  expect(selectable(rows, opus)).toBe(false);
  expect(selectable(rows, { model: "codex-default" })).toBe(true);
  expect(selectable(modelRows("codex"), astra)).toBe(false);
  expect(readCatalog("codex", { ...data, version: "unknown" })).toBeNull();
  expect(readCatalog("codex", { ...data, models: [...data.models, data.models[0]] })).toBeNull();
});

it("固定版・いつも最新・おまかせを区別して表示言語の言葉で出し、別名に推論の強さを付けない", () => {
  expect(modelLabel(astra)).toBe("GPT-6.3 Astra · Persistent");
  expect(modelLabel(opus)).toBe("Claude Opus 5.5 · Max");
  expect(modelTitle("gpt-5.5")).toBe("GPT-5.5");
  expect(modelTitle("claude-fable-5-2")).toBe("Claude Fable 5.2");
  setLocale("ja");
  expect([modelTitle("sonnet"), modelTitle("codex-default")]).toEqual(["Claude Sonnet（いつも最新）", "Codex（おまかせ）"]);
  setLocale("en");
  expect([modelTitle("sonnet"), modelTitle("codex-default")]).toEqual(["Claude Sonnet (latest)", "Codex (default)"]);
  for (const model of ["haiku", "codex-default", "unknown", "constructor", "gpt-5.5 test"]) {
    expect(isModelChoice({ model, effort: "low" })).toBe(false);
  }
  expect(isModelChoice({ ...opus, effort: "ultra" })).toBe(false);
  expect(isModelChoice({ ...opus, effort: "persistent" })).toBe(false);
  expect(isModelChoice(astra, "claude")).toBe(false);
  expect(isModelChoice(opus, "codex")).toBe(false);
});

it("旧 Codex の記録にある別名を送らない。読み取れない固定版を他のモデルに変えない", () => {
  const base = buildOffice({ template: OFFICE_TEMPLATES[0], name: "作業", workspace: "D:/work", now: 1 }).staff[0];
  const codex = { ...base, provider: "codex" as const, model: "sonnet" as const };
  expect(cliSelection(codex)).toEqual({ model: "" });
  const chosen = setStaffChoice(codex, { ...astra, ...{ address: "一時情報" } });
  expect(chosen.modelChoice).toEqual(astra);
  expect(cliSelection(chosen)).toEqual(astra);
  expect(setStaffChoice(chosen, { model: "codex-default" })).toEqual(codex);
  expect(() => cliSelection({ ...chosen, provider: "gemini" })).toThrow("MODEL_UNSUPPORTED");
  const broken = { ...chosen, provider: "claude" as const };
  expect(staffChoice(broken)).toBeNull();
  expect(() => cliSelection(broken)).toThrow("MODEL_UNSUPPORTED");
  expect(() => setStaffChoice(codex, opus)).toThrow("MODEL_UNSUPPORTED");
  expect(setStaffChoice(broken, opus).model).toBe("opus");
  expect(staffChoice(setStaffChoice(broken, { model: "haiku" }))).toEqual({ model: "haiku" });
});

it("退避した原稿には同じモデルでも異なる推論の強さを別々に保存する", () => {
  const other = { ...astra, effort: "low" } as const;
  const list = pushStash(pushStash([], "下書き", 1, astra), "下書き", 2, other);
  const roundTrip = parseStash(JSON.stringify(pushStash(list, "下書き", 3, astra)));
  expect(roundTrip.map(stashChoice)).toEqual([astra, other]);
});

it("Claude 接続時に確認した別名だけ推論の強さを選べ、旧記録の別名とは混同しない", () => {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name:"試験", workspace:"D:/demo", now:1 });
  const target = { ...office.staff[0], provider:"claude" as const };
  const catalog = readCatalog("claude", { version:"2.1.400", models:[
    { id:"live:opus", efforts:["high","other","ultra","low"] },
    { id:"live:fable", efforts:["medium"] }, { id:"live:other", efforts:["low"] }] });
  expect(catalog?.models.map(m=>[m.id, m.efforts])).toEqual([["live:opus",["low","high"]],["live:fable",["medium"]]]);
  expect(modelTitle("live:opus")).toBe("Claude Opus");
  const picked = setStaffChoice(target, { model:"live:fable", effort:"medium" });
  expect(staffChoice(JSON.parse(JSON.stringify(picked)))).toEqual({ model:"live:fable", effort:"medium" });
  expect(cliSelection(picked)).toEqual({ model:"live:fable", effort:"medium" });
  expect(isModelChoice({ model:"live:opus" },"codex")).toBe(false);
  expect(isModelChoice({ model:"live:unknown" },"claude")).toBe(false);
  expect(isModelChoice({ model:"opus",effort:"high" },"claude")).toBe(false);
});

it("Pi では接続先・モデル・強さを一緒に照合し、他の AI には渡さない", () => {
  const base = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/demo", now: 1 });
  const target = { ...base.staff[0], provider: "pi" as const };
  for (const effort of ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const) {
    const chosen = setStaffChoice(target, { model:"pi:localqa/qa-beta", effort });
    expect(cliSelection(JSON.parse(JSON.stringify(chosen)))).toEqual({model:"uc-pi:localqa/qa-beta",effort});
    expect(isModelChoice(chosen.modelChoice,"gemini")).toBe(false);
    expect(cliSelection(setStaffChoice(chosen, { model: "pi:" }))).toEqual({model:""});
  }
  for (const model of ["pi:", "pi:name", "pi:a/", "pi://other", "pi:a/../x", "pi:a:b/c", "pi:test/sk-example", "pi:x/-q"]) {
    expect(isModelChoice({model,effort:"low"},"pi")).toBe(false);
  }
  expect(isModelChoice({model:"pi:provider/model",effort:"ultra"},"pi")).toBe(false);
  expect(isModelChoice({model:"gpt-6.3-astra",effort:"minimal"},"codex")).toBe(false);
});

it("Muse では指定した接続先と強さを同じ依頼にだけ適用する", () => {
  const base=buildOffice({template:OFFICE_TEMPLATES[0],name:"試験",workspace:"D:/demo",now:1});
  const target={...base.staff[0],provider:"muse" as const};
  const chosen=setStaffChoice(target,{model:"muse:local/test",effort:"none"});
  expect(cliSelection(chosen)).toEqual({model:"uc-muse:local/test",effort:"none"});
  expect(isModelChoice({model:"muse:local/test",effort:"off"})).toBe(false);
  expect(isModelChoice({model:"pi:local/test",effort:"none"})).toBe(false);
  expect(isModelChoice({model:"muse:",effort:"high"})).toBe(false);
});
