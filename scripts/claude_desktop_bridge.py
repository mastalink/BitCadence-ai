"""Start Claude Desktop's BitCadence transport under its own worker identity."""

from __future__ import annotations

import os
from pathlib import Path


def main() -> None:
    token_path = Path.home() / ".mco" / "tokens" / "claude-desktop.token"
    token = token_path.read_text(encoding="utf-8").strip()
    if not token:
        raise SystemExit("Claude Desktop's BitCadence credential is empty.")
    os.environ.update(
        AGENT_INSTANCE_ID="claude-desktop",
        AGENT_ROLE="claude",
        MCO_GATEWAY_URL="http://127.0.0.1:18789",
        MCO_AGENT_TOKEN=token,
    )
    from mco.mcp_server import run

    run()


if __name__ == "__main__":
    main()
