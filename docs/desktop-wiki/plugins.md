# Plugins

**One next action:** if a plugin is in review, read the file hashes, then **Approve** and complete the Windows dialog.

Desktop only. Hash `#/plugins`. Web has no Plugins nav.

## Owner setup

If the screen shows **Set this desktop up as the owner**, paste the two lines into `plugin-owner.toml` in the BitCadence folder (`instance` + `public_key`) and **restart the runtime**. The Ed25519 key lives in Windows generic credential **BitCadence Desktop Plugin Owner**. It never enters the webview.

If the credential store is unusable, approve / enable / actions stay off.

## Review

Shows identity, fingerprint, previous vs current manifest sha256, per-file approved vs current sha256, declared commands. **Approve** → Windows confirmation from a fresh native read → 30-second single-use grant.

## Trusted plugins

**Pause** (no confirmation). **Enable** (confirmation). Declared `bitcadence.view/1` views render as data (heading, text, badge, metric, table, action). A rejected view is an inline error; the rest of the page keeps working.

Actions marked **dangerous** are refused here.

## Failure recovery

| Message | Meaning |
| --- | --- |
| Runtime refused | Check plugin state / logs on Machine |
| Credential unavailable | Windows credential store |
| Confirmation cancelled | Nothing was signed |

Same-user malware can still read the credential. These controls protect the webview and API, not a compromised account.
