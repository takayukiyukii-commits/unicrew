import { getLocale } from "../../i18n";
import { LIST_STEP, SEND_TEXT, chatIdOf, type AnyTable, type Answer, type ChatHead, type ChatRow, type DeskHead, type DoCall, type DoOp, type Dos, type Member, type Reads, type StartArgs, type Watch, type Why } from "../../remote/desk/contract";
import { UNICREW_VERSION } from "../../whatsnew";
import { agentName, numberAgents } from "../agents";
import { currentJobTitle, positionFor, reviseAll, type Arrangement, type Revision } from "../conversation-list";
import { autoLevelOf, BOSS_PREFIX, canDirect, canTakeInstruction, leadOf } from "../engine";
import { officeT } from "../i18n";
import { sameModel, setStaffChoice } from "../model-options";
import { permissions, soloOffice, startLevel, type StartAgent } from "../new-chat";
import { askedId, askedMark, ownerReady } from "../owner-ready";
import { ownerAccess, ownerTarget } from "../owner-view";
import { shareable } from "../shareable";
import { savedConversation } from "../store";
import { buildOffice, OFFICE_TEMPLATES } from "../templates";
import type { Provider } from "../../types";
import type { AutoLevel, Office, OfficeRun } from "../types";
import { agentOf, agentOffers, checkAgents, choiceOf, defaultAgent, paperRule, pickAgent, teamAgents } from "./agents";
import { deskAsks, type DeskAskItem } from "./asks";
import { canAssign } from "./assign";
import { findChats } from "./find";
import { PAPER_COUNT, paperNote, putPaper } from "./papers";
import { pastChat, pastOf, pastRows, pastTable, pastText } from "./past";
import { listPlaces, placeOf } from "./places";
import { chatRows, closedRun, hasOlder, listChats, listTable, olderLog, rowText, titleOf, workLines } from "./rows";
import type { DeskChat, DeskSource } from "./source";
import { clean, count, head, hidden, idOf, visible, words } from "./text";
import { readUsage } from "./usage";

/** live は画面で開いている会話か、裏で動いている会話。それ以外は saved（読んだ時点の保存の文字列）から続ける。 */
interface Chat { office: Office; run: OfficeRun; live?: DeskChat; saved: string | null }
export type DeskRead = { data: unknown } | { why: Why };

/** 保存などの短い間だけ受けられないことを、端末の入力欄には出さない。 */
const STUCK_MS = 5000;
const MAX_CHATS = 4;
const QUEUE_TEXT = 300;
const MOVES = { pin: "pinned", open: "normal", done: "archived", hide: "stored" } as const;

const refused = (text: unknown): Why | undefined => typeof text !== "string" || !text.trim() || /^\s*\//.test(text) ? "bad" :
  text.length > SEND_TEXT ? "too_big" : shareable(text, SEND_TEXT) ? undefined : "secret";

/** 付けた資料を会話に渡せない理由。names は、会話の置き場へ移したあとの名前（まだなら空）。 */
function unplaced(files: unknown, provider: Provider, names: readonly string[]): Why | undefined {
  if (files === undefined) return;
  if (!Array.isArray(files) || files.length > PAPER_COUNT) return "bad";
  if (!files.length) return;
  if (!paperRule(provider)) return "changed";
  return names.length === files.length ? undefined : "files";
}

/**
 * 取りまとめ役に渡し終えた、本人の最後の一通。順番を待っている分は数えない。
 * 同じ仕事のまま次の一通へ進んでも変わり、返事の途中の文や担当の報告では変わらない。
 */
function lastGiven({ log, pending, withdrawn = 0 }: OfficeRun) {
  const sent = log.filter((line) => line.kind === "boss"), waiting = pending?.filter((line) => line.startsWith(BOSS_PREFIX)).length ?? 0;
  return sent[sent.length - 1 - waiting - withdrawn]?.id;
}

/** 端末から始める会話。取りまとめ役と担当2人（members が空なら1人）。 */
function newOffice(root: string, command: string, text: string, lead: StartAgent, members: StartAgent[], level: AutoLevel): Office {
  const name = head(text.trim().split(/\r?\n/)[0], 64), id = chatIdOf(command);
  if (!members.length) return { ...soloOffice(name, root, lead, level), id };
  const basic = OFFICE_TEMPLATES[0];
  const checker = { ...basic.staff[1], manual: words("結果を独立に確かめ、抜けや食い違いを報告する。", "Check the result independently and report any omissions.") };
  const office = buildOffice({ name, workspace: root, provider: lead.provider,
    template: { ...basic, staff: [basic.staff[0], ...members.map((_, i) => i ? checker : basic.staff[1])] } });
  const staff = office.staff.map((member, i) => {
    const { provider, choice } = i ? members[i - 1] : lead, next = { ...member, provider };
    return choice ? setStaffChoice(next, choice) : next;
  });
  return numberAgents({ ...office, id, staff, autoLevel: level, autoMode: level === "full", agentNumbers: {} });
}

/** 端末1台の1本の線に出す、会話の表・読み取り・操作。印の中身（許可の対象・依頼の世代）は PC のメモリだけに置く。 */
export class OfficeDesk {
  private marks = new Map<string, { value: string; id: string }>();
  /** この線で最後に見せた会話の、動かす対象。 */
  private shown = new Map<string, string>();
  private stuck = new Map<string, number>();

  constructor(private current: () => DeskSource | undefined, private canControl: () => boolean, private askOnly: () => boolean) {}

  private mark(key: string, value: string) {
    const known = this.marks.get(key);
    if (known?.value === value) return known.id;
    const id = crypto.randomUUID();
    this.marks.set(key, { id, value });
    return id;
  }

  private find(source: DeskSource, id: unknown): { office: Office; chat?: Chat } | undefined {
    const office = idOf(id) ? source.list().find((item) => item.id === id && !!leadOf(item)) : undefined;
    if (!office) return;
    const live = source.chat(office);
    if (live) return { office: live.office, chat: { office: live.office, run: live.run, live, saved: null } };
    const saved = savedConversation(office), run = closedRun(office, saved);
    return { office, ...(run && saved !== undefined ? { chat: { office, run, saved } } : {}) };
  }

  /** 動かす対象（場所・名簿・使う道具の設定）。端末に見せた時と違えば、その会話には何も入れない。 */
  private scope(office: Office) {
    if (!this.canControl() || (this.askOnly() && autoLevelOf(office) !== "ask") || !office.workspace) return "";
    const target = ownerTarget(office), access = target && ownerAccess(office);
    return access ? JSON.stringify([target, access]) : "";
  }
  private blocked({ office, live }: Chat) {
    if (!live || live.ready()) {
      this.stuck.delete(office.id);
      return false;
    }
    const since = this.stuck.get(office.id) ?? Date.now();
    this.stuck.set(office.id, since);
    return Date.now() - since >= STUCK_MS;
  }
  private takes({ office, run, live }: Chat) {
    return live ? canTakeInstruction(run, office) : ownerReady(office, run, { t: "boss", askId: askedId(office, run) });
  }
  private answers({ office, run, live }: Chat, item: DeskAskItem) {
    return item.ask.can && (!!live || (item.ask.type === "approval" && ownerReady(office, run, { t: "approve", approvalId: item.key })));
  }
  private askMark(office: Office, item: DeskAskItem) { return this.mark("q:" + office.id + ":" + item.key, item.mark); }
  private turn({ office, run }: Chat) {
    return this.mark("t:" + office.id, JSON.stringify([ownerTarget(office), run.jobId, run.jobAt, run.usage.startedAt, run.busy, lastGiven(run)]));
  }
  /** 預かっている本人の指示。番号は、前にある同じ文の数で分ける。 */
  private queue({ office, run }: Chat) {
    const same = new Map<string, number>();
    return (run.pending ?? []).flatMap((line, index) => {
      if (!line.startsWith(BOSS_PREFIX)) return [];
      const nth = same.get(line) ?? 0;
      same.set(line, nth + 1);
      return [{ index, id: this.mark(["w", office.id, nth, line].join(":"), ""), text: head(visible(office, line.slice(BOSS_PREFIX.length)), QUEUE_TEXT) }];
    });
  }

  table(what: Watch): AnyTable | undefined {
    const source = this.current();
    if (!source) return;
    if (what.ch === "desk") return { head: this.desk(source), order: [], rows: {} };
    if (what.ch === "list") return what.sections?.includes("past") ? pastTable(source, what.limit, what.project) : listTable(source, what);
    const past = pastOf(source, what.id), limit = count(what.limit, 400);
    return past ? limit ? pastChat(past, limit) : undefined : this.chat(source, what.id, limit);
  }

  /** ここで始める会話の度合い。組織が「確認だけ」に決めているあいだは、毎回聞く。 */
  private level(root: string, wanted?: AutoLevel) { return startLevel(root, this.askOnly() ? "ask" : wanted); }

  private desk(source: DeskSource): DeskHead {
    checkAgents();
    const open = source.open(), places = listPlaces(source.list()), levels = places.map(({ root }) => this.level(root));
    const first = Math.max(0, places.findIndex((item) => !!open && item.id === placeOf(open))), place = places[first];
    const control = this.canControl(), most = (["full", "tools"] as const).find((level) => levels.includes(level)) ?? "ask";
    const about = (level: "tools" | "full") => [officeT(`auto.desc.${level}`, getLocale()), officeT("auto.warn", getLocale())].join("\n\n");
    return {
      name: "UNICREW", app: UNICREW_VERSION, lang: getLocale() === "en" ? "en" : "ja", control,
      projects: places.map(({ id, name, folder }, i) => ({ id, name, ...(folder ? { folder } : {}), level: levels[i] })),
      dos: control ? ["chat.start", "chat.send", "chat.stop", "chat.answer", "chat.place", "chat.agent", "queue.drop", "member.tell"] : [],
      reads: ["list.find", "chat.older", "chat.text", "chat.work", "chat.member", "usage.read", ...(control ? ["file.put" as const] : [])],
      agents: agentOffers(source), start: { project: place?.id ?? null, agent: agentOf(defaultAgent(source, place?.root ?? null)), level: levels[first] ?? "ask", team: "auto" },
      most, ...(this.askOnly() ? { askOnly: true as const } : {}), sure: most === "ask" ? {} : { tools: about("tools"), full: about("full") }, running: { now: source.running(), max: MAX_CHATS },
    };
  }

  private chat(source: DeskSource, id: string, limit: number): AnyTable | undefined {
    const found = limit ? this.find(source, id) : undefined;
    if (!found) return;
    const { office, chat } = found, lead = leadOf(office)!;
    const agent = { ...agentOf(choiceOf(lead)), name: agentName(office, lead) };
    if (!chat) {
      const note = { kind: "note" as const, at: office.updatedAt, problem: true as const, next: "pc" as const,
        text: words("この会話の記録を読めませんでした。PCのUNICREWで開いて確かめてください。", "This conversation could not be read. Open it in UNICREW on your PC.") };
      return { head: { title: titleOf(office, {}), project: placeOf(office), agent, level: autoLevelOf(office), send: "no", hold: "pc_only",
        busy: false, can: [], files: null, team: [], asks: [], older: false }, order: ["note:unread"], rows: { "note:unread": note } };
    }
    const { run, live } = chat, scope = this.scope(office), writable = !!scope && !this.blocked(chat);
    const items = deskAsks(office, run), send = writable && !items.length && this.takes(chat);
    const queue = this.queue(chat), can = new Set<DoOp>();
    const asks = items.slice(0, 8).map((item) => ({ ...item.ask, id: this.askMark(office, item), can: writable && this.answers(chat, item) }));
    if (send) can.add("chat.send");
    if (asks.some((ask) => ask.can)) can.add("chat.answer");
    if (writable && live && run.busy) can.add("chat.stop");
    if (writable && live && queue.length) can.add("queue.drop");
    if (writable && !items.length && canAssign(run)) can.add("chat.agent");
    if (this.canControl()) can.add("chat.place");
    const team = office.staff.flatMap((staff): Member[] => {
      if (staff.lead) return [];
      const rt = run.staff[staff.id], tell = !!live && writable && canDirect(run, office, staff.id);
      if (tell) can.add("member.tell");
      // 子の指示・出力・提供元の識別子は PC に残し、呼び出した順と状態だけを出す
      const kids = Object.values(rt?.tools ?? {}).filter((tool) => ["Agent", "Task", "spawn_agent"].includes(tool.name)).map((tool, i) => ({
        id: "child-" + i, name: words("子の担当 ", "Subagent ") + (i + 1),
        state: tool.error ? "failed" as const : tool.done ? "done" as const : rt.status === "working" ? "working" as const : "stopped" as const,
      }));
      return [{ id: staff.id, name: agentName(office, staff), agent: { provider: staff.provider },
        state: rt?.status === "done" ? "reported" : rt?.status ?? "idle", ...(kids.length ? { kids } : {}),
        ...(rt?.job ? { job: visible(office, rt.job) } : {}), ...(rt?.said ? { said: head(visible(office, rt.said), 200) } : {}),
        can: tell ? ["member.tell"] : [] }];
    });
    const more = hasOlder(office, run), all = chatRows(office, run, more ? "unread" : []), rows = all.slice(-limit), { usage, localGoal: goal } = run;
    // 動いているあいだのトークンは細かく動く。見出しを毎秒送り直さないよう、千の位でそろえる
    const tokens = (n: number) => run.busy ? Math.floor(n / 1000) * 1000 : n;
    const context = run.staff[lead.id]?.contextSize, room = context?.limit ? Math.min(1, Math.round(context.used / context.limit * 100) / 100) : undefined;
    const result: ChatHead = {
      title: titleOf(office, { job: currentJobTitle(run) }), project: placeOf(office), ...(office.worktree?.branch ? { branch: visible(office, office.worktree.branch) } : {}),
      agent, level: autoLevelOf(office), send: send ? run.busy ? "queue" : "now" : "no",
      ...(send ? {} : { hold: !this.canControl() ? "view_only" as const : items.length ? "asking" as const : "pc_only" as const }),
      busy: run.busy, ...(run.busy && usage.activeSince ? { since: usage.activeSince } : {}), turn: this.turn(chat), can: [...can], files: paperRule(lead.provider),
      ...(queue.length ? { queue: queue.map(({ id, text }) => ({ id, text })) } : {}), team, asks, asked: askedMark(office, run) ?? null,
      ...(goal ? { goal: { text: head(visible(office, goal.objective), 400), state: officeT(`goal.${goal.status}`, getLocale()) } } : {}),
      ...(usage.inputTokens + usage.outputTokens ? { used: { input: tokens(usage.inputTokens), output: tokens(usage.outputTokens), ms: usage.activeMs } } : {}),
      ...(room === undefined ? {} : { room }),
      older: more || rows.length < all.length,
    };
    this.shown.set(office.id, scope);
    return { head: result, order: rows.map(([id]) => id), rows: Object.fromEntries(rows) };
  }

  /** still は、読み終わる前に線が切れていないか。 */
  read(op: string, args: Record<string, unknown>, still: () => boolean): DeskRead | Promise<DeskRead> {
    if (op === "file.put") return this.canControl() ? putPaper(args) : { why: "view_only" };
    const source = this.current();
    if (!source) return { why: "pc_only" };
    if (op === "list.find") return findChats(source, args, still).then((data) => ({ data }));
    if (op === "usage.read") return readUsage(source).then((data) => ({ data }));
    if (!["chat.older", "chat.text", "chat.work", "chat.member"].includes(op)) return { why: "old" };
    /** before より前を、新しい方から limit 件。 */
    const page = <T>(rows: T[], id: (row: T) => string) => {
      const end = args.before === undefined ? rows.length : rows.findIndex((row) => id(row) === args.before);
      if (end < 0) return;
      const begin = Math.max(0, end - (count(args.limit, 100) || LIST_STEP));
      return { rows: rows.slice(begin, end), older: begin > 0 };
    };
    const earlier = (all: [string, ChatRow][]): { data: Reads["chat.older"]["data"] } | { why: Why } => {
      const found = page(all, ([id]) => id);
      return found ? { data: { order: found.rows.map(([id]) => id), rows: Object.fromEntries(found.rows), older: found.older } } : { why: "gone" };
    };
    const past = pastOf(source, args.id);
    if (past) {
      const text = op === "chat.text" ? pastText(past, args.row) : undefined;
      return op === "chat.older" ? earlier(pastRows(past)) : text === undefined ? { why: "gone" } : { data: { text } };
    }
    const chat = this.find(source, args.id)?.chat;
    if (!chat) return { why: "gone" };
    const { office, run } = chat;
    if (op === "chat.older") {
      const found = earlier(chatRows(office, run, "unread"));
      // 本体の中で足りなければ、PC の置き場へ移した前の行を読む
      return "data" in found && found.data.older ? found : olderLog(office, run).then((before) => earlier(chatRows(office, run, before)));
    }
    if (op === "chat.member") {
      const staff = office.staff.find((item) => !item.lead && item.id === args.staff);
      const found = staff && page((run.threads?.[staff.id] ?? []).filter((line) => line.role !== "tool" && line.role !== "system"), (line) => line.id);
      return found ? { data: { older: found.older, rows: found.rows.map((line) => ({ id: line.id, at: line.at,
        from: line.role === "in" ? "lead" : line.role === "direct" ? "me" : "member", text: line.privateQuote ? hidden() : visible(office, line.text) })) } } : { why: "gone" };
    }
    const detail = (run: OfficeRun): DeskRead => {
      const line = op === "chat.work" && run.log.find((item) => item.id === args.row && !item.workOnly);
      if (line) return { data: { lines: workLines(office, line) } };
      const text = op === "chat.text" ? rowText(office, run, args.row) : undefined;
      return text === undefined ? { why: "gone" } : { data: { text } };
    };
    const found = detail(run);
    return "data" in found ? found : olderLog(office, run).then((log) => detail({ ...run, log }));
  }

  /**
   * 会話の切り替え・保存・場所の用意の途中なら true。少し待てば入れられるので、呼ぶ側は、入れてよいかを確かめる前に待つ。
   * PC でどの画面・どの窓を開いているかは関係しない。
   */
  pausing(call: DoCall): boolean {
    const source = this.current();
    if (!source) return true;
    if (call?.op === "chat.start") return !source.settled();
    if (call?.op === "chat.place" || !call?.args || !("id" in call.args)) return false;
    const found = this.find(source, call.args.id);
    if (!found?.chat) return false;
    return found.chat.live ? !found.chat.live.ready() : !source.settled();
  }

  /** 名簿を書き換える操作か。呼ぶ側は、ほかの窓・定期実行と順番を取ってから act に渡す。 */
  alone(call: DoCall) { return call?.op === "chat.agent"; }

  /** 操作に付いた資料と、それを渡す会話。 */
  papers(command: string, call: DoCall): { chat: string; ids: string[] } | undefined {
    if (call?.op !== "chat.start" && call?.op !== "chat.send") return;
    const files = call.args?.files;
    return files?.length ? { chat: call.op === "chat.start" ? chatIdOf(command) : call.args.id, ids: files } : undefined;
  }

  // ここから PC の入力口まで同期で通す。失効・別の会話への切り替えの隙に、別の仕事を動かさない。
  // windows は、順番を取ったときに、どこかの窓で開いていた会話の番号。names は、付けた資料の置き場での名前。
  // 資料が付いているのに names が無ければ、ほかに断る理由が無いときだけ files を返し、何も入れない。
  act(command: string, call: DoCall, windows?: readonly string[], names: readonly string[] = []): Why | undefined {
    const source = this.current();
    if (!this.canControl()) return "view_only";
    if (!source) return "pc_only";
    if (!call?.args || typeof call.args !== "object") return "bad";
    if (call.op === "chat.start") return this.start(source, command, call.args, names);
    if (call.op === "chat.place") return this.place(source, call.args);
    if (!["chat.send", "chat.stop", "chat.answer", "chat.agent", "queue.drop", "member.tell"].includes(call.op) || !("id" in call.args)) return "old";
    const chat = this.find(source, call.args.id)?.chat;
    if (!chat) return "gone";
    const { office, run, live } = chat, scope = this.scope(office), shown = this.shown.get(office.id), at = Date.now();
    if (!scope) return "pc_only";
    // 見せたあとに対象が変わった会話には入れない。まだ見せていない線（預かった指示）は、毎回聞く会話だけ
    if (shown === undefined ? autoLevelOf(office) !== "ask" : shown !== scope) return "changed";
    if (live && !live.ready()) return "pc_only";
    const done = (ok: boolean): Why | undefined => ok ? undefined : "changed";
    switch (call.op) {
      case "chat.send": {
        const { text, files, plan } = call.args, reason = refused(text);
        if (reason) return reason;
        if (plan) return "bad";
        const { asked: seen } = call.args, asked = askedId(office, run);
        // 本人が見ていない質問への答えにしない。質問の印の無い一通（印を送らない版の画面）は、答えとして受けない
        if (deskAsks(office, run).length || (asked && !seen)) return "asking";
        if ((seen ?? undefined) !== askedMark(office, run)) return "changed";
        if (!this.takes(chat)) return "pc_only";
        const missing = unplaced(files, leadOf(office)!.provider, names), words = text.trim() + paperNote(names);
        // いま動かせない会話へは、資料も移さない
        if (missing) return (live ? undefined : source.blocked(office)) ?? missing;
        if (!live) return source.resume(office, chat.saved, { t: "boss", text: words, ...(asked ? { askId: asked } : {}), at });
        return done(asked ? live.answer(words, asked) : live.dispatch({ t: "boss", text: words, at }));
      }
      case "chat.stop":
        return done(!!live && run.busy && call.args.turn === this.turn(chat) && live.dispatch({ t: "stop", at }));
      case "chat.answer": {
        const { ask, answer } = call.args as { ask: string; answer: Answer };
        const item = deskAsks(office, run).find((value) => this.askMark(office, value) === ask);
        if (!item) return "changed";
        if (!this.answers(chat, item)) return "pc_only";
        const input = answer && typeof answer === "object" ? item.input(answer, at) : undefined;
        if (!input) return "bad";
        if (live) return done(live.dispatch(input));
        return input.t === "approve" && input.approvalId ? source.resume(office, chat.saved, { ...input, approvalId: input.approvalId }) : "pc_only";
      }
      case "chat.agent": {
        const { agent } = call.args as Dos["chat.agent"]["args"], now = choiceOf(leadOf(office)!);
        if (!agent) return "bad";
        if (deskAsks(office, run).length || askedId(office, run)) return "asking";
        // 動いている間は替えない。替えたつもりの一通が、前の AI に渡ってしまう
        if (!canAssign(run)) return "changed";
        const next = pickAgent(source, agent, now);
        if (typeof next === "string") return next;
        return next.provider === now.provider && sameModel(next.choice, now.choice) ? undefined : source.assign(office, chat.saved, next, windows);
      }
      case "queue.drop": {
        const item = live && this.queue(chat).find((value) => value.id === (call.args as Dos["queue.drop"]["args"]).item);
        return done(!!item && live.dispatch({ t: "revise_queue", queue: run.pending!, index: item.index, change: "remove", at }));
      }
      case "member.tell": {
        const { text, staff } = call.args, reason = refused(text);
        if (reason) return reason;
        return done(!!live && canDirect(run, office, staff) && live.dispatch({ t: "direct", staffId: staff, text: text.trim(), at }));
      }
    }
  }

  private start(source: DeskSource, command: string, args: StartArgs, names: readonly string[]): Why | undefined {
    const reason = refused(args.text);
    if (reason) return reason;
    if (args.plan || (args.level && !Object.hasOwn(permissions, args.level)) || (args.team && !["auto", "one"].includes(args.team))) return "bad";
    // 会話の番号は頼みの番号から決まる。もうあるなら、この頼みは始まっている（UNICREW を開き直して番号を忘れた後に、もう一度届いた）
    if (source.list().some((office) => office.id === chatIdOf(command))) return;
    const places = listPlaces(source.list()), open = source.open();
    const place = typeof args.project === "string" ? places.find((item) => item.id === args.project) :
      (open && places.find((item) => item.id === placeOf(open))) || places[0];
    if (!place) return args.project ? "gone" : "pc_only";
    const lead = pickAgent(source, args.agent, defaultAgent(source, place.root));
    if (typeof lead === "string") return lead;
    const missing = unplaced(args.files, lead.provider, names);
    if (missing) return source.blocked() ?? missing;
    const members = args.team === "one" ? [] : teamAgents(source, lead);
    return source.start(newOffice(place.root, command, args.text, lead, members, this.level(place.root, args.level)), args.text.trim() + paperNote(names));
  }

  /** 一覧の中の置き場所だけを変える。会話の中身・担当・仕事には触れない。 */
  private place(source: DeskSource, { ids, to, until }: Dos["chat.place"]["args"]): Why | undefined {
    const now = Date.now();
    if (!Array.isArray(ids) || !ids.length || ids.length > 50 || new Set(ids).size !== ids.length ||
      !(Object.hasOwn(MOVES, to) || ["later", "read", "unread"].includes(to)) ||
      (until !== undefined && (to !== "later" || !Number.isSafeInteger(until) || until <= now || until > 8.64e15))) return "bad";
    const list = listChats(source), changes: { before: Revision; value: Arrangement }[] = [];
    for (const id of ids) {
      const row = list.find(({ office }) => office.id === id);
      if (!row) return "gone";
      const { revision, activity } = row;
      if (revision.failed || activity.unknown) return "pc_only";
      if (["done", "later", "hide"].includes(to) && activity.attention) return activity.attention === "waiting" ? "asking" : "changed";
      changes.push({ before: revision, value: to === "unread" ? { ...revision.value, unread: true } : {
        ...revision.value, unread: undefined,
        ...(to === "read" ? {} : { position: to === "later" ? { mode: "later" as const, at: now, ...(until === undefined ? {} : { until }) } :
          positionFor(MOVES[to as keyof typeof MOVES], now, source.settings()) }),
      } });
    }
    return reviseAll(changes) ? undefined : "failed";
  }
}
