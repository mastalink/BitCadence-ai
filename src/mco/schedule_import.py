"""Import BitCadence schedule YAML without running any of its launchers."""
from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from textwrap import indent

import yaml
from filelock import FileLock

from mco import scheduler
from mco.runtime.paths import atomic_write

_SECTIONS = ("launchers", "schedules", "loops")
ScheduleConfigError = scheduler.ScheduleConfigError


def _document(text: str) -> dict:
    value = yaml.safe_load(text)
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise ScheduleConfigError("A schedule file must contain a YAML mapping")
    for section in _SECTIONS:
        entries = value.get(section)
        if entries is None:
            continue
        if not isinstance(entries, dict) or any(not isinstance(name, str) for name in entries):
            raise ScheduleConfigError(f"{section} must be a mapping with string names")
    return value


def _add_sections(text: str, current: dict, additions: dict) -> str:
    """Keep the existing file text, including comments and unrelated entries."""
    root = yaml.compose(text)
    if root is None or not root.value:
        # Empty or comments-only files can take a new document in place.
        if root is None:
            return text.rstrip() + "\n" + yaml.safe_dump(additions, sort_keys=False)
        return text[:root.start_mark.index] + yaml.safe_dump(additions, sort_keys=False) + text[root.end_mark.index:]
    if root.flow_style:
        merged = {**current, **additions}
        for section, values in additions.items():
            merged[section] = {**(current.get(section) or {}), **values}
        block = yaml.safe_dump(merged, sort_keys=False)
        return text[:root.start_mark.index] + block + text[root.end_mark.index:]

    edits = []
    nodes = list(root.value)
    for index, (key, node) in enumerate(nodes):
        section = key.value
        if section not in additions:
            continue
        add = additions[section]
        if isinstance(node, yaml.MappingNode) and not node.flow_style:
            # Insert before the next top-level key (or before the document end).
            at = nodes[index + 1][0].start_mark if index + 1 < len(nodes) else root.end_mark
            position = at.index - at.column
            if index + 1 == len(nodes) and at.index == len(text):
                position = at.index
            prefix = "" if position == 0 or text[position - 1] == "\n" else "\n"
            edits.append((position, position, prefix + indent(
                yaml.safe_dump(add, sort_keys=False), " " * node.value[0][0].start_mark.column,
            )))
        else:
            values = {**(current.get(section) or {}), **add}
            # Keep the key and its inline comment. Write regular block
            # entries so the existing schedule editors can toggle them.
            line_end = text.find("\n", node.end_mark.index)
            position = len(text) if line_end == -1 else line_end + 1
            prefix = "\n" if line_end == -1 else ""
            edits.append((node.start_mark.index, node.end_mark.index, ""))
            edits.append((position, position, prefix + indent(
                yaml.safe_dump(values, sort_keys=False), "  ",
            )))

    missing = {section: values for section, values in additions.items() if section not in current}
    if missing:
        at = root.end_mark.index
        prefix = "" if at == 0 or text[at - 1] == "\n" else "\n"
        edits.append((at, at, prefix + yaml.safe_dump(missing, sort_keys=False)))
    for start, end, replacement in reversed(edits):
        text = text[:start] + replacement + text[end:]
    return text


def _map_roles(document: dict, role_map: dict[str, str]) -> None:
    for section, fields in (("launchers", ("role", "escalate_to_role")), ("loops", ("until_empty",))):
        entries = document.get(section) or {}
        for name, original in entries.items():
            # YAML aliases can point at the same definition. Apply one mapping
            # step to each definition, even when the maps themselves form a chain.
            entry = entries[name] = dict(original)
            for field in fields:
                role = entry.get(field)
                if isinstance(role, str) and role in role_map:
                    if field == "role" and role_map[role] != role and entry.get("instance"):
                        raise ScheduleConfigError("Remove or update pinned instances before remapping their roles")
                    entry[field] = role_map[role]


def _validate(document: dict) -> None:
    _, schedules = scheduler.parse_config(document)
    now = datetime.now(timezone.utc)
    for schedule in schedules.values():
        if schedule.timezone:
            scheduler._to_zone(now, schedule.timezone)


def _plan(source: dict, target: Path) -> tuple[dict, str]:
    existing = target.read_text(encoding="utf-8") if target.is_file() else ""
    current = _document(existing)
    additions = {}
    expected = dict(current)
    for section in _SECTIONS:
        old = current.get(section) or {}
        new = {}
        for name, value in (source.get(section) or {}).items():
            if name in old and old[name] != value:
                raise ScheduleConfigError(f"Import conflicts with existing {section}.{name}")
            if name not in old:
                new[name] = value
        if new:
            additions[section] = new
            expected[section] = {**old, **new}
    _validate(expected)
    if not additions:
        return {}, existing
    document = _add_sections(existing, current, additions)
    if _document(document) != expected:
        raise ScheduleConfigError("Could not safely add entries to the destination YAML")
    return additions, document


def import_schedules(source: Path, target: Path, role_map: dict[str, str], *, apply: bool = False) -> dict:
    """Plan the entire import before replacing the destination with a valid document."""
    incoming = _document(source.read_text(encoding="utf-8"))
    unknown = set(incoming) - set(_SECTIONS)
    if unknown:
        raise ScheduleConfigError(f"Unknown schedule sections: {', '.join(sorted(map(str, unknown)))}")
    _validate(incoming)
    _map_roles(incoming, role_map)
    additions, _ = _plan(incoming, target)
    if not apply or not additions:
        return additions
    target.parent.mkdir(parents=True, exist_ok=True)
    with FileLock(str(target) + ".lock", timeout=5):
        additions, document = _plan(incoming, target)
        if additions:
            atomic_write(target, document.encode("utf-8"))
    return additions
