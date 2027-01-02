// スマホの RUNner から届いた資料。
import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n";
import { dismissNotice, getNotices } from "../../notices";
import { FILE_NAME, FRAME_BYTES, PART_BYTES } from "../../remote/desk/contract";
import { withoutPapers } from "../paper-names";
import { deleteRun } from "../store";
import { dropPapers, PAPER_BYTES, PAPER_COUNT, paperFolder, paperNote, placePapers, putPaper } from "./papers";

const rust = vi.hoisted(() => ({ put: vi.fn(), place: vi.fn(), folder: vi.fn(), drop: vi.fn() }));
vi.mock("../../tauri", async (original) => ({ ...(await original<typeof import("../../tauri")>()),
  phoneFilePut: rust.put, phoneFilesPlace: rust.place, phoneFilesFolder: rust.folder, phoneFilesDrop: rust.drop }));

const A = "0a1b2c3d-0000-4000-8000-00000000000a", B = "0a1b2c3d-0000-4000-8000-00000000000b";
const piece = (patch: object = {}) => ({ id: A, name: "見積書.pdf", size: 8, at: 0, d: "MTIzNA==", ...patch });

beforeEach(() => {
  setLocale("ja");
  rust.put.mockReset().mockResolvedValue(4);
  rust.place.mockReset();
  rust.folder.mockReset().mockResolvedValue(null);
  rust.drop.mockReset().mockResolvedValue([]);
});

it("上限は Rust の置き場と同じで、いちばん長い名前の一片も1枠に収まる", () => {
  const source = readFileSync("src-tauri/src/phone_files.rs", "utf8");
  const limit = (name: string) => source.match(new RegExp(`const ${name}: \\w+ = ([\\d* ]+);`))![1].split("*").reduce((all, n) => all * Number(n), 1);
  expect([limit("MAX_FILE"), limit("MAX_COUNT")]).toEqual([PAPER_BYTES, PAPER_COUNT]);
  expect(limit("MAX_PIECE")).toBeGreaterThanOrEqual(PART_BYTES);
  const args = piece({ name: "資".repeat(FILE_NAME), size: PAPER_BYTES, at: PAPER_BYTES - 1, d: btoa("\xff".repeat(PART_BYTES)) });
  const frame = JSON.stringify({ t: "desk", conv: A, msg: { t: "read", id: B, op: "file.put", args } });
  expect(new TextEncoder().encode(frame).length).toBeLessThan(FRAME_BYTES);
});

it("同じ資料の片は、届いた順に1つずつ書く。ほかの資料は待たせない", async () => {
  let written = (_: number) => {};
  rust.put.mockImplementationOnce(() => new Promise((done) => { written = done; }));
  const first = putPaper(piece()), second = putPaper(piece({ at: 4 })), other = putPaper(piece({ id: B }));
  await expect(other).resolves.toEqual({ data: { got: 4 } });
  expect(rust.put.mock.calls.map(([id, , , at]) => [id, at])).toEqual([[A, 0], [B, 0]]);
  rust.put.mockResolvedValueOnce(8);
  written(4);
  expect([await first, await second]).toEqual([{ data: { got: 4 } }, { data: { got: 8 } }]);
  expect(rust.put).toHaveBeenLastCalledWith(A, "見積書.pdf", 8, 4, "MTIzNA==");
});

it("書けなかった一片は、理由を返して次の片を止めない", async () => {
  rust.put.mockRejectedValueOnce("too_big").mockRejectedValueOnce("full");
  expect(await Promise.all([putPaper(piece()), putPaper(piece()), putPaper(piece())])).toEqual([{ why: "too_big" }, { why: "failed" }, { data: { got: 4 } }]);
  rust.put.mockClear();
  for (const bad of [{ id: 1 }, { name: "資".repeat(FILE_NAME + 1) }, { size: "8" }, { at: -1 }, { at: 0.5 }, { d: null }]) {
    expect(await putPaper(piece(bad))).toEqual({ why: "bad" });
  }
  expect(rust.put).not.toHaveBeenCalled();
});

it("資料を渡した会話の置き場を覚え、開き直したあとは PC に確かめる", async () => {
  rust.place.mockResolvedValueOnce({ folder: "D:/papers/one", names: ["a.pdf"] });
  expect(await placePapers("one", [A])).toEqual(["a.pdf"]);
  expect(await paperFolder("one")).toBe("D:/papers/one");
  expect(rust.folder).not.toHaveBeenCalled();
  // 送り終えていない資料は渡さない
  rust.place.mockRejectedValueOnce("files").mockResolvedValueOnce({ folder: "D:/papers/two", names: ["a.pdf"] });
  expect(await placePapers("two", [A])).toBe("files");
  expect(await placePapers("two", [A, B])).toBe("failed");
  expect(await paperFolder("two")).toBeUndefined();
  // 前に開いていたときに届いた資料。読めなかった結果は覚えず、分かった結果は聞き直さない
  rust.folder.mockReset().mockRejectedValueOnce(new Error("disk")).mockResolvedValueOnce("D:/papers/old");
  expect([await paperFolder("old"), await paperFolder("old"), await paperFolder("old")]).toEqual([undefined, "D:/papers/old", "D:/papers/old"]);
  expect(rust.folder).toHaveBeenCalledTimes(2);
});

it("置き場を確かめている間に資料が届いたら、届いた方を使う", async () => {
  let answer = (_: string | null) => {};
  rust.folder.mockReturnValueOnce(new Promise((done) => { answer = done; }));
  rust.place.mockResolvedValueOnce({ folder: "D:/papers/now", names: ["a.pdf"] });
  const asking = paperFolder("now");
  await placePapers("now", [A]);
  answer(null);
  expect(await asking).toBe("D:/papers/now");
});

it("会話を消したら、届いた資料も消す", async () => {
  rust.place.mockResolvedValueOnce({ folder: "D:/papers/gone", names: ["a.pdf"] });
  await placePapers("gone", [A]);
  deleteRun("gone");
  expect(rust.drop).toHaveBeenCalledWith("gone");
  expect(await paperFolder("gone")).toBeUndefined();
  expect(getNotices()).toEqual([]);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  rust.drop.mockRejectedValueOnce("failed");
  await dropPapers("gone");
  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
});

it("ほかのアプリが開いていて消せない資料は、どれが残っているかと、閉じれば消えることを知らせる", async () => {
  rust.drop.mockResolvedValueOnce(["見積書.pdf"]).mockResolvedValueOnce(["見積書.pdf", "写真.jpg"]);
  deleteRun("one");
  await vi.waitFor(() => expect(getNotices()).toHaveLength(1));
  await dropPapers("two");
  expect(getNotices().map(({ kind, body }) => [kind, body])).toEqual([
    ["warning", "消した会話の資料「見積書.pdf」が、まだこのPCに残っています。ほかのアプリで開いていると消せません。閉じると、UNICREWが自動で消します。"],
    ["warning", "消した会話の資料「見積書.pdf」など2件が、まだこのPCに残っています。ほかのアプリで開いていると消せません。閉じると、UNICREWが自動で消します。"],
  ]);
  for (const { id } of getNotices()) dismissNotice(id);
});

it("依頼の最後に資料の名前を足し、本人の文に戻すときは外す", () => {
  expect(paperNote([])).toBe("");
  expect(paperNote(["見積書.pdf", "image (2).jpg"])).toBe("\n\n（添付：見積書.pdf、image (2).jpg）");
  expect(withoutPapers("比べて\n\n期限は金曜" + paperNote(["a.pdf"]))).toBe("比べて\n\n期限は金曜");
  setLocale("en");
  expect(paperNote(["a.pdf", "b.png"])).toBe("\n\n(Attached: a.pdf, b.png)");
  // 日本語で使っていたときの記録も外す
  expect(withoutPapers("比べて\n\n（添付：a.pdf）")).toBe("比べて");
  for (const text of ["（添付：a.pdf）", "比べて\n（添付：a.pdf）", "（添付：a）\n\n比べて"]) expect(withoutPapers(text)).toBe(text);
});
