import { useState, useSyncExternalStore } from "react";
import { PluginViews } from "../components/PluginView";
import {
  pluginError, type Outcome, type Owner, type Plugin, type PluginStore, type Review,
} from "../core/plugins";

export const usePluginBoard = (store: PluginStore) => useSyncExternalStore(store.subscribe, store.get, store.get);

const STATES: Record<Plugin["state"], string> = {
  ready: "Running",
  paused: "Paused",
  review: "Needs your review",
  unknown: "Unreadable",
};

const CHANGES: Record<string, string> = { added: "New", changed: "Changed", removed: "Removed", same: "Unchanged" };

function OwnerSetup({ owner }: { owner: Owner | null }) {
  if (owner?.ready) return null;
  return (
    <section className="card" aria-labelledby="owner-title">
      <h2 id="owner-title">Set this desktop up as the owner</h2>
      {owner ? (
        <>
          <p>
            Approving, enabling and plugin actions need your confirmation. Put these two lines in
            <code> plugin-owner.toml</code> in your BitCadence folder, replacing what is there, then restart the runtime.
          </p>
          <pre className="body">{`instance = "${owner.instance}"\npublic_key = "${owner.public_key}"`}</pre>
        </>
      ) : (
        <p>This desktop can’t use the credential store, so approving, enabling and actions are off.</p>
      )}
    </section>
  );
}

const hash = (value: string | null) => (value ? <code>{value}</code> : "—");

function Diff({ review }: { review: Review }) {
  return (
    <>
      <dl>
        <div><dt>Runs as</dt><dd>{review.identity.instance} ({review.identity.role})</dd></div>
        <div><dt>Fingerprint</dt><dd>{hash(review.trust)}</dd></div>
        <div><dt>Manifest approved before</dt><dd>{hash(review.approved_manifest_sha256)}</dd></div>
        <div><dt>Manifest now</dt><dd>{hash(review.manifest_sha256)}</dd></div>
      </dl>
      <h3>Files</h3>
      <ul className="history files">
        {review.files.map((file) => (
          <li key={file.key} data-change={file.change}>
            <strong>{CHANGES[file.change] ?? file.change}</strong> <code>{file.path}</code>
            <span className="meta">{file.key}</span>
            {file.approved_path && file.approved_path !== file.path && (
              <span className="line">Approved path <code>{file.approved_path}</code></span>
            )}
            <span className="line">Approved sha256 {hash(file.approved_sha256)}</span>
            <span className="line">Current sha256 {hash(file.sha256)}</span>
          </li>
        ))}
      </ul>
      <h3>Commands it can run</h3>
      <ul className="history">
        {Object.entries(review.commands).map(([name, argv]) => (
          <li key={name}>
            <strong>{name}</strong> <code>{JSON.stringify(argv)}</code>
          </li>
        ))}
      </ul>
    </>
  );
}

function PluginCard({ plugin, store, ownerReady }: { plugin: Plugin; store: PluginStore; ownerReady: boolean }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const client = store.client!;
  const id = `plugin-${plugin.id}`;

  const act = async (request: () => Promise<Outcome | void>, done: string) => {
    setBusy(true);
    setMessage("");
    try {
      const outcome = await request();
      setMessage(outcome && !outcome.confirmed ? "Nothing changed." : done);
    } catch (error) {
      setMessage(pluginError(error));
    } finally {
      await store.refresh();
      setBusy(false);
    }
  };

  const { candidate } = plugin;
  return (
    <section
      className="card detail"
      aria-labelledby={id}
      data-attention={plugin.state === "review" ? "" : undefined}
    >
      <h2 id={id}>{plugin.id}</h2>
      <p className="meta">
        <span className="state">{STATES[plugin.state]}</span>
        {plugin.state === "paused" && !plugin.paused_by_owner && <span>Held by stop or maintenance</span>}
        {plugin.state === "review" && plugin.paused_by_owner && <span>Also paused</span>}
      </p>
      {plugin.error && <p role="alert">The runtime can’t offer it for approval: {plugin.error}.</p>}
      {plugin.state === "review" && candidate && <Diff review={candidate} />}
      <div className="row">
        {plugin.state === "review" && candidate && (
          <button
            type="button"
            className="button primary"
            disabled={busy || !ownerReady}
            onClick={() => void act(() => client.approve(plugin.id, candidate.trust), "Approved.")}
          >
            Approve {plugin.id}
          </button>
        )}
        {plugin.paused_by_owner && plugin.state === "paused" && plugin.trust && (
          <button
            type="button"
            className="button primary"
            disabled={busy || !ownerReady}
            onClick={() => void act(() => client.enable(plugin.id, plugin.trust!), "Enabled.")}
          >
            Enable {plugin.id}
          </button>
        )}
        {!plugin.paused_by_owner && plugin.state !== "unknown" && (
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => void act(() => client.pause(plugin.id), "Paused.")}
          >
            Pause {plugin.id}
          </button>
        )}
      </div>
      {message && <p role="status">{message}</p>}
      {(plugin.state === "ready" || plugin.state === "paused") && (
        <PluginViews client={client} plugin={plugin} ownerReady={ownerReady} onDone={() => void store.refresh()} />
      )}
    </section>
  );
}

export function Plugins({ store }: { store: PluginStore }) {
  const { plugins, owner, loaded, failure } = usePluginBoard(store);
  if (failure) {
    return (
      <div className="card problem" role="alert">
        <h2>The plugins could not be read</h2>
        <p>{pluginError(failure)}</p>
      </div>
    );
  }
  if (!loaded) return <p className="note">Reading plugins…</p>;
  return (
    <>
      <OwnerSetup owner={owner} />
      {plugins.length === 0 && <p className="note">No plugins are installed.</p>}
      {plugins.map((plugin) => (
        <PluginCard key={plugin.id} plugin={plugin} store={store} ownerReady={owner?.ready === true} />
      ))}
    </>
  );
}
