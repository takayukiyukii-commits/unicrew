import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ChatProfile, UserAvatar, UserMessage } from "@/components/UserAvatar";
import { avatarSrc } from "@/lib/tauri";
import { loadSettings } from "@/lib/storage";

vi.mock("@/lib/tauri", () => ({ avatarSrc: vi.fn() }));

it("発言と設定で本人画像を共有し、切替前の応答・削除済みの画像を表示にも引用にも戻さない", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const settings = { ...loadSettings(), userAccentColor: "#336699", userEmoji: "月" };
  const render = (path: string | null) => act(async () => {
    root.render(<ChatProfile settings={{ ...settings, userAvatarPath: path }}>
      <UserAvatar avatarPath={path} emoji="月" />
      {Array.from({ length: 64 }, (_, i) => <UserMessage key={i} quotable>文章</UserMessage>)}
    </ChatProfile>);
  });
  let previous!: (value: string) => void;
  const read = vi.mocked(avatarSrc);
  read.mockImplementationOnce(() => new Promise((resolve) => { previous = resolve; }))
    .mockResolvedValueOnce("data:image/png;base64,AAAA")
    .mockResolvedValueOnce("https://example.invalid/image.png");
  try {
    await render("古い画像");
    expect(read).toHaveBeenCalledTimes(1);
    await render("現在の画像");
    await act(async () => { previous("data:image/png;base64,BBBB"); });
    expect(read).toHaveBeenCalledTimes(2);
    expect(host.querySelectorAll("img")).toHaveLength(65);
    expect(host.querySelector("img")?.src).toBe("data:image/png;base64,AAAA");
    await render(null);
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector("[data-user-avatar]")?.textContent).toBe("月");
    expect(host.querySelector<HTMLElement>("[data-user-avatar] > div")?.style.backgroundColor).toBe("rgb(51, 102, 153)");
    expect(host.querySelector("[data-quote-text]")?.textContent).toBe("文章");
    await render("外部の画像");
    expect(read).toHaveBeenCalledTimes(3);
    expect(host.querySelector("img")).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  }
});
