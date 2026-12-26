"use client";

import { useEffect, useRef, useState } from "react";
import { KeyRound, ShieldCheck } from "lucide-react";
import {
  loginState, ownerAction, registerConnection, requestLogin, stopLogin, validSite,
  type LoginAccount, type LoginPhase, type LoginRegistration, type LoginRequest, type LoginResult, type OwnerAction,
} from "@/lib/browser-auth";
import { CliSetup, describe, Unavailable, useConnections, useText } from "./controls";
import "./login.css";

type Profile = { id: string; name: string };
type Props = {
  site: string; job: string; jobLabel?: string; profiles?: readonly Profile[];
  onReady: (request: LoginRequest) => void;
  onStopped: () => void;
  onStatus?: (status: LoginResult["status"], request?: LoginRequest, phase?: LoginPhase) => void;
  onAccount?: (label: string) => void;
  onSelected?: (request: LoginRequest | undefined) => void;
};

function Registration({ site, job, profiles, save, busy, cancel }: Pick<Props, "site" | "job"> & {
  profiles: readonly Profile[]; save: (config: LoginRegistration) => void; busy: boolean; cancel: () => void;
}) {
  const t = useText();
  const [name, setName] = useState("");
  const [profile, setProfile] = useState(profiles[0]?.id ?? "default");
  const [path, setPath] = useState("/");
  const [cli, setCli] = useState(false);
  const [ids, setIds] = useState({ account: "", vault: "", item: "" });
  const valid = name.trim() && /^\/(?!\/)[a-z0-9/_~.-]{0,255}$/i.test(path)
    && !path.split("/").some(part => part === "." || part === "..")
    && (!cli || Object.values(ids).every(id => /^[a-z0-9]{26}$/i.test(id)));
  return <fieldset disabled={busy}>
    <legend>{t("新しい接続", "New connection")}</legend>
    <label>{t("表示名", "Display name")}
      <input value={name} autoComplete="off" maxLength={48} placeholder={t("例　営業用", "e.g. Sales")}
        onChange={e => setName(e.target.value)} /></label>
    <label>{t("接続の分類", "Connection category")}
      <select value={profile} onChange={e => setProfile(e.target.value)}>
        {profiles.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
    <p>{t("同じ分類でも保存先は接続ごとに独立しています。通常のブラウザのログインは共有されません。",
      "Each connection has separate site data, even in the same category. Regular browser sign-ins stay separate.")}</p>
    <label>{t("ログインページのパス", "Sign-in path")}
      <input value={path} autoComplete="off" maxLength={256} placeholder="/login" onChange={e => setPath(e.target.value)} /></label>
    <p>{t("「/」で始まるパスだけを指定します。秘密や認証コードは入れないでください。",
      "Use a path starting with /. Do not enter secrets or sign-in codes.")}</p>
    <label className="uc-auth-line"><input type="checkbox" checked={cli} onChange={e => setCli(e.target.checked)} />
      {t("1Passwordからの入力を使う", "Fill with 1Password")}</label>
    {cli && <>
      <CliSetup />
      <p>{t("選んだログインのIDをそれぞれ半角英数字26文字で指定します。項目名やパスワードは入力しません。IDが分からないときはチェックを外すと手入力で続けられます。",
        "Enter the three 26-character IDs for your chosen login. Leave out names and passwords. If you don’t have the IDs, clear the check box to sign in manually.")}</p>
      {(["account", "vault", "item"] as const).map(k => <label key={k}>
        {k === "account" ? t("アカウントID", "Account ID") : k === "vault" ? t("保管庫ID", "Vault ID") : t("項目ID", "Item ID")}
        <input value={ids[k]} spellCheck={false} autoComplete="off" maxLength={27}
          onChange={e => setIds({ ...ids, [k]: e.target.value })} /></label>)}
      <p>{t("参照先のIDはWindowsの資格情報の保管庫に保存します。入力できるのは同じページに利用者名とパスワードがある、同一サイト宛てのPOSTフォームです。送信は本人が行います。",
        "The IDs are saved in Windows Credential Manager. Filling requires a same-site POST form with username and password together. You submit it.")}</p>
    </>}
    <div className="uc-auth-line">
      <button type="button" className="uc-auth-main" disabled={!valid} onClick={() =>
        save({ site, profile, job, label: name.trim(), loginPath: path, item: cli ? ids : null })}>
        {t("この仕事に登録", "Save for this job")}</button>
      <button type="button" onClick={cancel}>{t("戻る", "Back")}</button>
    </div>
  </fieldset>;
}

function AccountState({ entry }: { entry: LoginAccount }) {
  const t = useText();
  const until = entry.expiresAt && new Date(entry.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return <div role="status" className="uc-auth-status" data-active={entry.phase === "ready"}>
    {describe(entry.phase, t)}
    {until && <span>{t("期限", "Until")} {until}</span>}
  </div>;
}

export function BrowserLogin(props: Props) {
  // 別サイト・別の仕事に前の選択や入力途中の項目 ID を持ち越さない。
  return <LoginPanel key={props.site + "/" + props.job} {...props} />;
}

function LoginPanel(props: Props) {
  const { site, job } = props;
  const t = useText();
  const { entries, failure, reload } = useConnections();
  const [selected, setSelected] = useState("");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<string>();
  const actionID = useRef(0);
  const list = entries.filter(a => a.phase !== "revoked" && a.request.site === site);
  const entry = list.find(a => a.request.connectionID === selected);
  const sameJob = entry?.request.job === job;
  const request = sameJob ? entry?.request : undefined;
  const status = sameJob && entry ? loginState(entry.phase) : undefined;
  const running = status === "waiting" || status === "success";
  const profiles = props.profiles?.length ? props.profiles : [
    { id: "default", name: t("個人", "Personal") }, { id: "work", name: t("仕事", "Work") },
  ];
  const profileName = (id: string) => profiles.find(p => p.id === id)?.name ?? t("顧客", "Client");
  const jobLabel = props.jobLabel?.trim() || t("現在の仕事", "Current job");
  const last = useRef<string | undefined>(undefined);
  const lastChoice = useRef<string | null>(null);
  const wasRunning = useRef(false);
  const callbacks = useRef(props);
  callbacks.current = props;
  const scope = request?.connectionID;

  useEffect(() => {
    // 接続と表示名は登録後に変更しない。同じ選択の通知を繰り返さない。
    if (lastChoice.current === (scope ?? "")) return;
    lastChoice.current = scope ?? "";
    const { onSelected, onAccount } = callbacks.current;
    onSelected?.(request);
    onAccount?.(request ? entry?.label ?? "" : "");
  }, [scope, request, entry?.label]);

  useEffect(() => {
    const token = [scope, status, entry?.phase, entry?.attempt].join("/");
    if (last.current === token) return;
    last.current = token;
    const { onReady, onStopped, onStatus } = callbacks.current;
    if (status) onStatus?.(status, request, entry?.phase);
    if (!running && wasRunning.current) onStopped();
    wasRunning.current = running;
    if (request && status === "success") onReady(request);
  }, [scope, status, entry?.phase, entry?.attempt, request, running]);

  useEffect(() => () => {
    const { onSelected, onAccount } = callbacks.current;
    onSelected?.(undefined);
    onAccount?.("");
    if (wasRunning.current || lastChoice.current) void stopLogin(job).catch(() => {
      console.warn("ログインの停止を確認できませんでした");
    });
  }, [job]);

  if (failure) return <Unavailable reason={failure} />;
  if (!validSite(site)) return <p>{t("HTTPSのサイトで利用できます。", "Sign-in requires an HTTPS site.")}</p>;

  async function run(task: () => Promise<void>) {
    const call = ++actionID.current;
    setIssue(undefined);
    setBusy(true);
    try { await task(); } catch (e) {
      if (call === actionID.current) {
        setIssue(e === "BROWSER_AUTH_LOGIN_PENDING" ? t("ログイン欄が残っているか、ページの読み込み中です。専用の窓でログインを完了してください。",
          "A sign-in field is still on screen or the page is loading. Finish signing in in the separate window.")
          : e === "BROWSER_AUTH_STORAGE" ? t("保存先やWindowsの資格情報の保管庫を確認してください。", "Check local storage and Windows Credential Manager.")
          : t("操作できません。別の接続が使用中か、専用の窓のページが変わっていないか確認してください。",
            "Check whether another connection is active or the sign-in page changed."));
      }
    } finally { if (call === actionID.current) { setBusy(false); await reload(); } }
  }

  function act(operation: OwnerAction) {
    void run(() => ownerAction(operation));
  }
  const attempt = entry?.attempt;
  const hasWindow = !!entry && ["manual", "reading", "lockedOrDenied", "setupRequired", "unavailable", "unsupportedForm", "verify"].includes(entry.phase);
  return <section className="uc-auth" aria-label={t("仕事用ログイン", "Job sign-in")}>
    <div className="uc-auth-site"><KeyRound size={14} aria-hidden />{site}</div>
    <p>{t("仕事", "Job")} · {jobLabel}</p>
    {!adding && <div className="uc-auth-line">
      <select aria-label={t("接続を選択", "Choose a connection")} disabled={running || busy}
        value={entry ? selected : ""} onChange={e => { setSelected(e.target.value); setIssue(undefined); }}>
        <option value="">{t("接続を選択", "Choose a connection")}</option>
        {list.map(a => <option key={a.request.connectionID} value={a.request.connectionID}>
          {a.label} · {profileName(a.request.profile)}{a.request.job === job ? "" : t("（別の仕事）", " (another job)")}
        </option>)}
      </select>
      <button type="button" disabled={busy || running} onClick={() => { setAdding(true); setIssue(undefined); }}>
        {t("接続を追加", "Add connection")}</button>
    </div>}
    {adding && <Registration site={site} job={job} profiles={profiles} busy={busy}
      cancel={() => setAdding(false)} save={config => void run(async () => {
        const added = await registerConnection(config);
        setSelected(added.connectionID);
        setAdding(false);
      })} />}
    {!adding && entry && <>
      <p>{entry.onePassword ? "1Password" : t("本人が入力", "Manual sign-in")} · {entry.loginPath}</p>
      {!sameJob ? <>
        <p>{t("前の仕事からこの仕事に接続を移します。移した後にもう一度承認が必要です。",
          "Move the connection from its previous job. You’ll need to approve it again.")}</p>
        <button type="button" disabled={busy || !!attempt} onClick={() => act({ action: "reassign", request: entry.request, job })}>
          {t("この仕事に移す", "Move to this job")}</button>
      </> : <>
        <AccountState entry={entry} />
        {hasWindow && <p>{t("確認コード・パスキー・複数段階の入力は本人が操作します。別ドメインのSSOやポップアップは使えません。ログイン欄が消え、結果を本人が確認してから作業へ進みます。",
          "Complete codes, passkeys and multi-step forms yourself. Cross-domain SSO and pop-ups are unavailable. Resume after the sign-in fields disappear and you confirm the result.")}</p>}
        <div className="uc-auth-line">
          {!running && request && <button type="button" className="uc-auth-main" disabled={busy}
            onClick={() => void run(async () => {
              props.onSelected?.(request);
              props.onAccount?.(entry.label);
              if ((await requestLogin(request)).status === "failed") throw new Error("BROWSER_AUTH_INACTIVE");
            })}>
            {t("ログインを開始", "Start sign-in")}</button>}
          {attempt && entry.phase === "approval" && <button type="button" className="uc-auth-main" disabled={busy}
            onClick={() => act({ action: "approve", attempt, jobLabel, profileLabel: profileName(entry.request.profile) })}>
            {t("今回だけ許可", "Approve once")}</button>}
          {attempt && hasWindow && <>
            <button type="button" disabled={busy} onClick={() => act({ action: "focus", attempt })}>{t("専用の窓を表示", "Show window")}</button>
            {entry.onePassword && entry.phase !== "reading" && entry.phase !== "verify" && <button type="button" disabled={busy}
              onClick={() => act({ action: "fill", attempt })}>{entry.phase === "manual" ? t("1Passwordから入力", "Fill with 1Password")
                : t("1Passwordで再試行", "Retry 1Password")}</button>}
            <button type="button" disabled={busy || entry.phase === "reading"} className="uc-auth-main"
              onClick={() => act({ action: "finish", attempt })}>{t("ログインを確認して作業へ", "Confirm sign-in and resume")}</button>
          </>}
          {attempt && <button type="button" onClick={() => act({ action: "cancel", attempt })}>{t("停止", "Stop")}</button>}
        </div>
        {entry.onePassword && ["unavailable", "setupRequired", "lockedOrDenied"].includes(entry.phase) && <CliSetup />}
      </>}
    </>}
    {issue && <p role="alert">{issue}</p>}
    {!running && <p>{t("同時に使える接続は1つです。毎回、要求から5分以内に承認とログインを済ませてください。本人の確認後15分間使えます。ログイン状態はサイトが許す範囲で端末に残ります。",
      "Only one connection can be active. Approve and sign in within 5 minutes of each request. Access lasts 15 minutes after confirmation. The site may keep you signed in on this device.")}</p>}
  </section>;
}

export function BrowserAuthSettings() {
  const t = useText();
  const { entries, failure, reload } = useConnections();
  const [confirm, setConfirm] = useState("");
  const [note, setNote] = useState<string>();
  const [busy, setBusy] = useState(false);
  async function change(operation: OwnerAction) {
    setBusy(true);
    setNote(undefined);
    try {
      await ownerAction(operation);
      if (operation.action === "revoke") setNote(t("接続を解除しました。", "Connection revoked."));
      if (operation.action === "erase") setNote(t("この接続の保存データを削除しました。", "Deleted this connection’s local data."));
    } catch (e) {
      if (e !== "BROWSER_AUTH_CANCELLED") {
        setNote(operation.action === "erase"
          ? t("削除が完了していません。専用の窓が閉じてから、もう一度お試しください。", "Deletion was incomplete. Retry once the sign-in window has closed.")
          : t("変更が完了していません。解除済みの場合は「保存データを削除」で参照IDの削除も再試行できます。",
            "The change did not finish. If access was revoked, deleting the local data will also retry removing the IDs."));
      }
    } finally {
      setConfirm("");
      await reload();
      setBusy(false);
    }
  }
  return <section className="uc-auth" aria-label={t("ブラウザのログイン", "Browser sign-ins")}>
    <h3 className="uc-auth-line"><ShieldCheck size={16} aria-hidden />{t("ブラウザのログイン", "Browser sign-ins")}</h3>
    {failure ? <Unavailable reason={failure} /> : <>
      <p>{t("仕事のブラウザでサイトを開き、接続を追加してください。ログインの許可に投稿・支払いは含みません。",
        "Open a site in the job browser to add a connection. Sign-in never authorizes posts or payments.")}</p>
      <p>{t("接続名・サイト・パス・分類・仕事の識別子を端末に、1Passwordの参照IDはWindowsの資格情報の保管庫に保存します。Cookieなどのサイトデータは接続ごとに分けて保存し、通常のブラウザとは共有しません。",
        "This device stores the connection name, site, path, category and job ID. Windows Credential Manager stores 1Password reference IDs. Each connection keeps cookies and site data separate from your regular browser.")}</p>
      <p>{t("停止すると仕事での利用が終わります。接続の解除で参照IDを消します。端末に残った専用区画と接続の記録は、解除後に「保存データを削除」で消せます。",
        "Stopping ends the job’s access. Revoking removes the reference IDs. After revoking, choose Delete local data to remove the remaining site data and connection record.")}</p>
      {entries.map(a => <div className="uc-auth-row" key={a.request.connectionID}>
        <div><strong>{a.label}</strong> · {a.request.site} · {a.request.profile === "default" ? t("個人", "Personal")
          : a.request.profile === "work" ? t("仕事", "Work") : t("顧客", "Client")}</div>
        <p>{a.loginPath} · {a.onePassword ? "1Password" : t("本人が入力", "Manual")}</p>
        <AccountState entry={a} />
        {a.phase === "revoked" ? <button type="button" disabled={busy} onClick={() =>
          void change({ action: "erase", request: a.request })}>{t("保存データを削除", "Delete local data")}</button>
        : confirm === a.request.connectionID ? <>
          <p>{t("接続を解除して仕事からの利用を止めます。サイト側のログアウトや端末の保存データの消去は行いません。",
            "Revoke access from jobs. This keeps local site data and does not sign you out of the site.")}</p>
          <div className="uc-auth-line">
            <button type="button" disabled={busy} onClick={() => void change({ action: "revoke", request: a.request })}>{t("解除する", "Confirm revocation")}</button>
            <button type="button" disabled={busy} onClick={() => setConfirm("")}>{t("戻る", "Back")}</button>
          </div>
        </> : <div className="uc-auth-line">
          {a.attempt && <button type="button" disabled={busy} onClick={() => void change({ action: "cancel", attempt: a.attempt! })}>{t("停止", "Stop")}</button>}
          <button type="button" disabled={busy} onClick={() => { setConfirm(a.request.connectionID); setNote(undefined); }}>{t("接続を解除", "Revoke connection")}</button>
        </div>}
      </div>)}
      {note && <p role="status">{note}</p>}
      <CliSetup />
    </>}
  </section>;
}
