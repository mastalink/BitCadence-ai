"""Check links, release labels, claim references and private terms on the static site.

The optional competitors.txt sits beside the deployment denylist and uses the
same one-term-per-line format. Public CI runs without the deployment file.
"""
from __future__ import annotations

import argparse
import html
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
import re
import sys
import tomllib
from urllib.parse import quote, unquote, urljoin, urlsplit

from check_neutrality import DEFAULT_DENYLIST, SKIP_SUFFIXES, load_denylist


SITE_ORIGIN = "https://bitcadence.ai/"
PRIVATE_LIST = DEFAULT_DENYLIST.with_name("competitors.txt")
VERSION = r"v\d+\.\d+\.\d+(?:-[\w.-]+)?"
VERSION_CONSTANT = re.compile(rf'^const SITE_VERSION = "{VERSION}";$', re.MULTILINE)
VERSION_LITERAL = re.compile(rf"(?<![\w.]){VERSION}\b")
CSS_URL = re.compile(r"""url\(\s*(?:["']([^"']+)["']|([^)"']+))\s*\)""", re.I)
SRCSET_URL = re.compile(r"(?:^|,)\s*(data:[^\s]+|[^\s,]+)(?:\s+[^,]*)?", re.I)
URL_ATTRIBUTES = {"href", "src", "poster", "action", "formaction"}
CLAIM_TAGS = {"p", "figcaption", "li"}


class Page(HTMLParser):
    def __init__(self, source: str):
        super().__init__()
        self.anchors: set[str] = set()
        self.links: list[tuple[int, str, bool]] = []
        self.claims: list[tuple[int, str]] = []
        self.in_style = False
        self.feed(source)
        self.close()

    def handle_starttag(self, tag, pairs):
        attrs = dict(pairs)
        line, _ = self.getpos()
        self.anchors.add(attrs.get("id") or "")
        if tag == "a":
            self.anchors.add(attrs.get("name") or "")

        for key in sorted(URL_ATTRIBUTES & attrs.keys()):
            if attrs[key] is not None:
                self.links.append((line, attrs[key], tag not in {"a", "area", "base", "form"}))
        for candidate in SRCSET_URL.finditer(attrs.get("srcset") or ""):
            self.links.append((line, candidate[1], True))

        meta = attrs.get("name") or attrs.get("property") or ""
        if tag == "meta" and meta in {"og:image", "og:url", "twitter:image"} and attrs.get("content"):
            self.links.append((line, attrs["content"], False))
        if tag in CLAIM_TAGS or "data-claim" in attrs or (
            tag == "meta" and meta in {"description", "og:description", "twitter:description"}
        ):
            self.claims.append((line, attrs.get("data-claim") or ""))

        if attrs.get("style"):
            self.read_css(attrs["style"], line)
        if tag == "style":
            self.in_style = True

    def handle_endtag(self, tag):
        if tag == "style":
            self.in_style = False

    def handle_data(self, text):
        if self.in_style:
            self.read_css(text, self.getpos()[0])

    def read_css(self, text, line):
        for match in CSS_URL.finditer(text):
            self.links.append((line + text.count("\n", 0, match.start()),
                               (match[1] or match[2]).strip(), True))


def target_path(path: str, files: set[str]) -> str | None:
    name = unquote(path).lstrip("/")
    candidates = [name, f"{name.rstrip('/')}/index.html".lstrip("/")]
    if name and not name.endswith("/") and not PurePosixPath(name).suffix:
        candidates.append(f"{name}.html")
    return next((candidate for candidate in candidates if candidate in files), None)


def link_error(link, allows_data, base, files, pages, redirects):
    try:
        raw = urlsplit(link.strip())
        if allows_data and raw.scheme == "data":
            return None
        if raw.scheme or raw.netloc:
            if raw.scheme != "https" or not raw.hostname:
                return "external URL must use HTTPS"
            if raw.hostname != urlsplit(SITE_ORIGIN).hostname or raw.port not in (None, 443):
                return None
        url = urlsplit(urljoin(base, link))
    except ValueError:
        return "invalid URL"

    path = url.path
    visited = set()
    fragment = url.fragment
    while path in redirects:
        if path in visited:
            return "redirect loop"
        visited.add(path)
        redirect = urlsplit(redirects[path])
        if redirect.scheme or redirect.netloc:
            return link_error(redirects[path], False, base, files, pages, {})
        path = redirect.path
        fragment = redirect.fragment or fragment
    target = target_path(path, files)
    if target is None:
        return "missing target"
    anchor = unquote(fragment.split(":~:", 1)[0])
    if anchor and target in pages and anchor not in pages[target].anchors and anchor.lower() != "top":
        return "missing anchor"
    return None


def check_links(files, sources, pages):
    redirects = {}
    for line in sources.get("_redirects", "").splitlines():
        fields = line.split()
        if len(fields) >= 2 and fields[0].startswith("/") and "*" not in fields[0]:
            redirects[fields[0]] = fields[1]

    for name, page in pages.items():
        for line, link, allows_data in page.links:
            error = link_error(link, allows_data, urljoin(SITE_ORIGIN, quote(name)), files, pages, redirects)
            if error:
                yield f"{name}:{line}: {error} ({link})"
    for path, dest in redirects.items():
        error = link_error(path, False, SITE_ORIGIN, files, pages, redirects)
        if error:
            yield f"_redirects: {error} ({path} -> {dest})"


def check_version(sources):
    index = sources.get("index.html", "")
    constants = VERSION_CONSTANT.findall(index)
    if len(constants) != 1:
        yield "index.html: expected exactly one SITE_VERSION constant"
    bare_version = constants[0].split('"')[1][1:] if len(constants) == 1 else None
    bare_literal = re.compile(rf"(?<![\w.]){re.escape(bare_version)}(?![\w.])") if bare_version else None
    for name, text in sources.items():
        if name == "index.html":
            text = VERSION_CONSTANT.sub("", text)
        if name in {"wiki/_review/FRICTION.html", "wiki/search-index.json"}:
            # Both generated files reproduce this historical note from the guide.
            text = text.replace("before the v0.6.0 redesign.", "", 1)
        for line, content in enumerate(text.splitlines(), 1):
            decoded = html.unescape(content)
            if VERSION_LITERAL.search(decoded) or (bare_literal and bare_literal.search(decoded)):
                yield f"{name}:{line}: hard-coded release version"


def check_claims(pages, manifest, repo):
    managed = manifest.get("pages")
    if not isinstance(managed, dict) or "index.html" not in managed:
        yield "claims.toml: expected a [pages.\"index.html\"] proof table"
        return
    for name, proofs in managed.items():
        page = pages.get(name)
        if page is None or not isinstance(proofs, dict):
            yield f"{name}: claims table does not name an HTML page"
            continue
        seen = set()
        for line, claim in page.claims:
            if not claim or not proofs.get(claim):
                yield f"{name}:{line}: claim has no proof ({claim or 'missing data-claim'})"
            seen.add(claim)
        for claim, paths in proofs.items():
            if claim not in seen:
                yield f"{name}: unused claim proof ({claim})"
            if not isinstance(paths, list) or not paths:
                yield f"{name}: claim has no proof ({claim})"
                continue
            for path in paths:
                if not isinstance(path, str) or not path.strip() or Path(path).is_absolute():
                    yield f"{name}: invalid proof path for {claim}"
                    continue
                proof = (repo / path).resolve()
                if not proof.is_relative_to(repo) or not proof.is_file() or not proof.stat().st_size:
                    yield f"{name}: invalid proof path for {claim}"
    # New authored pages also need proofs. The generated guide has its own source review.
    for name in pages.keys() - managed.keys():
        for line, claim in pages[name].claims:
            if claim or not name.startswith("wiki/"):
                yield f"{name}:{line}: claim has no proof ({claim or 'missing data-claim'})"


def check_private_terms(files, sources, terms):
    folded_terms = [term.casefold() for term in terms]
    if not folded_terms:
        return
    for name in sorted(files):
        decoded = html.unescape(sources.get(name, "")).casefold()
        if any(term in name.casefold() for term in folded_terms):
            yield "a site path contains a private term"
        elif any(term in decoded for term in folded_terms):
            yield f"{name}: private term found"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("website", type=Path)
    parser.add_argument("--claims", type=Path, help="proof map (default: design/website-v3/claims.toml)")
    parser.add_argument("--competitor-list", type=Path, help="explicit private term list (one term per line)")
    args = parser.parse_args()
    root = args.website.resolve()
    repo = root.parent
    claims_file = args.claims or repo / "design" / "website-v3" / "claims.toml"
    private_file = args.competitor_list or PRIVATE_LIST

    if not root.is_dir():
        parser.error("website directory does not exist")
    try:
        manifest = tomllib.loads(claims_file.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        print(f"cannot read claims map: {exc}", file=sys.stderr)
        return 1
    try:
        if args.competitor_list is not None and not private_file.is_file():
            raise OSError
        terms = load_denylist(private_file)
    except (OSError, ValueError):
        print("cannot read competitor list", file=sys.stderr)
        return 1

    files = {path.relative_to(root).as_posix() for path in root.rglob("*") if path.is_file()}
    sources = {}
    pages = {}
    for name in sorted(files):
        if Path(name).suffix.lower() in SKIP_SUFFIXES | {".webp", ".avif"}:
            continue
        try:
            sources[name] = (root / name).read_text(encoding="utf-8")
        except (OSError, UnicodeError):
            print(f"{name}: cannot read site text as UTF-8", file=sys.stderr)
            return 1
        if name.endswith(".html"):
            pages[name] = Page(sources[name])
        elif name.endswith(".css"):
            page = Page("")
            page.read_css(sources[name], 1)
            pages[name] = page

    private_errors = list(check_private_terms(files, sources, terms))
    if private_errors:
        print("\n".join(private_errors), file=sys.stderr)
        return 1
    errors = [
        *check_links(files, sources, pages),
        *check_version(sources),
        *check_claims(pages, manifest, repo),
    ]
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    private_status = "private terms checked" if terms else "no private competitor terms configured"
    print(f"site check: clean ({private_status})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
