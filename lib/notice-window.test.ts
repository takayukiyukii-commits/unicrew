import { it, expect, vi } from "vitest";
import { noticeWindow, registerNoticeWindow, subscribeNoticeWindow } from "./notice-window";

it("操作中の一窓にだけ知らせを出し、前の窓の遅い終了では元に戻さない", () => {
  const child = () => Object.assign(new EventTarget(), {
    document: document.implementation.createHTMLDocument(),
  }) as unknown as Window;
  const a = child(), b = child();
  const notify = vi.fn();
  const unsub = subscribeNoticeWindow(notify);
  const closeA = registerNoticeWindow(a);
  const closeB = registerNoticeWindow(b);
  try {
    expect(noticeWindow()).toBeNull();
    a.dispatchEvent(new Event("focus"));
    expect(noticeWindow()).toBe(a.document);
    b.dispatchEvent(new Event("focus"));
    a.dispatchEvent(new Event("blur"));
    closeA();
    expect(noticeWindow()).toBe(b.document);
    b.dispatchEvent(new Event("pagehide"));
    b.dispatchEvent(new Event("focus"));
    expect(noticeWindow()).toBeNull();
    expect(notify).toHaveBeenCalledTimes(3);
    const c = child();
    const closeC = registerNoticeWindow(c);
    try {
      c.document.dispatchEvent(new Event("focusin"));
      expect(noticeWindow()).toBe(c.document);
      document.dispatchEvent(new Event("pointerdown"));
      expect(noticeWindow()).toBeNull();
      c.document.dispatchEvent(new Event("keydown"));
      expect(noticeWindow()).toBe(c.document);
      document.dispatchEvent(new Event("keydown"));
      expect(noticeWindow()).toBeNull();
    } finally {
      closeC();
    }
  } finally {
    closeA();
    closeB();
    unsub();
  }
});
