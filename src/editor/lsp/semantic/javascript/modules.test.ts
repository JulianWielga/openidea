import { describe, expect, it } from "vitest";
import { Text } from "@codemirror/state";
import { typescriptLanguage } from "@codemirror/lang-javascript";
import type { SemanticRange } from "../languages";
import { importRanges, moduleScope } from "./modules";

function scope(lines: string[]) {
  const doc = Text.of(lines);
  return moduleScope(typescriptLanguage.parser.parse(doc.toString()), doc);
}

/** `name class` of every import name, given the server's ranges as `[line, word, className]`. */
function imports(lines: string[], server: Array<[number, string, string]>) {
  const doc = Text.of(lines);
  const ranges: SemanticRange[] = server.map(([line, word, className]) => {
    const from = doc.line(line + 1).from + lines[line]!.indexOf(word);
    return { from, to: from + word.length, className };
  });
  return importRanges(typescriptLanguage.parser.parse(doc.toString()), doc, ranges).map(
    (r) => `${doc.sliceString(r.from, r.to)} ${r.className}`,
  );
}

describe("JavaScript and TypeScript module scope", () => {
  it("keeps the top-level names a module does not export, and the constants holding functions", () => {
    const { unexported, functions } = scope([
      'import { x } from "./x";',
      "const kept = 1, { a, b: [c] } = o, f = (param) => param, g: G = function () {}, h = make();",
      "function helper() {}",
      "export const SHOWN = 1, run = async () => 1;",
      "export function start() {}",
      "const listed = 1, renamed = 2, fallback = 3;",
      "export { listed, renamed as alias };",
      "export default fallback;",
    ]);
    expect([...unexported].sort()).toEqual(["a", "c", "f", "g", "h", "helper", "kept"]);
    // Constants holding a function expression.
    expect([...functions].sort()).toEqual(["f", "g", "run"]);
  });

  it("has no unexported names in a script, nor counts another module's re-exported ones", () => {
    expect([...scope(["const total = 1;", "function run() {}"]).unexported]).toEqual([]);
    expect([...scope(['export { total } from "./total";', "const total = 1;"]).unexported]).toEqual(["total"]);
  });

  it("colours an import name like its first use, and leaves an unused one plain", () => {
    const lines = [
      'import Button, { forwardRef, LIMIT, unused } from "react";',
      'import * as path from "path";',
      "const a = forwardRef(LIMIT, forwardRef, path.join, Button);",
    ];
    expect(
      imports(lines, [
        [2, "forwardRef", "cm-sem-function cm-sem-global-function"],
        [2, "LIMIT", "cm-sem-global"],
        [2, "path", "cm-sem-namespace"],
        [2, "Button", "cm-sem-function"],
      ]),
    ).toEqual([
      "Button cm-sem-function",
      "forwardRef cm-sem-function cm-sem-global-function",
      "LIMIT cm-sem-global",
      "path cm-sem-namespace",
    ]);
  });
});
