"""Placeholders in scripts and fixed data: `{{name}}`, `{{name|default}}`.

A string that is only a placeholder becomes the value itself (a number, null); inside a longer string it becomes text.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from typing import Any

PLACEHOLDER = re.compile(r"\{\{([^{}|]+)(?:\|([^{}]*))?\}\}")

Lookup = Callable[[str], Any]


class TemplateError(Exception):
    pass


class Missing:
    """What lookup returns for an unknown variable (None can be a real value)."""


MISSING = Missing()


def _value(lookup: Lookup, name: str, default: str | None) -> Any:
    v = lookup(name.strip())
    if v is MISSING:
        if default is None:
            raise TemplateError(f"placeholder {{{{{name}}}}} has no value")
        return default
    return v


def render(node: Any, lookup: Lookup) -> Any:
    if isinstance(node, str):
        whole = PLACEHOLDER.fullmatch(node)
        if whole:
            return _value(lookup, whole.group(1), whole.group(2))
        return PLACEHOLDER.sub(lambda m: str(_value(lookup, m.group(1), m.group(2))), node)
    if isinstance(node, list):
        return [render(v, lookup) for v in node]
    if isinstance(node, dict):
        return {k: render(v, lookup) for k, v in node.items()}
    return node
