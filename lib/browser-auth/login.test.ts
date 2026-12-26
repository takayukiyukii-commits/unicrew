import React, { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BrowserAuthSettings, BrowserLogin } from "../../components/browser-auth";
import { loginConnections, loginState, loginStatus, requestLogin, type LoginAccount, type LoginRequest } from ".";

const native = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: native.listen }));
vi.mock("@/lib/i18n", () => ({ useTranslation: () => ({ locale: "ja" }) }));

const input: LoginRequest = {
  site: "https://auth.example.test", profile: "work", job: "d20bb67d-2215-4341-869d-b9b093d525bc",
  connectionID: "33000cda-da4f-49f7-9b91-d9b50f12add5",
};
const second = "67693fc1-6756-4f76-96a3-58a71407e116";
const marker = "FAKE-NEVER-RETURN-DIAGNOSTIC";
let first: LoginAccount;
let box: HTMLDivElement;
let root: Root;
let update: () => void;
let erased: boolean;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  first = { request: input, label: "経理用", loginPath: "/login", onePassword: true,
    phase: "idle", attempt: null, expiresAt: null };
  erased = false;
  native.listen.mockImplementation(async (_name, receive) => { update = receive; return () => {}; });
  native.invoke.mockImplementation(async (name, args) => {
    if (name === "browser_auth_accounts") return erased ? [] : [first];
    if (name === "request_login") {
      first = { ...first, phase: "approval", attempt: second };
      update();
      return { status: "waiting" };
    }
    if (name === "browser_auth_action") {
      const action = args.operation.action;
      if (action === "erase") erased = true;
      first = { ...first, phase: action === "approve" ? "manual" : action === "fill" ? "verify"
        : action === "finish" ? "ready" : action === "revoke" ? "revoked" : "cancelled",
        attempt: ["cancel", "revoke", "erase"].includes(action) ? null : second };
      update();
    }
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function click(name: string) {
  const target = Array.from(box.querySelectorAll("button")).find(b => b.textContent === name);
  expect(target?.disabled).toBe(false);
  await act(async () => { target!.click(); });
}

async function select() {
  await act(async () => {
    const picker = box.querySelector("select")!;
    picker.value = input.connectionID;
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

it("渡す4項目と返す4状態を固定し、例外と余分なフィールドを共有しない", async () => {
  const withExtra = { ...input, password: marker, args: [marker] };
  for (const status of ["success", "stopped", "waiting", "failed", marker]) {
    native.invoke.mockResolvedValueOnce({ status, item: marker });
    const reply = await requestLogin(withExtra);
    expect(reply).toEqual({ status: status === marker ? "failed" : status });
    expect(native.invoke).toHaveBeenLastCalledWith("request_login", { request: input });
  }
  native.invoke.mockRejectedValueOnce(new Error(marker));
  expect(await loginStatus(input)).toEqual({ status: "failed" });
  expect(JSON.stringify(native.invoke.mock.calls)).not.toContain(marker);
  expect(JSON.stringify({ intentionallyBroken: marker })).toContain(marker);
});

it("対象外のURLと区画を送らず、他の仕事の候補を混ぜない", async () => {
  for (const invalid of [{ site: "http://site.test" }, { site: input.site + "?secret=x" },
    { profile: "private" }, { job: "another" }, { connectionID: "--field" }]) {
    expect(await requestLogin({ ...input, ...invalid })).toEqual({ status: "failed" });
  }
  expect(native.invoke).not.toHaveBeenCalled();
  expect(await loginConnections(input.site, second)).toEqual([]);
  expect(await loginConnections(input.site, input.job)).toEqual([input]);
  expect(loginState("lockedOrDenied")).toBe("waiting");
  expect(loginState("moved")).toBe("stopped");
  expect(loginState("expired")).toBe("stopped");
});

it("本人の選択と確認の後だけ作業を一度再開し、停止を通知する", async () => {
  const onReady = vi.fn(), onSelected = vi.fn(), onStopped = vi.fn(), onAccount = vi.fn(), onStatus = vi.fn();
  await act(async () => root.render(createElement(BrowserLogin, { site: input.site, job: input.job,
    jobLabel: "請求書の確認", profiles: [{ id: "work", name: "取引先" }],
    onReady, onSelected, onStopped, onAccount, onStatus })));
  expect(onSelected).toHaveBeenLastCalledWith(undefined);
  expect(box.textContent).toContain("経理用");
  await select();
  expect(onSelected).toHaveBeenLastCalledWith(input);
  expect(onStatus).toHaveBeenLastCalledWith("stopped", input, "idle");
  expect(onAccount).toHaveBeenLastCalledWith(first.label);
  await click("ログインを開始");
  await click("今回だけ許可");
  expect(native.invoke).toHaveBeenCalledWith("browser_auth_action", {
    operation: { action: "approve", attempt: second, jobLabel: "請求書の確認", profileLabel: "取引先" },
  });
  expect(box.textContent).not.toContain(input.job);
  await click("1Passwordから入力");
  expect(onReady).not.toHaveBeenCalled();
  await click("ログインを確認して作業へ");
  await act(async () => update());
  expect(onReady).toHaveBeenCalledTimes(1);
  expect(onReady).toHaveBeenCalledWith(input);
  await click("停止");
  expect(onStatus).toHaveBeenLastCalledWith("stopped", input, "cancelled");
  expect(onStopped).toHaveBeenCalledTimes(1);
  expect(box.textContent).toContain("停止しました");
  expect(box.querySelector("[role=alert]")).toBeNull();
});

it("手入力、タブ移動、再起動後の再承認、設定の二段階解除を区別する", async () => {
  first = { ...first, onePassword: false, phase: "restarted" };
  const onReady = vi.fn(), onStopped = vi.fn();
  await act(async () => root.render(createElement(BrowserLogin, { site: input.site, job: input.job, onReady, onStopped })));
  await select();
  expect(box.textContent).toContain("再起動");
  await click("ログインを開始");
  await click("今回だけ許可");
  expect(box.textContent).not.toContain("1Passwordから入力");
  await click("ログインを確認して作業へ");
  expect(onReady).toHaveBeenCalledWith(input);
  await act(async () => root.render(createElement(BrowserAuthSettings)));
  expect(native.invoke).toHaveBeenCalledWith("browser_auth_stop", { job: input.job });
  const revoke = ["browser_auth_action", { operation: { action: "revoke", request: input } }];
  await click("接続を解除");
  expect(native.invoke.mock.calls).not.toContainEqual(revoke);
  await click("解除する");
  expect(native.invoke.mock.calls).toContainEqual(revoke);
  expect(await loginConnections(input.site, input.job)).toEqual([]);
  expect(box.textContent).toContain("解除済み");
  expect(box.textContent).not.toContain(input.job);
  native.invoke.mockRejectedValueOnce("BROWSER_AUTH_CANCELLED");
  await click("保存データを削除");
  expect(box.textContent).toContain("解除済み");
  expect(box.textContent).not.toContain("削除が完了していません");
  await click("保存データを削除");
  expect(box.textContent).toContain("この接続の保存データを削除しました");
  expect(box.textContent).not.toContain("経理用");
});

it.each(["lockedOrDenied", "unavailable", "setupRequired"] as const)(
  "%sから再入力し、ログイン欄が残っていれば作業を再開しない", async (phase) => {
    first = { ...first, phase, attempt: second };
    const onReady = vi.fn();
    await act(async () => root.render(createElement(BrowserLogin, { site: input.site, job: input.job, onReady, onStopped: vi.fn() })));
    await select();
    await click("1Passwordで再試行");
    expect(first.phase).toBe("verify");
    native.invoke.mockRejectedValueOnce("BROWSER_AUTH_LOGIN_PENDING");
    await click("ログインを確認して作業へ");
    expect(onReady).not.toHaveBeenCalled();
    expect(box.querySelector("[role=alert]")?.textContent).toContain("ログイン欄が残っている");
    await click("停止");
    expect(box.querySelector("[role=alert]")).toBeNull();
  });

it("前の仕事の接続を自動選択せず、ロックや無効な入力を画面に説明する", async () => {
  const onSelected = vi.fn();
  await act(async () => root.render(createElement(BrowserLogin, { site: input.site, job: second, onReady: vi.fn(),
    onStopped: vi.fn(), onSelected })));
  await select();
  expect(onSelected).toHaveBeenLastCalledWith(undefined);
  expect(box.textContent).toContain("この仕事に移す");
  first = { ...first, request: { ...input, job: second }, phase: "lockedOrDenied", attempt: second };
  await act(async () => update());
  expect(box.textContent).toContain("ロック中");
  expect(box.textContent).not.toContain(marker);
});
