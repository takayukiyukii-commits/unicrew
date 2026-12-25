import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { PROVIDER_MARK } from "@/lib/provider-registry";
import { SELECTABLE_PROVIDERS, type Provider } from "@/lib/types";

// モデル選択の左の一覧に出す他社の印（brand-marks/）。控え（sources.json）と置いてある原本が合っているか、
// 画面が原本をそのままの中身・控えた大きさで出すか、控えの無い会社が代わりの印のままかを確かめる。
type FileSpec = { file: string; sha256: string };
type Spec = FileSpec & { dark?: FileSpec; box?: [number, number]; owner: string; source: string; terms: string; checked: string;
  permission: string; conditions: string[] };
const root = join(process.cwd(), "brand-marks");
const manifest: { marks: Record<string, Spec>; none: Record<string, string> } = JSON.parse(readFileSync(join(root, "sources.json"), "utf8"));

function original(spec: FileSpec) {
  const bytes = readFileSync(join(root, spec.file));
  expect(createHash("sha256").update(bytes).digest("hex"), spec.file).toBe(spec.sha256);
  expect(bytes.length, spec.file).toBeLessThanOrEqual(65536);
  return `data:image/${spec.file.endsWith(".svg") ? "svg+xml" : "png"};base64,${bytes.toString("base64")}`;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("控えには、どの印にも持ち主・出典・利用条件の場所・確かめた日・許可の状態・守る条件があり、置いてある画像は控えた物だけ", () => {
  const listed = new Set<string>();
  for (const [id, spec] of Object.entries(manifest.marks)) {
    for (const key of ["owner", "source", "terms", "checked", "permission"] as const) expect(spec[key], `${id}.${key}`).toMatch(/\S/);
    expect(spec.conditions.length, id).toBeGreaterThan(0);
    expect(spec.checked, id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    for (const file of [spec, ...(spec.dark ? [spec.dark] : [])]) {
      expect(file.file).toMatch(/^[a-z0-9-]+\.(?:svg|png)$/);
      original(file);
      listed.add(file.file);
    }
    const [width, height] = spec.box ?? [20, 20];
    expect(width >= 16 && width <= 36 && height >= 16 && height <= 36, `${id}.box`).toBe(true);
  }
  // 取っていない許可を「取った」と書かない。許可の文（grant）が無い印は、許可の状態にそのことが書いてある
  for (const [id, spec] of Object.entries(manifest.marks)) {
    if (!("grant" in spec)) expect(spec.permission, id).toMatch(/未取得|文は無い|文そのものは無い/);
  }
  expect(readdirSync(root).filter(name => name !== "sources.json").sort()).toEqual([...listed].sort());
  // 会社を足したら、印を置くか・置かない理由を書くかのどちらかを決める
  const decided = [...Object.keys(manifest.marks), ...Object.keys(manifest.none)];
  expect(new Set(decided).size).toBe(decided.length);
  for (const provider of SELECTABLE_PROVIDERS) expect(decided, provider).toContain(provider);
  for (const id of decided) expect(Object.keys(PROVIDER_MARK), id).toContain(id);
});

// 組み込む値（next.config.ts が作る形）を差し替えて、左の一覧だけを描く。画面の部品は読み込み時に値を読むので、毎回読み込み直す
async function rail(marks: unknown, providers: readonly Provider[], selected: string) {
  vi.stubEnv("NEXT_PUBLIC_UNICREW_OFFICIAL_MARKS", JSON.stringify(marks));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView = () => {};
  vi.resetModules();
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { setLocale } = await import("@/lib/i18n");
  const { agentTitle } = await import("@/lib/office/agents");
  const { ModelBrowser } = await import("@/components/office/ModelBrowser");
  setLocale("ja");
  const box = document.body.appendChild(document.createElement("div"));
  const view = createRoot(box);
  const connections = providers.map(provider => ({ key: provider, provider, label: agentTitle(provider),
    current: provider === "claude", disabled: provider === "gemini", normal: null }));
  const nothing = () => {};
  const props = { connections, selected, heading: "", choose: nothing, search: React.createRef<HTMLInputElement>(), query: "",
    filter: nothing, items: [], edited: false, pick: nothing, star: nothing, close: nothing, busy: false, children: null };
  await React.act(async () => view.render(React.createElement(ModelBrowser, props)));
  return { box, agentTitle, close: () => React.act(async () => view.unmount()) };
}

it("左の一覧は、控えた原本をそのままの中身・控えた大きさで出し、名前は印の欄の外に残す。控えの無い会社は代わりの印のまま", async () => {
  const marks = Object.fromEntries(Object.entries(manifest.marks).map(([id, spec]) =>
    [id, { light: original(spec), ...(spec.dark ? { dark: original(spec.dark) } : {}), box: spec.box ?? [20, 20] }]));
  const { box, agentTitle, close } = await rail(marks, SELECTABLE_PROVIDERS, "codex");
  try {
    for (const provider of SELECTABLE_PROVIDERS) {
      const button = box.querySelector<HTMLButtonElement>(`[data-provider-id="${provider}"]`)!;
      expect(button.getAttribute("aria-label")).toBe(agentTitle(provider));
      expect(button.textContent).toBe(agentTitle(provider));
      const area = button.querySelector("[data-official-mark]");
      const spec = manifest.marks[provider];
      if (!spec) {
        expect(area, provider).toBeNull();
        expect(button.querySelector("img"), provider).toBeNull();
        expect(button.querySelector("svg"), provider).toBeTruthy();
        continue;
      }
      // 印の欄は名前の前にあり、名前は欄の外（button の直下の別の要素）
      expect(area!.getAttribute("data-official-mark")).toBe(provider);
      expect(area!.parentElement).toBe(button);
      expect(area!.nextElementSibling!.textContent).toBe(agentTitle(provider));
      expect(area!.querySelector("svg"), provider).toBeNull();
      const images = Array.from(area!.querySelectorAll("img"));
      const [width, height] = spec.box ?? [20, 20];
      expect(images.map(image => image.getAttribute("data-mark-side"))).toEqual(spec.dark ? ["light", "dark"] : ["both"]);
      expect(images.map(image => image.getAttribute("src"))).toEqual([marks[provider].light, ...(spec.dark ? [marks[provider].dark] : [])]);
      for (const image of images) {
        expect([image.style.width, image.style.height], provider).toEqual([`${width}px`, `${height}px`]);
        expect(image.getAttribute("alt")).toBe("");
      }
    }
    // 選んだ行の印の位置：お気に入りの下の区切りを挟み、1行は 3.25rem
    const index = 1 + SELECTABLE_PROVIDERS.indexOf("codex");
    // 試験の環境は calc の中の並びを入れ替えて返すことがあるので、2つの項で比べる
    const top = box.querySelector<HTMLElement>("[data-model-picker-selected-indicator]")!.style.top;
    expect(top.replace(/^calc\(|\)$/g, "").split(" + ").sort()).toEqual(["5px", `${index * 3.25}rem`].sort());
  } finally {
    await close();
  }
});

it("組み込まれた値が原本の形（data: の画像）でなければ、画面には出さず代わりの印に戻す", async () => {
  const { box, close } = await rail({ pi: { light: "https://example.com/pi.svg", box: [20, 20] },
    claude: { light: original(manifest.marks.claude), dark: "javascript:alert(1)", box: [20, 20] } }, ["pi", "claude"], "favorites");
  try {
    for (const provider of ["pi", "claude"]) {
      const button = box.querySelector(`[data-provider-id="${provider}"]`)!;
      expect(button.querySelector("img"), provider).toBeNull();
      expect(button.querySelector("svg"), provider).toBeTruthy();
    }
    expect(box.querySelector<HTMLElement>("[data-model-picker-selected-indicator]")!.style.top).toBe("0.75rem");
  } finally {
    await close();
  }
});
