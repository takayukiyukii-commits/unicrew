// スマホなどとつなぐ機能を、一部の人だけで試している間の見せ方。
// 受付の始まっていない人を、押しても使えない入口や「登録できます」という文へ連れて行かない。
import { readFileSync } from "node:fs";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import type { UnicrewUpdate } from "@/lib/use-unicrew-update";
import en from "@/lib/messages/en/common.json";
import ja from "@/lib/messages/ja/common.json";
import { LINK_TRIAL } from "@/lib/office/link-trial";

const stub = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (original) => ({ ...await original<typeof import("@tauri-apps/api/core")>(), invoke: stub }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
import { DesktopGate } from "@/components/DesktopGate";
import { DevicesPanel } from "@/components/DevicesPanel";
import { RemoteControlModal } from "@/components/RemoteControlModal";
import { Walkthrough } from "@/components/Walkthrough";
import { disconnect, hideDevices, showDevices } from "@/lib/office/owner-link";

let host: HTMLDivElement, header: HTMLDivElement, root: Root, signed: boolean;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke: stub });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  localStorage.clear();
  setLocale("ja");
  signed = false;
  stub.mockImplementation(async (cmd, args) => {
    if (cmd === "desktop_access") return signed ? { mode: "kept", existing: true } : { mode: "existing" };
    if (cmd !== "owner_link") return null;
    const { action } = args.request;
    if (action === "info") return { available: true, supported: true, signed, kept: signed, host: "pc" };
    if (action === "poll") return { phase: "paired", kept: true, host: "pc", grants: [], expires: "2027-12-28T00:00:00Z",
      limits: { askOnly: false, outside: true, remote: "control" } };
    return true;
  });
  host = document.body.appendChild(document.createElement("div"));
  header = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  header.remove();
  hideDevices();
  await disconnect(true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const draw = (node: React.ReactNode) => act(async () => root.render(node));
/** アプリを開いたところから。前にサインインした PC は、ここで続きに戻る。 */
const start = () => draw(<DesktopGate update={{} as UnicrewUpdate}><DevicesPanel header={header} /></DesktopGate>);

it("新しい PC にサインインを求めるかと、入口を見せるかを、同じ版で切り替える", () => {
  const rust = readFileSync("src-tauri/src/desktop_access.rs", "utf8");
  const required = /^const NEW_PC_SIGNS_IN: bool = (true|false);$/m.exec(rust)?.[1];
  expect(required).toBe(String(!LINK_TRIAL));
});

it("サインインしていない PC では、見出しに出さない。設定から開いた画面では、一部の方だけの試しだと先に伝える", async () => {
  await start();
  expect(header.querySelector("[data-owner-active]")).toBeNull();
  await act(async () => { await showDevices(); });
  expect(header.querySelector("[data-owner-active]")).toBeNull();
  const note = host.querySelector("[data-link-trial]");
  expect(note?.textContent).toBe(ja["devices.trial"]);
  // 名前を入れる欄より先に読める
  expect(note!.compareDocumentPosition(host.querySelector("[data-device-name]")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("サインインした PC では、これまでどおり見出しから開ける", async () => {
  signed = true;
  await start();
  expect(header.querySelector("[data-owner-active]")).not.toBeNull();
  await act(async () => { await showDevices(); });
  expect(host.querySelector("[data-link-trial]")).toBeNull();
});

it("初回の案内と、Claude・Codex のリモート操作の画面からは、つなぐ画面へ誘わない", async () => {
  await draw(<Walkthrough open onClose={() => {}} onOpenOffice={() => {}} />);
  expect(host.querySelector("[data-prepare-kind]")).not.toBeNull();
  expect(host.querySelector("[data-device-login]")).toBeNull();
  await draw(<RemoteControlModal open onClose={() => {}} workspace={null} />);
  expect(document.body.textContent).toContain(ja["rc.tabClaude"]);
  expect(document.querySelector("[data-connect-owner]")).toBeNull();
});

it("試している間の案内は、だれでもサインインできるとは読めない", () => {
  for (const [text, open, trial] of [[ja, /初めての方も|どなたでも|登録できます/, /一部の方だけ/], [en, /anyone can|you can register|new users/i, /few people|limited|some people/i]] as const) {
    expect(text["devices.trial"]).toMatch(trial);
    for (const key of ["devices.trial", "devices.login", "devices.description", "settingsIntro.devices"] as const) expect(text[key], key).not.toMatch(open);
  }
});
