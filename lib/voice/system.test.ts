import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn(async (_command: string) => {}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { SETTINGS_KEY } from "@/lib/storage";
import { disarmVoiceSend, isVoiceSendArmed } from "@/lib/voice-send";
import { startSystemDictation, tapEnabled } from "./system";

beforeEach(() => {
  localStorage.clear();
  invoke.mockReset();
  disarmVoiceSend();
});

describe("OS の音声入力の入口", () => {
  it("何も設定していなければ開き、開いてから「送信」の合図を聞く", async () => {
    invoke.mockImplementation(async () => { expect(isVoiceSendArmed()).toBe(false); });
    expect(await startSystemDictation()).toBe("started");
    expect(invoke.mock.calls).toEqual([["start_voice_typing"]]);
    expect(isVoiceSendArmed()).toBe(true);
  });

  it.each([
    ["この端末で文字にする", JSON.stringify({ voiceInput: "local" })],
    ["知らない値", JSON.stringify({ voiceInput: "cloud" })],
    ["空の値", JSON.stringify({ voiceInput: null })],
    ["壊れた設定", '{"voiceInput":"loc'],
    ["形の違う設定", '"local"'],
  ])("%s のときは、声を外へ出さない", async (_name, saved) => {
    localStorage.setItem(SETTINGS_KEY, saved);
    expect(await startSystemDictation()).toBe("local");
    expect(invoke).not.toHaveBeenCalled();
    expect(isVoiceSendArmed()).toBe(false);
  });

  it("開けなかったら、「送信」の合図は聞かない", async () => {
    invoke.mockRejectedValue("だめ");
    await expect(startSystemDictation()).rejects.toBe("だめ");
    expect(isVoiceSendArmed()).toBe(false);
  });

  it("短押しは Windows だけ。オフにした人には効かせない", () => {
    const agent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0)");
    expect(tapEnabled({})).toBe(true);
    expect(tapEnabled({ pttTap: false })).toBe(false);
    agent.mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    expect(tapEnabled({})).toBe(false);
    agent.mockRestore();
  });

  // ほかから直接呼ぶと、「この端末で文字にする」を選んだ人の声が外へ出る
  it("OS の音声入力を呼ぶのは、ここだけ", () => {
    const found: string[] = [];
    const look = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) look(path);
        else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) && readFileSync(path, "utf8").includes("start_voice_typing")) {
          found.push(path.replaceAll("\\", "/"));
        }
      }
    };
    for (const dir of ["app", "components", "lib"]) look(dir);
    expect(found).toEqual(["lib/voice/system.ts"]);
  });
});

it("音声入力を始められないときの文は、日本語と英語の両方がある（画面にそのまま出る）", () => {
  const rust = readFileSync(join(process.cwd(), "src-tauri/src/voice.rs"), "utf8");
  const errors = rust.split(/\bErr\(/).slice(1);
  expect(errors).toHaveLength(4);
  for (const error of errors) {
    const [, ja, en] = /^crate::ui_lang::tr\(\s*"([^"]+)",\s*"([^"]+)"/.exec(error) ?? [];
    expect(ja, error.slice(0, 60)).toMatch(/[ぁ-ん]/);
    expect(en).not.toMatch(/[ぁ-んァ-ヶ一-龠]/);
  }
});
