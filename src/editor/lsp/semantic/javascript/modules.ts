/**
 * WebStorm's Global variable is a variable a module exports: a module-level variable it keeps to
 * itself is coloured as a local, while its functions stay Global functions. tsserver tells neither
 * apart (it marks only names inside functions `local`), so the parse tree finds them.
 *
 * Rules: a file with no `import` or `export` is a script, whose top-level names stay globals. A module
 * exports `export const` / `export function` declarations, the local names of `export { a, b as c }`
 * and `export default a`; `export { a } from "./b"` re-exports another module's names.
 */
import type { SyntaxNode, Tree } from "@lezer/common";
import type { Text } from "@codemirror/state";

interface ModuleScope {
  /** Names declared at the top level and not exported; empty in a script. */
  unexported: ReadonlySet<string>;
}

const DECLARATIONS = new Set(["VariableDeclaration", "FunctionDeclaration"]);
/** Destructuring: `const { a, b: [c] } = …` binds `a` and `c`. */
const PATTERNS = new Set(["ObjectPattern", "ArrayPattern", "PatternProperty"]);

const scopes = new WeakMap<Tree, ModuleScope>();

const text = (doc: Text, node: SyntaxNode) => doc.sliceString(node.from, node.to);

/** Names a declaration binds, not those inside its values (`const f = (x) => x` binds `f` only). */
function declaredNames(declaration: SyntaxNode, doc: Text, out: Set<string>): void {
  for (let child = declaration.firstChild; child; child = child.nextSibling) {
    if (child.name === "VariableDefinition") out.add(text(doc, child));
    else if (PATTERNS.has(child.name)) declaredNames(child, doc, out);
  }
}

/** The local names an export declaration exports. */
function exportedNames(node: SyntaxNode, doc: Text, out: Set<string>): void {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (DECLARATIONS.has(child.name)) declaredNames(child, doc, out);
    // `export default a`
    else if (child.name === "VariableName") out.add(text(doc, child));
    // `export { a, b as c }`: `a` and `b`, not `c`.
    else if (child.name === "ExportGroup")
      for (let name = child.firstChild; name; name = name.nextSibling)
        if (name.name === "VariableName" && name.prevSibling?.name !== "as") out.add(text(doc, name));
  }
}

export function moduleScope(tree: Tree, doc: Text): ModuleScope {
  const cached = scopes.get(tree);
  if (cached) return cached;
  const declared = new Set<string>();
  const exported = new Set<string>();
  let module = false;
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.name === "ImportDeclaration") module = true;
    else if (node.name === "ExportDeclaration") {
      module = true;
      if (!node.getChild("String")) exportedNames(node, doc, exported);
    } else if (DECLARATIONS.has(node.name)) declaredNames(node, doc, declared);
  }
  const scope: ModuleScope = {
    unexported: module ? new Set([...declared].filter((name) => !exported.has(name))) : new Set(),
  };
  scopes.set(tree, scope);
  return scope;
}
