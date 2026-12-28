// 検査専用の架空 CLI。実際のつなぎ役から届く入力を確認し、600ms の作業を模擬する。
// 「読み取り」は待ち方を再現した時刻で、モデルの応答時間ではない。
import { createInterface } from "node:readline";
const emit = value => process.stdout.write(JSON.stringify(value) + "\n");
let busyUntil;
createInterface({input: process.stdin}).on("line", line => {
  const msg = JSON.parse(line);
  if (msg.type === "control_request") {
    emit({type:"control_response", response:{subtype:"success", request_id:msg.request_id, response:{}}});
    return;
  }
  if (msg.type !== "user") return;
  if (msg.message.content === "start") {
    busyUntil = Date.now() + 600;
    emit({type:"system",subtype:"init",session_id:"mock",claude_code_version:"2.1.346"});
    emit({type:"assistant",parent_tool_use_id:null,message:{role:"assistant",content:[
      {type:"tool_use",id:"id-1",name:"Bash",input:{}}]}});
    emit({type:"system",subtype:"task_started",task_id:"cmd",task_type:"local_bash",
      tool_use_id:"id-1",is_backgrounded:false});
    return;
  }
  const now = msg.priority === "now" && msg.origin?.kind === "human" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(msg.uuid);
  emit({type:"system",subtype:"status",status:null,fixture:"received",now});
  setTimeout(() => emit({type:"result",subtype:"success",is_error:false,result:"done",session_id:"mock"}),
    now ? 0 : Math.max(0, busyUntil - Date.now()));
});
