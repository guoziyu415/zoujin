"""The mock's whole state and settings; REST (rest.py) and WebSocket (ws.py) both take them from here."""

from __future__ import annotations

import copy
import json
import logging
import secrets
from dataclasses import dataclass, field
from functools import cache
from pathlib import Path
from typing import Any

from zoujin_backend.clock import Labels
from zoujin_backend.ids import IdGen
from zoujin_backend.manifest import Manifest, generate
from zoujin_backend.mock import scripts
from zoujin_backend.mock.live import Live
from zoujin_backend.mock.state import Playthrough, Session
from zoujin_backend.mock.templates import MISSING, render
from zoujin_backend.schemas import SchemaBook
from zoujin_backend.world import Book

log = logging.getLogger("zoujin.mock")

Json = Any

# services/backend/src/zoujin_backend/mock/core.py → the repository root
REPO = Path(__file__).resolve().parents[5]
INVITE_CODE = "mock"  # the only code it accepts (B-1)
COOKIE = "zj_session"
DEFAULT_SCENARIO = "tour"


@dataclass(frozen=True)
class Config:
    repo: Path = REPO
    speed: float = 1.0
    scenario: str = DEFAULT_SCENARIO
    strict: bool = False  # for tests: raise on a script or check error instead of only logging it
    allow_origins: tuple[str, ...] = ()
    seed: int | None = None
    voices: Path | None = None  # for tests: in place of assets/voice
    scene_packs: Path | None = None  # for tests: in place of assets/scenes

    @property
    def fixtures(self) -> Path:
        return self.repo / "fixtures"

    @property
    def sessions_dir(self) -> Path:
        return self.fixtures / "sessions"

    @property
    def rest_dir(self) -> Path:
        return self.fixtures / "mock" / "rest"

    @property
    def schemas(self) -> Path:
        return self.repo / "packages" / "contracts" / "schemas"

    @property
    def voice_dir(self) -> Path:
        """Recorded lines (B-6): `<voice_dir>/<book>/voices.json` and the audio files."""
        return self.voices or self.repo / "assets" / "voice"

    @property
    def packs(self) -> Path:
        """Scene packs (B-7): `scenes[].assetUrl` of the manifest."""
        return self.scene_packs or self.repo / "assets" / "scenes"

    @property
    def world(self) -> Path:
        """Plays the slice (the traveller, the plaza, メロス and the 老爺), so its manifest and labels."""
        return self.repo / "worlds" / "hashire-merosu" / "1.0.0-slice" / "world.json"


@cache
def _read(path: Path) -> Json:
    return json.loads(path.read_text(encoding="utf-8"))


@dataclass
class Mock:
    config: Config
    book: SchemaBook = field(init=False)
    labels: Labels = field(init=False)
    ids: IdGen = field(init=False)
    scenario: str = field(init=False)
    sessions: dict[str, Session] = field(default_factory=dict)
    playthroughs: dict[str, Playthrough] = field(default_factory=dict)
    lives: dict[str, Live] = field(default_factory=dict)
    idempotency: dict[tuple[str, str], tuple[str, int, bytes]] = field(default_factory=dict)
    login_failures: int = 0
    content: Manifest = field(init=False)  # the fixed content of 2.1, made once at start
    world_book: Book = field(init=False)

    def __post_init__(self) -> None:
        self.book = SchemaBook(self.config.schemas)
        self.labels = Labels(self.config.world)
        world = _read(self.config.world)
        self.world_book = Book(book_id=world["book"]["id"], world=world, path=self.config.world)
        self.content = generate(  # the same generator as the real gateway (B-7)
            self.world_book,
            self.book,
            packs=self.config.packs,
            voices=self.config.voice_dir,
        )
        self.ids = IdGen(self.config.seed)
        self.scenario = self.config.scenario
        scripts.load(self.config.sessions_dir, self.scenario)  # a mistake in a script shows at start

    def reset(self) -> None:
        for live in self.lives.values():
            live.stop()
        self.sessions.clear()
        self.playthroughs.clear()
        self.lives.clear()
        self.idempotency.clear()
        self.login_failures = 0
        self.scenario = self.config.scenario

    # -- fixed data --

    def fixture(self, rel: str) -> Json:
        return copy.deepcopy(_read(self.config.rest_dir / rel))

    def rendered(self, rel: str, pt: Playthrough | None = None, **extra: Any) -> Json:
        def lookup(name: str) -> Any:
            if name in extra:
                return extra[name]
            if pt is not None:
                if name == "playthroughId":
                    return pt.pid
                if name.startswith("id:"):
                    _, prefix, key = name.split(":", 2)
                    return pt.named_id(prefix, key)
            return MISSING

        return render(self.fixture(rel), lookup)

    def manifest(self, book_id: str) -> Json | None:
        return copy.deepcopy(self.content.doc) if book_id == self.content.book_id else None

    def voice_file(self, book_id: str, name: str) -> Path | None:
        return self.content.voice_file(book_id, name)

    # -- sessions and games --

    def new_session(self) -> Session:
        s = Session(sid=secrets.token_urlsafe(24), user_ref=self.ids.new("u"))
        self.sessions[s.sid] = s
        return s

    def session(self, sid: str | None) -> Session | None:
        s = self.sessions.get(sid or "")
        return s if s is not None and not s.expired else None

    def active(self, s: Session) -> Playthrough | None:
        for pt in self.playthroughs.values():
            if pt.owner == s.sid and pt.status == "active":
                return pt
        return None

    def active_ref(self, pt: Playthrough) -> Json:
        roles = {r["roleId"]: r["name"] for r in (self.manifest("hashire-merosu") or {"roles": []})["roles"]}
        return {
            "playthroughId": pt.pid,
            "roleId": pt.role_id,
            "roleName": roles.get(pt.role_id, pt.role_id),
            "actId": pt.snapshot["actId"],
            "tLabel": pt.snapshot["clock"]["tLabel"],
            "updatedAt": pt.updated_at,
        }

    def create(self, s: Session, role_id: str) -> Playthrough:
        pt = Playthrough(pid=self.ids.new("pt"), owner=s.sid, role_id=role_id, snapshot={}, ids=self.ids)
        snap = self.rendered("snapshot.json", pt)
        snap["player"]["roleId"] = role_id
        pt.snapshot = snap
        self.playthroughs[pt.pid] = pt
        return pt

    def live(self, pt: Playthrough) -> Live:
        if pt.pid not in self.lives:
            self.lives[pt.pid] = Live(pt, self.book, self.labels, speed=self.config.speed, strict=self.config.strict)
        return self.lives[pt.pid]

    def start_script(self, pt: Playthrough) -> None:
        self.live(pt).start(scripts.load(self.config.sessions_dir, self.scenario))

    def set_scenario(self, name: str) -> None:
        """Changes the script: new games use it, running ones start it from the top (commits stay, numbers go on)."""
        scripts.load(self.config.sessions_dir, name)
        self.scenario = name
        for pid, live in self.lives.items():
            pt = self.playthroughs[pid]
            if live.task is not None and pt.status == "active":
                pt.names.clear()  # a script run again makes new event ids, so none clash with sent ones
                self.start_script(pt)

    def advance(self, pt: Playthrough, minutes: int) -> Json:
        """Fast-forward (not in production, section 7): only the clock, one commit with patch.clock, numbers go on."""
        t = pt.snapshot["clock"]["t"] + minutes
        commit: Json = {
            "type": "commit",
            "events": [],
            "patch": {"clock": {"t": t, "tLabel": self.labels.label(t)}},
            "memories": [],
            "promises": [],
            "narration": [],
            "cue": None,
            "reveal": None,
        }
        return commit
