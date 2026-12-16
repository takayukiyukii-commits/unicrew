import type { Monaco } from "@monaco-editor/react";

type LocalModules = {
  config: (opts: { paths: { vs: string } }) => void;
  (modules: string[], ready: (mod: Monaco) => void, failed: (error: unknown) => void): void;
};

function isLocalModules(value: unknown): value is LocalModules {
  return typeof value === "function" && "config" in value && typeof value.config === "function";
}

// 配布物に含めた Monaco の読み込み。外部の配信元に切り替えず、失敗も画面で扱う。
// 読み込み部品に渡す前に完了させ、部品内部の別の Promise に失敗を残さない。
async function readLocalModule() {
  const vs = new URL("/unicrew-readers/monaco/vs", window.location.href).href;
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = vs + "/loader.js";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("エディタの読み込みファイルがありません"));
    document.head.appendChild(script);
  });
  const modules: unknown = Reflect.get(window, "require");
  if (!isLocalModules(modules)) throw new Error("エディタを初期化できません");
  modules.config({ paths: { vs } });
  const monaco = await new Promise<Monaco>((resolve, reject) =>
    modules(["vs/editor/editor.main"], resolve, reject));
  if (!monaco?.editor) throw new Error("エディタ本体がありません");
  return { monaco, vs };
}

async function prepare() {
  const [mod, { monaco, vs }] = await Promise.all([import("@monaco-editor/react"), readLocalModule()]);
  mod.loader.config({ monaco, paths: { vs } });
  return mod;
}

// 通常タブと差分タブの切り替えが読み込みに重なっても、一度だけ起動する。
let loading: ReturnType<typeof prepare> | undefined;
export function localEditor() {
  return loading ??= prepare();
}
