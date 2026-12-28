// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { cliStatus, listenOpenFolder, type OpenRequest } from "./cli-command";

const fake = vi.hoisted(() => ({
  tauri: true,
  order: [] as string[],
  handler: null as null | ((e: { payload: unknown }) => void),
  invoke: vi.fn(),
  stop: vi.fn(),
}));
vi.mock("./tauri", () => ({ isTauri: () => fake.tauri }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fake.invoke }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    listen: async (name: string, cb: (e: { payload: unknown }) => void) => {
      fake.order.push("listen:" + name);
      fake.handler = cb;
      return fake.stop;
    },
  }),
}));

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.resetAllMocks();
  fake.tauri = true;
  fake.order = [];
  fake.handler = null;
});

it("受け口を作ってから、預けた依頼を取り出す。知らせが来るたびに預けた分だけを扱う", async () => {
  const queue: unknown[] = [{ folder: "D:/work", ok: true }, { folder: "D:/next", ok: true }, null, { folder: "D:/net", ok: false }];
  fake.invoke.mockImplementation(async (cmd: string) => {
    fake.order.push(cmd);
    return queue.shift() ?? null;
  });
  const got: OpenRequest[] = [];
  const stop = await listenOpenFolder((r) => got.push(r));
  expect(fake.order).toEqual(["listen:cli:open-folder", "cli_take_open_folder"]);
  expect(got).toEqual([{ folder: "D:/work", ok: true }]);
  // 知らせの中身は使わない（中身を信じると、預けた分と合わせて2回扱ってしまう）。
  fake.handler?.({ payload: "D:/ignored" });
  await settle();
  fake.handler?.({ payload: null });
  await settle();
  fake.handler?.({ payload: null });
  await settle();
  expect(got).toEqual([{ folder: "D:/work", ok: true }, { folder: "D:/next", ok: true }, { folder: "D:/net", ok: false }]);
  expect(stop).toBe(fake.stop);
});

it("形の崩れた依頼は扱わず、取り出しに失敗しても受け口は残る", async () => {
  fake.invoke.mockRejectedValueOnce(new Error("gone"));
  const got: OpenRequest[] = [];
  await listenOpenFolder((r) => got.push(r));
  expect(got).toEqual([]);
  for (const bad of [{ folder: "", ok: true }, { folder: 3, ok: true }, "D:/x"]) {
    fake.invoke.mockResolvedValueOnce(bad);
    fake.handler?.({ payload: null });
    await settle();
  }
  expect(got).toEqual([]);
  fake.invoke.mockResolvedValueOnce({ folder: "D:/later" });
  fake.handler?.({ payload: null });
  await settle();
  expect(got).toEqual([{ folder: "D:/later", ok: false }]);
});

it("アプリの外（ブラウザ）では何も呼ばない", async () => {
  fake.tauri = false;
  const got: OpenRequest[] = [];
  const stop = await listenOpenFolder((r) => got.push(r));
  stop();
  expect(await cliStatus()).toMatchObject({ supported: false, installed: false });
  expect(fake.invoke).not.toHaveBeenCalled();
  expect(fake.order).toEqual([]);
});
