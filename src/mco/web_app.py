"""The web build of the BitCadence UI, served at /console.

The files under ``static/app`` are generated from ``desktop/ui`` (``pnpm build:web``) and shipped as package data,
so a gateway needs no Node toolchain. The page is public and holds no secrets; every API call it makes is
authenticated by the same rules as any other client. /app remains an alias.
"""

from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

WEB_ROOT = Path(__file__).parent / "static" / "app"

# Same-origin only: the build has no inline script or style, and talks to the gateway that served it.
HEADERS = {
    "Content-Security-Policy": (
        "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; "
        "connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'"
    ),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
}


class _Assets(StaticFiles):
    def file_response(self, *args, **kwargs):
        response = super().file_response(*args, **kwargs)
        response.headers.update(HEADERS)
        # File names carry a content hash, so a changed file always has a new name.
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


def mount_web_app(app: FastAPI, root: Path = WEB_ROOT) -> bool:
    """Serve the web build when present. The legacy console is registered separately."""
    index = root / "index.html"
    if not index.is_file() or not (root / "assets").is_dir():
        return False

    @app.get("/app", include_in_schema=False)
    def web_app_redirect() -> RedirectResponse:
        return RedirectResponse("/app/", status_code=308)

    @app.get("/console", include_in_schema=False)
    @app.get("/console/", include_in_schema=False)
    @app.get("/app/", include_in_schema=False)
    def web_app_index() -> FileResponse:
        return FileResponse(index, media_type="text/html", headers={**HEADERS, "Cache-Control": "no-store"})

    app.mount("/app/assets", _Assets(directory=root / "assets"), name="web-app-assets")
    return True
