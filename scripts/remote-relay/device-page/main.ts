/**
 * 端末のページ（開発用）。手元の中継（scripts/remote-relay/relay-server.mjs の /device/）からだけ配る。
 *
 * - PC の番号・PC の公開鍵・会話の番号・合い言葉は、URL の # のあと（サーバーへは送られない所）で受け取る。
 *   本番では、端末の登録のとき（UNIHUB のサインイン＋パスキー）に受け取るもの。ここでは試験の道具が URL を作る。
 * - 端末の鍵は、このページの中で作り、このブラウザの保存領域にそのまま置く（開発用。本番の置き方は決まっていない）。
 * - 会話の文は textContent でだけ出す（HTML として読ませない）。
 */
import init, { generateKeypair, Initiator } from "uc-device-noise";
import {
  commandText,
  decodeBase64Url,
  deviceIdFor,
  DeviceSession,
  encodeBase64Url,
  KEY_LEN,
  NEEDS_RETRY,
  NOTICE_TEXT,
  parseConvId,
  parsePcId,
  type CommandOutcome,
  type DeviceHost,
  type Lang,
} from "../../../lib/remote/device";

const KEY_STORE = "uc-dev-device-key-v1";
const lang: Lang = navigator.language.toLowerCase().startsWith("ja") ? "ja" : "en";
const say = (ja: string, en: string) => (lang === "ja" ? ja : en);
const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const show = (node: HTMLElement, on: boolean) => { node.hidden = !on; };

function loadKeys(): { privateKey: Uint8Array; publicKey: Uint8Array } | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY_STORE) ?? "null") as { private?: unknown; public?: unknown } | null;
    const privateKey = typeof raw?.private === "string" ? decodeBase64Url(raw.private) : null;
    const publicKey = typeof raw?.public === "string" ? decodeBase64Url(raw.public) : null;
    return privateKey?.length === KEY_LEN && publicKey?.length === KEY_LEN ? { privateKey, publicKey } : null;
  } catch {
    return null;
  }
}

function newKeys() {
  const pair = generateKeypair();
  const keys = { privateKey: pair.privateKey(), publicKey: pair.publicKey() };
  pair.free();
  localStorage.setItem(KEY_STORE, JSON.stringify({ private: encodeBase64Url(keys.privateKey), public: encodeBase64Url(keys.publicKey) }));
  return keys;
}

function labels() {
  document.documentElement.lang = lang;
  el("dev-note").textContent = say("開発用のページです。手元の中継とだけつながります。", "Development page. It only connects to the local relay.");
  el("retry").textContent = say("もう一度つなぐ", "Try again");
  el("approve").textContent = say("承認する", "Approve");
  el("deny").textContent = say("却下する", "Deny");
  el("send").textContent = say("送る", "Send");
  el("stop").textContent = say("止める", "Stop");
  el("text-label").textContent = say("AI への指示", "Message to the AI");
  el("view-only").textContent = say("この端末は見るだけです。操作は PC でしてください。", "This device can only view. Use your PC to act.");
  el("question-note").textContent = say("この確認は、PC の画面で答えてください。", "Answer this one on your PC.");
  el("device-summary").textContent = say("この端末について", "About this device");
  el("device-note").textContent = say(
    "端末の鍵は、このブラウザの中に置いてあります（開発用）。PC で「この端末を許す」を押すと、つながります。",
    "This device's key is kept in this browser (development only). Approve this device on your PC to connect.",
  );
  el("device-id-label").textContent = say("端末の番号", "Device ID");
  el("device-public-label").textContent = say("端末の公開鍵", "Device public key");
}

async function main() {
  labels();
  await init({ module_or_path: new URL("uc_device_noise_bg.wasm", location.href) });
  const keys = loadKeys() ?? newKeys();
  const device = deviceIdFor(keys.publicKey);
  if (!device) throw new Error("key");
  el("device-id").textContent = device;
  el("device-public").textContent = encodeBase64Url(keys.publicKey);
  document.body.dataset.device = device;
  document.body.dataset.devicePublic = encodeBase64Url(keys.publicKey);

  const params = new URLSearchParams(location.hash.slice(1));
  const pc = parsePcId(params.get("pc"));
  const pcPublic = decodeBase64Url(params.get("pcPublic") ?? "");
  const conv = parseConvId(params.get("conv"));
  const token = params.get("token") ?? "";
  const status = el("status");
  if (!pc || !conv || pcPublic?.length !== KEY_LEN) {
    document.body.dataset.phase = "setup";
    status.textContent = say("つなぐ先がまだ決まっていません。下の「この端末について」の鍵を、PC の側で許可してください。", "No PC selected yet. Approve the key under “About this device” on your PC.");
    show(status, true);
    return;
  }

  let socket: WebSocket | null = null;
  const host: DeviceHost = {
    noise: (privateKey, remotePublic, prologue) => new Initiator(privateKey, remotePublic, prologue),
    open() {
      // 道の名前に、つなぐ先の PC の番号を入れる（中継は道の名前で、その PC の部屋を選ぶ。pc は parsePcId を通った形だけ）
      const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/${encodeURIComponent(pc)}`);
      socket = ws;
      // 前の線の出来事は渡さない
      ws.onopen = () => { if (socket === ws) session.opened(); };
      ws.onmessage = (e) => { if (socket === ws && typeof e.data === "string") session.message(e.data); };
      ws.onclose = (e) => { if (socket === ws) { socket = null; session.closed(e.code, e.reason); } };
    },
    send(text) { if (socket?.readyState === WebSocket.OPEN) socket.send(text); },
    close() { const ws = socket; socket = null; ws?.close(); },
    async ticket() {
      const url = `/hub/device-ticket?pc=${encodeURIComponent(pc)}&device=${encodeURIComponent(device)}`;
      const res = await fetch(url, { cache: "no-store", headers: token ? { authorization: `Bearer ${token}` } : {} });
      const body = res.ok ? ((await res.json()) as { ticket?: unknown }) : null;
      if (typeof body?.ticket !== "string") throw new Error("ticket");
      return body.ticket;
    },
    now: () => Date.now(),
    // つなぎ直しの間を揺らすだけ（暗号には使わない）
    random: () => Math.random(),
    uuid: () => crypto.randomUUID(),
    changed: () => render(),
  };
  const session = new DeviceSession({ pc, pcPublic, device, privateKey: keys.privateKey, conv }, host);

  const text = el<HTMLTextAreaElement>("text");
  const result = el("result");
  let busy = false;
  async function act(run: () => Promise<CommandOutcome>, onDone?: () => void) {
    if (busy) return;
    busy = true;
    result.textContent = "";
    render();
    const outcome = await run();
    busy = false;
    document.body.dataset.last = outcome.ok ? outcome.state : outcome.why;
    if (outcome.ok && outcome.state === "done") onDone?.();
    result.textContent = commandText(outcome, lang);
    render();
  }

  function render() {
    const view = session.conv.view;
    const notice = session.notice;
    const b = document.body.dataset;
    b.phase = session.phase;
    b.notice = notice ?? "";
    b.head = String(session.conv.head);
    b.lines = String(view?.lines.length ?? 0);
    b.control = session.canControl ? "yes" : "no";
    el("title").textContent = typeof view?.title === "string" && view.title ? view.title : "UNICREW";
    status.textContent = notice ? NOTICE_TEXT[notice][lang] : "";
    show(status, !!notice);
    show(el("retry-row"), session.phase === "ended" && !!notice && NEEDS_RETRY.includes(notice));
    const list = el("lines");
    list.replaceChildren(
      ...(view?.lines ?? []).map((l) => {
        const li = document.createElement("li");
        const name = document.createElement("span");
        name.className = "name";
        name.textContent = l.name;
        li.append(name, l.text);
        return li;
      }),
    );
    show(list, !!view?.lines.length);
    const empty = el("empty");
    empty.textContent = view ? say("まだ会話がありません。", "No messages yet.") : say("会話を読み込んでいます。", "Loading the conversation.");
    show(empty, !view?.lines.length && !notice);
    for (const key of ["terminal", "diff"] as const) {
      const v = view?.[key];
      el(key).textContent = typeof v === "string" ? v : "";
      show(el(key), typeof v === "string" && v !== "");
    }
    const q = view?.question as { id?: unknown; text?: unknown; canAnswer?: unknown } | undefined;
    // 確認は、やめたあと（取り消し・版の食い違いなど）には出さない（答えられないものを残さない）
    const hasQuestion = session.phase !== "ended" && !!q && typeof q === "object" && typeof q.text === "string" && typeof q.id === "string";
    el("question-text").textContent = hasQuestion ? (q.text as string) : "";
    show(el("question"), hasQuestion);
    const answer = hasQuestion && q.canAnswer === true && session.canControl;
    el<HTMLButtonElement>("approve").disabled = !answer || busy;
    el<HTMLButtonElement>("deny").disabled = !answer || busy;
    show(el("question-note"), hasQuestion && session.canControl && q.canAnswer !== true);
    const live = session.phase === "live" && !!view;
    show(el("form"), live && session.canControl);
    show(el("view-only"), live && !session.canControl && session.controlKnown);
    el<HTMLButtonElement>("send").disabled = busy || view?.canSend !== true;
    text.disabled = busy || view?.canSend !== true;
    show(el("stop"), view?.running === true);
    el<HTMLButtonElement>("stop").disabled = busy;
  }

  el("form").addEventListener("submit", (e) => {
    e.preventDefault();
    const stamp = session.conv.view?.stamp;
    const body = text.value.trim();
    if (!stamp || !body) return;
    void act(() => session.command("send", stamp, body), () => { text.value = ""; });
  });
  el("stop").addEventListener("click", () => {
    const stamp = session.conv.view?.stamp;
    if (stamp) void act(() => session.command("stop", stamp));
  });
  for (const kind of ["approve", "deny"] as const) {
    el(kind).addEventListener("click", () => {
      const q = session.conv.view?.question as { id?: unknown } | undefined;
      if (typeof q?.id === "string") { const id = q.id; void act(() => session.command(kind, id)); }
    });
  }
  el("retry").addEventListener("click", () => session.retry());
  document.addEventListener("visibilitychange", () => { if (!document.hidden) session.wake(); });
  window.addEventListener("online", () => session.wake());
  setInterval(() => session.tick(), 1000);
  session.start();
  render();
}

main().catch(() => {
  document.body.dataset.phase = "error";
  const status = document.getElementById("status");
  if (status) {
    status.textContent = navigator.language.toLowerCase().startsWith("ja") ? "このページを始められませんでした。読み込み直してください。" : "This page could not start. Please reload.";
    status.hidden = false;
  }
});
