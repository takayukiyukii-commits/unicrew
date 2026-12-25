// 試験用の手元の中継（試作 prototypes/remote-noise/src/relay-server.mjs の移植）。費用 0・127.0.0.1 だけで待つ・外へつながない。
// 中継がすることは次だけ。中身（d）は暗号文のまま運び、読まない。
// - 札の確かめ（署名・行き先の中継・期限・失効の世代・知らない PC・取り消した端末）。署名の鍵は偽の UNIHUB（hub.mjs）が持ち、
//   中継は公開鍵の一覧（JWKS）だけで確かめる。端末の札は PC へも渡し、PC も自分で確かめる。同じ接続のまま札を取り替えられる（{t:"ticket"}）
// - 本人の部屋の台帳（取り消し・組織の制限・端末の登録）を、番号つきで PC へ渡す（線が無い間の分は、つなぎ直したときに渡す）
// - 1台（PC）に8本まで・1通 16KB（暗号文で 16KB＋印 16 バイト）まで・枠そのもので 32KB まで（両向き）
// - 1本につき毎秒50通まで（端末→PC と PC→端末を別々に数える。3秒続けて超えたら、その1本を切る）
// - 取り消し（PC が世代を上げたら、捨てた端末の接続と古い世代の札の接続を閉じる）
// 端末の口＝/ws/<PC の番号>、PC の口＝/pc/<PC の番号>（PC から中継へ外向きにつなぐ）。Workers の中継と同じ形。
// 道の名前の PC の番号が、札の PC の番号と同じでなければ断る。
// 名乗る前の線は、決めた時間で閉じ（4001 timeout）、1台（PC）につき決めた数まで（超えたら 429 で受けない）。
// 決まりの本体は room-core.mjs（Workers の中継と同じファイル）。WebSocket はリポジトリにすでにある ws を使う。
// 札の鍵は偽の UNIHUB が起動のたびに作る合成の値。本番の鍵・UNIHUB にはつながない。
import { createServer } from "node:http";
import { generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { createHub } from "./hub.mjs";
import { pageAsset } from "./device-page/assets.mjs";
import { makeLog } from "./log.mjs";
import { HELLO_WAIT_MS, ID_RE, MAX_WAITING, makeRoomCore } from "./room-core.mjs";
import { issueWith } from "./ticket.mjs";

// 大きさの上限は、決まりの本体（room-core.mjs）が持つ
export { MAX_PLAIN, MAX_RAW, MAX_SEALED, TAG } from "./room-core.mjs";

/**
 * @param {{ port?: number, relayId?: string, perSec?: number, maxPerPc?: number, overSeconds?: number,
 *   helloWaitMs?: number, maxWaiting?: number,
 *   clock?: { now: () => number }, hub?: ReturnType<typeof createHub> }} [o]
 */
export async function startRelay(o = {}) {
  const relayId = o.relayId ?? "relay-0";
  const perSec = o.perSec ?? 50;
  const maxPerPc = o.maxPerPc ?? 8;
  const overSeconds = o.overSeconds ?? 3;
  const helloWaitMs = o.helloWaitMs ?? HELLO_WAIT_MS;
  const maxWaiting = o.maxWaiting ?? MAX_WAITING;
  const clock = o.clock ?? { now: () => Date.now() };
  const log = makeLog(clock);
  const hub = o.hub ?? createHub({ clock });
  // 決まりの本体（札・大きさ・速さ・取り消し・本人の部屋の知らせ）は room-core.mjs。ここは Node の線（ws）につなぐだけ
  const core = makeRoomCore({ relayId, perSec, maxPerPc, overSeconds, clock, log, trust: () => hub.trust(), owner: hub });
  const { rooms, counts } = core;
  const unsubscribe = hub.subscribe((pc, m) => core.ownerEvent(pc, m));

  /**
   * 線の受信の誤り。ライブラリの受信上限（maxPayload）を超えた枠は、ライブラリが 1009 で閉じ始めてから知らせてくる。
   * 閉じかけの線には refused を送れないので、記録だけ残す（線が閉じれば close の受け口が、その PC の端末の線も閉じる）。
   * 受け口が無いと、誤りが投げられて中継ごと止まる。
   */
  function tooBigForLibrary(err) {
    counts.refused += 1;
    log.write("reject", { result: err?.code === "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH" ? "too_big" : "bad_message" });
  }

  /** 名乗る前の線（PC の番号ごと）。名乗ったら・閉じたら外す */
  const waiting = new Map();
  const waitingCount = (path) => [...(waiting.get(path) ?? [])].filter((ws) => ws.readyState === 1).length;
  /**
   * 名乗る前の線として数え、決めた時間（実時間）のうちに名乗らなければ閉じる。返り値＝数えるのをやめる関数（名乗ったとき・閉じたとき）
   */
  function hold(ws, path) {
    let set = waiting.get(path);
    if (!set) waiting.set(path, (set = new Set()));
    set.add(ws);
    const timer = setTimeout(() => {
      counts.refused += 1;
      log.write("reject", { result: "timeout" });
      ws.close(4001, "timeout");
    }, helloWaitMs);
    timer.unref?.();
    return () => {
      clearTimeout(timer);
      set.delete(ws);
      if (!set.size && waiting.get(path) === set) waiting.delete(path);
    };
  }

  /** PC の線。`path`＝道の名前に書かれた PC の番号（/pc/<番号>） */
  function pcLine(ws, path) {
    const line = { room: null, path };
    const named = hold(ws, path);
    ws.on("message", (data, isBinary) => {
      core.pcMessage(line, ws, isBinary ? "" : data.toString("utf8"), isBinary);
      if (line.room) named();
    });
    ws.on("error", tooBigForLibrary);
    ws.on("close", () => {
      named();
      core.pcClosed(line);
    });
  }

  /** 端末の線。`path`＝道の名前に書かれた PC の番号（/ws/<番号>） */
  function deviceLine(ws, path) {
    const line = { at: null, path };
    const named = hold(ws, path);
    ws.on("message", (data, isBinary) => {
      core.deviceMessage(line, ws, isBinary ? "" : data.toString("utf8"), isBinary);
      if (line.at) named();
    });
    ws.on("error", tooBigForLibrary);
    ws.on("close", () => {
      named();
      core.deviceClosed(line);
    });
  }

  /**
   * 偽の管理（UNIHUB の代わり）の HTTP の口。o.hubHttp があるときだけ開く。道の名前と合い言葉は、手元だけの仮の形。
   * - GET /hub/jwks：信頼の一覧（公開鍵だけ）
   * - GET /hub/pc-ticket?pc=<PC の番号>：その PC の札。o.hubToken があれば `Authorization: Bearer <合い言葉>` が要る
   * - GET /hub/device-ticket?pc=<PC の番号>&device=<端末の番号>：その端末の札（合い言葉は同じ）。
   *   本番では、サインインした本人の登録済みの端末にだけ出すもの。ここでは誰の端末かを見ない（PC と中継が、許した端末かを見る）
   */
  function hubHttp(req, res) {
    const json = (body) => {
      const b = JSON.stringify(body);
      res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(b), "cache-control": "no-store" }).end(b);
    };
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method !== "GET") return res.writeHead(405).end();
    if (u.pathname === "/hub/jwks") return json(hub.jwks());
    if (u.pathname !== "/hub/pc-ticket" && u.pathname !== "/hub/device-ticket") return res.writeHead(404).end();
    if (o.hubToken && req.headers.authorization !== `Bearer ${o.hubToken}`) return res.writeHead(401).end();
    const pc = u.searchParams.get("pc") ?? "";
    if (!ID_RE.test(pc)) return res.writeHead(400).end();
    if (u.pathname === "/hub/pc-ticket") return json({ ticket: hub.pcTicket({ pc, relay: relayId, ttl: o.hubTicketTtl }) });
    const device = u.searchParams.get("device") ?? "";
    if (!ID_RE.test(device)) return res.writeHead(400).end();
    json({ ticket: hub.deviceTicket({ pc, relay: relayId, device, gen: rooms.get(pc)?.gen ?? 0, ttl: o.hubDeviceTicketTtl ?? 60_000 }) });
  }

  /**
   * 端末のページ（開発用）を配る口。o.pageDir があるときだけ開く。GET /device/ と GET /device/<名前> だけ。
   * 名前は英数字と . _ - だけ（フォルダの外へ出られない）。種類は決めたものだけ。
   */
  function page(req, res) {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    const asset = pageAsset(req.method, u.pathname, http.address().port);
    if (!asset) return res.writeHead(404).end();
    readFile(join(o.pageDir, asset.name)).then(
      (body) => res.writeHead(200, { ...asset.headers, "content-length": body.length }).end(body),
      () => res.writeHead(404).end(),
    );
  }

  const http = createServer((req, res) => {
    if (o.pageDir && (req.url ?? "").startsWith("/device/")) return page(req, res);
    return o.hubHttp ? hubHttp(req, res) : res.writeHead(404).end();
  });
  const devices = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const pcs = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  // 道は /ws/<PC の番号>・/pc/<PC の番号> だけ（番号が無い・形が違う・その先に何か付いている道は受けない）
  http.on("upgrade", (req, socket, head) => {
    const [, kind, path, more] = (req.url ?? "").split("/");
    const wss = kind === "ws" ? devices : kind === "pc" ? pcs : null;
    if (!wss || more !== undefined || !ID_RE.test(path ?? "")) return socket.destroy();
    // 名乗る前の線は、1台（PC）につき決めた数まで（名乗った線は数えない）。超えた分は線として受けない
    if (waitingCount(path) >= maxWaiting) {
      counts.refused += 1;
      log.write("reject", { result: "too_many" });
      return socket.end("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    }
    wss.handleUpgrade(req, socket, head, (ws) => (wss === devices ? deviceLine : pcLine)(ws, path));
  });
  const port = await new Promise((resolve, reject) => {
    http.once("error", reject);
    http.listen(o.port ?? 0, "127.0.0.1", () => resolve(http.address().port));
  });

  return {
    port,
    relayId,
    address: () => http.address(),
    log,
    counts,
    hub,
    /** 端末用の札（管理＝UNIHUB の代わり。試験だけ） */
    deviceTicket: ({ pc, device, ttl = 60_000, gen, relay = relayId }) =>
      hub.deviceTicket({ pc, relay, device, gen: gen ?? rooms.get(pc)?.gen ?? 0, ttl }),
    pcTicket: ({ pc, ttl }) => hub.pcTicket({ pc, relay: relayId, ttl }),
    /** いまの kid を名乗るが、別の鍵で署名した札（偽物） */
    forgedTicket: ({ pc, device }) =>
      issueWith(generateKeyPairSync("ed25519").privateKey, hub.rotate.currentKid(), { pc, relay: relayId, device, gen: 0, exp: clock.now() + 60_000 }),
    conns: (pc) => rooms.get(pc)?.conns.size ?? 0,
    /**
     * 本人の部屋からの取り消し（試験だけ。本番では UNIHUB の側の取り消し・端末のサインアウト・全部の切断）。
     * device を付けなければ全部。中継の側でもその端末の接続を閉じ、PC へ番号つきで渡す（PC が線に居なければ、つなぎ直したときに渡す）。
     */
    ownerRevoke: ({ pc, device = null }) => {
      const r = hub.revoke({ pc, device });
      log.write("revoke", { count: rooms.get(pc)?.devices.size ?? 0 });
      return r;
    },
    /** 本人の部屋の番号と、PC が最後の名乗り・最後の一覧で渡した番号（試験だけ） */
    ownerState: ({ pc }) => ({ seq: hub.state(pc).seq, ...core.obsOf(pc) }),
    /** 形をそのまま PC へ渡す（試験だけ：流し直し・番号の無いもの・形の違う番号を試す） */
    ownerRaw: ({ pc, message }) => core.rawToPc(pc, message),
    /** 偽の UNIHUB の鍵で署名した知らせをそのまま PC へ渡す（試験だけ：署名つきの流し直し・範囲の外の番号を試す） */
    ownerSigned: ({ pc, message }) => core.rawToPc(pc, hub.signedRaw({ pc, message })),
    close: () =>
      new Promise((resolve) => {
        unsubscribe();
        for (const c of devices.clients) c.terminate();
        for (const c of pcs.clients) c.terminate();
        http.close(() => resolve());
      }),
  };
}
