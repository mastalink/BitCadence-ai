import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { filterCommands, type Action, type Command } from "../commands";

type Props = {
  commands: Command[];
  /** Matched only once something is typed. */
  searchable?: Command[];
  onRun: (action: Action) => void;
  onClose: () => void;
};

/** A modal combobox. The native dialog keeps focus inside and handles the backdrop. */
export function CommandPalette({ commands, searchable = [], onRun, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const matches = filterCommands(query.trim() ? [...commands, ...searchable] : commands, query);
  const active = matches[Math.min(selected, matches.length - 1)];

  // A layout effect: closing must happen while the dialog is still in the page, so focus returns.
  // showModal focuses the first control, the search box.
  useLayoutEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    if (active) document.getElementById(`command-${active.id}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const run = (command: Command) => {
    dialog.current?.close();
    onClose();
    onRun(command.action);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step && active) {
      event.preventDefault();
      setSelected((matches.indexOf(active) + step + matches.length) % matches.length);
    } else if (event.key === "Enter" && active) {
      event.preventDefault();
      run(active);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  };

  return (
    <dialog
      ref={dialog}
      className="palette"
      aria-label="Command palette"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => event.target === dialog.current && onClose()}
    >
      <input
        role="combobox"
        aria-label="Search commands"
        aria-expanded="true"
        aria-controls="command-list"
        aria-autocomplete="list"
        aria-activedescendant={active ? `command-${active.id}` : undefined}
        placeholder={commands.some(c => c.action.type === "workspace") ? "Find a session, command or job" : "Type a command"}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setSelected(0);
        }}
        onKeyDown={onKeyDown}
      />
      <ul id="command-list" role="listbox" aria-label="Commands">
        {matches.map((command) => (
          <li
            key={command.id}
            id={`command-${command.id}`}
            role="option"
            aria-selected={command === active}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => run(command)}
          >
            <span>{command.label}</span>{command.hint && <kbd>{command.hint}</kbd>}
          </li>
        ))}
      </ul>
      {matches.length ? <div className="palette-hints" aria-hidden="true">
        <span>↑ ↓ Navigate</span><span>Enter Select</span><span>Esc Close</span>
      </div> : <p className="note" role="status">No matching command.</p>}
    </dialog>
  );
}
