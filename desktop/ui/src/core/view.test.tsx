import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { PluginViews } from "../components/PluginView";
import type { Plugin, PluginClient } from "./plugins";
import { buildView, COMPONENT_TYPES, MAX_CELL, MAX_COLUMNS, MAX_COMPONENTS, MAX_ROWS, resolvePointer } from "./view";

const status = {
  schema: "bitcadence.status/1",
  health: "ok",
  metrics: { count: 1, label: "<img src=x onerror=alert(1)>" },
  needs_you: ["first", "second"],
  secrets: { example: { present: true, expires_at: 5 } },
};
const view = (components: unknown[]) => ({ schema: "bitcadence.view/1", title: "Example", components });
const nodes = (component: Record<string, unknown>, document: unknown = status) => {
  const built = buildView(view([component]), document, ["greet"]);
  if (!built.ok) throw new Error(built.reason);
  return built.nodes[0];
};

const plugin = (views: unknown, document: unknown = status): Plugin => ({
  id: "example-hello", state: "ready", paused_by_owner: false, error: null, trust: "a".repeat(64),
  candidate: null, actions: { greet: { dangerous: false, parameters: [{ name: "name", type: "string", choices: [] }] } },
  views, status: document, health: null,
});
const draw = (value: Plugin) =>
  renderToStaticMarkup(<PluginViews client={{} as PluginClient} plugin={value} ownerReady onDone={() => {}} />);

describe("bindings", () => {
  test("a metric name and its pointer resolve to the same value", () => {
    const expected = { kind: "metric", label: "Count", value: "1" };
    expect(nodes({ type: "metric", label: "Count", field: "count" })).toEqual(expected);
    expect(nodes({ type: "metric", label: "Count", field: "/metrics/count" })).toEqual(expected);
    expect(nodes({ type: "text", label: "Item", field: "/needs_you/1" })).toMatchObject({ value: "second" });
  });

  test("pointers follow only own properties and canonical indexes", () => {
    const document = { "a/b": { "c~d": 1 }, list: [1], "": 2 };
    expect(resolvePointer(document, "/a~1b/c~0d")).toBe(1);
    expect(resolvePointer(document, "/")).toBe(2);
    for (const pointer of ["/__proto__", "/constructor", "/list/length", "/list/01", "/list/-1", "/list/1", "/no/x"]) {
      expect(resolvePointer(document, pointer), pointer).toBeUndefined();
    }
  });

  test("expressions are rejected, not evaluated", () => {
    for (const field of ["metrics.count", "count + 1", "${count}", "/a~2", "", 7, ["/metrics"]]) {
      expect(buildView(view([{ type: "text", label: "x", field }]), status, []).ok, String(field)).toBe(false);
    }
  });

  test("tables read lists, maps and records", () => {
    expect(nodes({ type: "table", label: "Needs", field: "/needs_you" })).toMatchObject(
      { columns: ["Value"], rows: [["first"], ["second"]] });
    expect(nodes({ type: "table", label: "Secrets", field: "/secrets" })).toMatchObject(
      { columns: ["Name", "present", "expires_at"], rows: [["example", "true", "5"]] });
    expect(nodes({ type: "table", label: "None", field: "/missing" })).toMatchObject({ rows: [] });
  });

  test("large data is bounded", () => {
    const wide = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`k${index}`, "v".repeat(5_000)]));
    const built = nodes({ type: "table", label: "Big", field: "/big" }, { big: Array(500).fill(wide) });
    if (built.kind !== "table") throw new Error("not a table");
    expect(built.rows).toHaveLength(MAX_ROWS);
    expect(built.hidden).toBe(400);
    expect(built.columns).toHaveLength(MAX_COLUMNS);
    expect(built.rows[0][0]).toHaveLength(MAX_CELL + 1);
  });
});

describe("a malformed view", () => {
  const bad: [string, unknown][] = [
    ["null", null],
    ["a string", "<script>"],
    ["another schema", { ...view([]), schema: "bitcadence.view/2" }],
    ["an extra property", { ...view([]), script: "x" }],
    ["no components", { schema: "bitcadence.view/1", title: "x" }],
    ["too many components", view(Array(MAX_COMPONENTS + 1).fill({ type: "heading", label: "x" }))],
    ["an unknown component", view([{ type: "iframe", label: "x" }])],
    ["a component property", view([{ type: "text", label: "x", html: "<b>" }])],
    ["a numeric label", view([{ type: "text", label: 5 }])],
    ["an undeclared action", view([{ type: "action", label: "x", action: "erase" }])],
    ["an action without a name", view([{ type: "action", label: "x" }])],
  ];

  test.each(bad)("with %s draws an inline error card", (_, value) => {
    const markup = draw(plugin({ broken: value, fine: view([{ type: "heading", label: "Still here" }]) }));
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("can’t be shown");
    expect(markup).toContain("Still here");
  });

  test("a view list that is not a list is one error card", () => {
    expect(draw(plugin(["x"]))).toContain('role="alert"');
  });

  test("plugin text is escaped", () => {
    const markup = draw(plugin({ a: view([{ type: "text", label: "<script>", field: "label" }]) }));
    expect(markup).not.toContain("<script>");
    expect(markup).not.toContain("<img");
    expect(markup).toContain("&lt;img");
  });
});

/** Deterministic fuzzing: the same seeds run everywhere, and a failure names its seed. */
describe("renderer fuzz", () => {
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const KEYS = [
    "schema", "title", "components", "type", "label", "field", "action", "metrics", "count", "needs_you", "secrets",
    "__proto__", "constructor", "prototype", "toString", "hasOwnProperty", "", "/", "~1", "dangerouslySetInnerHTML",
  ];
  const TEXT = [
    "bitcadence.view/1", ...COMPONENT_TYPES, "greet", "count", "/metrics/count", "/needs_you/0", "/__proto__", "/a~2",
    "javascript:alert(1)", "<img onerror=x>", "\u0000", "\ud800", "‮", "x".repeat(2_000), "",
  ];
  const pick = <T,>(next: () => number, items: readonly T[]) => items[Math.floor(next() * items.length)];

  function anything(next: () => number, depth: number): unknown {
    switch (Math.floor(next() * (depth > 3 ? 4 : 6))) {
      case 0: return pick(next, TEXT);
      case 1: return pick(next, [0, -1, 1.5, 1e308, Number.NaN, 2 ** 53]);
      case 2: return pick(next, [true, false]);
      case 3: return pick(next, [null, undefined]);
      case 4: return Array.from({ length: Math.floor(next() * 6) }, () => anything(next, depth + 1));
      default: {
        // JSON.parse keeps "__proto__" as an ordinary own key, as a runtime response would.
        const entries = Array.from({ length: Math.floor(next() * 6) }, () =>
          `${JSON.stringify(pick(next, KEYS))}:${JSON.stringify(anything(next, depth + 1) ?? null)}`);
        return JSON.parse(`{${entries.join(",")}}`);
      }
    }
  }

  /** A valid view with a few random replacements, to get past the first checks. */
  function mutated(next: () => number): unknown {
    const maybe = (value: unknown) => (next() < 0.06 ? anything(next, 0) : value);
    const components = Array.from({ length: Math.floor(next() * 8) }, () => {
      const type = pick(next, COMPONENT_TYPES);
      const fields = ["count", "/metrics", "/needs_you", "/secrets", "/x/0", "/__proto__"];
      return maybe({
        type: maybe(type),
        label: maybe(pick(next, ["Label", "<img onerror=x>", "‮", ""])),
        ...(next() < 0.7 ? { field: maybe(pick(next, fields)) } : {}),
        ...(type === "action" ? { action: maybe("greet") } : {}),
      });
    });
    return maybe({ schema: maybe("bitcadence.view/1"), title: maybe("Fuzz"), components: maybe(components) });
  }

  test("never throws, always yields bounded nodes or a reason", () => {
    let built = 0;
    let refused = 0;
    for (let seed = 1; seed <= 4_000; seed++) {
      const next = random(seed);
      const candidate = seed % 2 ? mutated(next) : anything(next, 0);
      const document = next() < 0.5 ? status : anything(next, 0);
      const result = buildView(candidate, document, ["greet"]);
      if (result.ok) {
        built++;
        expect(result.nodes.length, `seed ${seed}`).toBeLessThanOrEqual(MAX_COMPONENTS);
        for (const node of result.nodes) {
          expect(COMPONENT_TYPES, `seed ${seed}`).toContain(node.kind);
          if (node.kind === "table") {
            expect(node.rows.length).toBeLessThanOrEqual(MAX_ROWS);
            expect(node.columns.length).toBeLessThanOrEqual(MAX_COLUMNS);
          }
        }
      } else {
        refused++;
        expect(result.reason.length, `seed ${seed}`).toBeGreaterThan(0);
      }
      expect(() => draw(plugin({ fuzz: candidate }, document)), `seed ${seed}`).not.toThrow();
    }
    // Both paths must really be exercised.
    expect(built).toBeGreaterThan(500);
    expect(refused).toBeGreaterThan(500);
  }, 60_000);

  test("hostile accessors become a reason", () => {
    const hostile = { get schema(): string { throw new Error("no"); } };
    expect(buildView(hostile, status, [])).toEqual({ ok: false, reason: "The view could not be read." });
  });
});
