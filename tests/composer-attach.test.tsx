import React, { act, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StaffThread } from "@/components/office/CrewChat";
import { BossDesk, useDeskEdits } from "@/components/office/OfficePanels";
import { WindowHost } from "@/components/office/ConversationWindows";
import type { ConversationWindows } from "@/lib/office/conversation-window";
import { keepDroppedFiles } from "@/lib/file-drop";
import { officeMessages } from "@/lib/office/i18n";
import { setLocale } from "@/lib/i18n";
import { emptyRun } from "@/lib/office/engine";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { officeTheme } from "@/lib/office/themes";
import type { Attachment } from "@/lib/office/attachments";
import { loadSettings } from "@/lib/storage";
import { showToast } from "@/lib/toast";

vi.mock("@/lib/tauri", async (original) => ({ ...await original<typeof import("@/lib/tauri")>(),
  isTauri: () => true, referenceNames: async () => ({ entries: [], truncated: false }), agentModelCatalog: async () => null }));
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));
vi.mock("@/components/VoiceInputButton", () => ({ VoiceInputButton: () => null }));

const ja = officeMessages.ja;
const base = buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/sample", now: 1 });
const office = { ...base, staff: base.staff.map((s) => ({ ...s, provider: "claude" as const })) };
const member = office.staff.find((s) => !s.lead)!;
const run = emptyRun(office);
const noop = () => {};
const PNG = [137, 80, 78, 71, 13, 10, 26, 10];
const png = (name = "image.png", size = 20) => {
  const bytes = new Uint8Array(size);
  bytes.set(PNG);
  return new File([bytes], name, { type: "image/png" });
};
const note = (name: string, body: string) => new File([body], name, { type: "text/plain" });

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
let sent: { text: string; files: readonly Attachment[] }[];
let bitmap: { width: number; height: number };

function Desk({ staff, ready = true, start = "" }: { staff?: boolean; ready?: boolean; start?: string }) {
  const [text, setText] = useState(start);
  const edits = useDeskEdits(office.id, run.approval);
  const onAttach = ready ? (body: string, files: readonly Attachment[]) => { sent.push({ text: body, files }); return true; } : undefined;
  return staff ? <StaffThread office={office} run={run} staff={member} draft={text} setDraft={setText} onAttach={onAttach}
    settings={loadSettings()} picked={null} setPicked={noop} onOrganize={noop} onEdit={noop} onBackToLead={noop} onDirect={() => true} />
    : <BossDesk edits={edits} office={office} run={run} theme={officeTheme(office.theme)} text={text}
      setText={setText} settings={loadSettings()} picked={null} setPicked={noop} onSend={() => true} onAttach={onAttach}
      canSteer={false} onSteer={() => false} onRevise={noop} onApprove={noop} onPermission={noop}
      onStop={noop} onOpenFile={noop} onPickWorkspace={noop} />;
}
const draw = (element: React.ReactNode) => act(async () => root.render(element));
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)); });
/** 画像の読み込みは、混んだ PC では 30ms で終わらない。そろうまで待つ（そろわなければ、後の確かめで落ちる）。 */
const until = async (ready: () => boolean) => { for (let i = 0; i < 200 && !ready(); i++) await settle(); };
const box = () => host.querySelector<HTMLTextAreaElement>("[data-chat-composer] > textarea")!;
const dialog = () => host.querySelector<HTMLDialogElement>("[data-chat-composer] dialog[open]");
const names = () => [...dialog()!.querySelectorAll("span.font-semibold")].map((el) => el.textContent);

function transfer(kind: string, files: File[], text: string) {
  const event = new Event(kind, { bubbles: true, cancelable: true });
  const data = { files, types: files.length ? ["Files"] : ["text/plain"], getData: (type: string) => type === "text/plain" ? text : "", dropEffect: "" };
  Object.defineProperty(event, kind === "paste" ? "clipboardData" : "dataTransfer", { value: data });
  return event;
}
/** 貼った・落とした結果。既定の動きを止めたら true。 */
async function give(kind: "paste" | "drop" | "dragover", files: File[], text = "", target: Element = box()) {
  const event = transfer(kind, files, text);
  await act(async () => { target.dispatchEvent(event); });
  await settle();
  return event.defaultPrevented;
}

// jsdom に無い物だけを足す。
function dialogs(view: Window & typeof globalThis) {
  view.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  view.HTMLDialogElement.prototype.close = function () { this.open = false; };
}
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
  dialogs(window);
  bitmap = { width: 100, height: 80 };
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ ...bitmap, close: noop })));
  localStorage.clear();
  setLocale("ja");
  sent = [];
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([["主会話", false], ["担当", true]])("%sに画像を貼ると、書きかけを残したまま確認の窓に1件入り、人が押して送る", async (_, staff) => {
  await draw(<Desk staff={staff} start="ここがおかしい" />);
  expect(await give("paste", [png()])).toBe(true);
  expect(names()).toEqual(["image.png"]);
  expect(dialog()!.textContent).toContain(ja["attach.pasted"]);
  expect(dialog()!.querySelector("textarea")!.value).toBe("ここがおかしい");
  expect(box().value).toBe("ここがおかしい");
  expect(sent).toHaveLength(0);
  await act(async () => [...dialog()!.querySelectorAll("button")].find((el) => el.textContent === ja["attach.send"])!.click());
  expect(sent).toMatchObject([{ text: "ここがおかしい", files: [{ kind: "image", name: "image.png" }] }]);
});

it("文字と画像の両方なら文字を優先する。ファイル名だけの文はファイルとして受け取る", async () => {
  await draw(<Desk />);
  expect(await give("paste", [png()], "A1\tB1\r\nA2\tB2")).toBe(false);
  expect(dialog()).toBeNull();
  expect(await give("paste", [], "短い文")).toBe(false);
  expect(await give("paste", [png("写真.png")], "写真.png")).toBe(true);
  expect(names()).toEqual(["写真.png"]);
});

it("入れた後に4,000字を超える文は、切らずに添付にする。ちょうど4,000字は今までどおり", async () => {
  await draw(<Desk start={"あ".repeat(10)} />);
  box().setSelectionRange(10, 10);
  expect(await give("paste", [], "い".repeat(3990))).toBe(false);
  expect(dialog()).toBeNull();
  box().setSelectionRange(0, 10);
  expect(await give("paste", [], "い".repeat(4000))).toBe(false);
  box().setSelectionRange(10, 10);
  const long = "1行目\r\n" + "う".repeat(5000) + "最後";
  expect(await give("paste", [], long)).toBe(true);
  expect(names()).toEqual(["pasted-text.txt"]);
  expect(dialog()!.querySelector("pre")!.textContent).toBe(long.replace("\r\n", "\n"));
  expect(dialog()!.textContent).toContain("5,006字");
  expect(box().value).toBe("あ".repeat(10));
  // 窓の依頼文に貼ったときも同じ。名前は重ねない
  expect(await give("paste", [], "え".repeat(4100), dialog()!.querySelector("textarea")!)).toBe(true);
  expect(names()).toEqual(["pasted-text.txt", "pasted-text-2.txt"]);
});

it("添付できない間は何も入れず、理由を知らせる", async () => {
  await draw(<Desk ready={false} start="書きかけ" />);
  expect(await give("paste", [png()])).toBe(true);
  expect(showToast).toHaveBeenLastCalledWith(ja["attach.blocked"], "error");
  expect(await give("drop", [png()])).toBe(true);
  expect(await give("paste", [], "お".repeat(4001))).toBe(true);
  expect(showToast).toHaveBeenLastCalledWith(ja["attach.longBlocked"], "error");
  expect(showToast).toHaveBeenCalledTimes(3);
  expect(dialog()).toBeNull();
  expect(box().value).toBe("書きかけ");
  // 断った物を覚えておいて、後で窓を開いたときに入れない
  await draw(<Desk start="書きかけ" />);
  await act(async () => host.querySelector<HTMLButtonElement>("[data-attach]")!.click());
  await settle();
  expect(names()).toEqual([]);
  await act(async () => [...dialog()!.querySelectorAll("button")].find((el) => el.textContent === ja["setup.cancel"])!.click());
  await draw(<Desk ready={false} start="書きかけ" />);
  await give("dragover", [png()]);
  expect(host.querySelector("[data-drop-here]")).toBeNull();
});

it("落とす間だけ枠を出し、落としたファイルを入れる。画像9枚と48KB超は断り、先の分は残す", async () => {
  await draw(<Desk />);
  const bar = host.querySelector(".crew-composer-bar")!;
  expect(await give("dragover", [note("a.txt", "a")], "", bar)).toBe(true);
  expect(host.querySelector("[data-drop-here]")!.textContent).toBe(ja["attach.drop"]);
  expect(await give("drop", [note("a.txt", "a"), note("b.md", "b")], "", bar)).toBe(true);
  expect(host.querySelector("[data-drop-here]")).toBeNull();
  expect(names()).toEqual(["a.txt", "b.md"]);
  expect(dialog()!.textContent).toContain(ja["attach.dropped"]);
  await give("paste", [note("big.txt", "x".repeat(48_001))], "", dialog()!.querySelector("textarea")!);
  expect(dialog()!.textContent).toContain(ja["attach.size"]);
  await give("paste", Array.from({ length: 9 }, (_, i) => png(i + ".png")), "", dialog()!);
  expect(dialog()!.textContent).toContain(ja["attach.size"]);
  expect(names()).toEqual(["a.txt", "b.md"]);
  await give("paste", [note("tool.exe", "MZ")], "", dialog()!);
  expect(dialog()!.textContent).toContain(ja["attach.file"]);
  await give("paste", [png("1.png"), png("2.png")], "", dialog()!);
  await until(() => names().length === 4);
  expect(names()).toHaveLength(4);
});

/** 描いた面の代わり。PNG は大きいまま、JPEG は 0.75 で上限に収まる。 */
function canvas(sizes: Record<string, number>) {
  const made: HTMLCanvasElement[] = [];
  const ctx = { drawImage: vi.fn(), fillRect: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    made.push(this);
    return ctx as never;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done, type, quality) => {
    const bytes = new Uint8Array(sizes[quality ?? "png"]);
    bytes.set(type === "image/png" ? PNG : [255, 216, 255]);
    done(new Blob([bytes], { type }));
  });
  return { made, ctx };
}

it("2MB を超える PNG は縮めて入れ、名前の拡張子を中身の形式に合わせ、使った面を片づける", async () => {
  bitmap = { width: 4000, height: 2000 };
  const { made, ctx } = canvas({ png: 3_000_000, 0.9: 2_500_000, 0.75: 900_000 });
  await draw(<Desk />);
  await give("paste", [png("画面.v2.png", 2_400_000)]);
  expect(names()).toEqual(["画面.v2.jpg"]);
  expect(dialog()!.textContent).toContain(ja["attach.shrunk"]);
  expect(dialog()!.querySelector("img")!.getAttribute("src")).toMatch(/^data:image\/jpeg;base64,\/9j/);
  expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2000, 1000);
  // 透明な所を黒くしない
  expect(ctx.fillRect).toHaveBeenCalledOnce();
  expect(made.map((el) => el.width)).toEqual([0]);
});

it("軽くても縦横が大きすぎる画像は縮める。収まる画像には手を付けない。選んだときも同じ", async () => {
  const { made } = canvas({ png: 500 });
  await draw(<Desk />);
  await give("paste", [png("ok.png")]);
  expect(made).toHaveLength(0);
  expect(dialog()!.textContent).not.toContain(ja["attach.shrunk"]);
  bitmap = { width: 9000, height: 300 };
  // 縮めた後に読み直す時は、収まった大きさを返す
  let reads = 0;
  vi.mocked(createImageBitmap).mockImplementation((async () =>
    ({ ...(reads++ ? { width: 2000, height: 67 } : bitmap), close: noop })) as never);
  const input = dialog()!.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", { configurable: true, value: [png("長い.png")] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle();
  expect(made).toHaveLength(1);
  expect(names()).toEqual(["ok.png", "長い.png"]);
  expect(dialog()!.textContent).toContain(ja["attach.shrunk"]);
});

it("手で打って切れたときは1回だけ知らせ、減らした後はまた知らせる", async () => {
  for (const staff of [false, true]) {
    vi.mocked(showToast).mockClear();
    await draw(<Desk key={String(staff)} staff={staff} />);
    expect(box().maxLength).toBe(-1);
    const type = (text: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), text);
      box().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await type("か".repeat(4000));
    expect(showToast).not.toHaveBeenCalled();
    await type("か".repeat(4001));
    await type("か".repeat(4001));
    expect(box().value).toHaveLength(4000);
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(ja["attach.limit"].replace("{n}", "4,000"), "error");
    await type("か".repeat(3999));
    await type("か".repeat(4001));
    expect(showToast).toHaveBeenCalledTimes(2);
  }
});

it("別の窓に出した会話でも同じに受け取り、元の窓の会話には入れない", async () => {
  const frame = document.body.appendChild(document.createElement("iframe"));
  dialogs(frame.contentWindow as never);
  const other = frame.contentDocument!.body.appendChild(document.createElement("div"));
  await draw(<><Desk />{createPortal(<Desk start="別の窓" />, other)}</>);
  const away = other.querySelector<HTMLTextAreaElement>("[data-chat-composer] > textarea")!;
  expect(await give("paste", [png()], "", away)).toBe(true);
  expect(other.querySelector("dialog[open] span.font-semibold")!.textContent).toBe("image.png");
  expect(dialog()).toBeNull();
  frame.remove();
});

it("別の窓でも、受け取る場所の外に落としたファイルで会話を消さない", async () => {
  const frame = document.body.appendChild(document.createElement("iframe"));
  const view = frame.contentWindow!;
  const chat = frame.contentDocument!.body.appendChild(document.createElement("div"));
  const items = [{ key: "k", id: "w", view, chat }];
  const manager = { subscribe: () => noop, snapshot: () => items, closeAll: noop } as unknown as ConversationWindows;
  await draw(<WindowHost manager={manager} offices={[]} current={null} canSwitch={false} options={{}} stopOnEscape={noop}
    blocked={false} activate={() => false} drafts={{}} edit={noop} standard width="normal" contrast={false}>{null}</WindowHost>);
  expect(await give("drop", [png()], "", chat)).toBe(true);
  expect(await give("drop", [], "文字", chat)).toBe(false);
  await draw(null);
  frame.remove();
});

it("受け取る場所の外に落としたファイルで画面を切り替えない。文字・選ぶ欄・受け取り済みには触らない", async () => {
  const stop = keepDroppedFiles(window);
  const out = document.body.appendChild(document.createElement("input"));
  const fire = (kind: string, files: File[], target: Element = document.body) => {
    const event = transfer(kind, files, "x");
    target.dispatchEvent(event);
    return event;
  };
  try {
    for (const kind of ["dragover", "drop"]) {
      expect(fire(kind, [png()]).defaultPrevented).toBe(true);
      expect(fire(kind, []).defaultPrevented).toBe(false);
      out.type = "file";
      expect(fire(kind, [png()], out).defaultPrevented).toBe(false);
      out.type = "text";
    }
    const taken = transfer("dragover", [png()], "");
    taken.preventDefault();
    document.body.dispatchEvent(taken);
    expect((taken as DragEvent).dataTransfer!.dropEffect).toBe("");
  } finally { stop(); out.remove(); }
  expect(fire("drop", [png()]).defaultPrevented).toBe(false);
});
