/** The terminal screen's plumbing, kept apart from xterm so it can be tested without a browser. */

export type Native = {
  open: (columns: number, rows: number) => Promise<number>;
  read: (session: number) => Promise<Uint8Array>;
  write: (session: number, data: string) => Promise<void>;
  resize: (session: number, columns: number, rows: number) => Promise<void>;
  close: (session: number) => Promise<void>;
};

export type Screen = { columns: () => number; rows: () => number; write: (data: Uint8Array) => Promise<void> };

/** The most the isolation hook accepts in one message. */
export const MAX_INPUT = 8192;

/** Split a long paste without cutting a surrogate pair in half. */
export function chunks(data: string, size = MAX_INPUT): string[] {
  const parts: string[] = [];
  for (let start = 0; start < data.length; ) {
    let end = Math.min(start + size, data.length);
    const last = data.charCodeAt(end - 1);
    if (end < data.length && end - start > 1 && last >= 0xd800 && last <= 0xdbff) end -= 1;
    parts.push(data.slice(start, end));
    start = end;
  }
  return parts;
}

/**
 * One client for as long as the screen is shown. `stop` ends it, including a client that is still being
 * started: leaving the screen must never leave one behind.
 */
export function connect(native: Native, screen: Screen, ended: (failed: boolean) => void) {
  let stopped = false;
  let session: number | null = null;
  let sending: Promise<unknown> = Promise.resolve();

  const run = async () => {
    const opened = await native.open(screen.columns(), screen.rows());
    if (stopped) return native.close(opened);
    session = opened;
    // The screen may have changed size while the client started.
    await native.resize(opened, screen.columns(), screen.rows());
    while (!stopped) {
      const data = await native.read(opened);
      if (!stopped && data.length) await screen.write(data);
    }
  };

  run().catch((error: unknown) => {
    if (stopped) return;
    const failed = error !== "closed" || session === null;
    // A read that failed for another reason may leave the client running.
    if (session !== null) native.close(session).catch(() => undefined);
    session = null;
    ended(failed);
  });

  return {
    /** Keystrokes and pastes arrive in order. Anything typed with no client is dropped. */
    send(data: string) {
      for (const part of chunks(data)) {
        sending = sending
          .then(() => (stopped || session === null ? undefined : native.write(session, part)))
          .catch(() => undefined);
      }
    },
    resize() {
      if (!stopped && session !== null) {
        native.resize(session, screen.columns(), screen.rows()).catch(() => undefined);
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (session !== null) native.close(session).catch(() => undefined);
      session = null;
    },
  };
}
