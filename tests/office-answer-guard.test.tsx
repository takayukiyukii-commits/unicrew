/**
 * 主会話の入力欄と、確認・質問の番号の配線（画面の部品を描いて押す）。
 * - 書き始めたあとに表示している質問が替わったら、送る・添付して送るのどちらでも1回だけ送らずに、いまの質問を名前で知らせる。
 *   送らなかったとき、入力欄の文・添付の窓の文と添付はそのまま残る。2回目は、いま表示している質問への答えとして渡す。
 * - 確認の OK・差し戻しには、表示していた確認の番号を添える。
 * - 添付の窓は、質問以外で会話が進んだ・送れなかったときも文と添付を残して送るのを止め、本人が「確かめた」を押すまで送らない。
 *   別の会話へ移って窓を保てないときは、添付を外したことを知らせる。
 */
import React, { act, useLayoutEffect, useState } from "react";
import { readFileSync } from "node:fs";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BossDesk, draftChangedOutside, useDeskEdits } from "@/components/office/OfficePanels";
import { officeMessages } from "@/lib/office/i18n";
import { setLocale } from "@/lib/i18n";
import { emptyRun } from "@/lib/office/engine";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { officeTheme } from "@/lib/office/themes";
import type { Attachment } from "@/lib/office/attachments";
import type { Office, OfficeAsk, OfficeRun } from "@/lib/office/types";
import { viewAsks } from "@/lib/office/asks";
import { clearKeptAttachments, finishAttachment, keepAttachment, keptAttachment, writingAttachment } from "@/lib/office/attach-hold";
import { deliverPtt, snapPtt } from "@/lib/push-to-talk";
import { loadSettings } from "@/lib/storage";
import { showToast } from "@/lib/toast";

vi.mock("@/lib/tauri", async (original) => ({ ...await original<typeof import("@/lib/tauri")>(),
  isTauri: () => true, referenceNames: async () => ({ entries: [], truncated: false }), agentModelCatalog: async () => null }));
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));
vi.mock("@/components/VoiceInputButton", () => ({ VoiceInputButton: () => null }));
// 画面の切り取りは、取り込みを試験から終わらせられる形にする（slow.png は読み込みを試験から終わらせる）
vi.mock("@/lib/office/window-shot", async (original) => ({
  ...await original<typeof import("@/lib/office/window-shot")>(),
  captureWindow: async () => document.createElement("canvas"),
  cropFile: () => new Promise<File>((resolve) => { finishCrop = resolve; }),
  shrinkImage: async (file: File) => file.name === "slow.png"
    ? new Promise<File>((resolve) => { finishReading = () => resolve(file); })
    : file,
}));
let finishCrop: (file: File) => void = () => {};
let finishReading: () => void = () => {};

const ja = officeMessages.ja;
const base = buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/sample", now: 1 });
const office = { ...base, staff: base.staff.map((s) => ({ ...s, provider: "claude" as const })) };
const lead = office.staff.find((s) => s.lead)!;
const noop = () => {};
const PNG = [137, 80, 78, 71, 13, 10, 26, 10];
const png = () => {
  const bytes = new Uint8Array(20);
  bytes.set(PNG);
  return new File([bytes], "image.png", { type: "image/png" });
};

const question = (id: string, text: string): OfficeAsk =>
  ({ id, staffId: lead.id, text, kind: "question", route: "job", rev: 0, at: 1, state: "shown" });
/** 質問を1件表示している会話（質問が無ければ空の会話）。画面と同じく、正本から質問の行（会話の記録）も作る */
const showing = (q?: OfficeAsk, of: Office = office): OfficeRun => viewAsks({ ...emptyRun(of), ...(q ? { asks: [q] } : {}) });

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
let sends: string[];
let attached: { text: string; files: readonly Attachment[] }[];
let approved: unknown[][];
let attachOk: boolean;

/** 下書きは部品の外（会話ごと）に持つ。部品を作り直しても文は残る（別の会話へ移って戻ったときと同じ） */
const drafts = new Map<string, string>();
/** 画面の外（GitHub の画面など）から入力欄の文を替える */
let fromOutside: (value: string) => void = () => {};
function Desk({ run, of = office, steer, capture, restored }: { run: OfficeRun; of?: Office; steer?: boolean; capture?: boolean; restored?: string }) {
  const [text, setTextState] = useState(drafts.get(of.id) ?? "");
  const setText = (value: string) => { drafts.set(of.id, value); setTextState(value); };
  fromOutside = setText;
  // 画面の外（会話の画面）が、最初の描画のあとに下書きを戻す場合
  useLayoutEffect(() => { if (restored) setText(restored); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const edits = useDeskEdits(of.id, run.approval);
  const settings = { ...loadSettings(), ...(steer && { followUpBehavior: "steer" as const }), ...(capture && { windowCapture: true }) };
  return <BossDesk edits={edits} office={of} run={run} theme={officeTheme(of.theme)} text={text}
    setText={setText} settings={settings} picked={null} setPicked={noop}
    onSend={(v) => { sends.push(v); return true; }}
    onAttach={(body, files) => { if (!attachOk) return false; attached.push({ text: body, files }); return true; }}
    canSteer={!!steer} onSteer={(v) => { sends.push(v); return true; }} onRevise={noop} onApprove={(...args) => { approved.push(args); }} onPermission={noop}
    onStop={noop} onOpenFile={noop} onPickWorkspace={noop} />;
}
/** 同じ部品のまま会話だけを替える（入力欄の文は部品が持ち続ける） */
const draw = (run: OfficeRun, of: Office = office) => act(async () => root.render(<Desk run={run} of={of} key={of.id} />));
/** 別の会話へ移る（部品を外す） */
const leave = () => act(async () => root.render(<></>));
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)); });
const box = () => host.querySelector<HTMLTextAreaElement>("[data-chat-composer] > textarea")!;
const enter = () => act(async () => { box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true })); });
const dialog = () => host.querySelector<HTMLDialogElement>("[data-chat-composer] dialog[open]");
const toasts = () => vi.mocked(showToast).mock.calls.map((c) => c[0]);
/** 入力欄に打つ（利用者が書き始める） */
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), value);
  box().dispatchEvent(new Event("input", { bubbles: true }));
});
const named = (q: string) => ja["boss.questionChangedTo"].replace("{question}", q);
const A = () => question("q-a", "見出しの色は？");
const B = () => question("q-b", "公開日はいつにしますか？");

async function paste(files: File[]) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { files, types: ["Files"], getData: () => "", dropEffect: "" } });
  await act(async () => { box().dispatchEvent(event); });
  await settle();
}
const attachSend = () => act(async () => [...dialog()!.querySelectorAll("button")].find((el) => el.textContent === ja["attach.send"])!.click());
const submitButton = () => dialog()!.querySelector<HTMLButtonElement>("[data-attach-submit]")!;
const recheck = () => dialog()!.querySelector<HTMLButtonElement>("[data-attach-recheck]");
const fileNames = () => [...dialog()!.querySelectorAll("span.font-semibold")].map((el) => el.textContent);
/** 質問以外の行が1つ増えた会話（取りまとめ役が返事をした＝会話が進んだ） */
const progressed = (run: OfficeRun, id = "lead-1"): OfficeRun =>
  ({ ...run, log: [...run.log, { id, kind: "lead", staffId: lead.id, text: "見出しを青にしました", at: 2 }] });

Blob.prototype.arrayBuffer ??= function () {
  return new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result as ArrayBuffer);
    reader.onerror = () => fail(reader.error);
    reader.readAsArrayBuffer(this);
  });
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 100, height: 80, close: noop })));
  localStorage.clear();
  clearKeptAttachments();
  setLocale("ja");
  sends = [];
  drafts.clear();
  attached = [];
  attachOk = true;
  approved = [];
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("質問Aへの答えを書いている間に質問Bに替わったら、1回目は送らずに質問Bを名前で知らせ、文は残す。2回目で送る", async () => {
  await draw(showing(A()));
  await type("青で");
  await draw(showing(B()));
  await enter();
  expect(sends).toEqual([]);
  expect(box().value).toBe("青で");
  expect(toasts()).toEqual([named("公開日はいつにしますか？")]);
  await enter();
  expect(sends).toEqual(["青で"]);
  expect(box().value).toBe("");
});

it("答えようとしていた質問が消えたら（自動の答えで閉じたなど）、新しい指示として送る前に1回止めて知らせる", async () => {
  await draw(showing(A()));
  await type("青で");
  await draw(showing());
  await enter();
  expect(sends).toEqual([]);
  expect(toasts()).toEqual([ja["boss.questionGone"]]);
  await enter();
  expect(sends).toEqual(["青で"]);
});

it("質問を表示していないときに書き始め、あとで質問が出たら、その質問の答えにする前に1回止める", async () => {
  await draw(showing());
  await type("フッターも直して");
  await draw(showing(B()));
  await enter();
  expect(sends).toEqual([]);
  expect(toasts()).toEqual([named("公開日はいつにしますか？")]);
});

it("書き始めと送るときの質問が同じなら、そのまま送る（知らせは出さない）", async () => {
  await draw(showing(A()));
  await type("青で");
  await draw(showing(A()));
  await enter();
  expect(sends).toEqual(["青で"]);
  expect(toasts()).toEqual([]);
});

it("別の会話へ移って戻っても（部品を作り直しても）、書き始めたときの質問で照合する", async () => {
  await draw(showing(A()));
  await type("青で");
  await draw(showing(B()));
  await leave();
  await draw(showing(B()));
  expect(box().value).toBe("青で");
  await enter();
  expect(sends).toEqual([]);
  expect(toasts()).toEqual([named("公開日はいつにしますか？")]);
  await enter();
  expect(sends).toEqual(["青で"]);
});

it("別の会話へ移って戻ったとき、質問が替わっていなければ、止めずにそのまま送る（書き始めの記録を引き継ぐ）", async () => {
  await draw(showing(A()));
  await type("青で");
  await leave();
  await draw(showing(A()));
  await enter();
  expect(sends).toEqual(["青で"]);
  expect(toasts()).toEqual([]);
});

it("書き始めが分からない残った文（開き直して戻した下書き）は、質問を表示していれば1回止める。表示していなければそのまま送る", async () => {
  const other = { ...office, id: office.id + "-restored" };
  drafts.set(other.id, "青で");
  await draw(showing(B(), other), other);
  await enter();
  expect(sends).toEqual([]);
  expect(toasts()).toEqual([named("公開日はいつにしますか？")]);
  await leave();
  const third = { ...office, id: office.id + "-plain" };
  drafts.set(third.id, "フッターも直して");
  await draw(showing(undefined, third), third);
  await enter();
  expect(sends).toEqual(["フッターも直して"]);
});

it("計画として送るときも同じく照合する", async () => {
  await draw(showing(A()));
  await type("青で");
  await draw(showing());
  const plan = [...host.querySelectorAll("button")].find((el) => el.getAttribute("aria-label") === ja["plan.send"] || el.textContent === ja["plan.send"]);
  expect(plan).toBeDefined();
  await act(async () => plan!.click());
  expect(sends).toEqual([]);
  expect(toasts()).toEqual([ja["boss.questionGone"]]);
});

it("押して話すで送るとき、話している間に質問が替わったら送らない（入力欄が空でも）", async () => {
  await draw(showing(A()));
  const mark = snapPtt("office");
  await draw(showing(B()));
  let result: unknown;
  await act(async () => { result = await deliverPtt("office", "青で", true, mark); });
  expect(result).toBe("changed");
  expect(sends).toEqual([]);
  // 替わっていなければ送る
  const same = snapPtt("office");
  await act(async () => { result = await deliverPtt("office", "公開日は来週で", true, same); });
  expect(result).toBe(true);
  expect(sends).toEqual(["公開日は来週で"]);
});

it("添付の窓から送るときも同じく照合し、止めたときは窓の文と添付を残して窓の中で知らせる。2回目で送る", async () => {
  await draw(showing(A()));
  await type("この画像の色で");
  await paste([png()]);
  expect(dialog()).not.toBeNull();
  await draw(showing(B()));
  await attachSend();
  expect(attached).toEqual([]);
  expect(dialog()!.querySelector("[data-attach-note]")!.textContent).toBe(named("公開日はいつにしますか？"));
  expect(dialog()!.querySelector("textarea")!.value).toBe("この画像の色で");
  expect([...dialog()!.querySelectorAll("span.font-semibold")].map((el) => el.textContent)).toEqual(["image.png"]);
  await attachSend();
  expect(attached).toMatchObject([{ text: "この画像の色で", files: [{ kind: "image", name: "image.png" }] }]);
});

it("添付の窓を開いている間に会話が進んだら、文と添付を残して送るのを止める。元に戻っても、確かめたを押すまで送らない", async () => {
  const idle = showing();
  await draw(idle);
  await type("この画像の色で");
  await paste([png()]);
  expect(submitButton().disabled).toBe(false);
  await draw(progressed(idle));
  expect(dialog()).not.toBeNull();
  expect(dialog()!.querySelector("[data-attach-held]")!.textContent).toContain(ja["attach.held"]);
  expect(dialog()!.querySelector("textarea")!.value).toBe("この画像の色で");
  expect(fileNames()).toEqual(["image.png"]);
  expect(submitButton().disabled).toBe(true);
  // 会話を前の状態に戻しても、黙って送れるようにはならない
  await draw(idle);
  expect(submitButton().disabled).toBe(true);
  await attachSend();
  expect(attached).toEqual([]);
  await draw(progressed(idle));
  await act(async () => recheck()!.click());
  expect(dialog()!.querySelector("[data-attach-held]")).toBeNull();
  expect(submitButton().disabled).toBe(false);
  await attachSend();
  expect(attached).toMatchObject([{ text: "この画像の色で", files: [{ kind: "image", name: "image.png" }] }]);
  expect(dialog()).toBeNull();
  expect(toasts()).toEqual([]);
});

it("添付の窓から送れなかったときも、文と添付を残して止め、確かめたを押してから送り直せる", async () => {
  await draw(showing());
  await type("この画像の色で");
  await paste([png()]);
  attachOk = false;
  await attachSend();
  expect(attached).toEqual([]);
  expect(dialog()!.querySelector("[data-attach-held]")).not.toBeNull();
  expect(fileNames()).toEqual(["image.png"]);
  expect(submitButton().disabled).toBe(true);
  attachOk = true;
  await act(async () => recheck()!.click());
  await attachSend();
  expect(attached).toMatchObject([{ text: "この画像の色で", files: [{ name: "image.png" }] }]);
});

it("添付の窓を開いたまま別の会話へ移ったら、前の添付を持ち込まずに窓を閉じ、外したことを知らせる", async () => {
  // 同じ部品のまま会話だけが替わる場合
  await act(async () => root.render(<Desk run={showing()} key="same" />));
  await type("この画像の色で");
  await paste([png()]);
  const other = { ...office, id: office.id + "-other" };
  await act(async () => root.render(<Desk run={showing(undefined, other)} of={other} key="same" />));
  expect(dialog()).toBeNull();
  expect(toasts()).toEqual([ja["attach.left"]]);
  // 部品ごと外れる場合（会話を閉じた・相手が消えた）
  await draw(showing());
  await paste([png()]);
  expect(dialog()).not.toBeNull();
  await leave();
  expect(toasts()).toEqual([ja["attach.left"], ja["attach.left"]]);
  expect(attached).toEqual([]);
});

it("添付の窓を本人が閉じたときは、知らせを出さない", async () => {
  await draw(showing());
  await type("この画像の色で");
  await paste([png()]);
  await act(async () => [...dialog()!.querySelectorAll("button")].find((el) => el.textContent === ja["setup.cancel"])!.click());
  expect(dialog()).toBeNull();
  await leave();
  expect(toasts()).toEqual([]);
});

it("最初の描画のあとに画面の外から戻した下書き（書き始めが分からない文）も、質問を表示していれば1回止める", async () => {
  const of = { ...office, id: office.id + "-device-restore" };
  await act(async () => root.render(<Desk run={showing(B(), of)} of={of} restored="青で" />));
  expect(box().value).toBe("青で");
  await enter();
  expect(sends).toEqual([]);
  expect(toasts()).toEqual([named("公開日はいつにしますか？")]);
  await enter();
  expect(sends).toEqual(["青で"]);
});

it("書きかけの文に画面の外から足したら（GitHub の画面から足したなど）、質問を表示していれば1回止める", async () => {
  await draw(showing(A()));
  await type("青で");
  await act(async () => fromOutside(box().value + "\n課題 #12 も見て"));
  await draw(showing(A()));
  await enter();
  expect(sends).toEqual([]);
  expect(toasts()).toEqual([named("見出しの色は？")]);
  await enter();
  expect(sends).toEqual(["青で\n課題 #12 も見て"]);
});

it("担当の画面を見ている間に（入力欄が無いときに）外から下書きへ足したら、戻ったときに1回止める", async () => {
  await draw(showing(A()));
  await type("青で");
  await leave();
  drafts.set(office.id, "青で\n\n課題 #12 も見て");
  draftChangedOutside(office.id);
  await draw(showing(A()));
  await enter();
  expect(sends).toEqual([]);
  expect(toasts()).toEqual([named("見出しの色は？")]);
  await enter();
  expect(sends).toEqual(["青で\n\n課題 #12 も見て"]);
});

it("質問への答えを書きかけて担当の画面にいる間に質問が消え、外から下書きへ足したら、戻ったときに1回止める", async () => {
  await draw(showing(A()));
  await type("青で");
  await leave();
  drafts.set(office.id, "青で\n\n課題 #12 も見て");
  draftChangedOutside(office.id);
  await draw(showing());
  await enter();
  expect(sends).toEqual([]);
  expect(toasts()).toEqual([ja["boss.questionGone"]]);
});

it("書きかけの文に画面の外から足しても、質問を表示していなければそのまま送る", async () => {
  await draw(showing());
  await type("フッターも直して");
  await act(async () => fromOutside(box().value + "\n課題 #12 も見て"));
  await enter();
  expect(sends).toEqual(["フッターも直して\n課題 #12 も見て"]);
  expect(toasts()).toEqual([]);
});

it("追送（作業中の番へ足す）でも、書き始めの質問が消えていたら1回止める", async () => {
  await act(async () => root.render(<Desk run={showing(A())} steer key="steer" />));
  await type("青で");
  const busy = { ...showing(), busy: true };
  busy.staff[lead.id] = { ...busy.staff[lead.id], status: "working" };
  await act(async () => root.render(<Desk run={busy} steer key="steer" />));
  await enter();
  expect(sends).toEqual([]);
  expect(toasts()).toEqual([ja["boss.questionGone"]]);
  await enter();
  expect(sends).toEqual(["青で"]);
});

it("画面の切り取りを取り込んでいる間に会話が進んでも、確かめたあとに残した添付を送れる", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: noop } as never);
  const idle = showing();
  await act(async () => root.render(<Desk run={idle} capture key="cap" />));
  await type("この画像の色で");
  await paste([png()]);
  await act(async () => dialog()!.querySelector<HTMLButtonElement>("[data-capture]")!.click());
  await settle();
  await act(async () => [...dialog()!.querySelectorAll("button")].find((b) => b.textContent === ja["capture.add"])!.click());
  await act(async () => root.render(<Desk run={progressed(idle)} capture key="cap" />));
  await act(async () => finishCrop(png()));
  expect(fileNames()).toEqual(["image.png"]);
  await act(async () => recheck()!.click());
  expect(submitButton().disabled).toBe(false);
  await attachSend();
  expect(attached).toMatchObject([{ text: "この画像の色で", files: [{ name: "image.png" }] }]);
});

it("最初の添付を読み込んでいる間に窓が外れても、外したことを知らせる", async () => {
  await draw(showing());
  await paste([new File([png()], "slow.png", { type: "image/png" })]);
  expect(dialog()!.textContent).toContain(ja["attach.reading"]);
  await leave();
  await act(async () => finishReading());
  expect(toasts()).toEqual([ja["attach.left"]]);
});

it("会話の画面の配線：入力欄の文は描画時と最新の会話を両方渡し、添付には表示していた質問の番号を添える", () => {
  // 画面全体を描かずに、渡し方の形だけを照合する（描画時の会話を2回渡す・番号を外す、の退行を止める）
  const code = readFileSync("components/office/OfficeView.tsx", "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
  expect(code).toContain("sendFromBox(run, runRef.current ?? run, text, pick,");
  expect(code).toContain("sendAttached(text, recipient.id, files, pick, attachAskId(run, !!recipient.lead))");
});

const keptFile: Attachment = { kind: "image", name: "kept.png", data: "iVBORw0KGgo=", mime: "image/png", size: 8 };
/** 前に送った添付が、届いたか分からないまま残っている会話 */
const keepUnknown = (of: Office = office, provider: string = lead.provider, ask?: { id: string | null; text: string }) => {
  keepAttachment("k1", of.id, lead.id, provider, "この画像の色で", [keptFile], ask);
  writingAttachment("k1", "wire-1", false);
  finishAttachment("k1");
};
const clip = () => host.querySelector<HTMLButtonElement>("[data-attach]")!;

it("届いたか分からない添付は、この会話の添付のボタンに残り、開くと文と添付を戻す。確かめたを押すまで送らない", async () => {
  keepUnknown();
  await draw(showing());
  expect(clip().getAttribute("data-attach-kept")).toBe("unknown");
  await act(async () => clip().click());
  expect(dialog()!.querySelector("[data-attach-held]")!.textContent).toContain(ja["attach.keptUnknown"]);
  expect(fileNames()).toEqual(["kept.png"]);
  expect(box().value).toBe("この画像の色で");
  expect(submitButton().disabled).toBe(true);
  await attachSend();
  expect(attached).toEqual([]);
  await act(async () => recheck()!.click());
  expect(submitButton().disabled).toBe(false);
  await attachSend();
  expect(attached).toMatchObject([{ text: "この画像の色で", files: [{ name: "kept.png" }] }]);
});

it("残した添付は、窓を閉じても残り、本人が消すまで消えない。消すと窓は空になる", async () => {
  keepUnknown();
  await draw(showing());
  await act(async () => clip().click());
  await act(async () => [...dialog()!.querySelectorAll("button")].find((el) => el.textContent === ja["setup.cancel"])!.click());
  expect(keptAttachment(office.id, lead.id)?.state).toBe("unknown");
  expect(toasts()).toEqual([]);
  await act(async () => clip().click());
  await act(async () => dialog()!.querySelector<HTMLButtonElement>("[data-attach-forget]")!.click());
  expect(keptAttachment(office.id, lead.id)).toBeUndefined();
  expect(fileNames()).toEqual([]);
  expect(dialog()!.querySelector("[data-attach-held]")).toBeNull();
  expect(clip().getAttribute("data-attach-kept")).toBeNull();
});

it.each(["codex", "claude#other-profile"])("同じ担当枠でも AI か接続を替えたら、前に送った添付の控えは出さない（%s）", async (agent) => {
  keepUnknown(office, agent);
  await draw(showing());
  expect(clip().getAttribute("data-attach-kept")).toBeNull();
  await act(async () => clip().click());
  expect(fileNames()).toEqual([]);
});

it("控えを送ったときに答えていた質問と、いま表示している質問が違えば、窓で両方を名指しする", async () => {
  keepUnknown(office, lead.provider, { id: "q-a", text: "見出しの色は？" });
  await draw(showing(B()));
  await act(async () => clip().click());
  const moved = dialog()!.querySelector("[data-attach-ask-moved]");
  expect(moved?.textContent).toContain("見出しの色は？");
  expect(moved?.textContent).toContain("公開日はいつにしますか？");
  expect(submitButton().disabled).toBe(true);
});

it("控えを送ったときと同じ質問を表示していれば、名指しの知らせは出さない。新しい指示だった控えに質問が出たら知らせる", async () => {
  keepUnknown(office, lead.provider, { id: "q-a", text: "見出しの色は？" });
  await draw(showing(A()));
  await act(async () => clip().click());
  expect(dialog()!.querySelector("[data-attach-ask-moved]")).toBeNull();
  await act(async () => [...dialog()!.querySelectorAll("button")].find((el) => el.textContent === ja["setup.cancel"])!.click());
  clearKeptAttachments();
  keepUnknown(office, lead.provider, { id: null, text: "" });
  await draw(showing(A()));
  await act(async () => clip().click());
  expect(dialog()!.querySelector("[data-attach-ask-moved]")?.textContent).toContain(ja["attach.keptAskNone"]);
});

it("先頭が同じ長い質問どうしでも、窓の名指しで見分けられる", async () => {
  const head = "次の記事の公開について確認させてください。".repeat(5);
  keepUnknown(office, lead.provider, { id: "q-a", text: head + "公開日はいつですか？" });
  await draw(showing(question("q-b", head + "公開先はどこですか？")));
  await act(async () => clip().click());
  const moved = dialog()!.querySelector("[data-attach-ask-moved]")!.textContent!;
  expect(moved).toContain("公開日はいつですか？");
  expect(moved).toContain("公開先はどこですか？");
});

it("残した添付は、別の会話の添付のボタンには出さない", async () => {
  keepUnknown();
  const other = { ...office, id: office.id + "-other" };
  await draw(showing(undefined, other), other);
  expect(clip().getAttribute("data-attach-kept")).toBeNull();
  await act(async () => clip().click());
  expect(fileNames()).toEqual([]);
});

it("入力欄に別の文があるときは、残した文で上書きせずに見せるだけにする", async () => {
  keepUnknown();
  await draw(showing());
  await type("別の依頼");
  await act(async () => clip().click());
  expect(box().value).toBe("別の依頼");
  expect(dialog()!.textContent).toContain(ja["attach.keptText"]);
  expect(fileNames()).toEqual(["kept.png"]);
});

it("確認の OK・差し戻しには、表示していた確認の番号を添える", async () => {
  const run: OfficeRun = { ...emptyRun(office), approval: { id: "ap-1", staffId: lead.id, title: "公開してよいですか", body: "中身", file: null, at: 1 },
    asks: [{ id: "ap-1", staffId: lead.id, text: "公開してよいですか", kind: "approval", route: "job", rev: 0, at: 1, state: "shown" }] };
  await draw(run);
  const card = () => host.querySelector<HTMLElement>("[data-decision=approval]")!;
  const button = (label: string) => [...card().querySelectorAll("button")].find((el) => el.textContent?.includes(label))!;
  await act(async () => button(ja["approval.ok"]).click());
  expect(approved).toEqual([[true, "", "ap-1"]]);
  await act(async () => button(ja["approval.reject"]).click());
  const reason = card().querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(reason, "見出しを直して");
    reason.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button(ja["approval.rejectSend"]).click());
  expect(approved.at(-1)).toEqual([false, "見出しを直して", "ap-1"]);
});
