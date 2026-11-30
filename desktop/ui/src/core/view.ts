// bitcadence.view/1: a closed set of components bound to a plugin's status document by metric name or
// JSON Pointer (RFC 6901). Nothing here evaluates expressions, loads code or produces markup: the result is
// plain strings for React to render. Input is untrusted, so anything unexpected becomes a reason, never a throw.

export const COMPONENT_TYPES = ["heading", "text", "badge", "metric", "table", "action"] as const;
export type ComponentType = (typeof COMPONENT_TYPES)[number];

export type ViewNode =
  | { kind: "heading"; label: string }
  | { kind: "text" | "badge" | "metric"; label: string; value: string | null }
  | { kind: "table"; label: string; columns: string[]; rows: string[][]; hidden: number }
  | { kind: "action"; label: string; action: string };

export type BuiltView = { ok: true; title: string; nodes: ViewNode[] } | { ok: false; reason: string };

export const MAX_COMPONENTS = 64;
export const MAX_ROWS = 100;
export const MAX_COLUMNS = 8;
export const MAX_CELL = 500;
const MAX_LABEL = 1024;
const NAME = /^[a-z][a-z0-9-]{0,63}$/;
const POINTER = /^(\/([^~/\u0000]|~0|~1)*)+$/;
const INDEX = /^(0|[1-9][0-9]{0,8})$/;

type Record_ = Record<string, unknown>;

export const isRecord = (value: unknown): value is Record_ =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const onlyKeys = (value: Record_, allowed: readonly string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));

/** Follows own properties and array indexes only. A missing step is `undefined`. */
export function resolvePointer(document: unknown, pointer: string): unknown {
  let current = document;
  for (const raw of pointer.split("/").slice(1)) {
    const token = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(current)) {
      if (!INDEX.test(token)) return undefined;
      current = current[Number(token)];
    } else if (isRecord(current) && Object.hasOwn(current, token)) {
      current = current[token];
    } else {
      return undefined;
    }
  }
  return current;
}

/** A metric name is shorthand for its pointer. */
export const bindingPointer = (field: string) => (field.startsWith("/") ? field : `/metrics/${field}`);

const clip = (text: string) => (text.length > MAX_CELL ? `${text.slice(0, MAX_CELL)}…` : text);

/** One value as text. Nested structures are not expanded. */
function scalar(value: unknown): string | null {
  if (typeof value === "string") return clip(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return value === undefined || value === null ? null : "(more than one value)";
}

const cell = (value: unknown) => scalar(value) ?? "—";

function columnsOf(records: Record_[]): string[] {
  const columns = new Set<string>();
  for (const record of records) {
    for (const key of Object.keys(record)) {
      if (columns.size < MAX_COLUMNS) columns.add(key);
    }
  }
  return [...columns];
}

const fields = (record: Record_, columns: string[]) =>
  columns.map((column) => cell(Object.hasOwn(record, column) ? record[column] : undefined));

function table(label: string, value: unknown): ViewNode {
  const empty: ViewNode = { kind: "table", label, columns: [], rows: [], hidden: 0 };
  if (Array.isArray(value)) {
    const shown: unknown[] = value.slice(0, MAX_ROWS);
    const hidden = value.length - shown.length;
    if (shown.length && shown.every(isRecord)) {
      const columns = columnsOf(shown);
      return { kind: "table", label, columns: columns.map(clip), rows: shown.map((row) => fields(row, columns)), hidden };
    }
    return shown.length ? { kind: "table", label, columns: ["Value"], rows: shown.map((row) => [cell(row)]), hidden } : empty;
  }
  if (!isRecord(value)) return empty;
  const keys = Object.keys(value);
  const shown = keys.slice(0, MAX_ROWS);
  const hidden = keys.length - shown.length;
  if (!shown.length) return empty;
  const records = shown.map((key) => value[key]);
  if (records.every(isRecord)) {
    const columns = columnsOf(records).slice(0, MAX_COLUMNS - 1);
    const rows = shown.map((key, index) => [clip(key), ...fields(records[index] as Record_, columns)]);
    return { kind: "table", label, columns: ["Name", ...columns.map(clip)], rows, hidden };
  }
  return { kind: "table", label, columns: ["Name", "Value"], rows: shown.map((key) => [clip(key), cell(value[key])]), hidden };
}

function build(view: unknown, status: unknown, actions: readonly string[]): BuiltView {
  const fail = (reason: string): BuiltView => ({ ok: false, reason });
  if (!isRecord(view)) return fail("The view is not an object.");
  if (view.schema !== "bitcadence.view/1") return fail("The view is not bitcadence.view/1.");
  if (!onlyKeys(view, ["schema", "title", "components"])) return fail("The view has an unknown property.");
  const { title, components } = view;
  if (typeof title !== "string" || title.length > MAX_LABEL) return fail("The view title is missing or too long.");
  if (!Array.isArray(components) || components.length > MAX_COMPONENTS) {
    return fail("The view components are missing or too many.");
  }
  const nodes: ViewNode[] = [];
  for (const [index, component] of components.entries()) {
    const at = `Component ${index + 1}`;
    if (!isRecord(component) || !onlyKeys(component, ["type", "label", "field", "action"])) {
      return fail(`${at} is not a known component.`);
    }
    const { type, label, field, action } = component;
    if (!COMPONENT_TYPES.includes(type as ComponentType)) return fail(`${at} has an unknown type.`);
    if (typeof label !== "string" || label.length > MAX_LABEL) return fail(`${at} has no usable label.`);
    const bound = field !== undefined && field !== null;
    if (bound && (typeof field !== "string" || field.length > 256 || !(NAME.test(field) || POINTER.test(field)))) {
      return fail(`${at} has a binding that is not a name or a JSON Pointer.`);
    }
    if (action !== undefined && action !== null && (typeof action !== "string" || !NAME.test(action))) {
      return fail(`${at} has an invalid action name.`);
    }
    const value = bound ? resolvePointer(status, bindingPointer(field as string)) : undefined;
    if (type === "heading") nodes.push({ kind: "heading", label });
    else if (type === "table") nodes.push(table(label, value));
    else if (type === "action") {
      if (typeof action !== "string" || !actions.includes(action)) {
        return fail(`${at} names an action this plugin does not declare.`);
      }
      nodes.push({ kind: "action", label, action });
    } else nodes.push({ kind: type as "text" | "badge" | "metric", label, value: scalar(value) });
  }
  return { ok: true, title, nodes };
}

export function buildView(view: unknown, status: unknown, actions: readonly string[]): BuiltView {
  try {
    return build(view, status, actions);
  } catch {
    return { ok: false, reason: "The view could not be read." };
  }
}
