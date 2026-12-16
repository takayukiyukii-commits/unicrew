import { agentStamp, stampedName } from "./agents";
import { officeT, type OfficeKey } from "./i18n";
import type { Notice, Office, Staff } from "./types";

// 旧版が作った通知の定型部分だけを識別する。原文・件名・ファイル名・操作内容は変更しない。
function previousLabel(s?: Staff) {
  return s && "name" in s && typeof s.name === "string" ? s.name : "";
}

export function noticeView(office: Office, notice: Notice): Notice {
  if (notice.agent || !notice.staffId) return notice;
  const member = office.staff.find((s) => s.id === notice.staffId);
  if (!member) return notice;
  const agent = agentStamp(office, member);
  const lead = office.staff.find((s) => s.lead);
  const from = lead && agentStamp(office, lead);
  const name = previousLabel(member);
  const boss = previousLabel(lead);
  const vars = { name: stampedName(agent), lead: stampedName(from) };
  const original = notice.text;
  if (name) {
    const rules: [OfficeKey, string, string][] = [
      ["engine.startFailed", name + "さんの AI を起動できませんでした", "Could not start " + name + "'s AI"],
      ["engine.staffStopped", name + "さんの作業が止まりました", name + "'s work stopped"],
      ["engine.permissionNotice", name + "さんが許可を待っています", name + " is waiting for permission"],
      ["engine.question", name + "さんから質問が届きました", "A question arrived from " + name],
    ];
    if (boss) rules.push(
      ["engine.delegated", boss + "さんが" + name + "さんに仕事を渡しました", boss + " handed work to " + name],
      ["engine.reported", name + "さんが" + boss + "さんに報告しました", name + " reported to " + boss],
    );
    for (const [key, ja, en] of rules) {
      if (original === ja || original === en) return {
        ...notice, agent: key === "engine.delegated" ? from : agent,
        display: officeT(key, original === ja ? "ja" : "en", vars),
      };
    }
    for (const [prefix, replacement] of [
      [name + "さんの操作を自動で許可しました：", vars.name + " の操作を自動で許可しました："],
      ["Automatically allowed " + name + "'s action: ", "Automatically allowed " + vars.name + "'s action: "],
      [name + "さんが ", vars.name + " が "],
      [name + " delivered ", vars.name + " delivered "],
    ]) {
      if (prefix === name + "さんが " && !original.endsWith("納品しました")) continue;
      if (original.startsWith(prefix)) return { ...notice, agent, display: replacement + original.slice(prefix.length) };
    }
  }
  return { ...notice, agent };
}
