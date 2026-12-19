import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { PluginAvatar } from "@/components/PluginAvatar";
import { fetchGithubAvatar } from "@/lib/tauri";

vi.mock("@/lib/tauri", () => ({ fetchGithubAvatar: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); });

it("表示する作成者が替わった後に前の画像が届いても、新しい作成者の画像を保つ", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const pending = new Map<string, (src: string) => void>();
  vi.mocked(fetchGithubAvatar).mockImplementation((user) => new Promise((done) => pending.set(user, done)));
  const draw = (author: string | null) => act(async () => {
    root.render(<PluginAvatar name="Sample" namespace={null} category={null} author={author} />);
  });
  const image = () => host.querySelector("img")?.getAttribute("src");
  try {
    await draw("First");
    await draw("Second");
    await act(async () => { pending.get("Second")!("data:image/png;base64,c2Vjb25k"); });
    expect(image()).toBe("data:image/png;base64,c2Vjb25k");
    await act(async () => { pending.get("First")!("data:image/png;base64,Zmlyc3Q="); });
    expect(image()).toBe("data:image/png;base64,c2Vjb25k");
    await draw(null);
    expect(image()).toBeUndefined();
    expect(host.textContent).toBe("SA");
    expect(fetchGithubAvatar).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});
