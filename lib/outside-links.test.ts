// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("./web-view", () => ({ openSystemPage: vi.fn(async () => {}) }));
vi.mock("./toast", () => ({ showToast: vi.fn() }));
import { followOutsideLinks } from "./outside-links";
import { showToast } from "./toast";
import { openSystemPage } from "./web-view";

let stop = () => {};
beforeEach(() => { vi.clearAllMocks(); stop = followOutsideLinks(window); });
afterEach(() => { stop(); document.body.innerHTML = ""; });
function press(href: string, init: MouseEventInit & { type?: string } = {}, early?: (e: Event) => void) {
  document.body.innerHTML = `<a target="_blank"><b>x</b></a>`;
  const link = document.querySelector("a")!;
  link.setAttribute("href", href);
  if (early) link.addEventListener("click", early);
  const event = new MouseEvent(init.type ?? "click", { bubbles: true, cancelable: true, ...init });
  link.firstElementChild!.dispatchEvent(event);
  return event.defaultPrevented;
}

it("外のページへのリンクは、押し方によらずいつものブラウザに渡す", () => {
  for (const init of [{}, { ctrlKey: true }, { shiftKey: true }, { type: "auxclick", button: 1 }]) {
    vi.mocked(openSystemPage).mockClear();
    expect(press("https://example.com/a", init)).toBe(true);
    expect(vi.mocked(openSystemPage).mock.calls).toEqual([["https://example.com/a"]]);
  }
});

it("アプリの中のリンク・先に受け止めたリンク・右クリック・開けない住所には触らない", () => {
  expect(press("/editor")).toBe(false);
  expect(press("#here")).toBe(false);
  expect(press("mailto:a@example.com")).toBe(false);
  expect(press("https://example.com/", { type: "auxclick", button: 2 })).toBe(false);
  expect(press("https://example.com/", {}, (e) => e.preventDefault())).toBe(true);
  expect(openSystemPage).not.toHaveBeenCalled();
});

it("開けなかったことを知らせる", async () => {
  vi.mocked(openSystemPage).mockRejectedValueOnce(new Error("x"));
  press("https://example.com/");
  await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.any(String), "error"));
});
