"""Scripts: `fixtures/sessions/<name>.jsonl`, one step a line (see the README there)."""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

# what starts a turn: letting go of the talk key, or sending text (F-0 does text first)
ALIASES = {"turn": ("activity_end", "text")}
ACTIONS = ("send", "audio", "close", "set", "include")
KEYS = {"on", "timeoutMs", "if", "when", "delayMs", "newServerTurn", "unchecked", "hidden", "note", *ACTIONS}


class ScriptError(Exception):
    pass


@dataclass(frozen=True)
class Audio:
    seconds: float
    chunk_ms: int


@dataclass(frozen=True)
class Step:
    source: str  # "script name:line", for errors
    on: tuple[str, ...] = ()
    timeout_ms: int | None = None  # when `on` does not come: starts this group with {"type": "timeout"}
    cond: tuple[tuple[str, tuple[Any, ...]], ...] = ()  # if: variable → allowed values; all must match
    when: str | None = None
    delay_ms: int = 0
    new_server_turn: bool = False
    send: dict[str, Any] | None = None
    unchecked: bool = False
    hidden: int | None = None
    audio: Audio | None = None
    close: tuple[int, str] | None = None
    assign: dict[str, Any] | None = None  # set: script variables, read with {{var.name}} and if


def _types(v: Any, where: str) -> tuple[str, ...]:
    items = [v] if isinstance(v, str) else v
    if not isinstance(items, list) or not items or not all(isinstance(x, str) for x in items):
        raise ScriptError(f"{where}: on takes one or more client message types")
    out: list[str] = []
    for x in items:
        out.extend(ALIASES.get(x, (x,)))
    return tuple(out)


def _step(raw: dict[str, Any], where: str) -> Step:
    unknown = set(raw) - KEYS
    if unknown:
        raise ScriptError(f"{where}: unknown keys {sorted(unknown)}")
    actions = [a for a in ACTIONS if a in raw]
    if len(actions) > 1:
        raise ScriptError(f"{where}: one thing per step, found {actions}")
    when = raw.get("when")
    if when not in (None, "voice", "text"):
        raise ScriptError(f"{where}: when is voice or text")
    delay = raw.get("delayMs", 0)
    if not isinstance(delay, int) or delay < 0:
        raise ScriptError(f"{where}: delayMs must be a whole number, 0 or more")
    if ("unchecked" in raw or "hidden" in raw) and "send" not in raw:
        raise ScriptError(f"{where}: unchecked and hidden only go with send")
    timeout = raw.get("timeoutMs")
    if timeout is not None and ("on" not in raw or not isinstance(timeout, int) or timeout < 0):
        raise ScriptError(f"{where}: timeoutMs must be a whole number, 0 or more, and only goes with on")
    assign = raw.get("set")
    if assign is not None and (not isinstance(assign, dict) or not assign):
        raise ScriptError(f"{where}: set is {{name: value}}")
    audio = None
    if "audio" in raw:
        a = raw["audio"]
        audio = Audio(float(a["seconds"]), int(a.get("chunkMs", 40)))
    close = None
    if "close" in raw:
        close = (int(raw["close"]["code"]), str(raw["close"].get("reason", "")))
    send = raw.get("send")
    if send is not None and (not isinstance(send, dict) or "type" not in send):
        raise ScriptError(f"{where}: send is one server message with a type")
    cond = raw.get("if", {})
    if not isinstance(cond, dict):
        raise ScriptError(f"{where}: if is {{name: value or list of values}}")
    return Step(
        source=where,
        on=_types(raw["on"], where) if "on" in raw else (),
        timeout_ms=timeout,
        cond=tuple((k, tuple(v) if isinstance(v, list) else (v,)) for k, v in cond.items()),
        when=when,
        delay_ms=delay,
        new_server_turn=bool(raw.get("newServerTurn", False)),
        send=send,
        unchecked=bool(raw.get("unchecked", False)),
        hidden=raw.get("hidden"),
        audio=audio,
        close=close,
        assign=assign,
    )


def load(directory: Path, name: str, _stack: tuple[str, ...] = ()) -> list[Step]:
    """Reads a script; `include` is expanded in place."""
    if name in _stack:
        raise ScriptError(f"scripts include each other: {' → '.join((*_stack, name))}")
    path = directory / f"{name}.jsonl"
    if not path.is_file():
        raise ScriptError(f"no script {name} ({path})")
    steps: list[Step] = []
    for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        where = f"{name}:{n}"
        try:
            raw = json.loads(line)
        except json.JSONDecodeError as e:
            raise ScriptError(f"{where}: not JSON: {e}") from e
        if not isinstance(raw, dict):
            raise ScriptError(f"{where}: a line must be one object")
        if "include" in raw:
            if set(raw) - {"include", "note"}:
                raise ScriptError(f"{where}: an include line has only include (and note)")
            steps.extend(load(directory, raw["include"], (*_stack, name)))
            continue
        steps.append(_step(raw, where))
    return steps


def names(directory: Path) -> list[str]:
    return sorted(p.stem for p in directory.glob("*.jsonl"))
