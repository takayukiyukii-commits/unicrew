import { afterEach, describe, expect, it, vi } from "vitest";
import commonJa from "../messages/ja/common.json";
import commonEn from "../messages/en/common.json";
import chatJa from "../messages/ja/chat.json";
import chatEn from "../messages/en/chat.json";
import { t } from "../i18n";
import { officeT } from "../office/i18n";
import { buildOffice, OFFICE_TEMPLATES } from "../office/templates";
import { agentAddress, agentName, agentSessionKey, taskKind } from "../office/agents";
import { findStaffByAddress, leadSystemPrompt } from "../office/protocol";
import { workflowTeam } from "../workflow-schedule";
import { displaySlots, displayText, format } from "./bindings";
import { nameCatalog, type NameId, type DisplayNames } from "./catalog";
import { currentLabel, labelKeywords, matchesName } from "./search";
import { currentNames, DISPLAY_NAMES_KEY, NAME_LIMIT, nameError, updateNames } from "./store";

const messages: Record<"ja" | "en", Record<string, string>> = {
  ja: { ...commonJa, ...chatJa }, en: { ...commonEn, ...chatEn },
};

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(DISPLAY_NAMES_KEY);
});

describe("表示専用の名称", () => {
  it("日英ともに実在する見出しと語だけを指定し、差し込み欄は名前の対象にしない", () => {
    const seen = new Set<NameId>(["lead", "member"]);
    expect(Object.keys(commonJa).filter((k) => Object.hasOwn(chatJa, k))).toEqual([]);
    for (const [key, slots] of displaySlots) {
      for (const lang of ["ja", "en"] as const) {
        const source = messages[lang][key];
        expect(source, key).toBeTruthy();
        const targets = new Set<string>();
        for (const slot of slots) {
          const target = slot.text?.[lang] ?? source;
          if (!target) continue;
          expect(source, key).toContain(target);
          // 英語では「会話の一覧」全体と「会話」の部分が共に Conversations になる。
          const signature = slot.text ? "word:" + target : "whole";
          expect(targets.has(signature), key + " " + target).toBe(false);
          targets.add(signature);
          expect(target, key).not.toMatch(/[{}]/);
          seen.add(slot.id);
          expect(displayText(key, source, lang, { [slot.id]: "◇" }), key + " " + lang).toContain("◇");
        }
      }
    }
    for (const id of nameCatalog.keys()) if (!id.startsWith("task.")) expect(seen.has(id), id).toBe(true);
  });

  it("日英の全メッセージで既定の訳を保ち、差し込んだ本文・パス・相手・数字は再解釈しない", () => {
    const names = Object.fromEntries([...nameCatalog.keys()].map((id) => [id, "◇"]));
    for (const lang of ["ja", "en"] as const) {
      for (const [key, source] of Object.entries(messages[lang])) {
        const vars = Object.fromEntries([...source.matchAll(/\{(\w+)\}/g)]
          .map(([, name]) => [name, name + "/会話/設定/ターミナル/Project/Chat/Claude Code 2/{name}/$&/100"]));
        expect(displayText(key, source, lang, {}, vars), key).toBe(format(source, vars));
        const shown = displayText(key, source, lang, names, vars);
        for (const value of Object.values(vars)) {
          expect(shown.split(value).length, key).toBe(format(source, vars).split(value).length);
        }
      }
    }
  });

  it("個別に付けた名前を優先し、複数の語や複数形のある説明・狭い画面のボタンでも一致する", () => {
    const names = { conversation: "Topic", changes: "Edits", mainChat: "Home", notices: "News", settings: "Options" };
    for (const lang of ["ja", "en"] as const) {
      const show = (key: string) => displayText(key, messages[lang][key], lang, names);
      expect(show("crew.leadSettings")).toContain("Home");
      expect(show("crew.leadSettings")).toContain("Options");
      expect(show("crew.leadSettings")).not.toContain("Topic");
      expect(show("crew.sideOpen")).toContain("Edits");
      expect(show("crew.sideOpen")).toContain("News");
      expect(show("setup.lead").match(/Topic/g)).toHaveLength(2);
      expect(displayText("nav-unknown", "未登録", lang, names)).toBe("未登録");
      expect(show("changes.title")).toBe("Edits");
      expect(currentLabel("past", lang, names)).toContain("Topic");
    }
    expect(displayText("crew.threadOf", chatJa["crew.threadOf"], "ja", { conversation: "{name} $&" },
      { name: "会話＆{name}" })).toBe("会話＆{name} の{name} $&");
  });

  it("元の名称、別言語、変更後の名前から同じ ID を見つける", () => {
    const names = { workspace: "机の上", terminal: "作業台" };
    for (const term of ["机の上", "作業場所", "作業フォルダ", "ﾜｰｸｽﾍﾟｰｽ", "WorkSpace"]) {
      expect(matchesName("workspace", "ja", names, term)).toBe(true);
    }
    expect(labelKeywords("sidebar.terminal", { ja: names, en: { terminal: "Console" } }))
      .toEqual(expect.arrayContaining(["ターミナル", "Terminal", "作業台", "Console"]));
  });

  it("権限、危険な確認、金額、モデル名、AI に渡す文を変更しない", () => {
    const names = Object.fromEntries([...nameCatalog.keys()].map((id) => [id, "◇"]));
    const fixed = /^(perm\.|permission\.|auto\.|approval\.|engine\.|price\.(?!help)|trust\.|rewind\.(?!record$)|model\.confirm|start\.(?:check|askOnce|automatic|allFolders)$|officeDelivery\.terminalPrompt|.*[cC]onfirm$|routines\.tpl\..*\.prompt$)/;
    for (const lang of ["ja", "en"] as const) {
      for (const [key, raw] of Object.entries(messages[lang])) {
        if (fixed.test(key)) expect(displayText(key, raw, lang, names), key).toBe(raw);
      }
    }
  });
});

describe("保存と復元", () => {
  it("文字数、制御文字、空欄、正式名、既定や同名の表記ゆれを検査する", () => {
    const check = (value: string, names: DisplayNames = {}) => nameError("member", value, "ja", names);
    expect(check("字".repeat(NAME_LIMIT))).toBeUndefined();
    expect(check("字".repeat(NAME_LIMIT + 1))).toBe("long");
    expect(check("　 ")).toBe("empty");
    for (const s of ["\u202e", "A\u200bB", "A\tB", "\u2800", "\nabc", "a\u0000"]) expect(check(s)).toBe("invalid");
    for (const s of ["Claude Code", "Codex 10", "Ｃｏｄｅｘ　２", "許可", "削除", "完全自動", "Ask every time", "Send", "Display names"]) expect(check(s)).toBe("reserved");
    expect(check("取りまとめ役")).toBe("duplicate");
    expect(check("  ＬＡＢ ", { lead: "Lab" })).toBe("duplicate");
    expect(check("ｺｰﾅｰ", { lead: "こーなー" })).toBe("duplicate");
  });

  it("同じ行の競合は止め、別の行や別の言語は残して１件ずつ・言語ごとに戻す", async () => {
    localStorage.setItem(DISPLAY_NAMES_KEY, JSON.stringify({ ja: { lead: "編集長" }, en: { lead: "Captain" } }));
    expect(await updateNames("ja", { id: "lead", value: "窓口" })).toBe("changed");
    expect(await updateNames("ja", { id: "member", value: "制作者" })).toBeUndefined();
    const previous = currentNames("ja");
    expect(previous).toEqual({ lead: "編集長", member: "制作者" });
    expect(await updateNames("ja", { id: "member", value: "担当", original: "制作者" })).toBeUndefined();
    expect(await updateNames("ja", { reset: true, original: previous })).toBe("changed");
    expect(currentNames("ja")).toEqual({ lead: "編集長" });
    expect(await updateNames("ja", { reset: true, original: currentNames("ja") })).toBeUndefined();
    expect(currentNames("en")).toEqual({ lead: "Captain" });
    expect(currentNames("ja")).toEqual({});
  });

  it("保存に失敗しても適用せず、再試行できる", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("full"); });
    const change = { id: "lead", value: "窓口" } as const;
    expect(await updateNames("ja", change)).toBe("failed");
    expect(warn).toHaveBeenCalled();
    expect(currentNames("ja")).toEqual({});
    expect(await updateNames("ja", change)).toBeUndefined();
    expect(currentNames("ja").lead).toBe("窓口");
  });

  it("前の版で付けた短い名前（音声・Voice）は、設定の節の名前と重ならず、そのまま使える", async () => {
    localStorage.setItem(DISPLAY_NAMES_KEY, JSON.stringify({ ja: { voice: "音声", lead: "音声入力と読み上げ" }, en: { conversation: "Voice" } }));
    // 前の版では有効だった名前は、あとで増えた元の名前（音声入力と読み上げ）と重なっても読み込みを止めない
    expect(await updateNames("ja", { id: "member", value: "制作者" })).toBeUndefined();
    expect(currentNames("ja")).toEqual({ voice: "音声", lead: "音声入力と読み上げ", member: "制作者" });
    // 新しく付けるときは、元の名前と重なる名前を今までどおり断る
    expect(await updateNames("ja", { id: "member", value: "会話の進め方", original: "制作者" })).toBe("duplicate");
    expect(currentNames("en")).toEqual({ conversation: "Voice" });
    const conversation = (commonEn as Record<string, string>)["settingsNav.conversation"];
    expect(displayText("settingsNav.conversation", conversation, "en", { conversation: "Topics" })).toBe(conversation.replace("Conversation", "Topics"));
    expect(displayText("settingsNav.conversation", conversation, "en", { conversation: "Topics" })).not.toMatch(/Topicss/);
  });

  it("破損した値を適用・上書きせず、有効な日英の名称は修復後も保つ", async () => {
    const raw = JSON.stringify({ en: { member: "Writer" }, ja: { lead: "窓口", chat: 42, member: "Codex 1", terminal: "a\u202eb" } });
    localStorage.setItem(DISPLAY_NAMES_KEY, raw);
    expect(await updateNames("ja", { id: "member", value: "制作者" })).toBe("corrupt");
    expect(localStorage.getItem(DISPLAY_NAMES_KEY)).toBe(raw);
    expect(await updateNames("ja", { repair: true })).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(DISPLAY_NAMES_KEY)!)).toEqual({ ja: { lead: "窓口" }, en: { member: "Writer" } });
  });

  it("名称を変えても同名 AI の宛先、プロンプト、セッション、予約条件、処理用の訳は不変", async () => {
    const office = buildOffice({ name: "作業場所", workspace: "D:/会話/設定", provider: "codex", template: OFFICE_TEMPLATES.find((x) => x.id === "site")! });
    const [lead, worker] = office.staff;
    const original = () => [agentAddress(worker), agentName(office, worker), agentSessionKey(office, lead),
      taskKind(worker), leadSystemPrompt(office, lead), workflowTeam(office, "subscription")];
    const before = original();
    for (const [id, value] of Object.entries({ lead: "まとめ", member: "制作者", "task.デザイン設計": "意匠",
      settings: "環境", conversation: "やりとり", changes: "修正点" })) {
      expect(await updateNames("ja", { id: id as NameId, value })).toBeUndefined();
    }
    expect(original()).toEqual(before);
    expect(findStaffByAddress(office, "制作者")).toBeNull();
    expect(findStaffByAddress(office, agentAddress(worker))).toBe(worker);
    expect(t("settings.title", "ja")).toBe("設定");
    expect(officeT("changes.title", "ja")).toBe("変更");
  });
});
