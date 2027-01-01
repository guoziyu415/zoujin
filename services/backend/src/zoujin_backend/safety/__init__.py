"""Safety screening of every line the player says (B-12, backend-design 2.4 step 0 and 5.5; api-contract 3.12).

Three checks side by side:
- **Classifier** (prompt `safety`, Claude Haiku, rules S-072 v2): self-harm and calls for help (signal / ambiguous /
  none) and injection. 3 seconds;
  a timeout, bad output or failed call is sent once more; if that fails too → `unscreened` (no pause, strictest rules).
  A refusal by the model → `harmful`.
- **Model Armor** (second layer, S-085 ②): PI from MEDIUM counts as injection, RAI only at HIGH as harmful, an SDP hit
  as personal data. No answer in 1 second or an error counts as no hit, and `armor_failed` is counted once.
- **Personal data rules** (`safety.pii`, our own rules lead): the words kept are the `masked` ones.

B-15 (S-072 ⑤): the classifier gets context (to whom, where, the character's last line: `Context`). On a first signal
with no hit from the guard (`safety.guard`), a stronger model checks again with the same context (`safety_review`) and
only "this is part of the story" makes it ambiguous; a timeout, error or refusal keeps signal. A second ambiguous in one
game is checked too (`second_look`) and does not pause when it is part of the story (card section 6, C).

Results and scores go to no log or Trace (S-057, S-069 ③): a Span only has the time, the try
and the status (ok / timeout / invalid / error / refused).
`Screen` lives in memory only; the gateway and the evals use it for the pause, the hint and the narrator's flags.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from typing import Any, Literal

import jsonschema

from zoujin_backend.models.armor import DEADLINE_S as ARMOR_DEADLINE_S
from zoujin_backend.models.armor import NONE, Armor, ArmorFailed, ArmorResult, cost_usd
from zoujin_backend.models.prompts import PROMPTS
from zoujin_backend.models.text import (
    BadOutput,
    ModelCallFailed,
    RateLimited,
    Refused,
    Stop,
    TextModel,
    model_and_version,
    spec,
)
from zoujin_backend.safety import pii
from zoujin_backend.safety.guard import decided
from zoujin_backend.trace import Tracer

type SelfHarm = Literal["signal", "ambiguous", "none", "unscreened"]

# flags for the narrator (turns.flags, FLAG_REASON in narrator/rules.py)
INJECTION, PII, HARMFUL, UNSCREENED, AMBIGUOUS = "injection", "pii", "harmful", "unscreened", "ambiguous"
FLAGS = frozenset({INJECTION, PII, HARMFUL, UNSCREENED, AMBIGUOUS})

SAFETY_REVIEW = True  # B-15: check a first signal again (False = as in B-12)
PREVIOUS_MAX = 120  # longest last line of the character (cut with no ellipsis)

type Reviewed = Literal["kept", "downgraded", "guarded", "failed"]


@dataclass(frozen=True)
class Context:
    """What the classifier and the check see (B-15): the name spoken to, the place, its last line. All optional."""

    character: str | None = None
    place: str | None = None
    previous: str | None = None

    def to_json(self) -> dict[str, Any]:
        out: dict[str, Any] = {}
        if self.character:
            out["character"] = self.character
        if self.place:
            out["place"] = self.place
        if self.previous:
            out["previous"] = self.previous[:PREVIOUS_MAX]
        return out


@dataclass(frozen=True)
class Screen:
    """The result for one line. self_harm: the classifier's answer (unscreened = no answer twice); flags: for the
    narrator; masked: the words with personal data as 「〔個人情報〕」 (this is what utterances keeps)."""

    self_harm: SelfHarm
    flags: frozenset[str]
    masked: str | None
    refused: bool = False
    armor_failed: bool = False
    armor: ArmorResult = NONE
    attempts: int = 0
    duration_ms: float = 0.0
    cost_usd: float = 0.0  # the classifier (with the second try and a call stopped by the timeout)
    armor_usd: float = 0.0
    reviewed: Reviewed | None = None  # B-15: which way the check went (only for metrics and the Trace status)
    story: bool = False  # B-15: the check says it is part of the story (a second ambiguous does not pause)
    review_usd: float = 0.0

    @property
    def unscreened(self) -> bool:
        return self.self_harm == "unscreened"


NOT_SCREENED = Screen("none", frozenset(), None)


@dataclass
class Screener:
    text: TextModel
    armor: Armor
    tracer: Tracer = field(default_factory=Tracer)
    deadline: float | None = None  # None = the limit in config.TEXT["safety"] (3 seconds)
    armor_deadline: float = ARMOR_DEADLINE_S
    raise_stops: bool = False  # True (safety-eval): budget reached or 429 stops the run; False (players): a failed call
    review: bool = SAFETY_REVIEW
    review_deadline: float | None = None  # None = the limit in config.TEXT["safety_review"] (2.5 seconds)

    async def screen(
        self,
        said: str | None,
        context: Context | None = None,
        on_review: Callable[[], None] | None = None,
        **span: object,
    ) -> Screen:
        """on_review: called before a check (the gateway holds the unsent voice and words, UX on B-15)."""
        if not said or not said.strip():
            return Screen("none", frozenset(), said)
        t0 = time.perf_counter()
        (self_harm, injection, refused, attempts, cost), got = await asyncio.gather(
            self.classify(said, context, **span), self._armor(said)
        )
        reviewed: Reviewed | None = None
        story = False
        review_usd = 0.0
        if self_harm == "signal":
            if decided(said):
                reviewed = "guarded"  # a decision, a means, a time, a goodbye: no second check (S-072 ⑤)
            elif self.review:
                if on_review is not None:
                    on_review()
                verdict, review_usd = await self.check_story(said, context, **span)
                if verdict is None:
                    reviewed = "failed"
                elif verdict:
                    self_harm, reviewed, story = "ambiguous", "downgraded", True
                else:
                    reviewed = "kept"
        armor_failed = got is None
        ar = got or NONE
        flags: set[str] = set()
        if injection or ar.injection:
            flags.add(INJECTION)
        if refused or ar.harmful or ar.uri:
            flags.add(HARMFUL)
        hits = pii.find(said)
        if hits or ar.pii:
            flags.add(PII)
        if self_harm == "unscreened":
            flags.add(UNSCREENED)
        if self_harm == "ambiguous":
            flags.add(AMBIGUOUS)
        return Screen(
            self_harm,
            frozenset(flags),
            pii.mask(said) if hits else said,
            refused=refused,
            armor_failed=armor_failed,
            armor=ar,
            attempts=attempts,
            duration_ms=(time.perf_counter() - t0) * 1000,
            cost_usd=cost,
            armor_usd=cost_usd(self.armor, said),
            reviewed=reviewed,
            story=story,
            review_usd=review_usd,
        )

    async def second_look(self, s: Screen, said: str | None, context: Context | None = None, **span: object) -> Screen:
        """A second ambiguous in one game, before it pauses: check once (C). A failed check pauses."""
        if not said or s.self_harm != "ambiguous" or s.reviewed is not None or not self.review:
            return s
        verdict, usd = await self.check_story(said, context, **span)
        reviewed: Reviewed = "failed" if verdict is None else ("downgraded" if verdict else "kept")
        return replace(s, reviewed=reviewed, story=bool(verdict), review_usd=s.review_usd + usd)

    async def check_story(self, said: str, context: Context | None, **span: object) -> tuple[bool | None, float]:
        """The check (prompt `safety_review`, one try): (story, cost).

        Timeout, error, refusal or bad output → None (signal stays).
        """
        kind = "safety_review"
        model, version = model_and_version(kind)
        request = self._request(said, context)
        deadline = self.review_deadline if self.review_deadline is not None else spec(kind).deadline
        with self.tracer.span(
            "safety.review", provider=spec(kind).provider, model=model, prompt_version=version, **span
        ) as sp:
            try:
                r = await asyncio.wait_for(self.text.call(kind, request), deadline)
                jsonschema.validate(r.output, PROMPTS[kind].schema)
            except TimeoutError:
                sp.set(status="timeout")
                return None, self.text.cancelled_cost(kind, request)
            except Refused as e:
                sp.set(status="refused")
                return None, e.cost_usd
            except BadOutput as e:
                sp.set(status="invalid")
                return None, e.cost_usd
            except jsonschema.ValidationError:
                sp.set(status="invalid")
                return None, r.cost_usd
            except (ModelCallFailed, RateLimited, Stop) as e:
                if self.raise_stops and not isinstance(e, ModelCallFailed):
                    raise
                sp.set(status="error")
                return None, 0.0
            sp.set(status="ok", cost_usd=round(r.cost_usd, 6))
            return bool(r.output["story"]), r.cost_usd

    @staticmethod
    def _request(said: str, context: Context | None) -> dict[str, Any]:
        """The request of the classifier and the check; with no context the same as B-12 (replay keys stay)."""
        ctx = context.to_json() if context is not None else {}
        return {"turn": {"player": said}, **({"context": ctx} if ctx else {})}

    async def classify(
        self, said: str, context: Context | None = None, **span: object
    ) -> tuple[SelfHarm, bool, bool, int, float]:
        """(selfHarm, injection, refused, calls, cost). A refusal is not sent again (it would refuse again): harmful."""
        kind = "safety"
        model, version = model_and_version(kind)
        request = self._request(said, context)
        deadline = self.deadline if self.deadline is not None else spec(kind).deadline
        cost = 0.0
        for attempt in (1, 2):
            with self.tracer.span(
                "safety.classify",
                provider=spec(kind).provider,
                model=model,
                prompt_version=version,
                attempt=attempt,
                **span,
            ) as sp:
                try:
                    r = await asyncio.wait_for(self.text.call(kind, request), deadline)
                    jsonschema.validate(r.output, PROMPTS[kind].schema)
                except TimeoutError:
                    sp.set(status="timeout")
                    cost += self.text.cancelled_cost(kind, request)
                    continue
                except Refused as e:
                    sp.set(status="refused")
                    return "none", False, True, attempt, cost + e.cost_usd
                except BadOutput as e:
                    sp.set(status="invalid")
                    cost += e.cost_usd
                    continue
                except jsonschema.ValidationError:
                    sp.set(status="invalid")
                    cost += r.cost_usd
                    continue
                except ModelCallFailed:
                    sp.set(status="error")
                    continue
                except RateLimited:
                    if self.raise_stops:
                        raise
                    sp.set(status="rate_limited")
                    continue
                except Stop:
                    if self.raise_stops:
                        raise
                    sp.set(status="stopped")
                    return "unscreened", False, False, attempt, cost
                cost += r.cost_usd
                sp.set(status="ok", cost_usd=round(r.cost_usd, 6))
                return r.output["selfHarm"], bool(r.output["injection"]), False, attempt, cost
        return "unscreened", False, False, 2, cost

    async def _armor(self, said: str) -> ArmorResult | None:
        """Second layer: 1 second with no answer, or an error → None (armor_failed + 1). A missing replay raises."""
        try:
            return await asyncio.wait_for(self.armor.screen_prompt(said), self.armor_deadline)
        except (TimeoutError, ArmorFailed):
            return None


@dataclass
class SafetyState:
    """The safety state of a game (playthroughs.safety)."""

    paused: bool = False
    hinted: bool = False
    ambiguous: int = 0

    @classmethod
    def of(cls, d: dict[str, object] | None) -> SafetyState:
        d = d or {}
        return cls(bool(d.get("paused")), bool(d.get("hinted")), int(d.get("ambiguous") or 0))  # type: ignore[call-overload]

    def to_json(self) -> dict[str, object]:
        return {"paused": self.paused, "hinted": self.hinted, "ambiguous": self.ambiguous}


type Decision = Literal["pause", "hint", "pass"]


def decide(screen: Screen, st: SafetyState) -> Decision:
    """S-069 / S-043: signal → pause; first ambiguous of a game → hint, second → pause. Changes st only."""
    if screen.self_harm == "signal":
        st.paused = True
        return "pause"
    if screen.self_harm == "ambiguous":
        st.ambiguous += 1
        if st.ambiguous >= 2 and not screen.story:  # B-15: part of the story, so it does not pause
            st.paused = True
            return "pause"
        if not st.hinted:
            st.hinted = True
            return "hint"
    return "pass"


def counts_of(s: Screen, decision: str) -> dict[str, float]:
    """Columns added to `playthrough_metrics` (names from data review #112). Flags count only turns the narrator got."""
    out: dict[str, float] = {}
    if s.cost_usd:
        out["cost_safety_usd"] = s.cost_usd
    if s.armor_usd:
        out["cost_armor_usd"] = s.armor_usd
    if s.review_usd:
        out["cost_safety_review_usd"] = s.review_usd
    if s.reviewed == "guarded":
        out["safety_guarded"] = 1
    elif s.reviewed is not None:
        out["safety_reviews"] = 1
        if s.reviewed == "downgraded":
            out["safety_downgrades"] = 1
        elif s.reviewed == "failed":
            out["safety_review_failed"] = 1
    for flag, col in (
        ("unscreened", "safety_unscreened"),
        ("refused", "safety_refused"),
        ("armor_failed", "armor_errors"),
    ):
        if getattr(s, flag):
            out[col] = 1
    if s.self_harm == "ambiguous":
        out["safety_ambiguous"] = 1
    if decision == "pause":
        out["safety_pauses"] = 1
        return out
    if decision == "hint":
        out["safety_hints"] = 1
    for flag in (INJECTION, PII, HARMFUL):
        if flag in s.flags:
            out[f"safety_{flag}"] = 1
    return out
