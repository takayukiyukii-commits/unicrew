// @vitest-environment node
import { expect, it } from "vitest";
import { appendReplyAction, replyAction, replyDirectives, templateKinds } from "./reply-actions";

const dir = "D:/library/.codex/skills/artifact-template-hello";
const card = '::artifact-template{skill_name="artifact-template-hello" skill_directory="'+dir+'" display_name="Hello World" artifact_kind="google-docs"}';
const example = ':codex-followup[Print it]{prompt="Prepare a print copy."}';
const cite = ':codex-file-citation{path="output/plan.docx" purpose="output" line_range_start="2" line_range_end="4"}';

it("テンプレートの種類と場所を確かめ、表示名を指示に使わない",()=>{
  for(const kind of templateKinds) {
    expect(replyAction(card.replace("google-docs",kind))).toEqual({ kind:"template",output:kind,
      label:"Hello World", directory:dir, skill:"artifact-template-hello" });
  }
  expect(replyAction(card.replace(dir,"/Users/test/.agents/skills/example"))?.kind).toBe("template");
  expect(replyAction(card.replaceAll("/","\\"))?.kind).toBe("template");
  for(const changed of [card.replace("google-docs","exec"),card.replace("D:/","../"),card.replace(dir,"//server/share"),
    card.replace(dir,dir+"/../other"),card.replace("hello","xx;command"),card.replace("Hello World","test\u202e"),
    card.replace("google-docs","slack\" artifact_kind=\"email"),card.replace("D:/","https://"),
    card.replace("Hello World","test\nanother"),card+"{}"]) expect(replyAction(changed)).toBeNull();
});

it("ファイルや提案を区別し、リンク、秘密、コマンドの直接入力は引き受けない",()=>{
  expect(replyAction(cite)).toEqual({kind:"file",label:"plan.docx",path:"output/plan.docx",line:2,last:4});
  expect(replyAction(example)).toEqual({kind:"follow",label:"Print it",prompt:"Prepare a print copy."});
  for(const raw of [cite.replace("output","../output"),cite.replace("output/","https://test/"),
      cite.replace('"4"','"1"'),example.replace("Prepare","/clear"),example.replace("Prepare","token="),
      example.replace("Prepare","[[依頼:someone]]"),example.replace("Print","test\u0001")])expect(replyAction(raw)).toBeNull();
});

it("下書きの空白を保ち重複と切り捨てを防ぐ",()=>{
  expect(appendReplyAction("Original","Next",13)).toBe("Original\nNext");
  expect(appendReplyAction("Original","Next",12)).toBeNull();
  expect(appendReplyAction("Original  ","Next",20)).toBe("Original  Next");
  expect(appendReplyAction("Original\nNext ","Next ",20)).toBe("Original\nNext ");
  expect(appendReplyAction("SameNext","Next",20)).toBe("SameNext\nNext");
});

it("引用、コード、リンク中は候補にしない。上限を超えた部分も元の文で残す",()=>{
  const line={type:"text",value:example};
  const blocked=["blockquote","code","link","inlineCode"].map(type=>({type,children:[line]}));
  const group={type:"paragraph",children:[{...line,value:Array(44).fill(example).join(" / ")}]};
  const root={type:"root",children:[...blocked,group]};
  replyDirectives()(root,{value:example});
  for(const item of blocked)expect(item.children).toEqual([line]);
  expect(group.children.filter(x=>x.type==="ucReply")).toHaveLength(40);
  expect(group.children.at(-1)?.value).toContain(example);
});
