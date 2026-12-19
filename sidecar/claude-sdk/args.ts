// UNICREW が Claude Code の CLI 用に組んだ引数を、Agent SDK の query() の設定に直す。
// Rust 側（src-tauri/src/providers/claude.rs）の引数の組み立てを1か所のまま使い、
// SDK と CLI の切り替えで指定がずれないようにする。知らない形は推測せずに止める。

export type Translated = {
  resume?: string;
  appendFile?: string;
  append?: string;
  permissionMode?: "default" | "acceptEdits" | "plan";
  allowedTools?: string[];
  promptSuggestions?: true;
  /** --permission-prompt-tool stdio が付いていた＝許可を画面に回す */
  ask: boolean;
  extraArgs: Record<string, string | null>;
};

// SDK が自分で付ける引数。同じものを extraArgs に重ねない。
const IMPLIED = new Set(["-p", "--print", "--verbose"]);
const STREAM = new Set(["--output-format", "--input-format"]);
const FLAG = /^--[a-zA-Z][a-zA-Z0-9-]*$/;
// 値を必ず取る旗。値が「-」で始まっても（箇条書きの指示など）次の語を値として読む。
const VALUED = new Set(["--output-format", "--input-format", "--resume", "--append-system-prompt-file",
  "--append-system-prompt", "--permission-mode", "--allowedTools", "--permission-prompt-tool", "--model",
  "--effort", "--autocompact", "--settings", "--mcp-config"]);

export function translate(argv: readonly string[]): Translated {
  const out: Translated = { ask: false, extraArgs: {} };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (IMPLIED.has(token)) continue;
    const eq = token.startsWith("--") ? token.indexOf("=") : -1;
    const name = eq > 0 ? token.slice(0, eq) : token;
    if (!FLAG.test(name)) throw new Error("ARGS_UNKNOWN");
    let value: string | null = null;
    if (eq > 0) value = token.slice(eq + 1);
    else if (i + 1 < argv.length && (VALUED.has(name) || !argv[i + 1].startsWith("-"))) value = argv[++i];
    const need = () => {
      if (value === null || value === "") throw new Error("ARGS_UNKNOWN");
      return value;
    };
    switch (name) {
      case "--output-format":
      case "--input-format":
        if (need() !== "stream-json" || !STREAM.has(name)) throw new Error("ARGS_UNKNOWN");
        break;
      case "--resume": out.resume = need(); break;
      case "--append-system-prompt-file": out.appendFile = need(); break;
      case "--append-system-prompt": out.append = need(); break;
      case "--permission-mode": {
        const mode = need();
        if (mode !== "default" && mode !== "acceptEdits" && mode !== "plan") throw new Error("ARGS_UNKNOWN");
        out.permissionMode = mode;
        break;
      }
      case "--allowedTools": out.allowedTools = need().split(",").filter(Boolean); break;
      case "--prompt-suggestions":
        if (need() !== "true" || out.promptSuggestions) throw new Error("ARGS_UNKNOWN");
        out.promptSuggestions = true;
        break;
      case "--permission-prompt-tool":
        if (need() !== "stdio") throw new Error("ARGS_UNKNOWN");
        out.ask = true;
        break;
      default: {
        const key = name.slice(2);
        if (Object.hasOwn(out.extraArgs, key)) throw new Error("ARGS_DUPLICATE");
        out.extraArgs[key] = value;
      }
    }
  }
  if (out.appendFile !== undefined && out.append !== undefined) throw new Error("ARGS_DUPLICATE");
  return out;
}

/** CLI の stream-json と同じ形の許可の返事を、SDK の PermissionResult に直す。 */
export function permissionResult(reply: unknown, input: Record<string, unknown>) {
  const body = reply && typeof reply === "object" ? reply as Record<string, unknown> : {};
  if (body.behavior === "allow") {
    const updatedInput = body.updatedInput && typeof body.updatedInput === "object" && !Array.isArray(body.updatedInput)
      ? body.updatedInput as Record<string, unknown> : input;
    return Array.isArray(body.updatedPermissions)
      ? { behavior: "allow" as const, updatedInput, updatedPermissions: body.updatedPermissions }
      : { behavior: "allow" as const, updatedInput };
  }
  return { behavior: "deny" as const, message: typeof body.message === "string" && body.message ? body.message : "Denied" };
}
