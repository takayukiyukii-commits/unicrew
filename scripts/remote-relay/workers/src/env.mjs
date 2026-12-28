// Workers の3つの部屋（PC の部屋・本人の部屋・鍵の部屋）が共通で使う小さな道具。

/** 試験の操作（DEV_CONTROL=1）のときだけ使う値。時計を止める・押し出しをわざと失敗させる。ふだんは触られない */
export const devState = { fixed: null, failPush: 0 };

/**
 * 操作の口（/dev/op）の開き方。
 * "full"＝試験の操作を全部（DEV_CONTROL=1。手元だけで使う）／
 * "admin"＝管理の代わりの操作だけ（DEV_CONTROL=admin。外に置いて試すときの置き方。時計・何でも札・形のまま渡す・わざと失敗は受けない）／
 * null＝開かない
 */
export const devMode = (env) => (env.DEV_CONTROL === "1" ? "full" : env.DEV_CONTROL === "admin" ? "admin" : null);

/** 時計。試験の操作が開いていて、時計を止めてあるときだけ、その値を返す */
export const clockOf = (env) => ({
  now: () => (env.DEV_CONTROL === "1" && devState.fixed !== null ? devState.fixed : Date.now()),
});

/** 設定の数（無い・数でないときは既定） */
export const num = (v, d) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) ? n : d;
};

/** 部屋の呼び口。PC の部屋は PC の番号、本人の部屋は本人の番号で1つに決まる。鍵の部屋は1つだけ */
export const stubs = (env) => ({
  pc: (id) => env.PC_ROOM.get(env.PC_ROOM.idFromName(id)),
  owner: (id) => env.OWNER_ROOM.get(env.OWNER_ROOM.idFromName(id)),
  // 本番は非公開サービスに直接依頼する。未設定時に手元の合成鍵へ切り替えない。
  keys: () => env.RELAY_STAGE === "production" ? env.SIGNER : env.KEYS.get(env.KEYS.idFromName("keys")),
});
