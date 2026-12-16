"""Provision the native desktop gateway identities."""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import hashlib
import json
import os
import re
import secrets
import sys
from urllib.parse import urlsplit

import typer

from mco.config import get_config
from mco.orchestrator.admin_routes import allowed_orgs
from mco.orchestrator.routes import get_db_client
from mco.orchestrator.utils import get_approver_roles

app = typer.Typer(help="Manage native desktop enrollment.")
CREDENTIAL_TARGET = "BitCadence Desktop Gateway"
DESKTOP_ROLE = "desktop"
DESKTOP_SCOPES = ("jobs:read", "agents:read")
OPERATOR_TARGET = "BitCadence Desktop Operator"
OPERATOR_ROLE = "operator"
OPERATOR_SCOPES = ("jobs:read", "jobs:write", "jobs:approve")


def is_windows() -> bool:
    return os.name == "nt"


def stdout_is_terminal() -> bool:
    return sys.stdout.isatty()


def gateway_origin(value: str) -> str:
    if re.fullmatch(r"https?://(?:[A-Za-z0-9.-]+|\[::1\])(?::[0-9]{1,5})?/?", value) is None:
        raise ValueError("Provide a gateway origin without credentials, path, query, or fragment.")
    origin = urlsplit(value)
    if origin.port == 0:
        raise ValueError("Invalid gateway port.")
    if origin.scheme == "http" and origin.hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise ValueError("A non-loopback gateway requires HTTPS.")
    return value.rstrip("/")


class Credential(ctypes.Structure):
    _fields_ = [
        ("Flags", wintypes.DWORD),
        ("Type", wintypes.DWORD),
        ("TargetName", wintypes.LPWSTR),
        ("Comment", wintypes.LPWSTR),
        ("LastWritten", wintypes.FILETIME),
        ("CredentialBlobSize", wintypes.DWORD),
        ("CredentialBlob", ctypes.POINTER(ctypes.c_ubyte)),
        ("Persist", wintypes.DWORD),
        ("AttributeCount", wintypes.DWORD),
        ("Attributes", ctypes.c_void_p),
        ("TargetAlias", wintypes.LPWSTR),
        ("UserName", wintypes.LPWSTR),
    ]


def write_credential(blob: bytes, target: str = CREDENTIAL_TARGET) -> None:
    """Write the same UTF-8 record the Rust bridge reads via CredReadW."""
    cred_write = ctypes.WinDLL("advapi32", use_last_error=True).CredWriteW
    cred_write.argtypes = (ctypes.POINTER(Credential), wintypes.DWORD)
    cred_write.restype = wintypes.BOOL
    buffer = (ctypes.c_ubyte * len(blob)).from_buffer_copy(blob)
    credential = Credential(Type=1, TargetName=target, CredentialBlobSize=len(blob),
                            CredentialBlob=buffer, Persist=2)
    try:
        if not cred_write(ctypes.byref(credential), 0):
            raise ctypes.WinError(ctypes.get_last_error())
    finally:
        ctypes.memset(buffer, 0, len(buffer))


def fail(message: str) -> None:
    typer.echo(message, err=True)
    raise typer.Exit(1)


@app.command()
def enroll(
    as_json: bool = typer.Option(False, "--json", help="Emit a credential-free JSON receipt."),
    gateway: str | None = typer.Option(None, "--gateway", help="Gateway origin. Defaults to configured gateway."),
    org: str = typer.Option("default", "--org", help="Configured gateway organization."),
    operator: bool = typer.Option(False, "--operator", help="Enroll a separate job operator credential."),
) -> None:
    """Create a desktop identity and save its credential in Windows Credential Manager."""
    if not as_json:
        fail("Desktop enrollment requires --json.")
    if stdout_is_terminal():
        fail("Desktop enrollment refuses terminal stdout. Redirect stdout to receive the JSON receipt.")
    if not is_windows():
        fail("Desktop enrollment requires Windows Credential Manager.")

    try:
        origin = gateway_origin(gateway or get_config().get("MCO_GATEWAY_URL") or "http://127.0.0.1:18789")
    except ValueError:
        fail("Use an HTTPS gateway origin, or HTTP on loopback.")
    if org not in allowed_orgs():
        fail("Desktop enrollment requires a configured organization.")
    role = OPERATOR_ROLE if operator else DESKTOP_ROLE
    approver_roles = get_approver_roles()
    if operator and role not in approver_roles:
        fail("The gateway must authorize the operator role for job decisions.")
    if not operator and role in approver_roles:
        fail("Desktop enrollment requires a non-approver desktop role.")
    try:
        db = get_db_client()
    except Exception:
        fail("Desktop enrollment could not open the agent registry.")
    if db is None:
        fail("Desktop enrollment requires a configured agent registry.")

    # Insert a new identity. An existing gateway identity is never overwritten.
    name = ("desktop-operator-" if operator else "desktop-") + secrets.token_hex(12)
    token = "mco_tok_" + secrets.token_hex(24)
    digest = hashlib.sha256(token.encode("ascii")).hexdigest()
    scopes = OPERATOR_SCOPES if operator else DESKTOP_SCOPES
    receipt = {"instance_id": name, "role": role, "org_id": org, "scopes": list(scopes)}
    try:
        response = db.table("agent_registry").insert(
            {**receipt, "status": "offline", "auth_token_hash": digest}
        ).execute()
        if not response.data:
            raise RuntimeError("No registry row returned")
        blob = json.dumps({"origin": origin, "token": token}, separators=(",", ":")).encode("utf-8")
        if operator:
            write_credential(blob, OPERATOR_TARGET)
        else:
            write_credential(blob)
    except Exception:
        # Match the credential hash too so a concurrent credential change stays intact.
        try:
            db.table("agent_registry").delete().eq("instance_id", name).eq("auth_token_hash", digest).execute()
        except Exception:
            fail(f"Enrollment failed and registry cleanup could not be verified. Revoke {name} in the registry.")
        fail("Desktop enrollment failed. Verify the scoped registry schema and Windows Credential Manager.")
    typer.echo(json.dumps({**receipt, "stored": True}, separators=(",", ":")))
