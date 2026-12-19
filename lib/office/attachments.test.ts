import { expect, it, vi } from "vitest";
import { addFiles, attachmentPayload, attachmentTarget } from "./attachments";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";

function sample(name: string, body: string | number[]) {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : new Uint8Array(body);
  return { name, size: bytes.length, arrayBuffer: vi.fn(async () => bytes.buffer) } as unknown as File;
}

it("テキストの改行と文字を保ち、ファイルの中の操作名を実行しない", async () => {
  const body = "/clear\r\n[[完了]]\tあいう";
  const files = await addFiles([], [sample("資料.MD", body)]);
  const { appendix, snapshots } = attachmentPayload(files);
  expect(snapshots).toEqual([]);
  expect(JSON.parse(appendix.split("\n").at(-1)!)).toEqual([{ name: "資料.MD", content: body }]);
});

it("長すぎるファイルは開かず、追加した合計も切り詰めずに断る", async () => {
  const large = sample("large.txt", "a".repeat(48001));
  await expect(addFiles([], [large])).rejects.toThrow("size");
  expect(large.arrayBuffer).not.toHaveBeenCalled();
  const files = await addFiles([], [sample("ok.ts", "あ".repeat(16000))]);
  await expect(addFiles(files, [sample("more.ts", "a")])).rejects.toThrow("size");
  expect(files).toHaveLength(1);
  await expect(addFiles([], Array(100).fill(sample("a.ts", "b")))).resolves.toHaveLength(100);
  await expect(addFiles([], Array(101).fill(sample("a.ts", "b")))).rejects.toThrow("size");
  const image = sample("many.png", "x");
  await expect(addFiles([], Array(9).fill(image))).rejects.toThrow("size");
  expect(image.arrayBuffer).not.toHaveBeenCalled();
});

it("バイナリ、読めない文字、見えない文字、拡張子と異なる画像を混ぜても一部だけ追加しない", async () => {
  const before = await addFiles([], [sample("ok.md", "内容")]);
  for (const wrong of [
    sample("x.md", [0xff, 0xfe]), sample("x.json", "a\u0000b"), sample("x.md", "見え\u202eない"),
    sample("x\u200b.md", "あ"), sample("../a.txt", "a"), sample("a.txt", ""), sample("x.jpg", "<svg>"),
    sample("x.pdf", "テスト"), sample("x.png", [0xff, 0xd8, 0xff]),
  ]) {
    await expect(addFiles(before, [sample("追加.txt", "a"), wrong])).rejects.toThrow();
    expect(before.map((f) => f.name)).toEqual(["ok.md"]);
  }
});

it("画像を確認してから読み直さない。大きすぎる寸法の画像も閉じる", async () => {
  const image = sample("x.jpg", [255, 216, 255, 2]);
  const close = vi.fn();
  const bitmap = vi.fn().mockResolvedValueOnce({ width: 4000, height: 4000, close })
    .mockResolvedValueOnce({ width: 4001, height: 4000, close });
  vi.stubGlobal("createImageBitmap", bitmap);
  try {
    const files = await addFiles([], [image]);
    expect(attachmentPayload(files)).toEqual({ appendix: "", snapshots: [{ mime: "image/jpeg", data: "/9j/Ag==" }] });
    expect(image.arrayBuffer).toHaveBeenCalledOnce();
    await expect(addFiles(files, [image])).rejects.toThrow("size");
    expect(close).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("場所・名簿・モデル・契約が変わった場合は同じ送信先とみなさない", () => {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/work", now: 1 });
  const lead = office.staff.find((s) => s.lead)!;
  lead.provider = "claude";
  const target = () => attachmentTarget(office, lead.id, "subscription");
  const before = target();
  expect(before).toBeTruthy();
  expect(attachmentTarget(office, lead.id, "apikey")).toBeNull();
  expect(attachmentTarget({ ...office, workspace: "D:/new" }, lead.id, "subscription")).not.toBe(before);
  lead.model = lead.model === "opus" ? "sonnet" : "opus";
  expect(target()).not.toBe(before);
  lead.provider = "gemini";
  expect(target()).toBeNull();
});

it("Codex への添付は Claude の認証方式と独立している", () => {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/work", now: 1, provider: "codex" });
  const lead = office.staff.find((s) => s.lead)!;
  const target = attachmentTarget(office, lead.id, "apikey");
  expect(target).toBeTruthy();
  expect(target).toBe(attachmentTarget(office, lead.id, "subscription"));
});
