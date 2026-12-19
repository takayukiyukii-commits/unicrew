"use client";

import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { useOfficeT, type OfficeKey } from "@/lib/office/i18n";
import { openOutside } from "@/lib/outside-links";

// 会話・リポジトリに由来する URL ではなく、各サービスの案内だけを開く。
const sources = [
  ["GitHub", "source.github", "https://cli.github.com/"],
  ["GitLab", "source.gitlab", "https://docs.gitlab.com/cli/"],
  ["Bitbucket Cloud", "source.bitbucket", "https://support.atlassian.com/bitbucket-cloud/docs/connect-your-ai-coding-tools-to-bitbucket-cloud"],
  ["Azure DevOps", "source.azure", "https://learn.microsoft.com/en-us/azure/devops/cli/get-started?view=azure-devops"],
  ["Forgejo", "source.forgejo", "https://forgejo.org/docs/latest/user/"],
  ["Gitea", "source.gitea", "https://docs.gitea.com/cli/"],
  ["Linear", "source.linear", "https://linear.app/docs/mcp"],
  ["Jira", "source.jira", "https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/"],
] as const satisfies readonly (readonly [string, OfficeKey, string])[];

export function SourceGuides() {
  const { t }=useOfficeT();
  const [index,setIndex]=useState(0);
  const [name,label,web]=sources[index];
  return <details data-source-guides className="min-w-0 text-xs">
    <summary className="cursor-pointer py-1 font-semibold">{t("source.setup")}</summary>
    <div className="mt-1 grid min-w-0 gap-2 rounded-lg bg-slate-50 p-3 text-slate-800">
      <label className="flex flex-wrap items-center gap-2">{t("source.choose")}
        <select className="min-w-0 max-w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5"
          value={index} onChange={e=>setIndex(e.currentTarget.selectedIndex)}>
          {sources.map(([key],n)=><option key={key} value={n}>{key}</option>)}
        </select>
      </label>
      <p aria-live="polite">{t(label)}</p>
      {index!==0 && <p>{t("source.scope")}</p>}
      <button type="button" data-source-open className="flex items-center gap-1 justify-self-start rounded-lg border border-slate-300 bg-white px-2 py-1.5 hover:bg-slate-100"
        onClick={()=>void openOutside(web)}>
        <ExternalLink size={14} aria-hidden/>{t("source.guide",{name})}
      </button>
    </div>
  </details>;
}
