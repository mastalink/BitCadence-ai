import { useEffect, useState, type ReactNode } from "react";
import * as native from "../native";
import type { Prefs, Theme, Tone } from "../prefs";

type Props = {
  prefs: Prefs;
  onChange: (change: Partial<Prefs>) => void;
  /** Replaces the per-computer options, which only the desktop has. */
  connection?: ReactNode;
};

const THEMES: [Theme, string][] = [["system", "Match the system"], ["light", "Light"], ["dark", "Dark"]];
const TONES: [Tone, string, string][] = [
  ["plain", "Plain", "Everyday words."],
  ["expert", "Expert", "Technical terms and identifiers."],
];

export function Settings({ prefs, onChange, connection }: Props) {
  const available = !connection && native.desktop();
  const [system, setSystem] = useState<native.Integrations | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!available) return;
    native.integrationStatus().then(setSystem, () => setMessage("Windows settings could not be read."));
  }, [available]);

  /** Windows is the source of truth: read it again after every change. */
  const apply = async (action: Promise<void>, failure: string) => {
    setMessage("");
    try {
      await action;
    } catch {
      setMessage(failure);
    }
    try {
      setSystem(await native.integrationStatus());
    } catch {
      setSystem(null);
    }
  };

  return (
    <>
      <fieldset>
        <legend>Theme</legend>
        {THEMES.map(([value, label]) => (
          <label className="choice" key={value}>
            <input type="radio" name="theme" checked={prefs.theme === value} onChange={() => onChange({ theme: value })} />
            {label}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>Wording</legend>
        {TONES.map(([value, label, hint]) => (
          <label className="choice" key={value}>
            <input type="radio" name="tone" checked={prefs.tone === value} onChange={() => onChange({ tone: value })} />
            <span>{label}<small>{hint}</small></span>
          </label>
        ))}
      </fieldset>
      {connection ?? <fieldset disabled={!available}>
        <legend>This computer</legend>
        {!available && <p className="note">These options are available in the desktop app.</p>}
        <label className="choice">
          <input
            type="checkbox"
            checked={prefs.closeToTray}
            onChange={(event) => onChange({ closeToTray: event.target.checked })}
          />
          <span>Keep running in the tray when closed<small>Quit from the tray icon.</small></span>
        </label>
        <label className="choice">
          <input
            type="checkbox"
            checked={system?.notifications ?? false}
            disabled={!system}
            onChange={(event) =>
              void apply(native.setNativeNotifications(event.target.checked), "Notifications could not be changed.")
            }
          />
          <span>Windows notifications<small>Shown when this window is not in front.</small></span>
        </label>
        <label className="choice">
          <input
            type="checkbox"
            checked={system?.links ?? false}
            disabled={!system}
            onChange={(event) => void apply(native.setLinkHandler(event.target.checked), "Links could not be changed.")}
          />
          <span>Open BitCadence links in this app<small>A link only shows a screen. It never approves anything.</small></span>
        </label>
        <button
          type="button"
          className="button"
          disabled={!system?.notifications}
          onClick={() => void apply(native.notify("test"), "The test notification could not be shown.")}
        >
          Send a test notification
        </button>
        <p className="note" role="status">{message}</p>
      </fieldset>}
    </>
  );
}
