import { parseProjectLabel } from "@/lib/project-label";
import { closedProjects } from "@/lib/office/store";
import { projectRoot } from "@/lib/project-preferences";
import { ImportedHistory } from "./ImportedHistory";
import { RepositoryStart } from "./RepositoryStart";
import { IMPORT_LIMIT, importChat, type ImportedChat } from "@/lib/office/imported-chat";
import type { Office } from "@/lib/office/types";
import { useState } from "react";
import { pickWorkspace } from "@/lib/tauri";
import { useOfficeT } from "@/lib/office/i18n";
import type { ProjectProposal } from "@/lib/office/project-tools";

export function ProjectReview({ offices, offer, ready, accept, cancel, closeProject }: {
  closeProject: (offer: ProjectProposal) => Promise<boolean | "workflow">;
  offices: Office[];
  offer: ProjectProposal; ready: boolean;
  accept: (offer: ProjectProposal, folder: string | null, imported?: ImportedChat) => boolean;
  cancel: () => void;
}) {
  const { t } = useOfficeT();
  const [folder, setFolder] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState("");
  const [chat, setChat] = useState<ImportedChat>();
  const importing = offer.action === "import";
  const duplicate = chat && (offices.some((o) => o.importedKey === chat.key) ||
    closedProjects()?.some((p) => p.conversations.some((o) => o.importedKey === chat.key)));
  const [confirmed, setConfirmed] = useState(false);
  const read = async (file: File | undefined) => {
    setChat(undefined);
    setError("");
    if (!file) return;
    setPicking(true);
    try {
      const parsed = file.size <= IMPORT_LIMIT
        ? await importChat(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())) : null;
      if (!parsed) setError(t("importChat.invalid"));
      else setChat(parsed);
    } catch { setError(t("importChat.invalid")); }
    finally { setPicking(false); }
  };
  const register = offer.action === "register";
  const rename = offer.action === "rename";
  const labeling = offer.action === "label";
  const topic = offer.action === "topic";
  const oldTopic = offer.beforeTopic?.value.topic;
  const oldLabel = parseProjectLabel(offer.beforeLabel)?.label;
  const choose = async () => {
    setPicking(true);
    setFolder(null);
    setError("");
    try { setFolder(await pickWorkspace({ title: t("projectOffer.pick") })); }
    catch { setError(t("projectOffer.failed")); }
    finally { setPicking(false); }
  };
  const label = t(`projectOffer.${offer.action}`);
  if (offer.action === "close") return <section aria-label={label}
    className="mb-2 max-h-[36dvh] overflow-y-auto rounded-xl bg-[var(--crew-compose)] p-3 text-sm [overflow-wrap:anywhere]">
    <strong>{label}</strong>
    <bdi className="block select-text">{projectRoot(offer.source)}</bdi>
    <details>
      <summary className="cursor-pointer">{t("projectOffer.members", { n: offer.members.length })}</summary>
      <ul>{offer.members.map((o) => <li key={o.id}><bdi>{o.name}</bdi></li>)}</ul>
    </details>
    <p className="my-1 text-xs">{t("projectOffer.keep")}</p>
    <label className="flex items-start gap-2">
      <input type="checkbox" className="mt-1" checked={confirmed} disabled={!ready || picking}
        onChange={(e) => setConfirmed(e.target.checked)} />
      {t("projectOffer.confirmClose", { n: offer.members.length })}
    </label>
    {!ready && !picking && <p className="text-xs">{t("projectOffer.wait")}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="mt-2 flex flex-wrap gap-3">
      <button type="button" className="font-semibold underline disabled:opacity-50" disabled={!ready || !confirmed || picking}
        onClick={async () => {
          setPicking(true);
          setError("");
          const done = await closeProject(offer);
          if (done !== true) {
            setError(t(done === "workflow" ? "projectOffer.blockedWorkflow" : "projectOffer.blocked"));
            setConfirmed(false);
          }
          setPicking(false);
        }}>{t("projectOffer.remove")}</button>
      <button type="button" disabled={picking} className="underline" onClick={cancel}>{t("projectOffer.cancel")}</button>
    </div>
  </section>;
  return <section aria-label={label} className="mb-2 max-h-[32dvh] overflow-y-auto rounded-xl bg-[var(--crew-compose)] p-3 text-sm">
    <strong>{label}</strong>
    <div className="my-1 [overflow-wrap:anywhere]">
      {labeling && oldLabel && <><bdi>{oldLabel}</bdi> → </>}
      {rename && <><bdi>{offer.source.name}</bdi> → </>}<bdi>{offer.title}</bdi>
    </div>
    {topic && oldTopic && <p className="text-xs [overflow-wrap:anywhere]">{t("projectOffer.topicFrom", { name: oldTopic })}</p>}
    {labeling && <>
      <div className="break-all"><bdi>{projectRoot(offer.source)}</bdi></div>
      <p className="text-xs">{t("projectOffer.labelOnly")}</p>
    </>}
    {!rename && !labeling && !topic && <>
      <div className="break-all"><bdi>{register ? folder : offer.source.workspace}</bdi></div>
      <p className="text-xs">{t("projectOffer.fresh")}</p>
    </>}
    {importing && <>
      <p className="my-1 text-xs">{t("importChat.help")}</p>
      <label className="block">
        {t("importChat.pick")}
        <input type="file" accept=".json,application/json" disabled={!ready || picking}
          className="block w-full min-w-0 text-xs" onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            void read(file);
          }} />
      </label>
      {duplicate ? <p role="alert">{t("importChat.duplicate")}</p>
        : chat && <ImportedHistory key={chat.key} chat={chat} preview />}
    </>}
    {!ready && <p className="text-xs">{t("projectOffer.wait")}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="mt-2 flex flex-wrap gap-3">
      {register && offer.cloneUrl && <div className="min-w-0 break-all">
        <bdi dir="ltr">{offer.cloneUrl}</bdi>
        {!folder && <RepositoryStart current={null} disabled={picking || !ready} initialUrl={offer.cloneUrl} onReady={setFolder} />}
      </div>}
      {register && !offer.cloneUrl && <button type="button" className="underline disabled:opacity-50" disabled={picking || !ready}
        onClick={choose}>{t("projectOffer.pick")}</button>}
      <button type="button" className="font-semibold underline disabled:opacity-50"
        disabled={picking || !ready || (register && !folder) || (importing && (!chat || duplicate))}
        onClick={() => { if (!accept(offer, folder, chat)) setError(t(importing ? "importChat.failed" : "projectOffer.stale")); }}>
        {t("projectOffer.save")}
      </button>
      <button type="button" className="underline" onClick={cancel}>{t("projectOffer.cancel")}</button>
    </div>
  </section>;
}
