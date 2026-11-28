import { describe, expect, it } from "vitest";
import { Text } from "@codemirror/state";
import { typescriptLanguage } from "@codemirror/lang-javascript";
import { moduleScope } from "./modules";

function scope(lines: string[]) {
  const doc = Text.of(lines);
  return moduleScope(typescriptLanguage.parser.parse(doc.toString()), doc);
}

describe("JavaScript and TypeScript module scope", () => {
  it("keeps the top-level names a module does not export", () => {
    const { unexported } = scope([
      'import { x } from "./x";',
      "const kept = 1, { a, b: [c] } = o, f = (param) => param;",
      "function helper() {}",
      "export const SHOWN = 1;",
      "export function run() {}",
      "const listed = 1, renamed = 2, fallback = 3;",
      "export { listed, renamed as alias };",
      "export default fallback;",
    ]);
    expect([...unexported].sort()).toEqual(["a", "c", "f", "helper", "kept"]);
  });

  it("has no unexported names in a script, nor counts another module's re-exported ones", () => {
    expect([...scope(["const total = 1;", "function run() {}"]).unexported]).toEqual([]);
    expect([...scope(['export { total } from "./total";', "const total = 1;"]).unexported]).toEqual(["total"]);
  });
});
