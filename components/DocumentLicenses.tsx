"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { useState } from "react";
import { useTranslation } from "@/lib/i18n";

type Notices = { items: { name: string; version: string; license: string; texts: number[] }[]; texts: string[] };

// 配布物に入る部品と許諾文（scripts/build_licenses.mjs が作る）。設定の起動時には読み込まず、端末内の配布物から開く。
export function DocumentLicenses() {
  const { t } = useTranslation();
  const [notices, setNotices] = useState<Notices>();
  const [failed, setFailed] = useState(false);
  const load = () => {
    setFailed(false);
    void import("../THIRD_PARTY_LICENSES/document-viewers/licenses.json")
      .then(({ default: found }) => setNotices(found))
      .catch(() => setFailed(true));
  };
  return <details onToggle={(e) => { if (e.currentTarget.open && !notices) load(); }}>
    <summary className="cursor-pointer font-semibold"><SettingTile item={{icon:"Info",tone:"slate"}} />{t("format.licenses")}</summary>
    {failed && <p role="alert">{t("format.noLicenses")} <button type="button" className="underline"
      onClick={load}>{t("format.retry")}</button></p>}
    {notices?.items.map((item) => <Part key={item.name + " " + item.version} item={item} texts={notices.texts} />)}
  </details>;
}

// 部品が多いので、許諾文は開いた物だけを描く。
function Part({ item: { name, version, license, texts: used }, texts }: { item: Notices["items"][number]; texts: string[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return <details className="ml-2 mt-1 break-words" onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer"><SettingTile item={{icon:"FileText",tone:"slate"}} />{name} {version} {license && `(${license})`}</summary>
    {open && (used.length
      ? used.map((n) => <pre key={n} className="mt-2 select-text whitespace-pre-wrap font-sans leading-relaxed">{texts[n]}</pre>)
      : <p className="mt-2">{t("format.licenseUnknown")}</p>)}
  </details>;
}
