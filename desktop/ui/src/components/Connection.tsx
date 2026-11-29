import { useState, type FormEvent } from "react";
import type { WebSession } from "../transport/web";

/** Web build only: how this browser signs in to the gateway that served the page. */
export function Connection({ session, onChange }: { session: WebSession; onChange: () => void }) {
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState(() => session.hasToken());
  const [message, setMessage] = useState("");

  const apply = (change: () => void, done: string) => {
    try {
      change();
      setValue("");
      setSaved(session.hasToken());
      setMessage(done);
      onChange();
    } catch {
      setMessage("This browser did not allow the change to be saved.");
    }
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (value.trim()) apply(() => session.saveToken(value), "Saved. Reading the board again.");
  };

  return (
    <fieldset>
      <legend>Connection</legend>
      <p className="note">
        {saved ? "This browser has a saved access token for this gateway." : "No access token is saved. A signed-in session also works."}
        {" "}The console shares this setting.
      </p>
      <form onSubmit={save}>
        <label className="field">
          Access token
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
        <div className="row">
          <button type="submit" className="button primary" disabled={!value.trim()}>Save</button>
          <button
            type="button"
            className="button"
            disabled={!saved}
            onClick={() => apply(() => session.forgetToken(), "Forgotten.")}
          >
            Forget token
          </button>
        </div>
      </form>
      <p className="note" role="status">{message}</p>
    </fieldset>
  );
}
