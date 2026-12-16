// 片付け中に別の窓が新しい作業場所を登録しないよう、窓の起動時だけ順番をそろえる。
const START = "unicrew.worktree-start";
const OPEN = "unicrew.worktree-window";

export function registerWindow(ready: () => void) {
  if (!navigator.locks) { ready(); return; }
  let closed = false;
  let release!: () => void;
  const lifetime = new Promise<void>((done) => { release = done; });
  void navigator.locks.request(START, { mode: "shared" }, async () => {
    if (closed) return;
    await new Promise<void>((registered, reject) => {
      void navigator.locks.request(OPEN, { mode: "shared" }, () => {
        registered();
        return lifetime;
      }).catch(reject);
    });
    if (!closed) ready();
  }).catch((error) => {
    console.warn("開いている窓を登録できませんでした", error);
    if (!closed) ready();
  });
  return () => { closed = true; release(); };
}

let removing = false;

export function removingWorktree() { return removing; }

export function withOnlyWindow(task: () => Promise<void>) {
  if (!navigator.locks) throw new Error("CLEANUP_BUSY");
  return navigator.locks.request(START, { ifAvailable: true }, async (lock) => {
    if (!lock) throw new Error("CLEANUP_BUSY");
    const { held } = await navigator.locks.query();
    const start = held?.find((item) => item.name === START);
    const open = held?.filter((item) => item.name === OPEN);
    if (!start?.clientId || open?.length !== 1 || open[0].clientId !== start.clientId) throw new Error("CLEANUP_BUSY");
    removing = true;
    try { await task(); }
    finally { removing = false; }
  });
}
