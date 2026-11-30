import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { pluginError, type ActionSpec, type ParameterValue, type Plugin, type PluginClient } from "../core/plugins";
import { buildView, isRecord, type ViewNode } from "../core/view";

const RESULT_TRIES = 60;
const RESULT_MS = 1_000;

export function ViewError({ name, reason }: { name: string; reason: string }) {
  return (
    <div className="card problem" role="alert">
      <h3>The view “{name}” can’t be shown</h3>
      <p>{reason}</p>
    </div>
  );
}

/** Backstop: a rendering fault stays inside its own card. */
class ViewBoundary extends Component<{ name: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <ViewError name={this.props.name} reason="The view could not be drawn." /> : this.props.children;
  }
}

type ActionContext = { client: PluginClient; plugin: Plugin; ownerReady: boolean; onDone: () => void };

const initial = (spec: ActionSpec) =>
  Object.fromEntries(
    spec.parameters.map(({ name, type, choices }) => [name, type === "boolean" ? false : (choices[0] ?? "")]),
  ) as Record<string, string | boolean>;

function ActionForm({ label, action, spec, client, plugin, ownerReady, onDone }: ActionContext & {
  label: string;
  action: string;
  spec: ActionSpec;
}) {
  const [values, setValues] = useState(() => initial(spec));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const blocked =
    plugin.state !== "ready" ? "The plugin has to be running."
    : spec.dangerous ? "This action needs a stronger identity check than this desktop offers."
    : !ownerReady ? "Set this desktop up as the owner first."
    : "";

  const run = async () => {
    const parameters: Record<string, ParameterValue> = {};
    for (const { name, type } of spec.parameters) {
      const value = values[name] ?? "";
      if (type === "integer") {
        const number = Number(value);
        if (value === "" || !Number.isSafeInteger(number)) return setMessage(`${name} must be a whole number.`);
        parameters[name] = number;
      } else parameters[name] = value;
    }
    setBusy(true);
    setMessage("Waiting for your confirmation…");
    try {
      const outcome = await client.run(plugin.id, action, plugin.trust ?? "", parameters);
      if (!outcome.confirmed || !outcome.run) return setMessage("Not run.");
      setMessage("Running…");
      for (let attempt = 0; attempt < RESULT_TRIES && alive.current; attempt++) {
        const result = await client.result(outcome.run);
        if (result.outcome !== "admitted") {
          setMessage(result.outcome === "ok" ? "Finished." : `Did not finish: ${result.outcome}.`);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, RESULT_MS));
      }
      setMessage("Still running.");
    } catch (error) {
      setMessage(pluginError(error));
    } finally {
      setBusy(false);
      onDone();
    }
  };

  return (
    <form
      className="decisions"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !blocked) void run();
      }}
    >
      {spec.parameters.map(({ name, type, choices }) => {
        const set = (value: string | boolean) => setValues((old) => ({ ...old, [name]: value }));
        if (type === "boolean") {
          return (
            <label key={name} className="choice">
              <input type="checkbox" checked={values[name] === true} onChange={(event) => set(event.target.checked)} />
              <span>{name}</span>
            </label>
          );
        }
        return (
          <label key={name} className="field">
            {name}
            {choices.length ? (
              <select value={String(values[name])} onChange={(event) => set(event.target.value)}>
                {choices.map((choice) => <option key={choice}>{choice}</option>)}
              </select>
            ) : (
              <input
                inputMode={type === "integer" ? "numeric" : undefined}
                maxLength={type === "integer" ? 17 : 256}
                value={String(values[name])}
                onChange={(event) => set(event.target.value)}
              />
            )}
          </label>
        );
      })}
      <div className="row">
        <button type="submit" className="button" disabled={busy || blocked !== ""}>{label}</button>
      </div>
      {blocked && <p className="note">{blocked}</p>}
      {message && <p role="status">{message}</p>}
    </form>
  );
}

function Node({ node, context }: { node: ViewNode; context: ActionContext }) {
  switch (node.kind) {
    case "heading":
      return <h3>{node.label}</h3>;
    case "text":
      return <p>{node.label}{node.value !== null && <>: <span className="value">{node.value}</span></>}</p>;
    case "badge":
      return <p>{node.label} <span className="count">{node.value ?? "—"}</span></p>;
    case "metric":
      return (
        <dl className="stats">
          <div><dt>{node.label}</dt><dd>{node.value ?? "—"}</dd></div>
        </dl>
      );
    case "table":
      return (
        <div className="scroll" role="region" aria-label={node.label || "Table"} tabIndex={0}>
          <table>
            <caption>{node.label}</caption>
            {node.columns.length > 0 && (
              <thead><tr>{node.columns.map((column, index) => <th key={index} scope="col">{column}</th>)}</tr></thead>
            )}
            <tbody>
              {node.rows.length === 0 && <tr><td>Nothing to show.</td></tr>}
              {node.rows.map((row, index) => (
                <tr key={index}>{row.map((value, column) => <td key={column}>{value}</td>)}</tr>
              ))}
            </tbody>
          </table>
          {node.hidden > 0 && <p className="note">{node.hidden} more rows are not shown.</p>}
        </div>
      );
    case "action": {
      const spec = context.plugin.actions[node.action];
      return <ActionForm label={node.label} action={node.action} spec={spec} {...context} />;
    }
  }
}

function View({ name, view, context }: { name: string; view: unknown; context: ActionContext }) {
  const { plugin } = context;
  const built = buildView(view, plugin.status, Object.keys(plugin.actions));
  if (!built.ok) return <ViewError name={name} reason={built.reason} />;
  return (
    <section className="view" aria-label={built.title || name}>
      <h3>{built.title}</h3>
      {/* A changed fingerprint resets any typed parameters. */}
      {built.nodes.map((node, index) => <Node key={`${plugin.trust}-${index}`} node={node} context={context} />)}
    </section>
  );
}

export function PluginViews(context: ActionContext) {
  const { views, id } = context.plugin;
  if (views === null || views === undefined) return null;
  if (!isRecord(views)) return <ViewError name={id} reason="The plugin’s views are not a list of views." />;
  return (
    <>
      {Object.entries(views).map(([name, view]) => (
        <ViewBoundary key={name} name={name}>
          <View name={name} view={view} context={context} />
        </ViewBoundary>
      ))}
    </>
  );
}
