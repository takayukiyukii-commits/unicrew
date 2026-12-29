// UNIHUB の本人画面からだけ使う。開発用ページの簡易管理や保存領域は使わない。
// 端末の本人確認用の鍵だけを保護して残す。接続ごとの鍵・札・会話は保存しない。
import init, { generateKeypair, Initiator } from "uc-device-noise";
import {
  blockedText, commandText, decodeBase64Url, deviceIdFor, DeviceSession, encodeBase64Url, KEY_LEN,
  NOTICE_TEXT, notApplied, parseConvId, parsePcId, TicketStopped, ticketError, type DeviceHost, type Lang, type Notice,
} from "../../../lib/remote/device";

type Reply = { ticket: string; pcPublic: string; scope: string; relay: string };
type ReadTicket = (pc: string, publicKey: string) => Promise<Reply>;
// reason＝message の元の理由。終わった時に、共有が終わっただけか、許可が取り消されたかを画面が見分ける。
type Update = (state: { live: boolean; ended: boolean; control: boolean; reason: Notice | null; message: string; view: unknown }) => void;

type SavedDevice = {
  key: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  sealed: ArrayBuffer;
  publicKey: Uint8Array<ArrayBuffer>;
};
type Access = (candidate?: SavedDevice) => Promise<SavedDevice | undefined>;

// 保管用の鍵は書き出せない形でブラウザに預ける。候補ごとに新しい鍵と乱数を使う。
async function protect(): Promise<SavedDevice> {
  const key = await crypto.subtle.generateKey({name:"AES-GCM",length:256}, false, ["encrypt","decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const pair = generateKeypair();
  let secret: Uint8Array<ArrayBuffer> | undefined;
  try {
    secret = pair.privateKey();
    const publicKey = pair.publicKey().slice();
    const sealed = await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:publicKey},key,secret);
    return {key, iv, sealed, publicKey};
  } finally {
    secret?.fill(0);
    pair.free();
  }
}

// 旧版の呼び出しとは混ぜない。本人確認後の同じ保存枠で同時に作った場合、先に保存した方を使う。
export const storageVersion = 1;
export async function createDevice(lang: Lang, access: Access, restoreOnly=false) {
  const previous = await access();
  if (!previous && restoreOnly) return null;
  await init({ module_or_path: new URL("./uc_device_noise_bg.wasm", import.meta.url) });
  const saved = previous ?? await access(await protect());
  if (!saved || saved.key?.extractable !== false || saved.key.algorithm.name !== "AES-GCM" ||
    saved.iv?.length !== 12 || saved.sealed?.byteLength !== KEY_LEN+16 ||
    !(saved.publicKey instanceof Uint8Array) || saved.publicKey.length !== KEY_LEN) throw new Error("storage");
  const rawPublic = saved.publicKey;
  const publicKey = encodeBase64Url(rawPublic);
  const device = deviceIdFor(rawPublic);
  if (!device) throw new Error("device");
  const privateKey = new Uint8Array(await crypto.subtle.decrypt(
    {name:"AES-GCM",iv:saved.iv,additionalData:rawPublic},saved.key,saved.sealed));
  if (privateKey.length !== KEY_LEN) { privateKey.fill(0); throw new Error("storage"); }
  let disposed = false;
  let close = () => {};
  return {
    publicKey, device,
    dispose() { disposed = true; close(); privateKey.fill(0); },
    async connect(id: string, read: ReadTicket, update: Update, desk?: (msg:unknown)=>void) {
      const pc = parsePcId(id);
      if (!pc || disposed) throw new Error("pc");
      close();
      const first = await read(pc, publicKey);
      const pcPublic = decodeBase64Url(first.pcPublic);
      const conv = parseConvId(first.scope);
      const dest = new URL(first.relay);
      if (disposed || !conv || pcPublic?.length !== KEY_LEN || deviceIdFor(pcPublic) !== pc ||
        dest.protocol !== "wss:" || dest.username || dest.password || dest.pathname !== "/ws/" + pc ||
        dest.search || dest.hash) throw new Error("destination");
      let firstTicket: string | undefined = first.ticket;
      let socket: WebSocket | undefined;
      let ended = false;
      const host: DeviceHost = {
        desk,
        noise: (key, remote, prologue) => new Initiator(key, remote, prologue),
        open() {
          if (ended) return;
          const ws = new WebSocket(dest);
          socket = ws;
          ws.onopen = () => { if (ws === socket) session.opened(); };
          ws.onmessage = e => { if (ws === socket && typeof e.data === "string") session.message(e.data); };
          ws.onclose = e => { if (ws === socket) { socket = undefined; session.closed(e.code,e.reason); } };
        },
        send(text) { if (socket?.readyState === WebSocket.OPEN) socket.send(text); },
        close() { const ws = socket; socket = undefined; ws?.close(); },
        async ticket() {
          if (ended) throw new Error("closed");
          if (firstTicket) { const t = firstTicket; firstTicket = undefined; return t; }
          const next = await read(pc,publicKey).catch(error => { throw ticketError(error); });
          if (ended || next.pcPublic !== first.pcPublic || next.scope !== conv || next.relay !== first.relay) throw new TicketStopped("share_changed");
          return next.ticket;
        },
        now: Date.now, random: Math.random, uuid: () => crypto.randomUUID(),
        changed() {
          if (ended) return;
          const live = session.phase === "live";
          update({ live, ended: session.phase === "ended", control: session.canControl,
            reason: session.notice, message: session.notice ? NOTICE_TEXT[session.notice][lang] : "",
            view: live ? session.conv.view : null });
        },
      };
      const session = new DeviceSession({pc,pcPublic,device,privateKey,conv},host);
      const wake = () => session.wake();
      // バックグラウンドで止まったタイマーを待たず、既存の再接続判定を起こす。
      const visible = () => { if (!ended && document.visibilityState === "visible") wake(); };
      const timer = setInterval(() => session.tick(),1000);
      window.addEventListener("online",wake);
      document.addEventListener("visibilitychange",visible);
      close = () => {
        ended = true;
        clearInterval(timer);
        window.removeEventListener("online",wake);
        document.removeEventListener("visibilitychange",visible);
        session.stop();
      };
      session.start();
      return {
        stop: close,
        wake,
        watch: (msg:unknown) => !ended && session.deskWatch(msg),
        check: (id:string)=>session.deskCheck(id),
        act: (id:string,call:Record<string,unknown>) => session.deskDo(id,call),
        // refused＝PC が実行していないことが確か。そうでない失敗だけを、画面は「届いたか分からない」と扱う。
        async command(kind: "send"|"stop"|"approve"|"deny", ref: string, text?: string) {
          const blocked = kind === "send" && typeof text === "string" ? blockedText(text,lang) : undefined;
          if (blocked) return { ok: false, refused: true, message: blocked };
          const ready = session.phase === "live" && session.canControl;
          const outcome = await session.command(kind,ref,text);
          return { ok: outcome.ok && outcome.state === "done", refused: !ready || notApplied(outcome), message: commandText(outcome,lang) };
        },
      };
    },
  };
}
