/**
 * WebStorm's Global variable is a variable a module exports: a module-level variable it keeps to
 * itself is coloured as a local, while its functions stay Global functions. tsserver tells neither
 * apart (it marks only names inside functions `local`), so the parse tree finds them. tsserver also
 * sends no tokens for import declarations, where WebStorm colours each name as what it imports.
 *
 * Rules: a file with no `import` or `export` is a script, whose top-level names stay globals. A module
 * exports `export const` / `export function` declarations, the local names of `export { a, b as c }`
 * and `export default a`; `export { a } from "./b"` re-exports another module's names.
 *
 * Limit: an imported name takes the colour of its first use in the file, so a name the file only
 * imports stays plain, and a default import or a namespace is coloured like the value it is used as.
 * A constant holding a function is a function only when the file declares it (`functions`): tsserver
 * marks an imported `const f = () => …` the same as a library's callable object.
 */
import type { SyntaxNode, Tree } from "@lezer/common";
import type { Text } from "@codemirror/state";
import type { SemanticRange } from "../languages";

interface ModuleScope {
  /** Names declared at the top level and not exported; empty in a script. */
  unexported: ReadonlySet<string>;
  /** Top-level constants holding a function expression: `const f = () => …`, `const g = function () {}`. */
  functions: ReadonlySet<string>;
  /** The names import declarations bind. */
  imports: ReadonlyArray<{ from: number; to: number }>;
}

const DECLARATIONS = new Set(["VariableDeclaration", "FunctionDeclaration"]);
/** Destructuring: `const { a, b: [c] } = …` binds `a` and `c`. */
const PATTERNS = new Set(["ObjectPattern", "ArrayPattern", "PatternProperty"]);
const FUNCTION_EXPRESSIONS = new Set(["ArrowFunction", "FunctionExpression"]);

const scopes = new WeakMap<Tree, ModuleScope>();

const text = (doc: Text, node: SyntaxNode) => doc.sliceString(node.from, node.to);

/** Names a declaration binds, not those inside its values (`const f = (x) => x` binds `f` only). */
function declaredNames(declaration: SyntaxNode, doc: Text, out: Set<string>): void {
  for (let child = declaration.firstChild; child; child = child.nextSibling) {
    if (child.name === "VariableDefinition") out.add(text(doc, child));
    else if (PATTERNS.has(child.name)) declaredNames(child, doc, out);
  }
}

/** Names a variable declaration gives a function expression. */
function functionNames(declaration: SyntaxNode, doc: Text, out: Set<string>): void {
  for (const name of declaration.getChildren("VariableDefinition")) {
    let value = name.nextSibling;
    if (value?.name === "TypeAnnotation") value = value.nextSibling;
    if (value?.name === "Equals" && value.nextSibling && FUNCTION_EXPRESSIONS.has(value.nextSibling.name))
      out.add(text(doc, name));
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
  const functions = new Set<string>();
  const imports: Array<{ from: number; to: number }> = [];
  let module = false;
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.name === "ImportDeclaration") {
      module = true;
      for (const holder of [node, ...node.getChildren("ImportGroup")])
        for (const name of holder.getChildren("VariableDefinition")) imports.push({ from: name.from, to: name.to });
    } else if (node.name === "ExportDeclaration") {
      module = true;
      if (!node.getChild("String")) exportedNames(node, doc, exported);
      const declaration = node.getChild("VariableDeclaration");
      if (declaration) functionNames(declaration, doc, functions);
    } else if (DECLARATIONS.has(node.name)) {
      declaredNames(node, doc, declared);
      if (node.name === "VariableDeclaration") functionNames(node, doc, functions);
    }
  }
  const scope: ModuleScope = {
    unexported: module ? new Set([...declared].filter((name) => !exported.has(name))) : new Set(),
    functions,
    imports,
  };
  scopes.set(tree, scope);
  return scope;
}

/** The names of import declarations, with the classes of their first uses in the server's ranges. */
export function importRanges(tree: Tree, doc: Text, server: readonly SemanticRange[]): SemanticRange[] {
  const { imports } = moduleScope(tree, doc);
  if (!imports.length) return [];
  const names = new Set(imports.map(({ from, to }) => doc.sliceString(from, to)));
  const classes = new Map<string, string>();
  for (const r of server) {
    const name = doc.sliceString(r.from, r.to);
    if (!r.source && names.has(name) && !classes.has(name)) classes.set(name, r.className);
  }
  return imports.flatMap(({ from, to }) => {
    const className = classes.get(doc.sliceString(from, to));
    return className ? [{ from, to, className }] : [];
  });
}
