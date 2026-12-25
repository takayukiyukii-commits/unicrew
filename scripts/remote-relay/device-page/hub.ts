// UNIHUB の本人画面からだけ使う。開発用ページの簡易管理や保存領域は使わない。
// snow の鍵はタブ内だけ。ページを離れたら解放し、新しいページで自動的に再登録しない。
import init, { generateKeypair, Initiator } from "uc-device-noise";
import {
  commandText, decodeBase64Url, deviceIdFor, DeviceSession, encodeBase64Url, KEY_LEN,
  NOTICE_TEXT, parseConvId, parsePcId, TicketStopped, ticketError, type DeviceHost, type Lang,
} from "../../../lib/remote/device";

type Reply = { ticket: string; pcPublic: string; scope: string; relay: string };
type ReadTicket = (pc: string, publicKey: string) => Promise<Reply>;
type Update = (state: { live: boolean; ended: boolean; control: boolean; message: string; view: unknown }) => void;

export async function createDevice(lang: Lang) {
  await init({ module_or_path: new URL("./uc_device_noise_bg.wasm", import.meta.url) });
  const pair = generateKeypair();
  const privateKey = pair.privateKey();
  const rawPublic = pair.publicKey();
  pair.free();
  const publicKey = encodeBase64Url(rawPublic);
  const device = deviceIdFor(rawPublic);
  if (!device) throw new Error("device");
  let disposed = false;
  let close = () => {};
  return {
    publicKey, device,
    dispose() { disposed = true; close(); privateKey.fill(0); },
    async connect(id: string, read: ReadTicket, update: Update) {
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
          update({ live, ended: session.phase === "ended", control: session.canControl, message: session.notice ? NOTICE_TEXT[session.notice][lang] : "",
            view: live ? session.conv.view : null });
        },
      };
      const session = new DeviceSession({pc,pcPublic,device,privateKey,conv},host);
      const wake = () => session.wake();
      const timer = setInterval(() => session.tick(),1000);
      window.addEventListener("online",wake);
      close = () => {
        ended = true;
        clearInterval(timer);
        window.removeEventListener("online",wake);
        session.stop();
      };
      session.start();
      return {
        stop: close,
        async command(kind: "send"|"stop"|"approve"|"deny", ref: string, text?: string) {
          const outcome = await session.command(kind,ref,text);
          return { ok: outcome.ok && outcome.state === "done", message: commandText(outcome,lang) };
        },
      };
    },
  };
}
