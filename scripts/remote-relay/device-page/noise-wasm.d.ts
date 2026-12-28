// 端末側の Noise（scripts/remote-relay/device-noise を wasm-bindgen に通した出力）の形。
// 出力そのものはリポジトリに置かないので、組み立てのとき（build.mjs）に、この名前を出力の場所へ結び付ける。
declare module "uc-device-noise" {
  export class Initiator {
    constructor(privateKey: Uint8Array, remotePublic: Uint8Array, prologue: Uint8Array);
    first(): Uint8Array;
    finish(reply: Uint8Array): void;
    seal(plain: Uint8Array): Uint8Array;
    open(sealed: Uint8Array): Uint8Array;
    ready(): boolean;
    free(): void;
  }
  export class Keypair {
    privateKey(): Uint8Array<ArrayBuffer>;
    publicKey(): Uint8Array;
    free(): void;
  }
  export function generateKeypair(): Keypair;
  export function initSync(module: { module: BufferSource | WebAssembly.Module }): unknown;
  export default function init(input?: { module_or_path: RequestInfo | URL | BufferSource | WebAssembly.Module }): Promise<unknown>;
}
