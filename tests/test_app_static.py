"""The gateway serves the shared web build and the one-release rollback console."""

import re
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from mco.cli import create_app
from mco.orchestrator.auth import require_agent
from mco.web_app import HEADERS, WEB_ROOT, mount_web_app

ROOT = Path(__file__).parents[1]
STATIC = ROOT / "src/mco/static"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("MCO_RATE_LIMIT", "0")
    return TestClient(create_app())


def asset_paths(html: str) -> list[str]:
    return re.findall(r'(?:src|href)="([^"]+)"', html)


def test_app_index_is_served_with_a_strict_policy(client):
    redirect = client.get("/app", follow_redirects=False)
    assert (redirect.status_code, redirect.headers["location"]) == (308, "/app/")

    response = client.get("/app/")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    for name, value in HEADERS.items():
        assert response.headers[name] == value
    assert response.headers["cache-control"] == "no-store"
    assert response.content == (WEB_ROOT / "index.html").read_bytes()
    # The policy allows no inline script or style, so the page must have none.
    assert not re.search(r"<script(?![^>]*\ssrc=)", response.text)
    assert "<style" not in response.text and " style=" not in response.text


def test_every_referenced_asset_is_served_from_the_package(client):
    html = client.get("/app/").text
    paths = asset_paths(html)
    assert any(path.endswith(".js") for path in paths) and any(path.endswith(".css") for path in paths)
    styles = ""
    for path in paths:
        assert path.startswith("/app/assets/"), path
        response = client.get(path)
        assert response.status_code == 200, path
        assert response.headers["x-content-type-options"] == "nosniff"
        assert "immutable" in response.headers["cache-control"]
        assert "javascript" in response.headers["content-type"] or path.endswith(".css")
        if path.endswith(".css"):
            styles += response.text
    fonts = re.findall(r"url\((/app/assets/[^)]+\.woff2)\)", styles)
    assert fonts
    for path in fonts:
        assert client.get(path).status_code == 200, path


@pytest.mark.parametrize("path", [
    "/app/assets/missing.js",
    "/app/assets/..%2f..%2f..%2fweb_app.py",
    "/app/assets/%2e%2e/%2e%2e/console.html",
    "/app/web_app.py",
    "/app/index.html/..%2fcli.py",
])
def test_app_serves_nothing_outside_the_build(client, path):
    assert client.get(path).status_code == 404


def test_a_checkout_without_a_web_build_still_starts(tmp_path):
    app = FastAPI()
    assert mount_web_app(app, tmp_path) is False
    assert TestClient(app).get("/app/").status_code == 404


def test_the_web_build_is_package_data():
    pyproject = (ROOT / "pyproject.toml").read_text(encoding="utf-8")
    assert '"static/app/*.html"' in pyproject and '"static/app/assets/*"' in pyproject


@pytest.mark.parametrize("path", ["/console", "/console/"])
def test_console_serves_the_web_build(client, path):
    response = client.get(path, follow_redirects=False)
    assert response.status_code == 200
    assert response.content == (WEB_ROOT / "index.html").read_bytes()
    assert response.headers["content-security-policy"] == HEADERS["Content-Security-Policy"]
    assert response.headers["cache-control"] == "no-store"


def test_legacy_console_is_unchanged_and_still_served(client):
    response = client.get("/console-legacy")
    assert response.status_code == 200
    assert response.text == (STATIC / "console.html").read_text(encoding="utf-8")
    assert "content-security-policy" not in response.headers


def test_the_console_autonomy_status_url_answers(client):
    """The console reads /api/score/autonomy/status; only /api/score/autonomy used to exist."""
    adapter = (ROOT / "src/mco/console_src/47e66145-9c4d-41a1-acbb-42b12848f160.js").read_text(encoding="utf-8")
    assert 'api("/api/score/autonomy/status")' in adapter
    assert client.get("/api/score/autonomy/status").status_code == 401

    client.app.dependency_overrides[require_agent] = lambda: {
        "instance_id": "viewer", "role": "viewer", "org_id": "default", "scopes": ["jobs:read"],
    }
    status = client.get("/api/score/autonomy/status")
    root = client.get("/api/score/autonomy")
    assert status.status_code == 200
    assert status.json() == root.json()

    client.app.dependency_overrides[require_agent] = lambda: {
        "instance_id": "narrow", "role": "narrow", "org_id": "default", "scopes": ["context:read"],
    }
    assert client.get("/api/score/autonomy/status").status_code == 403
