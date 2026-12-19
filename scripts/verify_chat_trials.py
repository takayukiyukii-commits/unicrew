"""同条件のテスト実行を対にする。会話本文やパス、認証情報は記録しない。"""
import json
import statistics
import sys
from collections import defaultdict
from pathlib import Path

CONDITIONS = ("scenario", "model", "effort", "workspaceHash", "permissions", "fixtureHash")
APPS = ("t3", "unicrew")
COUNTS = ("mistakes", "interventions", "elapsedMs")
TOKENS = ("input", "output", "cacheRead", "cacheWrite")


def number(value, field):
    if type(value) is not int or value < 0:
        raise ValueError(field)
    return value


def compare(records):
    groups = defaultdict(dict)
    for row in records:
        conditions = tuple(row[key] for key in CONDITIONS)
        if not all(type(value) is str and value.strip() for value in conditions):
            raise ValueError("比較条件が空です")
        trial = number(row["trial"], "trial")
        app = row["app"]
        key = (trial, app)
        group = groups[conditions]
        if app not in APPS or key in group:
            raise ValueError("アプリ名か試行番号が不正です")
        if row["usageComplete"] is not True:
            raise ValueError("子や補助を含めて計測してください")
        totals = {field: number(row[field], field) for field in COUNTS}
        if not totals["elapsedMs"]:
            raise ValueError("elapsedMs")
        for field in ("completed", "correct", "recovered"):
            if type(row[field]) is not bool and not (field == "recovered" and row[field] is None):
                raise ValueError(field)
            totals[field] = row[field]
        # キャッシュ分は input から除いた個別計数。親の集計済み値と子の値を二重計上しない。
        for field in TOKENS:
            totals[field] = 0
        seen = set()
        if not isinstance(row["calls"], list) or not row["calls"]:
            raise ValueError("呼び出し記録がありません")
        roles = set()
        for call in row["calls"]:
            if not isinstance(call["id"], str) or not call["id"].strip() or call["id"] in seen:
                raise ValueError("呼び出し番号が空または重複しています")
            seen.add(call["id"])
            if call["role"] not in ("parent", "child", "helper"):
                raise ValueError("role")
            roles.add(call["role"])
            for field in TOKENS:
                totals[field] += number(call[field], field)
        if "parent" not in roles:
            raise ValueError("親の使用量がありません")
        totals["totalTokens"] = sum(totals[field] for field in TOKENS)
        group[key] = totals
    if not groups:
        raise ValueError("比較記録がありません")
    for conditions, group in groups.items():
        trials = {key[0] for key in group}
        if len(trials) < 2 or len(group) != 2 * len(trials):
            raise ValueError("同じ条件で両アプリを各2回以上実行してください")
        if any((group[i, "t3"]["recovered"] is None) != (group[i, "unicrew"]["recovered"] is None) for i in trials):
            raise ValueError("復旧試験の有無が異なります")
        result = dict(zip(CONDITIONS, conditions))
        for app in APPS:
            rows = [group[i, app] for i in trials]
            recovery = [row["recovered"] for row in rows if row["recovered"] is not None]
            result[app] = {
                "trials": len(rows),
                "completionRate": statistics.mean(row["completed"] for row in rows),
                "accuracy": statistics.mean(row["correct"] for row in rows),
                "recoveryRate": statistics.mean(recovery) if recovery else None,
                "medianMs": statistics.median(row["elapsedMs"] for row in rows),
                **{key: sum(row[key] for row in rows) for key in (*COUNTS, *TOKENS, "totalTokens")},
            }
        yield result


if __name__ == "__main__":
    data = Path(sys.argv[1]).read_text(encoding="utf-8-sig").splitlines()
    print(json.dumps(list(compare(json.loads(line) for line in data if line.strip())), indent=2))
