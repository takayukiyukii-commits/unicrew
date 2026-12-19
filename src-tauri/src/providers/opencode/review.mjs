// OpenCode の設定読み込み時だけ適用する。利用者・組織の禁止と並び順を保つ。
// アカウントや会話は扱わない。元の設定ファイルにも書き戻さない。
import { existsSync, rmSync, writeFileSync } from "node:fs";

function restrict(rule) {
  if (rule === "deny") return rule;
  if (rule === "allow" || rule === "ask") return "ask";
  if (!rule || typeof rule !== "object" || Array.isArray(rule)) throw Error("Unsupported permission rule");
  return Object.fromEntries(Object.entries(rule).map(([key, value]) => [key, restrict(value)]));
}

export const UnicrewReview = async () => ({
  config: async (config) => {
    const ready = new URL("./applied", import.meta.url);
    rmSync(ready, { force: true });
    const rules = restrict(config.permission === undefined ? {} : config.permission);
    // 個別の規則より前に既定の「聞く」を足す。既存の * があれば移動しない。
    if (typeof rules === "string") config.permission = { "*": rules };
    else if (!Object.hasOwn(rules, "*")) config.permission = { "*": "ask", ...rules };
    else {
      if (typeof rules["*"] === "object" && !Object.hasOwn(rules["*"], "*")) {
        rules["*"] = { "*": "ask", ...rules["*"] };
      }
      config.permission = rules;
    }
    if (existsSync(new URL("./readonly", import.meta.url))) {
      // 計画では、変える道具を最初から渡さない。途中で断ると、分析の途中で返事が終わってしまう。
      // 先に並ぶ規則や役割の設定で外れても、問い合わせの段階で UNICREW が断る。
      for (const name of ["edit", "bash", "task", "todowrite", "skill", "question", "external_directory"]) {
        delete config.permission[name];
        config.permission[name] = "deny";
      }
    }
    for (const item of Object.values(config.agent ?? {})) {
      // エージェントに新しい包括規則を足すと、全体の個別禁止を覆ってしまう。
      if (item?.permission !== undefined) item.permission = restrict(item.permission);
    }
    writeFileSync(ready, "1", { flag: "wx", mode: 0o600 });
  },
});
