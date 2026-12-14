import { useRef, useState, type RefObject } from "react";
import { actions, choices, defaults, descriptions, resolvePreset, type Preset, type Session, type Settings } from "./workspaceSettings";

type Dialog = RefObject<HTMLDialogElement | null>;
type Edit = (patch: Partial<Settings>) => boolean;

export function Shortcuts({ dialog, settings, edit }: { dialog: Dialog; settings: Settings; edit: Edit }) {
  const { keys, arrows } = settings;
  const [failed, setFailed] = useState(false);
  const save = (patch: Partial<Settings>) => setFailed(!edit(patch));
  return <dialog className="shortcut-guide" ref={dialog} aria-labelledby="shortcut-title">
    <div className="desk-tools"><h2 id="shortcut-title">Workspace shortcuts</h2>
      <button onClick={() => dialog.current?.close()}>Close</button></div>
    <p>Hold <kbd>Ctrl</kbd> + <kbd>Shift</kbd> and press the selected key.</p>
    {actions.map(action => <label className="key-row" key={action}>
      {descriptions[action]}
      <select value={keys[action]} onChange={e => save({ keys: { ...keys, [action]: e.target.value } })}>
        {choices.map(key => <option key={key} disabled={key !== keys[action] && Object.values(keys).includes(key)}>{key}</option>)}
      </select>
    </label>)}
    <div className="key-row">Select session by tab order <kbd>1–9</kbd></div>
    <div className="key-row">Terminal or controls <kbd>M</kbd></div>
    <label className="key-row">Also use arrows to switch panes
      <input type="checkbox" checked={arrows} onChange={e => save({ arrows: e.target.checked })} />
    </label>
    <p className="note">Leave arrows off to pass Ctrl+Shift+Arrow to the terminal. Changes save on this device.</p>
    {failed && <p role="alert">Couldn’t save shortcuts on this device.</p>}
    <button onClick={() => save({ keys: defaults, arrows: false })}>Reset shortcuts</button>
  </dialog>;
}

export function Layouts({ dialog, settings, edit, snapshot, sessions, apply, ready }: {
  dialog: Dialog; settings: Settings; edit: Edit; snapshot?: Omit<Preset,"title">;
  sessions: Session[]; apply: (item: Preset) => void; ready: boolean;
}) {
  const [message, report] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const { presets } = settings;
  const save = (next: Preset[], message: string) => {
    if (!edit({presets: next})) { report("Couldn’t save on this device."); return; }
    report(message);
    if (input.current) input.current.value = "";
  };
  return <dialog ref={dialog} className="shortcut-guide layouts" aria-labelledby="layout-title" onClose={() => { report(""); if (input.current) input.current.value = ""; }}>
    <div className="desk-tools"><h2 id="layout-title">Saved layouts</h2>
      <button onClick={() => dialog.current?.close()}>Close</button></div>
    <p className="note">Save this project’s tabs, split and focus mode. Restoring shows only sessions still running. Other sessions stay available under Agents.</p>
    {snapshot && <form className="desk-tools" onSubmit={e => {
      e.preventDefault();
      const title = input.current!.value.trim();
      if (!title) return report("Enter a layout name.");
      if (presets.some(item => item.title.toLowerCase() === title.toLowerCase())) return report("That name is already used. Choose another.");
      save([{ ...snapshot, title }, ...presets], "Saved " + title);
    }}>
      <input ref={input} aria-label="Layout name" placeholder="Layout name" maxLength={48} required />
      <button className="start" disabled={!ready}>Save layout</button>
    </form>}
    <p role="status">{message}</p>
    {!presets.length && <p className="note">No saved layouts yet. Open a running session to save one.</p>}
    {presets.map(item => {
      const result = resolvePreset(item, sessions, []);
      return <div className="saved-layout" key={item.title}>
        <strong>{item.title}</strong>
        <code>{item.folder}</code>
        <div className="desk-tools">
          <span>{!ready ? "Checking sessions" : !result ? "No running sessions" :
            (item.tabs.length - result.missing) + " of " + item.tabs.length + " running"}</span>
          <button disabled={!ready || !result} aria-label={"Restore " + item.title} onClick={() => {
            dialog.current?.close();
            apply(item);
          }}>Restore</button>
          <button aria-label={"Forget " + item.title} onClick={() => save(presets.filter(p => p !== item), "Forgot " + item.title)}>Forget</button>
        </div>
      </div>;
    })}
  </dialog>;
}
