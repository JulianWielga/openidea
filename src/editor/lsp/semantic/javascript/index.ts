/**
 * JavaScript and TypeScript (tsserver), coloured as WebStorm does: a decorator's
 * whole name (`@Component`, `@Outer.Inner`) is a decorator, not the class or
 * function the server reports; a variable or function without tsserver's `local`
 * modifier is a module-level global, unless the module keeps the variable to itself
 * (`./modules`); methods are instance or static methods; the standard library's names
 * are styled like any others; primitive types are keywords.
 */
import { Tree, TreeBuffer, type NodeSet, type SyntaxNode } from "@lezer/common";
import type { Text } from "@codemirror/state";
import { registerLanguageSemantics, type LanguageSemantics, type SemanticRange } from "../languages";
import { importRanges, moduleScope } from "./modules";

const typeIds = new WeakMap<NodeSet, Map<string, number>>();

function typeId(set: NodeSet, name: string): number {
  let ids = typeIds.get(set);
  if (!ids) typeIds.set(set, (ids = new Map()));
  let id = ids.get(name);
  if (id === undefined) ids.set(name, (id = set.types.find((t) => t.name === name)?.id ?? -1));
  return id;
}

/** `[from, to, from, to, …]` of the nodes a scan keeps in a subtree, relative to its start. */
type Spans = readonly number[];

const NO_SPANS: Spans = [];

/**
 * The `name` nodes in `node` (which starts at `offset`) that `keep` accepts. Each subtree's result is
 * kept in `cache`: an incremental parse keeps most of the old tree's nodes as they are, so after an
 * edit only the nodes on the changed path are scanned again, not the whole file.
 */
function scanNodes(
  node: Tree | TreeBuffer,
  offset: number,
  name: string,
  cache: WeakMap<Tree | TreeBuffer, Spans>,
  keep: (from: number, to: number) => boolean,
  probe?: { visited: number },
): Spans {
  const cached = cache.get(node);
  if (cached) return cached;
  if (probe) probe.visited++;
  const spans: number[] = [];
  if (node instanceof Tree) {
    if (node.type.name === name && keep(offset, offset + node.length)) spans.push(0, node.length);
    for (let i = 0; i < node.children.length; i++) {
      const at = node.positions[i]!;
      for (const position of scanNodes(node.children[i]!, offset + at, name, cache, keep, probe))
        spans.push(at + position);
    }
  } else {
    // [type, from, to, end of children] per node; `from` and `to` are relative to the buffer.
    const type = typeId(node.set, name);
    if (type >= 0)
      for (let i = 0; i < node.buffer.length; i += 4) {
        const from = node.buffer[i + 1]!,
          to = node.buffer[i + 2]!;
        if (node.buffer[i] === type && keep(offset + from, offset + to)) spans.push(from, to);
      }
  }
  const result = spans.length ? spans : NO_SPANS;
  cache.set(node, result);
  return result;
}

const decoratorSpans = new WeakMap<Tree | TreeBuffer, Spans>();

/**
 * The names of decorators, left of their arguments: `@A`, `@a.B`, `@A()`, `@a.B<T>()`.
 * `probe` counts the tree nodes looked at (tests).
 */
export function decoratorRanges(tree: Tree, probe?: { visited: number }): SemanticRange[] {
  const spans = scanNodes(tree, 0, "Decorator", decoratorSpans, () => true, probe);
  const out: SemanticRange[] = [];
  for (let i = 0; i < spans.length; i += 2) {
    const from = spans[i]!;
    // The innermost node starting there is the `@` token.
    let decorator: SyntaxNode | null = tree.resolve(from, 1);
    while (decorator && decorator.name !== "Decorator") decorator = decorator.parent;
    if (!decorator) continue;
    // The node after `@`.
    let head = decorator.firstChild?.nextSibling ?? null;
    while (head) {
      if (head.name === "CallExpression") head = head.firstChild;
      else if (head.name === "MemberExpression") {
        const name = head.lastChild;
        if (name?.name === "PropertyName")
          out.push({ from: name.from, to: name.to, className: "cm-sem-annotation", source: "syntax" });
        head = head.firstChild;
      } else {
        if (head.name === "VariableName")
          out.push({ from: head.from, to: head.to, className: "cm-sem-annotation", source: "syntax" });
        head = null;
      }
    }
  }
  return out;
}

const TYPE_KIND_CLASS: Record<string, string> = {
  interface: "cm-sem-js-interface",
  type: "cm-sem-js-type-alias",
  typeParameter: "cm-sem-js-type-parameter",
};

/** TypeScript's primitive types, which WebStorm colours as keywords; the grammar parses them as type names. */
const PRIMITIVE_TYPES = new Set([
  "any",
  "unknown",
  "never",
  "string",
  "number",
  "boolean",
  "bigint",
  "symbol",
  "object",
  "undefined",
]);

const primitiveTypeSpans = new WeakMap<Tree | TreeBuffer, Spans>();

/** The primitive type names in `tree`; `probe` counts the tree nodes looked at (tests). */
export function primitiveTypeRanges(tree: Tree, doc: Text, probe?: { visited: number }): SemanticRange[] {
  const keep = (from: number, to: number) => PRIMITIVE_TYPES.has(doc.sliceString(from, to));
  const spans = scanNodes(tree, 0, "TypeName", primitiveTypeSpans, keep, probe);
  const out: SemanticRange[] = [];
  for (let i = 0; i < spans.length; i += 2)
    out.push({ from: spans[i]!, to: spans[i + 1]!, className: "cm-sem-keyword", source: "syntax" });
  return out;
}

const javascriptSemantics: LanguageSemantics = {
  syntaxRanges: (tree, doc) => [...decoratorRanges(tree), ...primitiveTypeRanges(tree, doc)],
  derivedRanges: importRanges,
  tokenClasses({ type, modifiers, classes, marksLocals, from, to, doc, tree }) {
    // WebStorm styles the standard library's names (`Math`, `floor`, `Map`) like any others.
    const builtin = classes.indexOf("cm-sem-builtin");
    if (builtin >= 0) classes.splice(builtin, 1);
    // WebStorm's Instance / Static member function: a method's declaration and its calls.
    if (type === "method" || type === "member")
      classes.push(modifiers.includes("static") ? "cm-sem-js-static-method" : "cm-sem-js-instance-method");
    // TypeScript's interfaces, type aliases (tsserver's `type`) and type parameters.
    if (Object.hasOwn(TYPE_KIND_CLASS, type)) classes.push(TYPE_KIND_CLASS[type]!);
    const name = doc.sliceString(from, to);
    const scope = tree && moduleScope(tree, doc);
    // A constant holding a function (tsserver's `readonly` function) is a variable, unless the file
    // declares it as a function expression (`const f = () => …`).
    const variable =
      type === "variable" || (type === "function" && modifiers.includes("readonly") && !scope?.functions.has(name));
    const fn = classes.indexOf("cm-sem-function");
    if (variable && fn >= 0) classes.splice(fn, 1);
    if (!marksLocals || modifiers.includes("local")) return;
    // A module's unexported variables are locals; its functions stay global functions.
    if (variable && !classes.includes("cm-sem-constant") && !scope?.unexported.has(name)) classes.push("cm-sem-global");
    else if (type === "function" && !variable) classes.push("cm-sem-global-function");
  },
};

registerLanguageSemantics(["javascript", "javascriptreact", "typescript", "typescriptreact"], javascriptSemantics);
