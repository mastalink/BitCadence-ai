import { useEffect, useRef } from "react";
import { NOTICES } from "../copy";
import type { NoticeKind } from "../health";

export type Notice = { id: number; kind: NoticeKind; at: Date };

type Props = { notices: Notice[]; onClear: () => void; onClose: () => void };

export function Notifications({ notices, onClear, onClose }: Props) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => panel.current?.focus(), []);

  return (
    <section
      ref={panel}
      id="notifications"
      className="panel"
      aria-labelledby="notifications-title"
      tabIndex={-1}
      onKeyDown={(event) => event.key === "Escape" && onClose()}
    >
      <header>
        <h2 id="notifications-title">Notifications</h2>
        <button type="button" className="button" onClick={onClose}>Close</button>
      </header>
      {notices.length === 0 ? (
        <p className="note">Nothing new.</p>
      ) : (
        <>
          <ul>
            {notices.map(({ id, kind, at }) => (
              <li key={id} data-attention={kind === "stop_active" ? "" : undefined}>
                <strong>{NOTICES[kind].title}</strong>
                <p>{NOTICES[kind].body}</p>
                <time dateTime={at.toISOString()}>{at.toLocaleTimeString()}</time>
              </li>
            ))}
          </ul>
          <button type="button" className="button" onClick={onClear}>Clear all</button>
        </>
      )}
    </section>
  );
}
