// @vitest-environment node
import {expect,it} from "vitest";
import type { AppSettings } from "../types";
import { toolGroups, workspaceGuide } from "./tool-access";
const all = { conversationTools:true, workspaceTools:true, browserTools:true, androidPreview:true, androidProposals:true,
  githubTools:true, feedbackTools:true, privateTools:true, linkTools:true, workflows:true, projectTools:true, mcpTools:true, questionTools:true } as AppSettings;
const user = { attended:true, lead:true, delegated:true, structured:true, workspace:true, paired:true };
it("サインインを終えた会話だけで別のPCの道具を案内する",()=>{
  expect(toolGroups(all,all,{...user,paired:false})).not.toContain("links");
});
it("画面と保存済み設定の両方にある機能だけを説明する", () => {
  const on = toolGroups(all, all, user);
  expect(on).toHaveLength(12);
  const guide = workspaceGuide(on);
  for (const name of ["preview_status", "device_list", "pull_request_read", "request_secret","feedback","mcp_servers_read","workflow","environment_links","environment_link","environment_unlink","thread_handoff"]) {
    expect(guide).toContain(name);
    expect(workspaceGuide([])).not.toContain(name);
  }
  for (const key of Object.keys(all)) {
    const partial = { ...all, [key]:false };
    const groups = toolGroups(partial, all, user);
    expect(toolGroups(all, partial, user)).toEqual(groups);
    expect(groups.length).toBeLessThan(on.length);
  }
});
it("裏で動く仕事と分担先に主担当だけの道具を渡さない", () => {
  for (const access of [{ ...user, attended:false }, { ...user,lead:false }]) {
    expect(toolGroups(all,all,access)).toEqual(["output"]);
  }
  expect(toolGroups(all,all,{ ...user, delegated:false, workspace:false, structured:false })).toEqual(["project","mcp","question"]);
  expect(toolGroups(all,{...all,conversationTools:false}, user)).toEqual([]);
});
