// ブラウザーの開発・本番の両方で鍵を受け取らない。旧版の保存値も読んだり消したりしない。
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

beforeEach(() => {
  vi.resetModules();
  invoke.mockReset();
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
});

describe.each(["development", "production"])("鍵の登録 %s", (mode) => {
  it("ブラウザーは保存場所にせず、旧版の値も返さない", async () => {
    vi.stubEnv("NODE_ENV", mode);
    const m = await import("./tauri");
    localStorage.setItem("unicrew.devApiKey", "legacy");
    await expect(m.getApiKeyState()).resolves.toBeNull();
    await expect(m.getOpenAiApiKeyState()).resolves.toBeNull();
    await expect(m.setApiKey("entry")).rejects.toThrow("KEY_UNAVAILABLE");
    await expect(m.setOpenAiApiKey("entry")).rejects.toThrow("KEY_UNAVAILABLE");
    await expect(m.forgetKey("anthropic")).rejects.toThrow("KEY_UNAVAILABLE");
    expect(localStorage.length).toBe(1);
    expect(localStorage.getItem("unicrew.devApiKey")).toBe("legacy");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("保存した値を返さず、空欄で既存の鍵を消さない", async () => {
    vi.stubEnv("NODE_ENV", mode);
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
    const m = await import("./tauri");
    expect(m.isTauri()).toBe(true);
    invoke.mockResolvedValueOnce("vault").mockResolvedValueOnce("device").mockResolvedValueOnce("empty");
    await expect(m.getApiKeyState()).resolves.toBe("vault");
    await expect(m.getOpenAiApiKeyState()).resolves.toBe("device");
    await expect(m.getApiKeyState()).resolves.toBeNull();
    expect(invoke.mock.calls).toEqual(["anthropic", "openai", "anthropic"].map((slot) => ["api_key_status", { slot }]));
    invoke.mockResolvedValueOnce("unexpected");
    await expect(m.getApiKeyState()).rejects.toThrow("KEY_UNAVAILABLE");
    await expect(m.setOpenAiApiKey("")).rejects.toThrow("KEY_INVALID");
    expect(invoke).toHaveBeenCalledTimes(4);
    invoke.mockResolvedValueOnce("empty");
    await m.forgetKey("openai");
    expect(invoke).toHaveBeenLastCalledWith("api_key_store", { slot:"openai", key:"", remove:true });
    expect(localStorage.length).toBe(0);
  });
});
