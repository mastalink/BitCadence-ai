"""Fail the build if renderer assets contain credentials or loopback URLs."""

import re
from pathlib import Path

DIST = Path(__file__).resolve().parents[1] / "ui" / "dist"
FORBIDDEN = {
    "bearer construction": re.compile(rb"\bbearer\b", re.IGNORECASE),
    "loopback address": re.compile(rb"127\.0\.0\.1|(?:[a-z][a-z\d+.-]*:)?//(?:[\w-]+\.)*localhost\b"
                                   rb"|(?:\blocalhost:\d|\[::1\])", re.IGNORECASE),
}


def main() -> None:
    if not (DIST / "index.html").is_file() or not any(DIST.rglob("*.js")):
        raise SystemExit("Build the desktop UI before checking its assets.")
    for asset in sorted(DIST.rglob("*")):
        if asset.is_file():
            content = asset.read_bytes()
            for kind, pattern in FORBIDDEN.items():
                if pattern.search(content):
                    raise SystemExit(f"{asset.relative_to(DIST)} contains a forbidden {kind}.")
    print("Built UI asset check passed.")


if __name__ == "__main__":
    main()
