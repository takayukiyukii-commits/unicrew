"use client";

// MCP の道具が返した画面を会話の中で開く（追補636）。T3 Code 64fe9a63 apps/web/src/components/chat/McpAppFrame.tsx の、
// 画面からの頼みを枠の外で本人に聞く・閉じた画面の返事を捨てる流れを移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { allowedDomains } from "@/lib/mcp-apps/csp";
import { APP_SANDBOX, frameDocument } from "@/lib/mcp-apps/frame-doc";
import { AppRefusal, makeHost, MIN_HEIGHT, type AppContext, type AppHost, type AppResult } from "@/lib/mcp-apps/host";
import { guardFocus } from "@/lib/mcp-apps/focus";
import { heightsHeld, holdHeights, onHeightsFree, screenOpened } from "@/lib/mcp-apps/steady";
import { callScreen, cancelScreen, label, openScreen, readCard, screenError, shown, type AppRef, type AppScreen } from "@/lib/mcp-apps/screen";
import { t as appT } from "@/lib/i18n";
import { useOfficeT, type OfficeKey } from "@/lib/office/i18n";
import { showToast } from "@/lib/toast";
import { webUrl } from "@/lib/web-address";
import { useSettled } from "./Steady";
import { WebLinks } from "./WebLinks";

/** 画面を出した AI の、いまの接続（渡せないときは理由）と、開いている間は AI を止めない印。 */
export interface ScreenSessions { /** 開いている会話の、いまの作業フォルダ（決めていなければ空）。 */ workspace(): string; session(staffId: string): { wire: string } | { error: "session" | "off" | "restart" }; hold(staffId: string): () => void }
export const AppSessions = createContext<ScreenSessions>({ workspace: () => "", session: () => ({ error: "session" }), hold: () => () => {} });
export interface AppPlace { staffId: string; insert(text: string): boolean }

type Ask = { id: number; resolve(ok: boolean): void } & (
  | { kind: "tool"; tool: string; args: string; readOnly: boolean; again?: "changed" | "confirm" }
  | { kind: "link" | "message"; text: string });
type Question = Ask extends infer A ? A extends Ask ? Omit<A, "id" | "resolve"> : never : never;

/** 続けてこの回数やめたら、この画面からの頼みを受け付けない。 */
const MAX_REFUSED = 3;
/** 画面から何も言ってこないとき、待つのをやめて次の手を伝えるまでの時間。 */
const SILENT_MS = 5000;

const declined = () => new AppRefusal("Declined by the user.");
const closedError = () => new AppRefusal("The app was closed.");
const button = "rounded-md border border-[var(--crew-border)] px-3 py-1.5 text-xs font-bold aria-disabled:cursor-default aria-disabled:opacity-50";
const primary = "rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white aria-disabled:cursor-default aria-disabled:opacity-50";

export function McpAppCard({ app: raw, place }: { app: unknown; place?: AppPlace }) {
  const { t } = useOfficeT();
  const app = useMemo(() => readCard(raw), [raw]);
  const [screen, setScreen] = useState<AppScreen | null>(null);
  const [state, setState] = useState<"closed" | "loading" | "missing">("closed");
  const [outside, setOutside] = useState(false);
  const opening = useRef(0);
  const section = useRef<HTMLElement>(null);
  useEffect(() => () => { opening.current += 1; }, []);
  if (!app) return <p role="status">{t("chatTools.unavailable")}</p>;
  const names = { server: label(app.server), tool: label(app.tool) };
  const open = () => {
    const turn = ++opening.current;
    setState("loading");
    openScreen(app.id).then((next) => {
      if (turn !== opening.current) return;
      setOutside(false);
      setScreen(next);
      setState("closed");
    }, () => { if (turn === opening.current) setState("missing"); });
  };
  return <section ref={section} tabIndex={-1} data-published="app" aria-label={t("mcpApp.title", names)} className="min-w-0">
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 flex-1 break-words text-xs font-medium text-[var(--color-secondary-text)]">{t("mcpApp.title", names)}</span>
      <button type="button" className={button} aria-expanded={!!screen} aria-disabled={state === "loading"}
        onClick={() => { if (state === "loading") return; if (screen) setScreen(null); else open(); }}>
        {t(screen ? "mcpApp.close" : "mcpApp.open")}</button>
    </div>
    {!screen && state === "closed" && <p className="mt-1 text-xs">{t("mcpApp.about", names)}</p>}
    {state !== "closed" && <p role="status" className="mt-1 text-xs">{t(state === "loading" ? "mcpApp.loading" : "mcpApp.missing")}</p>}
    {screen && <Running key={String(outside)} app={app} screen={screen} place={place} outside={outside}
      refocus={() => section.current?.focus({ preventScroll: true })} allowOutside={() => setOutside(true)} closed={() => setScreen(null)} />}
  </section>;
}

/** 作ったときと作業フォルダが違うか。控えが無い画面は同じだと確かめられないので、違う物として扱う（見るだけにする）。 */
const moved = (app: AppRef, place: AppPlace | undefined, session: ScreenSessions) => !!place && app.workspace !== session.workspace();

function Running({ app, screen, place, outside, refocus, allowOutside, closed }: {
  app: AppRef; screen: AppScreen; place?: AppPlace; outside: boolean; refocus(): void; allowOutside(): void; closed(): void;
}) {
  const { t, locale } = useOfficeT();
  const session = useContext(AppSessions);
  const visit = useContext(WebLinks);
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const host = useRef<AppHost | null>(null);
  const [height, setHeight] = useState(280);
  const [asks, setAsks] = useState<Ask[]>([]);
  const [notice, setNotice] = useState<{ key: OfficeKey; tool: string } | null>(null);
  const [running, setRunning] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [silent, setSilent] = useState(false);
  const [muted, setMuted] = useState(false);
  const refused = useRef(0);
  const names = { server: label(app.server), tool: label(app.tool) };
  const sites = useMemo(() => [...new Set([...allowedDomains(screen.connect), ...allowedDomains(screen.resource)])], [screen]);
  // 明暗は開いたときのものを使う。途中で変わったときは手順の中で伝える（作り直すと画面の中身が消えるため）。
  const [source] = useState(() => frameDocument(screen.html,
    outside ? { connect: screen.connect, resource: screen.resource } : null, darkNow()));
  const live = useRef({ session, visit, place, locale });
  live.current = { session, visit, place, locale };
  const staffId = place?.staffId;
  useEffect(() => staffId ? session.hold(staffId) : undefined, [session, staffId]);

  // 押した知らせの線は画面が読み込まれるとすぐ届くので、その前から待つ。
  useLayoutEffect(() => {
    const at = frame.current!;
    const release = guardFocus(at.ownerDocument.defaultView ?? window, at);
    const closing = screenOpened();
    return () => { release(); closing(); };
  }, []);
  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => setSilent(true), SILENT_MS);
    return () => clearTimeout(timer);
  }, [ready]);

  useEffect(() => {
    const view = box.current?.ownerDocument.defaultView ?? window;
    const waiting = new Map<number, Ask>();
    const calls = new Map<string, string>();
    const trusted = new Set<string>();
    const altered = new Set<string>();
    let alive = true;
    let next = 0;
    let wanted: number | null = null;
    // 本人の返事を待っている間は高さを変えない。画面が縮むと、確認のボタンが指の下へ動いてくるため。
    const fit = () => { if (alive && wanted !== null && !waiting.size && !heightsHeld()) setHeight(wanted); };
    const free = onHeightsFree(fit);
    const show = () => { if (alive) setAsks([...waiting.values()]); fit(); };
    const ask = (body: Question) => new Promise<boolean>((resolve) => {
      if (refused.current >= MAX_REFUSED) return resolve(false);
      const id = ++next;
      waiting.set(id, { ...body, id, resolve(ok: boolean) {
        if (!waiting.delete(id)) return;
        show();
        resolve(ok);
      } } as Ask);
      setNotice(null);
      show();
    });
    const context = (): AppContext => {
      const style = box.current ? getComputedStyle(box.current) : null;
      const color = (name: string) => style?.getPropertyValue(name).trim() ?? "";
      const variables = Object.fromEntries([["--color-background-primary", color("--crew-canvas")], ["--color-background-secondary", color("--crew-panel")],
        ["--color-text-primary", color("--crew-ink")], ["--color-text-secondary", color("--crew-muted")], ["--color-border-primary", color("--crew-border")],
        ["--color-ring-primary", color("--crew-focus")], ["--font-sans", style?.fontFamily ?? ""]].filter(([, v]) => v));
      return { theme: darkNow() ? "dark" : "light", styles: { variables }, displayMode: "inline", availableDisplayModes: ["inline"],
        containerDimensions: { width: box.current?.clientWidth ?? 0, maxHeight: 1200 }, platform: "desktop", locale: live.current.locale,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, toolInfo: { tool: { name: app.tool, inputSchema: { type: "object" } } } };
    };
    const connect = (tool: string) => {
      if (!alive) throw closedError();
      if (moved(app, live.current.place, live.current.session)) {
        setNotice({ key: "mcpApp.error.moved", tool });
        throw new AppRefusal("The working folder changed after this app was created.");
      }
      const to = live.current.place ? live.current.session.session(live.current.place.staffId) : { error: "session" as const };
      if ("wire" in to) return to.wire;
      setNotice({ key: `mcpApp.error.${to.error}`, tool });
      throw new AppRefusal(to.error !== "session" ? "Tool calls from this app are turned off." : "The agent is not running. Ask the user to send it a message first.");
    };
    const callTool = async (tool: string, args: Record<string, unknown>): Promise<AppResult> => {
      if (app.other) {
        setNotice({ key: "mcpApp.error.owner", tool });
        throw new AppRefusal("This app belongs to another conversation.");
      }
      const known = screen.tools.find((x) => x.name === tool);
      if (!known) throw new AppRefusal("This app cannot call that tool.");
      let asked = false;
      let again: "changed" | "confirm" | undefined;
      for (;;) {
        // 渡せないと分かっているときは、聞く前に知らせる。
        let wire = connect(tool);
        const readOnly = known.readOnly && !altered.has(tool);
        if (!asked && !(readOnly && trusted.has(tool))) {
          if (!await ask({ kind: "tool", tool, args: shown(JSON.stringify(args, null, 1), live.current.locale), readOnly, again })) {
            if (alive) setNotice({ key: "mcpApp.declined", tool });
            throw declined();
          }
          asked = true;
          wire = connect(tool);
        }
        const call = crypto.randomUUID();
        calls.set(call, wire);
        setRunning((now) => [...now, tool]);
        try {
          const result = await callScreen(wire, app.id, call, tool, args, { readOnly, asked });
          if (alive) setNotice({ key: result.isError ? "mcpApp.toolError" : "mcpApp.done", tool });
          return result;
        } catch (error) {
          const code = screenError(error);
          // どちらも道具は動いていない。いまの説明で、または本人の設定どおりに、もう一度聞く。
          if (alive && code === "changed" && readOnly) { altered.add(tool); asked = false; again = code; continue; }
          if (alive && code === "confirm" && !asked) { trusted.delete(tool); again = code; continue; }
          if (alive) setNotice({ key: `mcpApp.error.${code}`, tool });
          throw new AppRefusal(code === "unknown" ? "It is unknown whether the tool ran. Do not retry automatically." : `The tool call failed (${code}).`);
        } finally {
          calls.delete(call);
          if (alive) setRunning((now) => { const at = now.indexOf(tool); return now.filter((_, i) => i !== at); });
        }
      }
    };
    const current = makeHost({
      version: process.env.NEXT_PUBLIC_APP_VERSION ?? "0",
      call: { arguments: screen.input, result: screen.result },
      sandbox: outside ? { csp: { connectDomains: allowedDomains(screen.connect), resourceDomains: allowedDomains(screen.resource) } } : {},
      context, callTool,
      post: (message) => frame.current?.contentWindow?.postMessage(message, "*"),
      openLink: async (raw) => {
        const url = webUrl(raw);
        if (!url) throw new AppRefusal("That link cannot be opened.");
        if (!await ask({ kind: "link", text: url.href })) throw declined();
        if (!alive) throw closedError();
        try { await live.current.visit(url.href, {}); } catch (error) { showToast(appT("web.failed"), "error"); throw error; }
      },
      sendMessage: async (text) => {
        if (!live.current.place) throw new AppRefusal("Messages are not available here.");
        if (text.length > 4000) throw new AppRefusal("The message is too long.");
        const line = shown(text, live.current.locale);
        if (!await ask({ kind: "message", text: line })) throw declined();
        if (!alive) throw closedError();
        // 見せた文と同じものだけを入れる。送るのは本人。
        if (!live.current.place.insert(line)) {
          setNotice({ key: "mcpApp.composerBusy", tool: "" });
          throw new AppRefusal("The message box is not empty.");
        }
        setNotice({ key: "mcpApp.inserted", tool: "" });
      },
      resize: (h) => { wanted = h; fit(); },
      close: () => { void current.teardown().then(() => { if (alive) closed(); }); },
      ready: () => setReady(true),
      unguarded: () => { if (alive) setNotice({ key: "mcpApp.unguarded", tool: "" }); },
    });
    host.current = current;
    const hear = (event: MessageEvent) => {
      // 外側の紙から来た言葉だけ。画面が自分で作った別の枠や、ほかの窓の言葉は捨てる。
      if (frame.current && event.source === frame.current.contentWindow) current.receive(event.data);
    };
    trust.current = (tool) => trusted.add(tool);
    reply.current = (one, ok) => {
      refused.current = ok ? 0 : refused.current + 1;
      one.resolve(ok);
      if (refused.current < MAX_REFUSED) return;
      // 「聞かない」にした道具も止める。
      trusted.clear();
      setMuted(true);
      for (const rest of [...waiting.values()]) rest.resolve(false);
    };
    view.addEventListener("message", hear);
    const changed = () => current.update();
    const resize = new ResizeObserver(changed);
    if (box.current) resize.observe(box.current);
    const theme = new MutationObserver(changed);
    theme.observe(document.documentElement, { attributes: true });
    return () => {
      alive = false;
      view.removeEventListener("message", hear);
      free();
      resize.disconnect();
      theme.disconnect();
      current.dispose();
      host.current = null;
      for (const one of [...waiting.values()]) one.resolve(false);
      for (const [call, wire] of calls) void cancelScreen(wire, call);
    };
    // 画面1枚につき1回だけつなぐ。変わる値は live から読む。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const trust = useRef<(tool: string) => void>(() => {});
  const reply = useRef<(one: Ask, ok: boolean) => void>(() => {});
  const first = asks[0];
  // 答えたボタンは消えるので、次の確認かこの札へ移す。続けて押しても何も起きないよう、ボタンには当てない。
  const answered = useRef(false);
  useEffect(() => {
    const page = box.current?.ownerDocument;
    if (!answered.current || !page) return;
    answered.current = false;
    if (page.activeElement && page.activeElement !== page.body) return;
    const ask = box.current?.querySelector<HTMLElement>("[data-mcp-ask]");
    if (ask) ask.focus({ preventScroll: true }); else refocus();
  }, [first?.id, refocus]);
  const busy = running.at(-1);
  const state = first ? t("mcpApp.waiting") : busy !== undefined ? t("mcpApp.running", { tool: label(busy) })
    : muted ? t("mcpApp.muted") : notice ? t(notice.key, { tool: label(notice.tool), server: names.server })
    : !ready ? t(!silent ? "mcpApp.starting" : sites.length && !outside ? "mcpApp.silentSites" : "mcpApp.silent") : app.other ? t("mcpApp.error.owner")
    : moved(app, place, session) ? t("mcpApp.error.moved") : "";
  return <div ref={box} className="mt-2 min-w-0">
    {sites.length > 0 && <div className="mb-2 text-xs">
      <p>{t(outside ? "mcpApp.outsideOn" : "mcpApp.outsideOff")}</p>
      <p className="mt-1">{t("mcpApp.sites", { n: sites.length })}</p>
      <ul tabIndex={0} aria-label={t("mcpApp.sites", { n: sites.length })} className="max-h-24 list-disc overflow-auto pl-5">
        {sites.map((site) => <li key={site} className="break-all">{site}</li>)}</ul>
      {!outside && <AllowSites allow={() => { allowOutside(); refocus(); }} />}
    </div>}
    <iframe ref={frame} data-mcp-app="" title={t("mcpApp.title", names)} srcDoc={source} sandbox={APP_SANDBOX} referrerPolicy="no-referrer"
      className={`block w-full rounded-lg bg-[var(--crew-canvas)] ${screen.border ? "border border-[var(--crew-border)]" : "border-0"}`}
      style={{ height: Math.max(MIN_HEIGHT, height) }} />
    {first && <Request key={first.id} ask={first} more={asks.length - 1} server={names.server}
      answer={(ok, remember) => { answered.current = true; if (ok && remember && first.kind === "tool") trust.current(first.tool); reply.current(first, ok); }} />}
    <p role="status" className="mt-1 text-xs">{state}</p>
  </div>;
}

function AllowSites({ allow }: { allow(): void }) {
  const { t } = useOfficeT();
  const at = useRef<HTMLButtonElement>(null);
  const { settled, early, press } = useSettled(at, true);
  return <>
    <button ref={at} type="button" className={`mt-1 ${button}`} aria-disabled={!settled}
      onClick={(e) => { if (press(e)) allow(); }}>{t("mcpApp.allowSites")}</button>
    {early && <p role="status" className="mt-1">{t("mcpApp.early")}</p>}
  </>;
}

function Request({ ask, more, server, answer }: { ask: Ask; more: number; server: string; answer(ok: boolean, remember: boolean): void }) {
  const { t } = useOfficeT();
  const [remember, setRemember] = useState(false);
  const accept = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLPreElement>(null);
  const [long, setLong] = useState(false);
  const measure = () => { const e = body.current; setLong(!!e && e.scrollHeight > e.clientHeight + 1); };
  // 「次から聞かない」の印も、動いた後は付け直してもらう。隠れている間に出た確認は、見えたときに測り直す。
  const { settled, early, press } = useSettled(accept, true, () => { setRemember(false); measure(); });
  useLayoutEffect(measure, []);
  useEffect(() => holdHeights(), []);
  const tool = ask.kind === "tool" ? label(ask.tool) : "";
  const text = ask.kind === "tool" ? ask.args : ask.text;
  const heading = t(`mcpApp.ask.${ask.kind}`, { server, tool });
  // 縦に長い画面の途中を押しても見えるように、枠が見えている間は見える範囲の下端に出す。
  return <div role="group" aria-label={heading} data-mcp-ask={ask.kind} tabIndex={-1}
    className="sticky bottom-2 z-10 mt-2 rounded-lg border border-amber-400 bg-amber-50 p-3 text-xs text-amber-950">
    {ask.kind === "tool" && ask.again && <p className="mb-1">{t(`mcpApp.error.${ask.again}`, { tool, server })}</p>}
    <p className="font-bold">{heading}</p>
    <pre ref={body} tabIndex={0} className="my-2 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-white p-2 text-slate-900">{text}</pre>
    {long && <p className="mb-2">{t("mcpApp.long", { n: Array.from(text).length })}</p>}
    {ask.kind === "tool" && <p>{t(ask.readOnly ? "mcpApp.readOnly" : "mcpApp.mayChange", { server })}</p>}
    {ask.kind === "tool" && ask.readOnly && ask.again !== "confirm" && <label className="my-1 flex items-center gap-2">
      <input type="checkbox" checked={remember} aria-disabled={!settled} onChange={(e) => { if (press(e.nativeEvent as MouseEvent)) setRemember(e.target.checked); }} />{t("mcpApp.remember", { tool })}</label>}
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <button type="button" className="rounded-md border border-amber-400 px-3 py-1.5 font-bold" onClick={() => answer(false, false)}>{t("mcpApp.no")}</button>
      <button type="button" className={primary} ref={accept} aria-disabled={!settled}
        onClick={(e) => { if (press(e)) answer(true, remember); }}>{t(`mcpApp.yes.${ask.kind}`)}</button>
      {more > 0 && <span>{t("mcpApp.more", { n: more })}</span>}
    </div>
    {early && <p role="status" className="mt-2">{t("mcpApp.early")}</p>}
  </div>;
}

function darkNow() {
  return typeof document !== "undefined" && getComputedStyle(document.documentElement).colorScheme === "dark";
}
