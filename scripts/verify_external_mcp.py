"""UNICREWの実プロバイダから一時MCPサーバーを一度呼ぶ。APIキーは使わない。"""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = """
[package]
name = "uc_test_echo"
version = "0.1.0"
edition = "2021"
[dependencies]
serde_json = "1"
"""
SERVER = r'''
use serde_json::{Value,json};
use std::io::{self,BufRead,Write};
fn main() {
    let mut incoming=io::stdin().lock().lines().map_while(Result::ok);
    while let Some(row)=incoming.next() {
        let Ok(msg) = serde_json::from_str::<Value>(&row) else { break };
        let Some(id) = msg.get("id") else { continue };
        let result = match msg["method"].as_str().unwrap_or("") {
            "initialize" => json!({"protocolVersion":msg["params"]["protocolVersion"],
              "serverInfo":{"name":"uc-test-echo","version":"0.1.0"},"capabilities":{"tools":{}}}),
            "tools/list" => json!({"tools":[{"name":"read_sample","description":"Return the test answer.",
              "inputSchema":{"type":"object","properties":{"n":{"type":"integer","enum":[7]}},"required":["n"],"additionalProperties":false},
              "annotations":{"readOnlyHint":true,"openWorldHint":false,"destructiveHint":false}}]}),
            "tools/call" if msg["params"]["name"]=="read_sample" &&
                msg["params"]["arguments"] == json!({"n":7}) => {
              let mode = std::env::current_exe().unwrap().with_extension("ask");
              if mode.is_file() {
                println!("{}",json!({"jsonrpc":"2.0","id":"confirm","method":"elicitation/create",
                  "params":{"mode":"form","message":"Read the example?", "requestedSchema":{
                    "type":"object","required":["approval_choice"],"properties":{"approval_choice":{
                      "type":"string","title":"QA single review","enum":["DENY_ONCE","ALLOW_TOOL_ALWAYS","ALLOW_ONCE"],
                      "enumNames":["Only deny","All","Only once"]
                    }}}}}));
                io::stdout().flush().unwrap();
                let choice=incoming.by_ref().filter_map(|s|serde_json::from_str::<Value>(&s).ok())
                  .find(|x|x["id"]=="confirm").expect("missing decision");
                if choice["result"]["action"]!="accept" ||
                   choice["result"]["content"]!=json!({"approval_choice":"ALLOW_ONCE"}) {
                    std::fs::write(mode.with_extension("refused"),"1").unwrap();
                    break;
                }
              }
              let stamp = format!("QA_ECHO_{}",std::process::id());
              let path = std::env::current_exe().unwrap().with_extension("proof");
              let mut proof = std::fs::OpenOptions::new().create_new(true).write(true).open(path).unwrap();
              proof.write_all(stamp.as_bytes()).unwrap();
              json!({"content":[{"type":"text","text":stamp}],"isError":false})
            },
            "resources/list" => json!({"resources":[]}),
            "resources/templates/list" => json!({"resourceTemplates":[]}),
            "prompts/list" => json!({"prompts":[]}),
            "ping" => json!({}),
            _ => {
              println!("{}",json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"unknown method"}}));
              continue;
            }
        };
        println!("{}",json!({"jsonrpc":"2.0","id":id,"result":result}));
    }
}
'''


def run():
    parser = argparse.ArgumentParser()
    parser.add_argument("provider", choices=("codex", "claude"))
    parser.add_argument("--form",action="store_true")
    parser.add_argument("--bridge",action="store_true")
    options = parser.parse_args()
    agent = options.provider
    if options.bridge and agent != "claude":
        parser.error("--bridge は claude で使ってください")
    env = {k: v for k, v in os.environ.items() if k.upper() not in {
        "OPENAI_API_KEY", "CODEX_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_BASE_URL", "OPENAI_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN",
        "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"}}
    command = shutil.which(agent) or shutil.which(agent + ".cmd")
    if not command:
        raise SystemExit("公式CLIが見つかりません。")
    with tempfile.TemporaryDirectory(prefix="unicrew-echo-") as tmp:
        work = Path(tmp).resolve()
        check = ["login", "status"] if agent == "codex" else ["auth", "status", "--json"]
        status = subprocess.run([command, *check], capture_output=True, cwd=work, env=env, timeout=30)
        if agent == "codex":
            ready = b"ChatGPT" in status.stdout + status.stderr
        else:
            state = json.loads(status.stdout) if not status.returncode else {}
            ready = state.get("loggedIn") and state.get("authMethod") == "claude.ai" and state.get("subscriptionType")
        if status.returncode or not ready:
            raise SystemExit("公式CLIの月額契約でのログインを確認できません。")
        (work / "src").mkdir()
        (work / "Cargo.toml").write_text(MANIFEST, encoding="utf-8")
        (work / "src/main.rs").write_text(SERVER, encoding="utf-8")
        subprocess.run(["cargo", "build", "--offline", "--jobs", "2", "--target-dir", str(work / "target")],
                       cwd=work, check=True, env=env, timeout=120)
        binary = work / "target" / "debug" / ("uc_test_echo.exe" if os.name == "nt" else "uc_test_echo")
        if options.form:
            binary.with_suffix(".ask").touch()
        env.update(UNICREW_TEST_ECHO=str(binary), UNICREW_TEST_PROVIDER=agent, UNICREW_TEST_BRIDGE="1" if options.bridge else "0")
        subprocess.run(["cargo", "test", "--offline", "--locked", "--manifest-path", "src-tauri/Cargo.toml",
                        "--lib", "--jobs", "2", "--", "mcp_extra::real::call_local_sample", "--exact", "--ignored",
                        "--nocapture"], cwd=ROOT, env=env, check=True, timeout=540)
        if not binary.with_suffix(".proof").is_file():
            raise SystemExit("一時サーバーを利用していません。")


if __name__ == "__main__":
    run()
