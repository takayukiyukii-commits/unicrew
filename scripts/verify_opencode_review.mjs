// 製品と同じく、起動ごとに作る一時フォルダの外には印も設定も書かない。
import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

async function start(t, readonly) {
  const root = mkdtempSync(join(tmpdir(), "unicrew-review-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "review.mjs");
  copyFileSync(new URL("../src-tauri/src/providers/opencode/review.mjs", import.meta.url), file);
  if (readonly) writeFileSync(join(root, "readonly"), "1");
  const { UnicrewReview } = await import(pathToFileURL(file).href);
  return { apply: (await UnicrewReview()).config, ready: join(root, "applied") };
}

test("個別禁止は残し、アプリの許可なしにできる操作だけを減らす", async (t) => {
  const { apply, ready } = await start(t);
  const settings = {
    model: "qa/one",
    permission: { edit: { "*": "allow", "internal/*": "deny" }, read: "allow", bash: "deny" },
    agent: { build: { permission: { webfetch: "allow", bash: { "*": "deny" } } }, plan: {} },
  };
  assert.equal(existsSync(ready), false);
  await apply(settings);
  assert.equal(readFileSync(ready, "utf8"), "1");
  assert.deepEqual(settings.permission, {
    "*": "ask", edit: { "*": "ask", "internal/*": "deny" }, read: "ask", bash: "deny",
  });
  assert.deepEqual(settings.agent.build.permission, { webfetch: "ask", bash: { "*": "deny" } });
  assert.deepEqual(settings.agent.plan, {});
  assert.equal(settings.model, "qa/one");
});

test("計画では、変える道具を後ろの包括規則より優先して外す", async (t) => {
  const { apply } = await start(t, true);
  for (const permission of [undefined, "allow", { edit: "allow", bash: { "*": "allow" }, "*": "allow", read: "deny" }]) {
    const settings = { permission, agent: { build: { permission: { edit: "allow" } } } };
    await apply(settings);
    const rules = Object.entries(settings.permission), all = rules.findIndex(([name]) => name === "*");
    for (const name of ["edit", "bash", "task", "external_directory"]) {
      const at = rules.findIndex(([key]) => key === name);
      assert.ok(at > all && rules[at][1] === "deny", name);
    }
    if (permission?.read) assert.equal(settings.permission.read, "deny");
    else assert.equal(settings.permission.read, undefined);
    assert.equal(settings.agent.build.permission.edit, "ask");
  }
});

test("既定の禁止と末尾の規則の優先順を変えない", async (t) => {
  const { apply } = await start(t);
  for (const [permission, expected] of [
    [undefined, { "*": "ask" }], ["deny", { "*": "deny" }], ["allow", { "*": "ask" }],
    [{ edit: "allow", "*": "deny" }, { edit: "ask", "*": "deny" }],
    [{ "*": { "tmp/*": "allow", "private/*": "deny" } }, { "*": { "*": "ask", "tmp/*": "ask", "private/*": "deny" } }],
  ]) {
    const settings = { permission };
    await apply(settings);
    assert.equal(JSON.stringify(settings.permission), JSON.stringify(expected));
  }
});

test("読み直した規則が未対応なら、前の成功の印を無効にする", async (t) => {
  const { apply, ready } = await start(t);
  for (const request of [
    { permission: { edit: "unrecognized" } }, { agent: { custom: { permission: null } } },
    { permission: false }, { permission: [] },
  ]) {
    await apply({});
    assert.equal(existsSync(ready), true);
    await assert.rejects(apply(request));
    assert.equal(existsSync(ready), false);
  }
});
