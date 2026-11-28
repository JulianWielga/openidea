import { tags as t, type styleTags } from "@lezer/highlight";
import { customTag } from "./highlight";

/**
 * @lezer/javascript styles `.` as a deref operator, but not `?.`; it tags `this` as `self` (Python's
 * `self` colour) and `super` as an atom, which WebStorm colours as keywords. A JSX component is a
 * custom tag; the grammar's own rules for intrinsic elements and attribute names are more specific.
 */
export const JS_TAGS: Parameters<typeof styleTags>[0] = {
  "?.": t.derefOperator,
  "this super": t.keyword,
  "JSXIdentifier JSXNameSpacedName": customTag,
};
