import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "@zoujin/contracts";
import { useStory } from "../stores/story";
import { useUi } from "../stores/ui";
import { useVoice, type Turn } from "../stores/voice";
import { useWorld } from "../stores/world";
import { usePlayer } from "../stores/player";
import { peek, drain } from "../telemetry/telemetry";
import { FakeAudio, voiceFrame } from "../voice/fakeAudio";
import { Session } from "./session";
import { commit, event, FakeSocket, PID, snapshot, welcome } from "./testkit";
import { openPropose } from "./story";
import { setUnauthenticatedHandler } from "./rest";

function open(lastSeq = 0, over: Partial<Api.Snapshot> = {}) {
  const onEnded = vi.fn();
  const audio = new FakeAudio();
  const s = new Session(PID, { onEnded }, "ws://test/live", FakeSocket, audio);
  s.setNames({ "char.melos": "メロス", "char.old-man": "市の老爺" });
  s.start(snapshot({ lastSeq, ...over }));
  const sock = FakeSocket.last();
  sock.open();
  sock.receive(welcome(lastSeq));
  return { s, sock, onEnded, audio };
}

const texts = (sock: FakeSocket) => sock.sent.filter((m) => m.type === "text");

const offeredAction: Api.SituationalAction = {
  actionId: "act.water",
  kind: "give",
  target: "char.melos",
  label: "水を渡す",
  estimatedMinutes: 15,
  melos: null,
  melosMinutes: null,
  melosInTime: null,
  enabled: true,
};
const exit: Api.Interactable = {
  id: "way.castle",
  kind: "go",
  spot: "way.castle",
  label: "王城へ",
  estimatedMinutes: 20,
  enabled: true,
};

describe("world action requests", () => {
  it("sends the offered template and parameters exactly once while pending", () => {
    const { s, sock } = open(0, { actions: [offeredAction] });
    const request = {
      kind: offeredAction.kind,
      actionId: offeredAction.actionId,
      target: "char.melos",
      params: { item: "item.water" },
    };
    expect(s.act(request, offeredAction.label)).toBe(true);
    expect(s.act(request, offeredAction.label)).toBe(false);
    expect(sock.sent.filter((m) => m.type === "action")).toEqual([
      { ...request, type: "action", clientMsgId: expect.any(String) },
    ]);
    expect(useUi.getState().worldAction).toMatchObject({
      label: offeredAction.label,
      status: "pending",
    });
    s.stop();
  });

  it("uses current exits, rejects stale templates, and sends targetless wait", () => {
    const { s, sock } = open(0, { interactables: [exit] });
    expect(
      s.act(
        {
          kind: "give",
          actionId: offeredAction.actionId,
          target: "char.melos",
        },
        "水を渡す",
      ),
    ).toBe(false);
    expect(s.act({ kind: "go", target: "place.unknown" }, "出る")).toBe(false);
    expect(s.act({ kind: "go", target: exit.id }, exit.label)).toBe(true);
    const id = useUi.getState().worldAction!.clientMsgId;
    sock.receive({
      type: "action_result",
      clientMsgId: id,
      status: "refused",
      eventIds: [],
      minutes: 0,
      narration: "門は閉ざされている。",
    });
    expect(s.act({ kind: "wait" }, "待つ")).toBe(true);
    expect(sock.sent.at(-1)).toEqual({
      type: "action",
      clientMsgId: expect.any(String),
      kind: "wait",
    });
    s.stop();
  });

  it("keeps refusals and narration truthful and ignores unrelated results and errors", () => {
    const { s, sock } = open();
    s.act({ kind: "wait" }, "待つ");
    const clientMsgId = useUi.getState().worldAction!.clientMsgId;
    sock.receive({
      type: "error",
      error: {
        code: "invalid_request",
        message: "送れませんでした。",
        retryable: false,
        retryAfterSeconds: null,
      },
    });
    sock.receive({
      type: "action_result",
      clientMsgId: "another-action",
      status: "done",
      eventIds: [],
      minutes: 0,
      narration: "別の動作。",
    });
    expect(useUi.getState().worldAction?.status).toBe("pending");
    sock.receive({
      type: "action_result",
      clientMsgId,
      status: "refused",
      eventIds: [],
      minutes: 0,
      narration: "いまは待てない。",
    });
    expect(useUi.getState().worldAction).toEqual({
      clientMsgId,
      label: "待つ",
      status: "refused",
      minutes: 0,
      narration: "いまは待てない。",
    });
    expect(useVoice.getState().narration).toContain("いまは待てない。");
    s.stop();
  });

  it("an action that took time clears the words said before it; the same line twice shows once", () => {
    const { s, sock } = open();
    const turn = { turnId: "t1", turnSeq: 1, kind: "server" } as const;
    const ended = { ...turn, phase: "settled", ended: true } as const;
    const wait = (minutes: number, during: Turn = ended) => {
      s.act({ kind: "wait" }, "待つ");
      useVoice.setState({ turn: during });
      sock.receive({
        type: "action_result",
        clientMsgId: useUi.getState().worldAction!.clientMsgId,
        status: "done",
        eventIds: [],
        minutes,
        narration: "時が過ぎるのを、静かに待った。",
      });
      useVoice.setState({ turn: ended });
      return useVoice.getState().character?.text;
    };
    useVoice.setState({
      character: {
        turnId: "t1",
        speaker: "char.melos",
        text: "来たのか。",
        final: true,
      },
    });
    expect(wait(60, { ...turn, phase: "speaking" })).toBe("来たのか。"); // not done talking
    expect(wait(0)).toBe("来たのか。");
    expect(wait(1080)).toBeUndefined();
    expect(useVoice.getState().narration).toEqual([
      "時が過ぎるのを、静かに待った。",
    ]);
    s.stop();
  });

  it("marks a lost result unknown, never resends, and accepts its late result", () => {
    const { s, sock } = open();
    s.act({ kind: "wait" }, "待つ");
    const clientMsgId = useUi.getState().worldAction!.clientMsgId;
    sock.drop(1012);
    expect(useUi.getState().worldAction?.status).toBe("unknown");
    expect(s.act({ kind: "wait" }, "待つ")).toBe(false);
    vi.advanceTimersByTime(0);
    const again = FakeSocket.last();
    again.open();
    again.receive(welcome(0));
    expect(again.types()).not.toContain("action");
    expect(useUi.getState().worldAction?.status).toBe("unknown");
    again.receive({
      type: "action_result",
      clientMsgId,
      status: "partial",
      eventIds: [],
      minutes: 10,
      narration: "しばらく時が過ぎた。",
    });
    expect(useUi.getState().worldAction).toMatchObject({
      status: "partial",
      minutes: 10,
    });
    s.focus("char.melos"); // its result leaves the screen to the conversation
    expect(useUi.getState().worldAction).toBeNull();
    s.stop();
  });

  it("does not discard an unsettled conversation or act through a covered story", () => {
    const { s, sock } = open();
    s.focus("char.melos");
    s.say("こんにちは");
    expect(s.act({ kind: "wait" }, "待つ")).toBe(false);
    useVoice.setState({
      turn: { ...useVoice.getState().turn!, phase: "done" },
    });
    expect(s.act({ kind: "wait" }, "待つ")).toBe(false);
    expect(sock.types()).not.toContain("unfocus");
    useVoice.setState({ turn: null, paused: true });
    expect(s.act({ kind: "wait" }, "待つ")).toBe(false);
    useVoice.setState({ paused: false });
    useStory.setState({ overlay: { kind: "memory" } });
    expect(s.act({ kind: "wait" }, "待つ")).toBe(false);
    useStory.setState({ overlay: null });
    useVoice.setState({
      turn: { turnId: "scripted", turnSeq: 0, kind: "server", phase: "done" },
    });
    expect(s.act({ kind: "wait" }, "待つ")).toBe(true);
    expect(sock.types()).toContain("unfocus");
    s.stop();
  });

  it("marks suspension unknown and clears the record when leaving the playthrough", () => {
    const { s } = open();
    s.act({ kind: "wait" }, "待つ");
    s.suspend();
    expect(useUi.getState().worldAction?.status).toBe("unknown");
    s.stop();
    expect(useUi.getState().worldAction).toBeNull();
  });
});

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  drain(500);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setUnauthenticatedHandler(() => {});
});

describe("Session", () => {
  it("probes authentication on abnormal WS loss and returns an expired site password to its gate", async () => {
    const assign = vi.fn();
    const unauthenticated = vi.fn();
    setUnauthenticatedHandler(unauthenticated);
    vi.stubGlobal("window", { location: { assign } });
    const fetch = vi.fn(
      async () =>
        new Response("{}", {
          status: 401,
          headers: { "X-Site-Access": "required" },
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const { s, sock } = open();
    sock.drop(1006);
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/site-access"));
    expect(unauthenticated).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(
      "/v1/me",
      expect.objectContaining({ method: "GET" }),
    );
    s.stop();
  });

  it("limits authentication probes during repeated failed WS reconnects", async () => {
    const fetch = vi.fn(async () => {
      throw new Error("offline");
    });
    vi.stubGlobal("fetch", fetch);
    const { s, sock } = open();
    sock.drop();
    await vi.advanceTimersByTimeAsync(1000);
    FakeSocket.last().drop();
    await vi.advanceTimersByTimeAsync(2000);
    FakeSocket.last().drop();
    expect(fetch).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(30_000);
    FakeSocket.last().drop();
    expect(fetch).toHaveBeenCalledTimes(2);
    s.stop();
  });

  it("waits for connectivity before probing a failed WS handshake", async () => {
    const fetch = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    const network = { onLine: false };
    vi.stubGlobal("navigator", network);
    const { s, sock } = open();
    sock.drop();
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    network.onLine = true;
    FakeSocket.last().drop();
    expect(fetch).toHaveBeenCalledOnce();
    s.stop();
  });

  it("opens on welcome and numbers the turns from 1 on each connection", () => {
    const { s, sock } = open();
    expect(useUi.getState().connection).toBe("open");
    s.focus("char.melos");
    s.say("こんにちは");
    s.say("王のこと");
    expect(texts(sock).map((m) => m.turnSeq)).toEqual([1, 2]);
    expect(texts(sock)[0]).toMatchObject({ text: "こんにちは", via: "typed" });
    expect(String(texts(sock)[0]!.turnId)).toMatch(
      /^turn_[0-7][0-9A-HJKMNP-TV-Z]{25}$/,
    );

    sock.drop();
    expect(useUi.getState().connection).toBe("reconnecting");
    vi.advanceTimersByTime(1000);
    const again = FakeSocket.last();
    again.open();
    again.receive(welcome(0, { lastTurn: lastTurnOf(texts(sock)[1]!) }));
    s.say("つづき");
    expect(texts(again).map((m) => m.turnSeq)).toEqual([1]);
    // focus again after reconnecting (api-contract 4)
    expect(again.types()).toEqual(["hello", "focus", "text"]);
    expect(
      peek()
        .map((e) => e.name)
        .filter((n) => n.startsWith("connection")),
    ).toEqual(["connection_lost", "connection_restored"]);
    // each turn the next one cut short is counted once, when it was cut (7.7)
    expect(peek().filter((e) => e.name === "talk_turn")).toHaveLength(2);
  });

  it("sends what was typed while down after the welcome, and again what the server never saw", () => {
    const { s, sock } = open();
    s.focus("char.melos");
    s.say("届かなかった"); // the socket was already dead: never reached the server
    sock.drop();
    s.say("切れている間に");
    expect(texts(sock)).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    const again = FakeSocket.last();
    again.open();
    again.receive(welcome(0, { lastTurn: null }));
    expect(texts(again).map((m) => [m.text, m.turnSeq])).toEqual([
      ["届かなかった", 1],
      ["切れている間に", 2],
    ]);
    expect(texts(again)[0]!.turnId).toBe(texts(sock)[0]!.turnId);
  });

  it("doesn't send a turn again when the server has it", () => {
    const { s, sock } = open();
    s.focus("char.melos");
    s.say("届いた");
    sock.drop();
    vi.advanceTimersByTime(1000);
    const again = FakeSocket.last();
    again.open();
    again.receive(
      welcome(0, {
        lastTurn: { ...lastTurnOf(texts(sock)[0]!), status: "pending" },
      }),
    );
    expect(texts(again)).toHaveLength(0);
    expect(useVoice.getState().player?.text).toBe("届いた");
  });

  it("shows a typed turn: the player's line, the character's words with the voice, then settled", () => {
    const { s, sock, audio } = open();
    s.focus("char.melos");
    sock.receive({
      type: "session_preparing",
      character: "char.melos",
      reason: "switch",
      etaMs: 800,
    });
    expect(useVoice.getState().session.status).toBe("preparing");
    sock.receive({
      type: "session_ready",
      character: "char.melos",
      voiceAvailable: true,
    });
    expect(useVoice.getState().session.status).toBe("ready");
    s.say("この市の王は");
    const turnId = String(texts(sock)[0]!.turnId);
    expect(useVoice.getState().turn).toMatchObject({
      turnId,
      phase: "waiting",
    });
    sock.receive({
      type: "transcript",
      turnId,
      speaker: "char.melos",
      text: "……なんだと。",
      final: false,
    });
    // the words wait for the voice (frontend-design 7.5)
    expect(useVoice.getState().turn?.phase).toBe("waiting");
    expect(useVoice.getState().character).toBeNull();
    sock.receiveBinary(voiceFrame(1, 400));
    audio.audible(1);
    expect(useVoice.getState().turn?.phase).toBe("speaking");
    sock.receive({
      type: "turn_complete",
      turnId,
      audio: true,
      metrics: { serverReleaseToFirstAudioMs: 850 },
    });
    sock.receive({
      type: "transcript",
      turnId,
      speaker: "char.melos",
      text: "許しておけるものか。",
      final: true,
      source: "live",
    });
    audio.drain(1);
    sock.receive({
      type: "suggestions",
      turnId,
      character: "char.melos",
      items: [{ text: "どうするつもりですか", kind: "ask" }],
    });
    sock.receive({
      type: "turn_settled",
      turnId,
      outcome: "committed",
      eventIds: [],
      minutes: 10,
    });
    const v = useVoice.getState();
    expect(v.player).toMatchObject({ speaker: "player", text: "この市の王は" });
    expect(v.character).toMatchObject({
      speaker: "char.melos",
      text: "許しておけるものか。",
      source: "live",
    });
    expect(v.turn?.phase).toBe("settled");
    expect(v.suggestions?.items).toHaveLength(1);
  });

  it("applies a commit once: clock, events, narration and the light reactions; a resent one changes nothing", () => {
    const { sock } = open(2);
    const e = event({
      type: "action",
      actor: "char.old-man",
      forPlayer: true,
      summary: "老爺が道を教えてくれた",
    });
    const c = commit(3, 3, {
      events: [e],
      patch: { clock: { t: 1080, tLabel: "約束の日・夕方" } },
      memories: [
        {
          character: "char.melos",
          change: "added",
          memoryId: "mem_01JAAAAAAAAAAAAAAAAAAAAAAA",
          text: "王のことを教えてくれた旅の人",
          kind: "impression",
          relationLabel: "様子を見ている",
          relationLevel: 3,
        },
      ],
      narration: ["広場に、夕暮れの風が吹いた。"],
    });
    sock.receive(c);
    const w = useWorld.getState().world!;
    expect(w.lastSeq).toBe(3);
    expect(w.clock.t).toBe(1080);
    expect(w.events).toHaveLength(1);
    expect(useVoice.getState().narration).toEqual([
      "広場に、夕暮れの風が吹いた。",
    ]);
    expect(useUi.getState().toasts.map((t) => [t.head, t.body])).toEqual([
      ["メロスは覚えた", "王のことを教えてくれた旅の人"],
      ["市の老爺が、あなたのために動いた", "老爺が道を教えてくれた"],
    ]);
    // resent after a reconnect
    useUi.setState({ toasts: [] });
    sock.receive(c);
    expect(useWorld.getState().world!.events).toHaveLength(1);
    expect(useVoice.getState().narration).toHaveLength(1);
    expect(useUi.getState().toasts).toEqual([]);
  });

  it("a commit's cue plays once (a resent commit doesn't again); set_piece lines go to the voice", () => {
    const { sock } = open(2);
    const c = commit(3, 3, {
      cue: {
        kind: "arrival_capped",
        speaker: null,
        text: "この足なら、陽の沈む前に着く。",
      },
    });
    sock.receive(c);
    sock.receive(c);
    expect(useVoice.getState().narration).toEqual([
      "この足なら、陽の沈む前に着く。",
    ]);
    vi.advanceTimersByTime(5000);
    sock.receive({
      type: "set_piece",
      pieceId: "piece.workshop-knock",
      lines: [{ narration: "戸は閉ざされたままだ。" }],
    });
    expect(useVoice.getState().narration).toEqual([
      "この足なら、陽の沈む前に着く。",
      "戸は閉ざされたままだ。",
    ]);
  });

  it("after ending_started, the closing set piece and the action's narration go to the staging, not the voice", () => {
    const { sock } = open(2);
    sock.receive({
      type: "ending_started",
      trigger: "story-closed",
      staging: { place: "place.execution-ground", characters: [] },
    });
    sock.receive({
      type: "set_piece",
      pieceId: "piece.curtain",
      lines: [
        { narration: "群衆がどよめいた。" },
        { speaker: "char.melos", line: "セリヌンティウス。" },
      ],
    });
    sock.receive({
      type: "action_result",
      actionId: "act_wait",
      outcome: "done",
      narration: "陽が沈んだ。",
    });
    expect(useStory.getState().ending!.lines).toEqual([
      {
        text: "群衆がどよめいた。",
        speaker: null,
        pieceId: "piece.curtain",
        n: 1,
      },
      {
        text: "セリヌンティウス。",
        speaker: "char.melos",
        pieceId: "piece.curtain",
        n: 2,
      },
      { text: "陽が沈んだ。", speaker: null, early: true },
    ]);
    expect(useVoice.getState().narration).toEqual([]);
    useStory.setState({ ending: null });
  });

  it("a spoken plan thinking when the line drops: with no act end on welcome, the resent commits wait for the act change", () => {
    const { sock } = open(2);
    sock.receive({
      type: "act_ended",
      actId: "act.1",
      recapLines: [],
      options: [],
      freeform: { allowed: true, triesLeft: 2 },
    });
    const a = useStory.getState().actEnd!;
    useStory.setState({ actEnd: { ...a, phase: { k: "thinking" } } });
    sock.drop();
    vi.advanceTimersByTime(1000);
    const again = FakeSocket.last();
    again.open();
    again.receive(welcome(2)); // pending.actEnd: null — the plan went during the drop
    again.receive(commit(3, 3, { narration: ["夜が明けた。"] }));
    // not applied yet: the page still waits, the subtitles don't run ahead of it
    expect(useWorld.getState().world!.lastSeq).toBe(2);
    expect(useVoice.getState().narration).toEqual([]);
    expect(useStory.getState().actEnd!.phase.k).toBe("thinking");
    useStory.setState({ actEnd: null });
  });

  it("fills a gap from /events and the snapshot, then applies what came meanwhile", async () => {
    const { sock } = open(2);
    const missing = [event({ seq: 3 }), event({ seq: 4 })];
    const fetch = vi.fn(async (url: string) => {
      if (url.includes("/events?afterSeq=2"))
        return new Response(JSON.stringify({ events: missing, lastSeq: 4 }), {
          status: 200,
        });
      if (url.endsWith("/snapshot"))
        return new Response(
          JSON.stringify(
            snapshot({
              lastSeq: 4,
              clock: { t: 1100, tLabel: "約束の日・夕方", deadlineT: 5460 },
            }),
          ),
          {
            status: 200,
          },
        );
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", fetch);
    sock.receive(commit(5, 5, { narration: ["五番目"] }));
    await vi.waitFor(() => expect(useWorld.getState().world!.lastSeq).toBe(5));
    const w = useWorld.getState().world!;
    expect(w.clock.t).toBe(1100);
    expect(w.events.map((e) => e.seq)).toEqual([3, 4]);
    expect(useVoice.getState().narration).toEqual(["五番目"]);
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([
      `/v1/playthroughs/${PID}/events?afterSeq=2&limit=50`,
      `/v1/playthroughs/${PID}/snapshot`,
    ]);
  });

  it("ignores and counts message types it doesn't know", () => {
    const { s, sock } = open();
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    sock.receive({ type: "future_feature", detail: "新しい種類のメッセージ" });
    sock.receive({ type: "future_feature" });
    sock.receive({ type: "narration", line: "広場に、夕暮れの風が吹いた。" });
    expect(s.unknown.get("future_feature")).toBe(2);
    expect(debug).toHaveBeenCalledTimes(1);
    expect(useVoice.getState().narration).toEqual([
      "広場に、夕暮れの風が吹いた。",
    ]);
  });

  it("an invalid_request with no turn of ours in flight says nothing", () => {
    const { sock } = open();
    sock.receive({
      type: "error",
      error: {
        code: "invalid_request",
        message: "うまく送れませんでした。",
        retryable: false,
        retryAfterSeconds: null,
      },
    });
    expect(useVoice.getState().narration).toEqual([]);
  });

  it("says the lost turn again on welcome, and treats invalid_request as not delivered", () => {
    const { s, sock } = open();
    s.focus("char.melos");
    s.say("聞こえますか");
    const turnId = String(texts(sock)[0]!.turnId);
    sock.receive({
      type: "error",
      error: {
        code: "invalid_request",
        message: "うまく送れませんでした。",
        retryable: false,
        retryAfterSeconds: null,
      },
    });
    expect(useVoice.getState().turn).toBeNull();
    expect(useVoice.getState().narration).toEqual([
      "もう一度、話しかけてください。",
    ]);
    sock.drop();
    vi.advanceTimersByTime(1000);
    const again = FakeSocket.last();
    again.open();
    again.receive(
      welcome(0, {
        lastTurn: {
          turnId,
          character: "char.melos",
          status: "lost",
          playerText: null,
          characterText: null,
        },
      }),
    );
    expect(useVoice.getState().narration).toEqual([
      "もう一度、話しかけてください。",
      "もう一度、話しかけてください。",
    ]);
    expect(texts(again)).toHaveLength(0);
  });

  it("hands 4001 and 4009 to the screen", () => {
    const { sock, onEnded } = open();
    sock.drop(4009);
    expect(useUi.getState().connection).toBe("taken");
    expect(onEnded).toHaveBeenCalledWith("taken");
    const second = open();
    second.sock.drop(4001);
    expect(second.onEnded).toHaveBeenCalledWith("unauthenticated");
  });

  it("focus goes out at once and survives a reconnect; unfocus clears it", () => {
    const { s, sock } = open();
    s.focus("char.old-man");
    expect(sock.sent.at(-1)).toEqual({
      type: "focus",
      character: "char.old-man",
    });
    expect(usePlayer.getState().focusCharacter).toBe("char.old-man");
    s.unfocus();
    expect(sock.sent.at(-1)).toEqual({ type: "unfocus", reason: "menu" });
    expect(usePlayer.getState().focusCharacter).toBeNull();
  });
});

describe("Session, for the 3D", () => {
  it("puts the player where the snapshot says, then where a commit's patch.player says", () => {
    const { sock } = open(2);
    expect(usePlayer.getState()).toMatchObject({
      place: "place.syracuse-square",
      placed: { place: "place.syracuse-square", spot: "plaza-southwest" },
    });
    const n = usePlayer.getState().placed!.n;
    // a commit without patch.player leaves the player alone
    sock.receive(
      commit(3, 3, { patch: { clock: { t: 1060, tLabel: "約束の日・夕方" } } }),
    );
    expect(usePlayer.getState().placed!.n).toBe(n);
    // a situational action's playerSpot: same place, a spot (api-contract 3.8)
    sock.receive(
      commit(4, 4, { patch: { player: { spot: "old-man-house" } } }),
    );
    expect(usePlayer.getState().placed).toEqual({
      place: "place.syracuse-square",
      spot: "old-man-house",
      n: n + 1,
    });
  });

  it("sends move without waiting; a refusal puts the player back where they came from, with no move for it", () => {
    const { s, sock } = open();
    usePlayer.setState({ place: "place.stonemason-workshop" });
    s.move("place.stonemason-workshop", "place.syracuse-square");
    const m = sock.sent.at(-1)!;
    expect(m).toMatchObject({
      type: "action",
      kind: "move",
      target: "place.stonemason-workshop",
    });
    const n = usePlayer.getState().placed!.n;
    sock.receive({
      type: "action_result",
      clientMsgId: String(m.clientMsgId),
      status: "refused",
      eventIds: [],
      narration: "門は閉ざされている。",
      minutes: 0,
    });
    expect(usePlayer.getState().placed).toEqual({
      place: "place.syracuse-square",
      n: n + 1,
    });
    expect(usePlayer.getState().place).toBe("place.syracuse-square");
    expect(useVoice.getState().narration).toEqual(["門は閉ざされている。"]);
    expect(sock.sent.filter((x) => x.type === "action")).toHaveLength(1);
  });

  it("the commit of the player's own move doesn't place them again: the walk goes on", () => {
    const { s, sock } = open(2);
    usePlayer.setState({ place: "place.stonemason-workshop" });
    s.move("place.stonemason-workshop", "place.syracuse-square");
    const n = usePlayer.getState().placed!.n;
    sock.receive(
      commit(3, 3, {
        patch: { player: { place: "place.stonemason-workshop" } },
      }),
    );
    expect(usePlayer.getState().placed!.n).toBe(n);
    expect(useWorld.getState().world!.player.place).toBe(
      "place.stonemason-workshop",
    );
    // already walked on into the next place when the first one's commit arrives: not pulled back either
    usePlayer.setState({ place: "place.execution-ground" });
    s.move("place.execution-ground", "place.stonemason-workshop");
    sock.receive(
      commit(4, 4, {
        patch: { player: { place: "place.stonemason-workshop" } },
      }),
    );
    expect(usePlayer.getState().placed!.n).toBe(n);
    // put somewhere they didn't walk to (the place shut with them in it)
    sock.receive(
      commit(5, 5, { patch: { player: { place: "place.syracuse-square" } } }),
    );
    expect(usePlayer.getState().placed).toEqual({
      place: "place.syracuse-square",
      n: n + 1,
    });
  });

  it("a move whose result was lost in a drop: after the welcome the snapshot says where the player is", async () => {
    const { s, sock } = open();
    usePlayer.setState({ place: "place.stonemason-workshop" });
    s.move("place.stonemason-workshop", "place.syracuse-square");
    const fetch = vi.fn<(url: string) => Promise<Response>>(
      async () =>
        new Response(JSON.stringify(snapshot({ lastSeq: 0 })), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetch);
    sock.drop(); // refused while down: no action_result now, no commit either
    vi.advanceTimersByTime(1000);
    const again = FakeSocket.last();
    again.open();
    again.receive(welcome(0));
    await vi.waitFor(() =>
      expect(usePlayer.getState().place).toBe("place.syracuse-square"),
    );
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([
      "/v1/me",
      `/v1/playthroughs/${PID}/snapshot`,
    ]);
    // the next welcome has nothing waiting: no snapshot
    again.drop();
    vi.advanceTimersByTime(1000);
    FakeSocket.last().open();
    FakeSocket.last().receive(welcome(0));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("near and far go out as they are; after a reconnect near, focus and a move made while down go again", () => {
    const { s, sock } = open();
    s.near("char.melos");
    expect(sock.sent.at(-1)).toEqual({ type: "near", character: "char.melos" });
    expect(usePlayer.getState().nearCharacter).toBe("char.melos");
    s.far("char.melos");
    expect(sock.sent.at(-1)).toEqual({ type: "far", character: "char.melos" });
    expect(usePlayer.getState().nearCharacter).toBeNull();
    s.near("char.old-man");
    s.focus("char.old-man");
    sock.drop();
    usePlayer.setState({ place: "place.stonemason-workshop" });
    s.move("place.stonemason-workshop", "place.syracuse-square");
    vi.advanceTimersByTime(1000);
    const again = FakeSocket.last();
    again.open();
    again.receive(welcome(0));
    expect(again.types()).toEqual(["hello", "near", "focus", "action"]);
    expect(again.sent.at(-1)).toMatchObject({
      kind: "move",
      target: "place.stonemason-workshop",
    });
  });
});

function lastTurnOf(m: Record<string, unknown>) {
  return {
    turnId: String(m.turnId),
    character: "char.melos",
    status: "settled" as const,
    playerText: String(m.text),
    characterText: null,
  };
}

describe("the act end's plan said aloud (api-contract 3.11)", () => {
  it("held and let go: activity_start purpose act_plan, the page waits for that turn, the result ends it", () => {
    const { s, sock, audio } = open();
    useVoice.setState({ mic: "granted" });
    sock.receive({
      type: "act_ended",
      actId: "act.1",
      recapLines: [],
      options: [],
      freeform: { allowed: true, triesLeft: 2 },
    });
    useStory.setState({
      actEnd: openPropose(useStory.getState().actEnd!),
    });
    s.actPlanPress();
    const start = sock.sent.at(-1)!;
    expect(start).toMatchObject({
      type: "activity_start",
      purpose: "act_plan",
    });
    for (let i = 0; i < 10; i++) audio.micFrame();
    vi.advanceTimersByTime(800);
    s.actPlanRelease();
    expect(sock.sent.at(-1)).toMatchObject({ type: "activity_end" });
    expect(useStory.getState().actEnd!.phase).toEqual({
      k: "thinking",
      turnId: start.turnId,
    });
    sock.receive({
      type: "act_plan_result",
      turnId: String(start.turnId),
      accepted: false,
      narration: ["声が届かなかったようです。もう一度、聞かせてください。"],
      triesLeft: 2,
    });
    expect(useVoice.getState().turn).toBeNull();
    expect(useStory.getState().actEnd!.phase.k).not.toBe("thinking");
  });

  // a try taken back once it had been judged (3.6 ⑦): too late, the result comes all the same and counts
  it("taken back too late: the result still shows and the try is used", () => {
    const { s, sock, audio } = open();
    useVoice.setState({ mic: "granted" });
    sock.receive({
      type: "act_ended",
      actId: "act.1",
      recapLines: [],
      options: [],
      freeform: { allowed: true, triesLeft: 2 },
    });
    useStory.setState({
      actEnd: openPropose(useStory.getState().actEnd!),
    });
    s.actPlanPress();
    const turnId = String(sock.sent.at(-1)!.turnId);
    for (let i = 0; i < 10; i++) audio.micFrame();
    vi.advanceTimersByTime(800);
    s.actPlanRelease();
    s.actPlanRetract();
    expect(sock.sent.at(-1)).toMatchObject({ type: "turn_retract", turnId });
    expect(useStory.getState().actEnd!.phase).toMatchObject({
      k: "thinking",
      retracting: true,
    });
    sock.receive({ type: "turn_retract_result", turnId, status: "too_late" });
    expect(useStory.getState().actEnd!.phase.k).toBe("thinking");
    sock.receive({
      type: "act_plan_result",
      turnId,
      accepted: false,
      narration: ["城門はもう閉じている。"],
      alternative: {
        optionId: "opt.wait",
        label: "夜明けを待つ",
        narration: "夜明けを待つことにした。",
      },
      triesLeft: 1,
    });
    const a = useStory.getState().actEnd!;
    expect(a.phase).toMatchObject({ k: "result", accepted: false });
    expect(a.triesLeft).toBe(1);
  });
});
