import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { getLocale, setLocale } from "../i18n";
import { DONE_SUMMARY_MAX, TASK_UNSENT_MAX, takeDroppedTasks, acceptDoneNote, enterMark, folderId, taskQueueUnsaved, runStartedSince, loadTaskQueue, markTaskSent, queueTaskDone, loadEntered, markEntered, DONE_HOWTO_NAME, DONE_NOTE_NAME, doneHowto, doneHowtoArgs, donePath, doneResults, goalDoneBody, parseDoneNote, runBaseOf, settleDone, taskDoneBody, trackDone, pendingDoneBases, DONE_WAIT_MS } from "./run-done";
import { resumeCommand } from "./run-resume";

const CL = "6f1c2a9e-1b2c-4d3e-8f90-0a1b2c3d4e5f";

describe("UNICREW だけで終わった仕事を RUNner に書き込む（run-done）", () => {
  it("受け箱の場所：<作業の置き場>/.run-control/_done/<番号>.json。形の合わない番号には書かない", () => {
    expect(donePath("D:/run-work", "u1_abc")).toBe("D:/run-work/.run-control/_done/u1_abc.json");
    expect(donePath("D:/run-work/", "../x")).toBeNull();
    expect(donePath("", "u1")).toBeNull();
    expect(runBaseOf("D:/run-work/1a2b3c4d", "1a2b3c4d")).toBe("D:/run-work");
    expect(runBaseOf("D:/run-work/ffff0000", "1a2b3c4d")).toBeNull();
  });

  it("A（ゴールを完了に）・B（済んだタスク）の中身。空・形違いは作らない。8KB に収める", () => {
    expect(JSON.parse(goalDoneBody("1A2B3C4D", "  見出しを直した ")!)).toEqual({ kind: "goal_done", goal_key: "1a2b3c4d", summary: "見出しを直した" });
    expect(goalDoneBody("../x", "a")).toBeNull();
    expect(goalDoneBody("1a2b3c4d", "  ")).toBeNull();
    const b = JSON.parse(taskDoneBody(" LPの\n見出しを直して ", "直しました", Date.UTC(2026, 11, 3))!);
    expect(b).toEqual({ kind: "task_done", title: "LPの 見出しを直して", summary: "直しました", at: "2026-12-03T00:00:00.000Z" });
    expect(taskDoneBody("  ", "x", 0)).toBeNull();
    // 前の版が送り待ちに残した題に鍵らしい文字があれば、置く直前に題を置き換える（値は作り物）
    const queued = JSON.parse(taskDoneBody("API を呼んで Bearer SYNTHETIC_TEST_VALUE_0001", "呼びました", 0)!);
    expect(queued.title).toMatch(/^(入力の内容を伏せた作業|Action with private input)$/);
    expect(queued.summary).toBe("呼びました");
    expect(new TextEncoder().encode(goalDoneBody("1a2b3c4d", "あ".repeat(5000))!).length).toBeLessThanOrEqual(8192);
  });

  it("報告に鍵らしい文字があれば、RUNner へ渡す文の全体を伏せる（値は作り物）", () => {
    const locale = getLocale();
    onTestFinished(() => setLocale(locale));
    setLocale("ja");
    const key = "sk-proj-SYNTHETIC0001";
    const hidden = "報告の文に、鍵やパスワードらしい文字があったため、内容を伏せました。";
    const report = `設定を直しました。\nAPI_KEY=${key} を入れました。`;
    // 長さで切ると鍵の頭だけが残る報告も、切る前の全体で確かめる。
    const long = `${"あ".repeat(DONE_SUMMARY_MAX - 6)}${key}`;
    for (const said of [report, long, "パスワード：himitsu-0001", "-----BEGIN PRIVATE KEY-----\nabc",
      // AI の報告は、見出しを太字・コード・表にし、鍵の名前を日本語で書く
      "**パスワード**：himitsu", "- **Password**: himitsu", "APIキー：himitsu", "ＡＰＩ キー： himitsu", "`API_KEY` = himitsu", "**アクセスキー（初回だけ）**: himitsu",
      "| 項目 | 値 |\n|---|---|\n| パスワード | himitsu-0001 |", "| 項目 | 値 |\n|---|---|\n| パスワード | Himitsu! |", "| 項目 | 説明 | 値 |\n|---|---|---|\n| **APIキー** | 本番用 | `himitsuhimitsu` |", "### パスワード\n\n```\nhimitsu-0001\n```", "ID は admin、初期パスワードは「himitsu-0001」です。", "トークンを himitsu-0001 に変えました。", "暗証番号は 1234 です。",
      "本番の鍵 sk_live_Himitsu00010001 を入れました。",
    ]) {
      for (const body of [taskDoneBody("設定を直して", said, 0)!, goalDoneBody("1a2b3c4d", said)!]) {
        expect(JSON.parse(body).summary, said).toBe(hidden);
        expect(body).not.toMatch(/sk-pro|himitsu|BEGIN|1234 /i);
      }
    }
    for (const [n, title] of ["管理画面のパスワードは himitsu-0001 です。入って直して", "次を確認して。\nAPIキー\nhimitsu0001"].entries()) {
      expect(JSON.parse(taskDoneBody(title, "直しました", 0)!).title).toBe("入力の内容を伏せた作業");
      // 送り待ちとして PC に残す題も、伏せてから残す（改行を詰めた後では見つからなくなるため）
      expect(queueTaskDone(`office8:${n}`, `u8_title${n}`, title, "直しました", 10_000)).toBe(true);
      expect(loadTaskQueue(10_001).find((x) => x.key === `office8:${n}`)!.title).toBe("入力の内容を伏せた作業");
      markTaskSent(`office8:${n}`, 10_001);
    }
    // 送り待ちとして PC に残す文も、伏せてから残す。
    expect(queueTaskDone("office9:1", "u9_secret", "設定を直して", report, 10_000)).toBe(true);
    expect(loadTaskQueue(10_001).find((x) => x.key === "office9:1")!.summary).toBe(hidden);
    expect(localStorage.getItem("unicrew.run.taskdone.v2")).not.toContain(key);
    markTaskSent("office9:1", 10_001);
    // 鍵の話をしているだけの報告は、そのまま渡す。
    for (const plain of ["API キーの入れ方の説明を、設定の画面に足しました。👨‍💻", "**パスワードの変更**：画面を直しました。パスワードは8文字以上にしました。", "トークンは `localStorage` に残します。トークンの数を 12,000 から減らしました。", "設定 → プライバシーと合言葉 →「送る」で切れます。\n| token | string |\n| パスワード | 必須 |", "API キーは設定の画面で入れます。hf_hub_download の使い方も書きました。"])
      expect(JSON.parse(taskDoneBody("説明を足して", plain, 0)!).summary).toBe(plain);
  });

  it("AI のメモ：summary が無い・JSON でない物は送らない", () => {
    expect(parseDoneNote('{"summary":"終えました"}')).toEqual({ summary: "終えました" });
    expect(parseDoneNote("\uFEFF{\"summary\":\"BOM 付き\"}")).toEqual({ summary: "BOM 付き" });
    expect(parseDoneNote('{"summary":""}')).toBeNull();
    expect(parseDoneNote("終わりました")).toBeNull();
    expect(parseDoneNote("[1]")).toBeNull();
  });

  it("🚨 受けるのは「この仕事に入る」を押した後に書かれ、ランナーが動かしていないときだけ（RUNner の AI が書いた物を送らない）", () => {
    expect(acceptDoneNote(1000, 2000, false)).toBe(true);
    expect(acceptDoneNote(1000, 2000, null)).toBe(true);
    expect(acceptDoneNote(undefined, 2000, false)).toBe(false);
    expect(acceptDoneNote(3000, 2000, false)).toBe(false);
    expect(acceptDoneNote(1000, 2000, true)).toBe(false);
  });

  it("続きを開くコマンドに、終わり方の指示を引用符なしで足す（どのシェルでも通る）", () => {
    expect(resumeCommand({ agent: "claude", id: CL }, true)).toBe(`claude --resume ${CL} --append-system-prompt-file ${DONE_HOWTO_NAME}`);
    const codex = resumeCommand({ agent: "codex", id: CL }, true)!;
    expect(codex.startsWith(`codex resume ${CL} -c developer_instructions=`)).toBe(true);
    expect(doneHowtoArgs("codex")).not.toMatch(/["'`$;&|<>]/);
    expect(doneHowtoArgs("codex").split(" ").length).toBe(2);
    expect(resumeCommand({ agent: "claude", id: CL })).toBe(`claude --resume ${CL}`);
    // 指示の本文は、メモの名前と形を教える（CLI 固有の道具名は書かない）
    expect(doneHowto()).toContain(DONE_NOTE_NAME);
    expect(doneHowto()).toContain('"summary"');
    expect(doneHowto()).not.toMatch(/\b(Read|Write|Edit|Bash)\b/);
  });

  it("ランナーの結果（_done.log）を番号ごとに読み、結果が出た物・待ちすぎた物を知らせる", () => {
    const log = [
      JSON.stringify({ type: "pc.done", id: "u1_a", ok: true, goal_id: "g", at: "x" }),
      JSON.stringify({ type: "pc.done", id: "u2_b", ok: false, reason: "refused", at: "x" }),
      JSON.stringify({ type: "pc.done", id: "../x", ok: true }),
      "{broken",
    ].join("\n");
    const r = doneResults(log);
    expect(r).toEqual({ u1_a: { ok: true, reason: null }, u2_b: { ok: false, reason: "refused" } });
    trackDone("u1_a", "見出し", 0);
    trackDone("u3_c", "待ち", 0);
    trackDone("u4_d", "まだ", DONE_WAIT_MS);
    // 🚨 置いた置き場は結果待ちと同じ寿命で残る（画面を作り直しても、前の置き場の結果を読める＝監査 r15）
    trackDone("u5_e", "置き場つき", DONE_WAIT_MS, "E:/work/run-work");
    trackDone("u6_f", "置き場つき2", DONE_WAIT_MS, "E:/work/run-work");
    expect(pendingDoneBases()).toEqual(["E:/work/run-work"]);
    const got = settleDone(r, DONE_WAIT_MS + 1);
    expect(got.map((d) => [d.id, d.result?.ok ?? null])).toEqual([["u1_a", true], ["u3_c", null]]);
    // 取り出した物は二度知らせない
    expect(settleDone(r, DONE_WAIT_MS + 1)).toEqual([]);
  });

  it("🚨 入った後に RUNner の依頼が始まっていたら受けない。時刻ではなく、入ったときの位置（行の終わり）と直前のバイトで見る", () => {
    const enc = (t: string) => new TextEncoder().encode(t).length;
    const before = JSON.stringify({ type: "run.started", run_id: "r1", at: "2099-01-01T00:00:00Z" }) + "\n" + JSON.stringify({ type: "run.ended", run_id: "r1", code: 0 }) + "\n";
    const pos = enterMark(before, enc(before))!;
    expect(pos.size).toBe(enc(before));
    // 入った後に何も足されていない（入る前の依頼の時刻が未来でも＝時計がずれていても、無効にしない）
    expect(runStartedSince(before, enc(before), pos)).toBe(false);
    // 入った後に、依頼の始まり以外だけが足された（CRLF でも）
    const note = JSON.stringify({ type: "pc.note", id: "u1_a", delivered: true }) + "\r\n";
    expect(runStartedSince(before + note, enc(before + note), pos)).toBe(false);
    // 入った後に依頼が始まった
    const next = JSON.stringify({ type: "run.started", run_id: "r2" }) + "\n" + "あ".repeat(10) + "\n";
    expect(runStartedSince(before + next, enc(before + next), pos)).toBe(true);
    // 入った後の分を全部は読めていない・記録が作り直された（小さくなった／同じ大きさ以上に作り直された）＝送らない
    expect(runStartedSince(note, enc(before) + 10_000_000, pos)).toBe(true);
    expect(runStartedSince(before.slice(1), enc(before) - 1, pos)).toBe(true);
    const remade = JSON.stringify({ type: "run.started", run_id: "r9" }) + "\n" + "x".repeat(300) + "\n";
    expect(runStartedSince(remade, enc(remade), pos)).toBe(true);
  });

  it("🚨 入る直前に読んだ末尾が書きかけの行で終わっていたら、その行の頭を位置にする（書きかけの依頼の始まりを見落とさない）", () => {
    const done = JSON.stringify({ type: "run.ended", run_id: "r1", code: 0 }) + "\n";
    const startLine = JSON.stringify({ type: "run.started", run_id: "r2" }) + "\n";
    const half = startLine.slice(0, 15);
    const enc = (t: string) => new TextEncoder().encode(t).length;
    const pos = enterMark(done + half, enc(done + half))!;
    expect(pos.size).toBe(enc(done));
    expect(runStartedSince(done + startLine, enc(done + startLine), pos)).toBe(true);
    // 改行が1つも無く大きさもある＝位置を作れない（覚えない）
    expect(enterMark("abc", 10)).toBeNull();
    // 改行の無い1行だけの記録でも、全体を読めていて書き終わった JSON なら、その終わりを位置にする
    const only = JSON.stringify({ type: "result", session_id: "6f1c2a9e-1b2c-4d3e-8f90-0a1b2c3d4e5f" });
    const p1 = enterMark(only, enc(only))!;
    expect(p1.size).toBe(enc(only));
    expect(runStartedSince(only, enc(only), p1)).toBe(false);
    const after = "\n" + JSON.stringify({ type: "run.started", run_id: "r3" }) + "\n";
    expect(runStartedSince(only + after, enc(only + after), p1)).toBe(true);
    // 書きかけ（JSON として閉じていない）は位置にしない
    expect(enterMark(half, enc(half))).toBeNull();
  });

  it("入った記録は、端末に覚えられなくてもこの起動の間は持つ（位置が作れなければ覚えない）", () => {
    markEntered("abcdef01", { size: 1234, mark: "0a" }, "D:\\run-work\\abcdef01\\", 5000);
    expect(loadEntered(6000)["abcdef01"]).toEqual({ at: 5000, size: 1234, mark: "0a", folder: "d:/run-work/abcdef01" });
    // 🚨 フォルダの書き方が違っても同じフォルダとして比べる・別の置き場の同じ番号は別物（監査 r13）
    expect(folderId("D:/Run-Work/abcdef01/")).toBe(folderId("d:\\run-work\\abcdef01"));
    expect(folderId("E:/work/run-work/abcdef01")).not.toBe(folderId("D:/run-work/abcdef01"));
    markEntered("abcdef02", null, "D:/run-work/abcdef02", 5000);
    expect(loadEntered(6000)["abcdef02"]).toBeUndefined();
  });

  it("B の送り待ち：同じ仕事は2回足さない。番号は足したときに決まる。置けた印が付くまで残り、送っていない物は期限で消さない", () => {
    expect(queueTaskDone("office1:1000", "u1_task", "LPの見出しを直して", "直しました", 10_000)).toBe(true);
    expect(queueTaskDone("office1:1000", "u2_task", "LPの見出しを直して", "直しました", 10_001)).toBe(false);
    expect(queueTaskDone("office1:2000", "../x", "a", "b", 10_001)).toBe(false);
    const waiting = loadTaskQueue(10_002).filter((x) => !x.sent);
    expect(waiting.find((x) => x.key === "office1:1000")?.id).toBe("u1_task");
    // 送っていない物は、何日たっても残る
    expect(loadTaskQueue(10_000 + 400 * 24 * 60 * 60_000).some((x) => x.key === "office1:1000" && !x.sent)).toBe(true);
    // 上限までは、送っていない物を落とさない
    for (let i = 1; i < TASK_UNSENT_MAX; i++) queueTaskDone(`office2:${i}`, `u${i}_n`, `t${i}`, "d", 10_002);
    expect(loadTaskQueue(10_002).filter((x) => !x.sent).length).toBe(TASK_UNSENT_MAX);
    expect(takeDroppedTasks()).toBe(0);
    // 開き直した後に残るのは端末に覚えた分＝そこでも全部（手元の控えだけに残っていない）
    const stored = JSON.parse(localStorage.getItem("unicrew.run.taskdone.v2") ?? "[]") as { sent?: boolean }[];
    expect(stored.filter((x) => !x.sent).length).toBe(TASK_UNSENT_MAX);
    // 端末に覚えられなかった物は、知らせが立ち、容量が戻った次の書き込みで取り戻す
    const realSet = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    expect(queueTaskDone("office3:1", "u1_q", "t", "d", 10_002)).toBe(true);
    expect(taskQueueUnsaved()).toBe(true);
    Storage.prototype.setItem = realSet;
    queueTaskDone("office3:2", "u2_q", "t", "d", 10_002);
    expect(taskQueueUnsaved()).toBe(false);
    // 上限を超えた分は古い物からやめ、やめた数を1回だけ知らせる。やめた仕事は足し直さない
    expect(loadTaskQueue(10_002).filter((x) => !x.sent).length).toBe(TASK_UNSENT_MAX);
    expect(loadTaskQueue(10_002).find((x) => x.key === "office1:1000")).toMatchObject({ sent: true, summary: "" });
    expect(takeDroppedTasks()).toBe(2);
    expect(takeDroppedTasks()).toBe(0);
    expect(queueTaskDone("office1:1000", "u4_task", "LPの見出しを直して", "直しました", 10_003)).toBe(false);
    const stored2 = JSON.parse(localStorage.getItem("unicrew.run.taskdone.v2") ?? "[]") as { key: string }[];
    expect(stored2.some((x) => x.key === "office3:1")).toBe(true);
    markTaskSent("office3:1", 10_003);
    // 送った後は、同じ仕事を見分ける印だけを残す（報告の文は残さない）
    expect(loadTaskQueue(10_004).find((x) => x.key === "office3:1")).toMatchObject({ sent: true, summary: "" });
    // 送った後に同じ仕事の完了がもう一度来ても足さない（開き直し後の相談でも同じ）
    expect(queueTaskDone("office3:1", "u3_task", "t", "説明しました", 10_005)).toBe(false);
    // 題・報告の長さには上限がある
    queueTaskDone("office3:9", "u9_q", "長".repeat(5000), "文".repeat(9000), 10_006);
    const long = loadTaskQueue(10_006).find((x) => x.key === "office3:9")!;
    expect(long.title.length).toBeLessThanOrEqual(200);
    expect(long.summary.length).toBeLessThanOrEqual(2000);
  });
});

describe("終えた仕事を残すのは、RUNner につながっている PC だけ", () => {
  afterEach(() => { vi.resetModules(); localStorage.clear(); });
  const fresh = async () => { vi.resetModules(); return import("./run-done"); };
  const add = (m: typeof import("./run-done"), key = "o:1", at = 20_000) => m.recordTaskDone(key, "u1_x", "見出しを直す", "直しました", at);

  it("つながっていなければ何も残さない", async () => {
    localStorage.clear();
    const m = await fresh();
    m.noteRunLinked(false, 20_000);
    expect(add(m)).toBe(false);
    expect(m.loadTaskQueue(20_001)).toHaveLength(0);
    expect(localStorage.length).toBe(0);
  });

  it("確かめる前に終わった仕事は保存せずに預かり、つながっていれば1回だけ足す。いなければ捨てる", async () => {
    localStorage.clear();
    let m = await fresh();
    add(m);
    add(m);
    expect(localStorage.length).toBe(0);
    m.noteRunLinked(true, 20_010);
    expect(m.loadTaskQueue(20_011).map((x) => x.key)).toEqual(["o:1"]);
    localStorage.clear();
    m = await fresh();
    add(m);
    m.noteRunLinked(false, 20_010);
    m.noteRunLinked(true, 20_020);
    expect(m.loadTaskQueue(20_021)).toHaveLength(0);
  });

  it("設定をオフにしたら、送り待ちも確かめる前の分も捨てる。あとでオンにしても送らない", async () => {
    localStorage.clear();
    let m = await fresh();
    m.noteRunLinked(true, 20_000);
    add(m, "o:1", 20_001);
    m.dropWaitingTasks(20_002);
    expect(m.loadTaskQueue(20_003).filter((x) => !x.sent)).toHaveLength(0);
    expect(localStorage.getItem("unicrew.run.taskdone.v2")).not.toContain("直しました");
    expect(add(m, "o:1", 20_004)).toBe(false);
    expect(add(m, "o:2", 20_005)).toBe(true);
    localStorage.clear();
    m = await fresh();
    add(m, "o:3", 20_006);
    m.dropWaitingTasks(20_007);
    m.noteRunLinked(true, 20_008);
    expect(m.loadTaskQueue(20_009)).toHaveLength(0);
  });

  it("前に見た受け箱は、開き直しても・一時的に見えなくても、しばらく覚えている", async () => {
    localStorage.clear();
    (await fresh()).noteRunLinked(true, 20_000);
    const m = await fresh();
    m.noteRunLinked(false, 21_000);
    expect(add(m, "o:2", 22_000)).toBe(true);
    const later = 20_000 + m.LINK_KEEP_MS + 1;
    const old = await fresh();
    old.noteRunLinked(false, later);
    expect(add(old, "o:3", later)).toBe(false);
  });
});
