"""B-19：2 つの新しい役柄（石屋の弟子、村の牧童）の始まり：最初に話しかける人物、呼び方、開始時の助け合いを
状況説明に入れる。

完全版の世界モデル（`1.0.0-draft`）を読むだけで、データベースにはつながない。着地して先に話しかける WebSocket 上の
確認は `test_gateway_b19.py` にある。
"""

from __future__ import annotations

import pytest
from zoujin_backend.config import REPO
from zoujin_backend.gateway import brief
from zoujin_backend.narrator import roles, rules
from zoujin_backend.narrator.pipeline import TurnInput
from zoujin_backend.projection import snapshot
from zoujin_backend.world import Library
from zoujin_worldsim import SimState, apply, initial_state, opening

DRAFT = REPO / "worlds" / "hashire-merosu" / "1.0.0-draft" / "world.json"
LIB = Library(REPO / "worlds", REPO / "assets" / "scenes", DRAFT)
_book = LIB.book("hashire-merosu")
assert _book is not None
BOOK = _book


def settled(role: str) -> SimState:
    """このロールの開始時刻まで進めた状態。"""
    return opening(BOOK.world, role, None, ("t", BOOK.roles[role]["startT"]))[1]


@pytest.mark.parametrize(
    ("role", "who", "act"),
    [
        ("role.traveler", "char.old-man", "act.1"),
        ("role.apprentice", "char.selinuntius", "act.1"),
        ("role.shepherd-boy", "char.melos", "act.3"),
    ],
)
def test_each_role_has_an_opener_at_its_start(role: str, who: str, act: str) -> None:
    got = roles.start_arrival(BOOK, role)
    assert got == {"actId": act, "line": BOOK.roles[role]["summary"], "opener": who}


def test_a_role_without_an_opening_aid_has_no_opener() -> None:
    assert roles.start_arrival(BOOK, "role.guard") is None  # 第 2 版の役柄で、世界モデルにはまだ開始時の助け合いがない
    assert roles.start_arrival(BOOK, "role.nobody") is None


def test_the_apprentice_brief_names_the_address_and_the_opening_aid() -> None:
    state = initial_state(BOOK.world, "role.apprentice")
    text = brief.build(BOOK, state, "char.selinuntius").system
    assert "石屋の弟子（顔見知り）" in text
    assert "呼び方：おまえ／弟子よ" in text
    assert "相手があなたにしてくれそうなこと：親方の留守、工房を守ると約束する" in text
    assert "託す" not in text  # 「相手があなたに」の項目はあとのこと：登場人物に渡さない（ネタバレ）


def test_the_shepherd_boy_brief_for_melos() -> None:
    state = initial_state(BOOK.world, "role.shepherd-boy")
    state["t"] = BOOK.roles["role.shepherd-boy"]["startT"]
    text = brief.build(BOOK, state, "char.melos").system
    assert "村の牧童（顔見知り）" in text and "呼び方：坊主" in text
    assert "相手があなたにしてくれそうなこと：よろめいて村に戻ったメロスに水を一杯差し出す" in text
    assert "三日のうちに戻るという約束" not in text


def test_the_opening_aid_leaves_the_brief_after_the_start_act() -> None:
    state = initial_state(BOOK.world, "role.apprentice")
    state["t"] = 1440  # 第二幕
    text = brief.build(BOOK, state, "char.selinuntius").system
    assert "呼び方：おまえ／弟子よ" in text
    assert "相手があなたにしてくれそうなこと" not in text


def test_other_characters_get_only_the_address() -> None:
    state = initial_state(BOOK.world, "role.apprentice")
    assert roles.brief_lines(BOOK, state, "char.king") == ["呼び方：おまえ／弟子よ"]


def test_a_done_aid_leaves_the_brief() -> None:
    state = initial_state(BOOK.world, "role.traveler")
    assert any("家まで送る" in x for x in roles.brief_lines(BOOK, state, "char.old-man"))
    state["vars"]["var.player.walkedOldManHome"] = True
    assert roles.brief_lines(BOOK, state, "char.old-man") == ["呼び方：旅の方"]


def test_the_opener_is_there_when_the_game_starts() -> None:
    """最初に話しかける人物は、プレイヤーの始まるシーンにいる。メロスはちょうど村に着いたところ。"""
    for role in ("role.traveler", "role.apprentice"):
        assert roles.start_effects(BOOK, settled(role)) == []
    state = settled("role.shepherd-boy")
    assert state["locations"]["char.melos"] == "place.road-to-city"
    assert roles.start_effects(BOOK, state) == [
        {"op": "relocate", "character": "char.melos", "place": "place.melos-home", "spot": "road-arrive"}
    ]


def _started() -> SimState:
    state = settled("role.shepherd-boy")
    event = {"t": state["t"], "type": "action", "actor": "system", "effects": roles.start_effects(BOOK, state)}
    return apply(BOOK.world, state, event)


def test_the_first_talk_with_melos_counts() -> None:
    """Melos stands a few steps away, over the edge of the next place, and speaks first: R7 used to say he isn't here,
    so nothing said in the first conversation was kept."""
    state = _started()
    assert state["vars"]["var.player.location"] == "place.village"
    assert state["locations"]["char.melos"] == "place.melos-home"
    said = {
        "actor": "char.melos",
        "type": "say",
        "origin": "dialogue",
        "t": state["t"],
        "summary": "メロスは礼を言った",
    }
    said |= {"causes": [], "effects": []}
    assert rules.judge(BOOK.world, state, said, turn=TurnInput("char.melos", "やあ").rules) == []
    hits = rules.judge(BOOK.world, state, said, turn=TurnInput("char.sister", "やあ").rules)
    assert [h.rule for h in hits] == ["R7-capability"]  # only the one talked with
    # someone in another scene stays out of reach, talked with or not
    far = {**said, "actor": "char.king"}
    assert rules.judge(BOOK.world, state, far, turn=TurnInput("char.king", "やあ").rules) != []


def test_nobody_is_put_inside_the_player() -> None:
    """After a reload at Melos's house, where he stands on the spot the player would arrive at."""
    state = _started()
    state["vars"]["var.player.location"] = "place.melos-home"
    snap = snapshot(BOOK, "pt", "role.shepherd-boy", "active", state, 1, None)
    spots = [c["spot"] for c in snap["characters"] if "spot" in c]
    assert "road-arrive" in spots and snap["player"]["spot"] not in spots
