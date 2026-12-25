// 手元の偽の相手（置く役の代わり。remote.mjs が UC_REMOTE_PROVIDER=fake のときに使う）。
// 外に置くときと同じ置き方で、手元の wrangler dev を起こす：渡された値（vars）と秘密（secrets）だけを渡し、ほかには何も足さない。
// 127.0.0.1 だけ・費用 0・ログインなし・外へ出さない（起こし方は driver.mjs の launchDev と同じ）。
// UC_REMOTE_FAKE_CERT と UC_REMOTE_FAKE_KEY（PEM のファイルの道。名前 localhost の証明書と、その鍵。試験が作る合成の値）を両方渡すと、
// その証明書で TLS の入口を前に立てて https://localhost:<口> を返す（PC 役・端末役が、名前と証明書を確かめてつなぐ道を通すため）。
// どちらも渡さなければ http://127.0.0.1:<口>。片方だけなら、起こす前に断る。
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { createServer } from "node:tls";
import { launchDev } from "./driver.mjs";

/**
 * @param {{ vars: Record<string, string>, secrets: Record<string, string> }} spec
 * @returns {Promise<{ origin: string, close: () => Promise<void>, local: { pid: number, persist: string, project: string, output: () => string } }>}
 *   local＝手元で起こした物の様子（試験が、止めたあとに残っていないことを見る）
 */
export async function up(spec) {
  const certPath = process.env.UC_REMOTE_FAKE_CERT;
  const keyPath = process.env.UC_REMOTE_FAKE_KEY;
  if (Boolean(certPath) !== Boolean(keyPath)) throw new Error("UC_REMOTE_FAKE_CERT と UC_REMOTE_FAKE_KEY は両方渡す");
  const tls = certPath ? { cert: readFileSync(certPath), key: readFileSync(keyPath) } : null;
  const dev = await launchDev({ vars: { ...spec.vars, ...spec.secrets } });
  const local = { pid: dev.pid, persist: dev.persist, project: dev.project, output: dev.output };
  let front = null;
  const socks = new Set();
  let closing = null;
  const close = () =>
    (closing ??= (async () => {
      if (front) {
        for (const s of socks) s.destroy();
        await new Promise((done) => front.close(() => done()));
      }
      await dev.stop();
    })());
  try {
    // 入口が返事をするまで待つ（操作の口が開いたかは、呼び手が合い言葉で確かめる）
    await dev.waitUp(async () => (await fetch(`http://127.0.0.1:${dev.port}/`)).status === 404);
    if (!tls) return { origin: `http://127.0.0.1:${dev.port}`, close, local };
    // TLS をほどいて、中身をそのまま wrangler dev へ渡すだけの入口（線の握手も、そのまま通る）
    front = createServer(tls, (sock) => {
      const to = connect(dev.port, "127.0.0.1");
      for (const s of [sock, to]) {
        socks.add(s);
        s.on("error", () => {});
        s.on("close", () => {
          socks.delete(s);
          sock.destroy();
          to.destroy();
        });
      }
      sock.pipe(to).pipe(sock);
    });
    front.on("tlsClientError", () => {});
    await new Promise((done, reject) => {
      front.once("error", reject);
      front.listen(0, "127.0.0.1", done);
    });
    return { origin: `https://localhost:${front.address().port}`, close, local };
  } catch (e) {
    await close();
    throw e;
  }
}
