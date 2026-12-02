"""Exercise the website checker through its command-line interface."""
import os
from pathlib import Path
import subprocess
import sys

import pytest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "check_site.py"


@pytest.fixture
def site(tmp_path):
    website = tmp_path / "website"
    website.mkdir()
    (website / "index.html").write_text(
        '<script>\nconst SITE_VERSION = "v1.2.3";\n</script>\n'
        '<p data-claim="audit">Actions are recorded.</p>\n'
        '<a href="/guide/?q=1#first%20step">Guide</a>\n'
        '<a href="https://bitcadence.ai/guide/#first%20step">Guide</a>\n'
        '<a href="https://example.org/docs">Docs</a>\n',
        encoding="utf-8",
    )
    guide = website / "guide"
    guide.mkdir()
    (guide / "index.html").write_text('<h1 id="first step">Start</h1>', encoding="utf-8")
    design = tmp_path / "design" / "website-v3"
    design.mkdir(parents=True)
    (design / "claims.toml").write_text(
        '[pages."index.html"]\naudit = ["proof.md"]\n', encoding="utf-8"
    )
    (tmp_path / "proof.md").write_text("The audit store records actions.", encoding="utf-8")
    return website


def check(site, *args):
    env = dict(os.environ, HOME=str(site.parent), USERPROFILE=str(site.parent))
    return subprocess.run(
        [sys.executable, str(SCRIPT), "website", *args],
        cwd=site.parent, env=env, text=True, capture_output=True,
    )


def append(site, text, file="index.html"):
    with (site / file).open("a", encoding="utf-8") as handle:
        handle.write(text)


def test_clean_site(site):
    result = check(site)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "clean" in result.stdout


@pytest.mark.parametrize(("markup", "error"), [
    ('<a href="/guide/#missing">Broken</a>', "missing anchor"),
    ('<img src="/missing.svg">', "missing target"),
    ('<a href="http://example.org/">Insecure</a>', "external URL must use HTTPS"),
    ('<a href="//example.org/">Scheme-relative</a>', "external URL must use HTTPS"),
    ('<style>p { background: url(/missing.svg); }</style>', "missing target"),
    ('<a href="/guide/index#missing">Clean URL</a>', "missing anchor"),
])
def test_bad_link_fails(site, markup, error):
    append(site, markup)
    result = check(site)
    assert result.returncode == 1
    assert error in result.stderr


def test_hard_coded_second_version_fails(site):
    append(site, '<a href="/#release">Release v2.3.4</a>')
    result = check(site)
    assert result.returncode == 1
    assert "hard-coded release version" in result.stderr


def test_duplicate_version_constant_fails(site):
    append(site, '<script>\nconst SITE_VERSION = "v1.2.3";\n</script>')
    result = check(site)
    assert result.returncode == 1
    assert "exactly one SITE_VERSION" in result.stderr


@pytest.mark.parametrize("markup", [
    '<p data-claim="new-feature">New feature.</p>',
    '<p>New unmarked feature.</p>',
])
def test_claim_without_proof_fails(site, markup):
    append(site, markup)
    result = check(site)
    assert result.returncode == 1
    assert "claim has no proof" in result.stderr


def test_missing_proof_file_fails(site):
    (site.parent / "proof.md").unlink()
    result = check(site)
    assert result.returncode == 1
    assert "invalid proof path" in result.stderr


def test_private_term_in_alt_text_fails_without_printing_term(site):
    deployment = site.parent / ".mco" / "deployment"
    deployment.mkdir(parents=True)
    (deployment / "competitors.txt").write_text("Example Rival # synthetic\n", encoding="utf-8")
    append(site, '<img alt="EXAMPLE&#32;RIVAL">', "guide/index.html")
    result = check(site)
    assert result.returncode == 1
    assert "private term" in result.stderr
    assert "example rival" not in result.stderr.lower()


def test_missing_explicit_private_list_fails(site):
    result = check(site, "--competitor-list", "missing.txt")
    assert result.returncode == 1
    assert "cannot read competitor list" in result.stderr
