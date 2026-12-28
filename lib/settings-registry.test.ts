// @vitest-environment node
import { settingIcons } from "./setting-icons";
import { describe, expect, it } from "vitest";
import {
  APP_SETTINGS_KEYS,
  applyResets,
  findUnregisteredKeys,
  plannedResets,
  PROVIDER_TARGETS,
  SETTINGS,
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  settingsInSection,
} from "./settings-registry";
import { normalizeForSearch, providerDestination, searchSettings } from "./settings-search";

describe("設定の節の組（T3 v0.1.16 と同じ並び）", () => {
  it("組の順と、組ごとの節の並びが決めたとおり", () => {
    const grouped = SETTINGS_GROUPS.map((group) => [group.id, SETTINGS_SECTIONS.filter((s) => s.group === group.id).map((s) => s.id)]);
    expect(grouped).toEqual([
      ["preferences", ["general", "appearance", "chat", "diffs", "audio", "shortcuts", "capture"]],
      ["agents", ["ai", "permissions", "usage", "tools", "conversation", "organization", "preview", "devices", "routines"]],
      ["code", ["project", "changes", "worktrees"]],
      ["connections", ["privacy"]],
      ["more", ["system", "experiments", "about", "archive"]],
    ]);
    expect(SETTINGS_GROUPS.filter((g) => g.hidden).map((g) => g.id)).toEqual(["preferences", "more"]);
  });
  it("自分の端末・対応済みの会話は入口だけで、保存する値を持たない", () => {
    for (const [id, section] of [["devicesOpen", "devices"], ["archiveOpen", "archive"]] as const) {
      const def = SETTINGS.find((s) => s.id === id);
      expect(def?.section).toBe(section);
      expect(def?.store).toEqual({ kind: "none" });
    }
  });
  it("分けた節へ、入力・差分・画面の取り込みの項目が移っている（保存の名前は同じ）", () => {
    const at = (id: string) => SETTINGS.find((s) => s.id === id)?.section;
    for (const id of ["sendKey", "followUpBehavior", "showSkillsInSlashMenu", "assignmentView", "sideView"]) expect(at(id)).toBe("chat");
    for (const id of ["reviewLayout", "reviewIgnore", "reviewFold", "reviewColors", "reviewAuto"]) expect(at(id)).toBe("diffs");
    for (const id of ["windowCapture", "windowCaptureTone", "windowCaptureFlash", "windowCaptureMotion", "windowCaptureSound"]) expect(at(id)).toBe("capture");
    expect(SETTINGS.find((s) => s.id === "sendKey")?.store).toEqual({ kind: "app", key: "ctrlEnterToSend" });
  });
});
import type { AppSettings } from "./types";

const BASE: AppSettings = { authMode: "subscription", showActivity: false, advancedMode: false, beginnerMode: true };

describe("設定の台帳", () => {
  it("AppSettings の鍵は全部、台帳に行がある", () => {
    expect(findUnregisteredKeys(APP_SETTINGS_KEYS)).toEqual([]);
  });

  it("毒味：台帳から1行抜くと、その鍵が見つかる", () => {
    const without = SETTINGS.filter((s) => s.id !== "trayResident");
    expect(findUnregisteredKeys(APP_SETTINGS_KEYS, without)).toEqual(["trayResident"]);
  });

  it("id は重ならない", () => {
    const ids = SETTINGS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("どの行も、今夜出す左の一覧のどこかに入る", () => {
    const sections = new Set(SETTINGS_SECTIONS.map((s) => s.id));
    expect(SETTINGS.every((s) => sections.has(s.section))).toBe(true);
    // 中身のない項目は出さない
    expect(SETTINGS_SECTIONS.every((sec) => settingsInSection(sec.id).length > 0)).toBe(true);
  });

  it("過去の点検履歴を検索でき、設定の一括初期化では消さない", () => {
    for (const word of ["点検履歴", "inspection history"]) {
      const result = searchSettings(word, def => [def.labelKey]);
      expect(result[0].def).toMatchObject({ id: "inspectionHistory", section: "preview", bulkResettable: false });
    }
  });
  it("言語と匿名の起動情報は一括の戻しに入らない", () => {
    const byId = Object.fromEntries(SETTINGS.map((s) => [s.id, s]));
    expect(byId.language.bulkResettable).toBe(false);
    expect(byId.telemetry.bulkResettable).toBe(false);
  });

  it("端末で切ったスリープ防止と再開だけが復元候補に加わる", () => {
    expect(plannedResets(BASE, "system", () => false).map((d) => d.id)).toEqual(["keepAwake", "crashResume"]);
    expect(plannedResets(BASE, "system", () => true)).toEqual([]);
  });

  it("既定に戻す：変えた行だけが並び、戻すと既定になる", () => {
    const cur: AppSettings = { ...BASE, authMode: "apikey", notifyOnDone: true, userDisplayName: "ゆうき" };
    const plan = plannedResets(cur);
    expect(plan.map((d) => d.id).sort()).toEqual(["authMode", "notifyOnDone", "userName"]);
    const next = applyResets(cur, plan);
    expect(next.authMode).toBe("subscription");
    expect("notifyOnDone" in next).toBe(false);
    expect("userDisplayName" in next).toBe(false);
    // 前のチャットの設定は、一括では触らない
    expect(next.beginnerMode).toBe(true);
    expect(plannedResets(next)).toEqual([]);
  });

  it("チャットだけを戻すと、送信キーと表示先が戻り、会話やほかの設定は変わらない", () => {
    const current: AppSettings = { ...BASE, ctrlEnterToSend: true, followUpBehavior: "steer", assignmentView: "center", sideView: "alone", keepWorkspaceVisible: true, previewWidth: "phone", notifyOnDone: true };
    const items = plannedResets(current, "chat");
    expect(items.map((d) => d.id).sort()).toEqual(["assignmentView", "followUpBehavior", "sendKey", "sideView"]);
    expect(applyResets(current, items)).toStrictEqual({ ...BASE, keepWorkspaceVisible: true, previewWidth: "phone", notifyOnDone: true });
    expect(plannedResets(current, "conversation").map((d) => d.id)).toEqual(["keepWorkspaceVisible"]);
    expect(plannedResets(current, "general").map((d) => d.id)).toEqual(["notifyOnDone"]);
  });

  it("項目ごとに戻す：一般だけなら AI の設定は残る", () => {
    const cur: AppSettings = { ...BASE, authMode: "apikey", notifyOnDone: true };
    expect(plannedResets(cur, "general").map((d) => d.id)).toEqual(["notifyOnDone"]);
  });
});

describe("設定を探す", () => {
  it("アドオンの旧見出しから、更新の確認と自動適用を別々に探せる", () => {
    for (const [id, terms] of [
      ["addonAutoCheck", ["追加の道具の更新を確かめる", "Check for add-on updates"]],
      ["addonAutoApply", ["追加の道具の更新を自動で入れる", "Install add-on updates automatically"]],
    ] as const) {
      for (const term of terms) {
        expect(searchSettings(term, (def) => [def.id])[0]?.def.id, term).toBe(id);
      }
    }
  });

  it("自動確認は AI とアドオンの両方を残し、適用先は別に探せる", () => {
    const ids = (word: string) => searchSettings(word, (def) => [def.id]).map((hit) => hit.def.id);
    expect(ids("自動確認")).toEqual(expect.arrayContaining(["providerCheckMinutes", "addonAutoCheck"]));
    expect(ids("自動適用")).toContain("addonAutoApply");
  });

  it("入力欄に残す作業場所を日英の関連語でも探せる", () => {
    for (const term of ["作業場所", "ブランチ", "worktree", "composer context"]) {
      expect(searchSettings(term, (d) => [d.id]).map((s) => s.def.id)).toContain("keepWorkspaceVisible");
    }
  });
  const labels = (d: { id: string }) => [d.id];

  it("そろえ方：全角・カナ・大文字を同じに扱う", () => {
    expect(normalizeForSearch("ＬＡＮＧＵＡＧＥ")).toBe("language");
    expect(normalizeForSearch("スリープ")).toBe("すりーぷ");
    expect(normalizeForSearch("ｽﾘｰﾌﾟ")).toBe("すりーぷ");
  });

  it("AI の名前と読み方で導入欄を探せる", () => {
    for (const [word, id, group] of [
      ["Ｃｏｄｅｘ", "codex", "openai_family"], ["ChatGPT", "codex", "openai_family"],
      ["Codex A", "codex-acp", "open_local"], ["codex-ac", "codex-acp", "open_local"],
      ["Codex ACP", "codex-acp", "open_local"], ["Codex ACP を導入", "codex-acp", "open_local"],
      ["Claude", "claude", "claude_family"], ["くろーど", "claude", "claude_family"],
      ["Google", "gemini", "google_family"], ["ｼﾞｪﾐﾆ", "gemini", "google_family"],
      ["OpenCode", "opencode", "open_local"], ["Ollama", "ollama", "open_local"],
    ]) {
      expect(searchSettings(word, labels).some((hit) => hit.def.id === "providers"), word).toBe(true);
      expect(providerDestination(word), word).toMatchObject({ id, group });
    }
  });

  it("Grok Build は Grok と Cursor の両方を指すので、2つが続けて並ぶ所へ案内する", () => {
    const at = PROVIDER_TARGETS.flatMap(({ words }, i) => words.includes("Grok Build") ? [i] : []);
    expect(at.map((i) => PROVIDER_TARGETS[i].id)).toEqual(["grok", "cursor"]);
    expect(at[1] - at[0]).toBe(1);
    for (const word of ["grok build", "Grok Build", "ＧＲＯＫ　ＢＵＩＬＤ", "Grok Bu", "Grok Build を導入"]) {
      expect(searchSettings(word, labels).some((hit) => hit.def.id === "providers"), word).toBe(true);
      expect(providerDestination(word), word).toMatchObject({ id: "grok", group: "open_local" });
    }
    for (const [word, id] of [["Grok", "grok"], ["gro", "grok"], ["Cursor", "cursor"], ["Cursor を導入", "cursor"]]) {
      expect(providerDestination(word), word).toMatchObject({ id });
    }
  });

  it("曖昧な検索では特定の接続先を開かない", () => {
    for (const word of ["", "AI", "co", "open", "Go", "Claude と Codex", "Codex と Codex ACP", "Codex ACP／Codex", "更新"]) {
      expect(providerDestination(word), word).toBeUndefined();
    }
  });

  it("「眠る」「AIが止まる」で、眠らせない設定が先頭に来る", () => {
    expect(searchSettings("眠る", labels)[0].def.id).toBe("keepAwake");
    expect(searchSettings("AIが止まる", labels)[0].def.id).toBe("keepAwake");
    expect(searchSettings("ｽﾘｰﾌﾟ", labels)[0].def.id).toBe("keepAwake");
  });

  it("「Language」「日本語」で言語に届く", () => {
    expect(searchSettings("Language", labels)[0].def.id).toBe("language");
    expect(searchSettings("日本語", labels)[0].def.id).toBe("language");
    expect(searchSettings("Japanese", labels)[0].def.id).toBe("language");
  });

  it("金額と残りを別々の行へ案内する", () => {
    expect(searchSettings("端末の集計", labels)[0].def.id).toBe("deviceUsage");
    expect(searchSettings("お金", labels)[0].def.id).toBe("prices");
    expect(searchSettings("残り", labels)[0].def.id).toBe("usageSpent");
  });

  it("名前の完全一致が言い換えより先", () => {
    const hits = searchSettings("通知", (d) => (d.id === "notifyOnDone" ? ["通知"] : [d.id]));
    expect(hits[0].def.id).toBe("notifyOnDone");
    expect(hits[0].score).toBe(4);
  });

  it("押して話す・AI の守りを探せる。撤去した前のチャットの設定は出ない", () => {
    expect(searchSettings("やさしい言葉", labels).some((h) => h.def.id === "beginnerMode")).toBe(false);
    for (const [word, id, section] of [
      ["右Alt", "pushToTalk", "audio"], ["OpenAI の鍵", "voiceKey", "audio"], ["AIの守り", "aiGuard", "permissions"],
    ] as const) {
      expect(searchSettings(word, labels).find((h) => h.def.id === id)?.def.section, word).toBe(section);
    }
  });

  it("撤去したキャラクターの設定は、探しても出ない", () => {
    for (const word of ["キャラクター", "人格", "character", "persona"]) {
      expect(searchSettings(word, labels).some((h) => h.def.id === "characters"), word).toBe(false);
    }
  });

  it("片付け中の設定は出ない・空の言葉は何も返さない", () => {
    expect(searchSettings("showActivity", labels).some((h) => h.def.retiring)).toBe(false);
    expect(searchSettings("homeView", labels)).toEqual([]);
    expect(searchSettings("  ", labels)).toEqual([]);
  });
});

describe("設定の画面に操作が無いものは検索に出さない（2026-12-13 実装の監査）", () => {
  it("旧項目は検索に出さず、文字の大きさは操作できる4か所に絞る", async () => {
    const { searchSettings } = await import("./settings-search");
    const label = (d: { id: string }) => [d.id];
    expect(searchSettings("詳しい", label)).toEqual([]);
    expect(searchSettings("はじめの準備", label)).toEqual([]);
    expect(searchSettings("文字の大きさ", label).map((h) => h.def.id).sort()).toEqual([
      "chatSize", "codeSize", "interfaceSize", "terminalSize",
    ]);
    expect(searchSettings("スリープ", label).map((h) => h.def.id)).toContain("keepAwake");
  });
});

it("PR の文章作成と端末内の案内は別々に探せ、片方ずつ既定のオフに戻せる", () => {
  const settings = { ...BASE, prWriting: true, reviewGuide: true };
  const items = searchSettings("レビュー", (d) => [d.id]).map((s) => s.def.id);
  expect(items).toContain("prWriting");
  expect(items).toContain("reviewGuide");
  const off = applyResets(settings, plannedResets(settings, "experiments"));
  expect(off.reviewGuide).toBeUndefined();
  expect(off.prWriting).toBe(true);
  expect(applyResets(off, plannedResets(off, "changes"))).toEqual(BASE);
});

it("既定ブランチの自動更新は初めはオフで、項目だけ戻しても PR の設定を保つ", () => {
  const settings = { ...BASE, autoUpdateDefault: true, prWriting: true };
  expect(plannedResets(BASE, "changes")).toEqual([]);
  expect(searchSettings("早送り", (d) => [d.id]).map((s) => s.def.id)).toContain("autoUpdateDefault");
  const item = plannedResets(settings, "changes").filter((row) => row.id === "autoUpdateDefault");
  expect(item).toHaveLength(1);
  expect(applyResets(settings, item)).toEqual({ ...BASE, prWriting: true });
});

it("手順の有効化と未着手の保存数を戻しても定期の仕事の内容は対象にしない", () => {
  const settings = { ...BASE, workflows: true, emptyWorkflowLimit: 0, reviewGuide: true };
  expect(searchSettings("ワークフロー", (d) => [d.id]).map((s) => s.def.id)).toContain("workflows");
  const reset = plannedResets(settings, "routines");
  expect(reset.map((d) => d.id).sort()).toEqual(["emptyWorkflowLimit", "workflows"]);
  expect(applyResets(settings, reset)).toEqual({ ...BASE, reviewGuide: true });
});

it("長い会話の案内と自動短縮を日英で探せる。AI の設定を戻すと CLI の指定を尊重し、戻ったときだけ案内する", () => {
  const settings: AppSettings = { ...BASE, handoffHint: "beforeExpiry", autoCompactWindow: "150000", autoPreview: false };
  for (const q of ["長い会話", "compact"]) {
    expect(searchSettings(q, (d) => [d.id]).map((s) => s.def.id)).toContain("handoffHint");
  }
  for (const q of ["自動短縮", "autocompact"]) {
    expect(searchSettings(q, (d) => [d.id]).map((s) => s.def.id)).toContain("autoCompactWindow");
  }
  const reset = plannedResets(settings, "ai");
  expect(reset.map((d) => d.id)).toEqual(["handoffHint", "autoCompactWindow"]);
  expect(applyResets(settings, reset)).toEqual({ ...BASE, autoPreview: false });
  expect(plannedResets(BASE, "ai").map((d) => d.id)).not.toContain("handoffHint");
});

it("利用枠の表示と代わりのモデルを確認し、手入力の単価は残して既定に戻す", () => {
  const changed: AppSettings = { ...BASE, usageSpent: true, limitFallbackModel: "haiku" };
  const defs = plannedResets(changed, "usage");
  expect(defs.map((row) => row.id).sort()).toEqual(["limitFallbackModel", "usageSpent"]);
  expect(applyResets(changed, defs)).toEqual(BASE);
  expect(SETTINGS.find((d) => d.id === "prices")?.bulkResettable).toBe(false);
});

it("全項目と各節に表示できる絵と色がある", () => {
  expect(SETTINGS).toHaveLength(194);
  expect(SETTINGS_SECTIONS).toHaveLength(24);
  for (const row of [...SETTINGS, ...SETTINGS_SECTIONS]) {
    expect(settingIcons[row.icon], row.id).toBeDefined();
    expect(row.tone, row.id).toBeTruthy();
  }
});
