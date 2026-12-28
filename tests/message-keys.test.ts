// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import common from "../lib/messages/ja/common.json";

// lib/i18n の t は common の棚だけを引く。chat の棚にある名前を渡すと、名前がそのまま画面に出る
// （型では止まらない）。画面側の t（useOfficeT など）は型が見るので、ここでは対象にしない。
const root = path.resolve(__dirname, "..");
const i18n = path.join(root, "lib", "i18n");

/** import した t をそのまま呼んでいる所の名前。途中で別の t に付け替えている所は数えない */
function keys(file: string, text: string): { key: string; line: number; prefix: boolean }[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const names = new Set<string>();
  for (const row of source.statements) {
    if (!ts.isImportDeclaration(row) || !ts.isStringLiteral(row.moduleSpecifier)) continue;
    const from = row.moduleSpecifier.text;
    const target = from.startsWith("@/") ? path.join(root, from.slice(2)) : from.startsWith(".") ? path.resolve(path.dirname(file), from) : "";
    const list = row.importClause?.namedBindings;
    if (target !== i18n || !list || !ts.isNamedImports(list)) continue;
    for (const one of list.elements) if ((one.propertyName ?? one.name).text === "t") names.add(one.name.text);
  }
  if (!names.size) return [];
  const binds = (name: ts.BindingName, want: string): boolean => ts.isIdentifier(name)
    ? name.text === want : name.elements.some(e => ts.isBindingElement(e) && binds(e.name, want));
  const shadowed = (from: ts.Node, want: string): boolean => {
    for (let at: ts.Node | undefined = from.parent; at; at = at.parent) {
      if (ts.isFunctionLike(at) && at.parameters.some(p => binds(p.name, want))) return true;
      if (ts.isBlock(at) && at.statements.some(s => ts.isVariableStatement(s) && s.declarationList.declarations.some(d => binds(d.name, want)))) return true;
    }
    return false;
  };
  const found: { key: string; line: number; prefix: boolean }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && names.has(node.expression.text) && !shadowed(node, node.expression.text)) {
      const add = (value: ts.Node | undefined) => {
        if (!value) return;
        if (ts.isConditionalExpression(value)) { add(value.whenTrue); add(value.whenFalse); return; }
        const line = source.getLineAndCharacterOfPosition(value.getStart()).line + 1;
        if (ts.isStringLiteralLike(value)) found.push({ key: value.text, line, prefix: false });
        else if (ts.isTemplateExpression(value)) found.push({ key: value.head.text, line, prefix: true });
        else if (ts.isBinaryExpression(value) && ts.isStringLiteralLike(value.left)) found.push({ key: value.left.text, line, prefix: true });
      };
      add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}
const missing = (file: string, text: string) => keys(file, text)
  .filter(k => k.prefix ? !Object.keys(common).some(name => name.startsWith(k.key)) : !(k.key in common))
  .map(k => `${path.relative(root, file).replaceAll("\\", "/")}:${k.line} ${k.key}`);

it("棚に無い名前を渡している所を見つける（検査の毒味）", () => {
  const file = path.join(root, "lib", "sample.ts");
  const head = 'import { t } from "./i18n";\n';
  expect(missing(file, head + 't("project.new"); t(`auto.level.${1}`); t(on ? "devices.you" : "no.such")')).toEqual([
    "lib/sample.ts:2 project.new", "lib/sample.ts:2 auto.level.", "lib/sample.ts:2 no.such"]);
  expect(missing(file, head + 't("devices.you"); function f(t: (key: string) => string) { return t("project.new") }')).toEqual([]);
  expect(missing(file, 'const t = (key: string) => key; t("project.new")')).toEqual([]);
});
it("lib/i18n の t に渡す名前は、全部 common の棚にある", () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const row of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, row.name);
      if (row.isDirectory()) { if (row.name !== "node_modules") walk(at); }
      else if (/\.tsx?$/.test(row.name) && !/\.(test|d)\.tsx?$/.test(row.name)) files.push(at);
    }
  };
  for (const dir of ["app", "components", "lib"]) walk(path.join(root, dir));
  expect(files.length).toBeGreaterThan(300);
  expect(files.flatMap(file => missing(file, fs.readFileSync(file, "utf8")))).toEqual([]);
});
