"""T3の道具ごとに、配布画面の応答・見送り・拒否を検査する。登録名の一致は成功に数えない。

外部サービスとCLI側は試験用。tool_searchとtool_callだけは別プロセスの標準入出力で確認。
実アカウント・配布物・本番での試験結果とは別に記録する。
"""
import argparse
import json
import os
import subprocess
import sys
from collections import Counter, defaultdict
from pathlib import Path

from verify_t3_tools import extract

ROOT = Path(__file__).resolve().parents[1]
CASES = (
    "workspace_tools", "github_tools", "preview_tools", "device_tools", "feedback_tools",
    "link_tools", "visual_tools", "mcp_tools", "private_input", "same_review", "reply_return",
    "conversation_actions", "project_actions",
)
LAYOUTS = {("ja", 1360), ("en", 1360), ("ja", 420), ("en", 420)}
PROJECT = {"project_clone", "project_create", "project_delete", "thread_update", "thread_import", "worktree_handoff"}


# 初回の確認を閉じてから同じ条件でやり直せる操作。承認対象の読み直しが必要なものは各試験で扱う。
REVIEW_AGAIN = ",".join((
    "attachment_prepare_upload environment_read mcp_servers_read html_render list_issues "
    "comment_on_issue set_issue_state link_issue unlink_issue list_thread_issues "
    "list_scheduled_tasks create_threads thread_read thread_wait preview_status preview_dialog "
    "preview_navigate preview_resize preview_set_appearance preview_evaluate preview_wait_for "
    "preview_recording_start preview_recording_stop preview_list project_read link_pull_request "
    "link_pull_requests unlink_pull_request unlink_pull_requests list_thread_pull_requests "
    "watch_pull_request unwatch_pull_request write_pull_request_guides read_pull_request_guide "
    "pull_request_read pull_request_list pull_request_create pull_request_update "
    "pull_request_respond pull_request_review pull_request_merge ci_logs thread_organize "
    "thread_group thread_configure thread_search workflow worktree_status "
).split())


def run(command, seconds):
    result = subprocess.run(command, cwd=ROOT, env={**os.environ,"UNICREW_VERIFY_ACTIONS":"1",
                                        "UNICREW_VERIFY_CANCEL":REVIEW_AGAIN},
                            capture_output=True, text=True, encoding="utf8", errors="replace", timeout=seconds)
    if result.returncode:
        # 試験出力も集計用ファイルには貼らない。失敗した処理名と末尾のみ、検査時のログに出す。
        for line in (result.stdout + result.stderr).splitlines()[-18:]:
            print(line[:220], file=sys.stderr)
        raise RuntimeError(command[-1])
    return result.stdout


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="照合するT3のソース")
    parser.add_argument("output", type=Path, help="今回の試験結果を書き込む新しいJSONファイル")
    args = parser.parse_args()
    if args.output.exists() or not args.output.parent.is_dir():
        parser.error("保存先は既存フォルダ内の新しいファイルを選んでください。")
    if not __debug__:
        parser.error("assertを無効にして実行できません。")
    source = extract(args.source)
    tools = {name.removeprefix("t3_"): group for group,names in source.items() for name in names}
    if "tool_call" in tools or len(tools) != sum(map(len, source.values())):
        raise ValueError("照合元の道具の名前が重複しています。")
    tools["tool_call"] = "relay"

    test = "local_tools::tests::stdio_process_scoped_to_one_window_and_active_conversation"
    out = run(["cargo","test","--locked","--offline","--manifest-path","src-tauri/Cargo.toml",
               "--lib","--jobs","2","--","--exact",test], 1200)
    if "test result: ok. 1 passed; 0 failed" not in out or f"test {test} ... ok" not in out:
        raise RuntimeError("別プロセスの標準入出力試験が通っていません。")
    print("stdio OK",flush=True)
    evidence = defaultdict(lambda: defaultdict(Counter))
    for case in CASES:
        path = ROOT / "scripts" / f"verify_{case}.py"
        print(path.name,flush=True)
        out = run([sys.executable, "-X", "utf8", "-B", str(path)], 900)
        events = [json.loads(line[len("UC_ACTION "):]) for line in out.splitlines() if line.startswith("UC_ACTION ")]
        if not events:
            raise ValueError(f"対象の操作がありません。{case}")
        for name,lang,width,result in events:
            if (lang,width) not in LAYOUTS or result not in {"approved","accepted","rejected","cancelled","applied"}:
                raise ValueError("判定できない試験結果です。")
            evidence[name][(lang,width)][result] += 1
        print(f"  {len(events)}",flush=True)

    records = []
    missing = []
    for name,group in tools.items():
        if name in ("tool_search","tool_call"):
            records.append(dict(group=group,name=name,layer="stdio",passed=True,
                                test=test,invalidArguments=True))
            continue
        result = evidence[name]
        ok = {(lang,width) for (lang,width),counts in result.items() if
              (counts["approved"] or counts["accepted"]) and (counts["cancelled"] or counts["rejected"]) and
              (not counts["approved"] or counts["cancelled"]) and (name not in PROJECT or counts["applied"])}
        if LAYOUTS != ok:
            missing.append(name)
        records.append(dict(group=group,name=name,layer="webFixture",passed=LAYOUTS==ok,
                            events={f"{lang}-{width}":dict(counts) for (lang,width),counts in sorted(result.items())}))
    report = dict(areas=len(source), required=len(tools), missing=missing, cases=records)
    with args.output.open("x",encoding="utf8") as file:
        json.dump(report,file,ensure_ascii=False,indent=2)
        file.write("\n")
    print(len(source),"領域・取り次ぎ込み",len(tools),"件、未確認",len(missing),", ".join(missing))
    if missing:
        raise SystemExit(1)


if __name__=="__main__":
    main()
