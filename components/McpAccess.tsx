"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { openOutside } from "@/lib/outside-links";
import { connections, readyService, requestAccount, type Connector, type ServerAccess, type AccountAction } from "@/lib/mcp-access";
import type { McpNames, McpProvider } from "@/lib/agent-mcp";

const button = "rounded-md px-2 py-1.5 bg-[var(--color-surface)] font-medium hover:underline disabled:opacity-50";

export function McpAccess({ access }: { access: ServerAccess }) {
  const { t } = useTranslation();
  const [waiting, setWaiting] = useState(false);
  const [notice, setNotice] = useState("");
  const busy = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  async function run(action: AccountAction) {
    if (busy.current) return;
    busy.current = true;
    setWaiting(true);
    setNotice("");
    const message = await requestAccount(access, action, () => live.current);
    if (live.current) {
      setNotice(message);
      setWaiting(false);
    }
    busy.current = false;
  }
  return <details className="space-y-2 text-xs" data-mcp-access={access.server.name}>
    <summary className="cursor-pointer underline underline-offset-4">{t("connector.account", { name: access.server.name })}</summary>
    <p>{t("connector.info")}</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" data-mcp-login="" className={button} disabled={waiting} onClick={() => void run("login")}>{t("connector.login")}</button>
      <button type="button" data-mcp-logout="" className={button} disabled={waiting} onClick={() => void run("logout")}>{t("connector.logout")}</button>
    </div>
    {(waiting || notice) && <p role="status">{t(waiting ? "connector.wait" : notice)}</p>}
  </details>;
}

export function McpServices({ provider, data }: { provider: McpProvider; data: McpNames }) {
  const { t } = useTranslation();
  const [service, setService] = useState<Connector>("docs");
  const item = connections[service];
  const ready = readyService(provider, data, service);
  return <details className="min-w-0" data-mcp-services="">
    <summary className="cursor-pointer py-1 font-medium">{t("connector.title")}</summary>
    <div className="grid min-w-0 gap-2 rounded-lg border border-[var(--color-border)] p-2">
      <div role="group" className="flex flex-wrap gap-2" aria-label={t("connector.title")}>
        {(Object.keys(connections) as Connector[]).map(key => <button type="button" data-mcp-template={key}
          key={key} aria-pressed={service === key} className={button + " aria-pressed:font-bold aria-pressed:underline"}
          onClick={() => setService(key)}>{connections[key].name}</button>)}
      </div>
      <bdi className="select-text" dir="ltr">{item.value}</bdi>
      <p data-connector-state={ready.length ? "registered" : "setup"}>{t(ready.length ? "connector.registered" : "connector.setup")}</p>
      {!ready.length && <p>{t(service === "slack" ? "connector.slack" : "connector.docs")}</p>}
      {ready.map(entry => <McpAccess key={entry.server.name} access={entry} />)}
      <button type="button" data-mcp-guide="" className={button + " justify-self-start"}
        onClick={() => void openOutside(item.guide)}>{t("connector.guide", { name: item.name })}</button>
      <p className="opacity-80">{t("connector.custom")}</p>
    </div>
  </details>;
}
