import { useEffect, useRef, useState } from "react";
import { readRuntime } from "../native";
import "./first-run.css";

const KEY = "bitcadence.desktop.firstRunCompleted";

export function shouldShowFirstRun(): boolean {
  try {
    return localStorage.getItem(KEY) !== "1";
  } catch {
    return true;
  }
}

export function FirstRun({ onFinish }: { onFinish: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [check, setCheck] = useState(false);
  const [result, setResult] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    heading.current?.focus();
  }, [check]);

  const refresh = async () => {
    setResult("Checking for the runtime…");
    const connection = await readRuntime();
    setResult(connection.status
      ? "Runtime connected."
      : "The runtime is offline. Open Machine for status and logs, or check again.");
  };
  const finish = () => {
    try {
      localStorage.setItem(KEY, "1");
    } catch {
      // The wizard can still be dismissed when storage is unavailable.
    }
    dialog.current?.close();
    onFinish();
    document.querySelector<HTMLElement>("#content h1")?.focus();
  };

  return (
    <dialog ref={dialog} className="first-run" aria-labelledby="first-run-heading" onCancel={(event) => {
      event.preventDefault();
      finish();
    }}>
      <h2 id="first-run-heading" ref={heading} tabIndex={-1}>
        {check ? "Background runtime" : "Welcome to BitCadence"}
      </h2>
      {check ? (
        <>
          <p>The runtime starts when you sign in to Windows and keeps working when you close this window.</p>
          <p role="status">{result}</p>
          <div className="row">
            <button type="button" className="button" onClick={() => void refresh()}>Check again</button>
            <button type="button" className="button primary" onClick={finish}>Open BitCadence</button>
          </div>
        </>
      ) : (
        <>
          <p>BitCadence Desktop shows your jobs, approvals, and the status of the background runtime.</p>
          <div className="row">
            <button type="button" className="button" onClick={finish}>Skip setup</button>
            <button type="button" className="button primary" onClick={() => {
              setCheck(true);
              void refresh();
            }}>Continue</button>
          </div>
        </>
      )}
    </dialog>
  );
}
