// The act-end page (ux-design 4.4; slice copy in copy-ja 6): a book page over the darkened scene. The guards' rumour,
// 「三日のあいだ、あなたは──」, the exits (label; where + sub as two wholes that wrap at the full-width space), and
// 「ほかの考えがある」, which turns the lower half into the input: say or type a plan, wait while the dash grows, read
// the narrator's answer. A third try isn't offered (「夜が更けていく。…」). Once an exit is chosen the page waits for
// the act change and takes no more taps. While the page is up, the scene packs of the places it leads to are fetched
// ahead (F-10, UX on #103), so the act change shows no loading screen.
import type { Api } from "@zoujin/contracts";
import { useQuery } from "@tanstack/react-query";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { manifestQuery } from "../../app/queries";
import { play } from "../../net/play";
import {
  backToExits,
  canPropose,
  clearNotHeard,
  openPropose,
  type ActEndState,
} from "../../net/story";
import { openOverlay, useStory } from "../../stores/story";
import { useVoice } from "../../stores/voice";
import { voiceSettings } from "../../voice/settings";
import { actName, copy, fill } from "../copy";
import { Lines } from "../Lines";
import { TEXT_MAX } from "../hud/TextInput";

export const THINKING_LINE_MS = 3000; // 「考えをめぐらせている……」 after 3 s (ux-design 4.4)

const set = (f: (a: ActEndState) => ActEndState) => {
  const a = useStory.getState().actEnd;
  if (a) useStory.setState({ actEnd: f(a) });
};

export function ActEndPage() {
  const a = useStory((s) => s.actEnd);
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  const alt = a?.phase.k === "result" ? a.phase.alternative : undefined;
  usePrefetch([...(a?.end.options ?? []), ...(alt ? [alt] : [])]);
  if (!a) return null;
  const { end, phase } = a;
  const slice = end.actId === "act.1"; // the slice's opening lines are written in the client for now (copy-ja 6)
  const waiting =
    phase.k === "thinking" ||
    phase.k === "chosen" ||
    (phase.k === "result" && phase.accepted);
  return (
    <section
      className="page ae"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ae-title"
      aria-busy={waiting}
      data-phase={phase.k}
    >
      <div className="page-body">
        <h1 id="ae-title" ref={head} tabIndex={-1}>
          {fill(copy["actEnd.title"], { act: actName(end.actId) })}
        </h1>
        {slice && (
          <>
            <p className="ae-rumor">
              <Lines text={copy["actEnd.rumor"]} />
            </p>
            <p>{copy["actEnd.melosLeft"]}</p>
          </>
        )}
        <p className="ae-prompt">
          {copy[slice ? "actEnd.prompt" : "actEnd.prompt.later"]}
          {phase.k === "thinking" && <span className="ae-dash" aria-hidden />}
        </p>
        {phase.k === "choose" && <Exits a={a} />}
        {phase.k === "chosen" && <Exits a={a} />}
        {phase.k === "propose" && <Propose notHeard={phase.notHeard} />}
        {phase.k === "thinking" && phase.turnId && (
          <PlanWords turnId={phase.turnId} />
        )}
        {phase.k === "thinking" && <Thinking />}
        {phase.k === "result" && phase.turnId && !phase.accepted && (
          <PlanWords turnId={phase.turnId} />
        )}
        {phase.k === "result" && <Result phase={phase} />}
        <Recap lines={end.recapLines} />
      </div>
    </section>
  );
}

// each destination's scene pack (manifest scenes[].assetUrl) for the act it lands in (toActId; an older server gives
// none, and a scene split by act then fetches only what its acts share). A failure only means the scene loads later as
// usual.
function usePrefetch(to: Pick<Api.ActOption, "sceneId" | "toActId">[]) {
  const scenes = useQuery(manifestQuery).data?.scenes;
  const key = [...new Set(to.map((d) => `${d.sceneId} ${d.toActId ?? ""}`))]
    .sort()
    .join("\n");
  useEffect(() => {
    if (!scenes || !key) return;
    const urls = new Map(scenes.map((s) => [s.sceneId, s.assetUrl]));
    for (const d of key.split("\n")) {
      const [sceneId = "", act] = d.split(" ");
      const url = urls.get(sceneId);
      if (url)
        void import("../../three/scene/prefetch")
          .then((m) => m.prefetch(url, act || undefined))
          .catch(() => {});
    }
  }, [key, scenes]);
}

function Exits({ a }: { a: ActEndState }) {
  const chosen = a.phase.k === "chosen" ? a.phase.optionId : null;
  const [enRoute, setEnRoute] = useState<Api.ActOption | null>(null);
  if (enRoute?.enRoute)
    return (
      <div className="ae-enroute">
        <p>{enRoute.enRoute.line}</p>
        <div className="ae-two">
          {enRoute.enRoute.choices.map((c) => (
            <button
              key={c.index}
              className="ae-choice"
              disabled={chosen !== null}
              onClick={() => play.actChoose(enRoute.optionId, c.index)}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>
    );
  return (
    <>
      {a.giveUp && <p className="ae-narr">{copy["actEnd.propose.giveUp"]}</p>}
      <ul className="ae-exits">
        {a.end.options.map((o) => (
          <li key={o.optionId}>
            <button
              className="ae-exit"
              disabled={chosen !== null}
              aria-pressed={chosen === o.optionId}
              onClick={() =>
                o.enRoute ? setEnRoute(o) : play.actChoose(o.optionId)
              }
            >
              <span className="ae-label">{o.label}</span>
              <span className="ae-sub">
                <span className="ae-where">{o.where}</span>
                {o.sub && (
                  <>
                    {"　"}
                    <span className="ae-where">{o.sub}</span>
                  </>
                )}
              </span>
              {o.because && <span className="ae-because">{o.because}</span>}
            </button>
          </li>
        ))}
        {canPropose(a) && (
          <li>
            <button
              className="ae-exit other"
              disabled={chosen !== null}
              onClick={() => set(openPropose)}
            >
              <span className="ae-label">{copy["actEnd.other"]}</span>
              <span className="ae-sub">{copy["actEnd.other.sub"]}</span>
            </button>
          </li>
        )}
      </ul>
    </>
  );
}

function Propose({ notHeard }: { notHeard: boolean }) {
  const [text, setText] = useState("");
  // the talk key beside the keyboard when the voice can be used (4.4); else the text field alone
  const mic = useVoice((s) => s.mic);
  const degraded = useVoice((s) => s.degraded);
  const hold = useVoice((s) => s.hold);
  const over = [...text].length > TEXT_MAX;
  function send(e: FormEvent) {
    e.preventDefault();
    if (!text.trim() || over) return;
    play.actPropose(text);
  }
  return (
    <div className="ae-propose">
      <p className="ae-ask" role={notHeard ? "status" : undefined}>
        {notHeard
          ? copy["actEnd.propose.notHeard"]
          : copy["actEnd.propose.prompt"]}
      </p>
      {hold && <PlanWords />}
      <div className="ae-inputs">
        {mic === "granted" && !degraded && <PlanKey />}
        <form className="textinput" onSubmit={send}>
          <input
            aria-label={copy["actEnd.propose.prompt"]}
            placeholder={copy["actEnd.propose.placeholder"]}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              set(clearNotHeard);
            }}
            enterKeyHint="send"
            autoFocus
          />
          <button type="submit" disabled={!text.trim() || over}>
            {copy["actEnd.propose.send"]}
          </button>
        </form>
      </div>
      {over && <p className="error">{copy["text.limit"]}</p>}
      <button className="quiet" onClick={() => set(backToExits)}>
        {copy["actEnd.propose.back"]}
      </button>
    </div>
  );
}

const SLIDE_PX = 60;

// hold to say the plan, let go to send (the talk key's rules; tap mode: two taps); Space or Enter from a keyboard
function PlanKey() {
  const hold = useVoice((s) => s.hold);
  const tap = voiceSettings.tap;
  const startY = useRef(0);
  function down(e: PointerEvent<HTMLButtonElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    if (tap && useVoice.getState().hold) return play.actPlanRelease();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // synthetic events
    }
    startY.current = e.clientY;
    play.actPlanPress();
  }
  // past 60 px up while holding: letting go cancels (7.1)
  function move(e: PointerEvent<HTMLButtonElement>) {
    if (!tap && useVoice.getState().hold)
      play.slide(startY.current - e.clientY > SLIDE_PX);
  }
  function up() {
    if (!tap) play.actPlanRelease();
  }
  function key(e: KeyboardEvent<HTMLButtonElement>, isDown: boolean) {
    if (e.key !== " " && e.key !== "Enter") return;
    e.preventDefault();
    if (isDown && !e.repeat) {
      if (tap && useVoice.getState().hold) play.actPlanRelease();
      else play.actPlanPress();
    } else if (!isDown && !tap) play.actPlanRelease();
  }
  return (
    <button
      className="talk ae-talk"
      data-testid="plan-talk"
      aria-pressed={!!hold}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onKeyDown={(e) => key(e, true)}
      onKeyUp={(e) => key(e, false)}
      onContextMenu={(e) => e.preventDefault()}
    >
      {hold
        ? hold.slide
          ? copy["talk.slideCancel"]
          : copy["talk.listening"]
        : tap
          ? copy["talk.tap"]
          : copy["talk.hold"]}
    </button>
  );
}

// the spoken plan as heard (4.4): live in grey while held, then fixed in 「」 until the answer (a refused one keeps it
// above the reason, to compare)
function PlanWords({ turnId }: { turnId?: string }) {
  const w = useVoice((s) => s.player);
  const held = useVoice((s) => s.turn?.turnId);
  if (!w?.text || w.turnId !== (turnId ?? held)) return null;
  // while held (no turnId on the page yet): as it comes; once let go: fixed, in 「」 (the final words replace it)
  return turnId ? (
    <p className="ae-heard">「{w.text}」</p>
  ) : (
    <p className="ae-heard partial">{w.text}</p>
  );
}

function Thinking() {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLate(true), THINKING_LINE_MS);
    return () => clearTimeout(t);
  }, []);
  return (
    <p className="ae-narr" role="status">
      {late ? copy["actEnd.propose.thinking"] : ""}
    </p>
  );
}

function Result({
  phase,
}: {
  phase: Extract<ActEndState["phase"], { k: "result" }>;
}) {
  return (
    <div className="ae-result" role="status">
      {phase.narration.map((l, i) => (
        <p key={i} className="ae-narr">
          {l}
        </p>
      ))}
      {/* what 「そうする」 would do: the narrator's words may not name it */}
      {phase.alternative && (
        <p className="ae-narr" data-testid="ae-alternative">
          {fill(copy["actEnd.propose.alt"], { label: phase.alternative.label })}
        </p>
      )}
      {!phase.accepted && (
        <div className="ae-two">
          {phase.alternative && (
            <button
              className="ae-choice"
              onClick={() => play.actChoose(phase.alternative!.optionId)}
            >
              {copy["actEnd.propose.alt.yes"]}
            </button>
          )}
          <button className="ae-choice" onClick={() => set(backToExits)}>
            {copy["actEnd.propose.alt.no"]}
          </button>
        </div>
      )}
    </div>
  );
}

function Recap({ lines }: { lines: string[] }) {
  return (
    <details className="ae-recap">
      <summary>{fill(copy["actEnd.summary"], { n: lines.length })}</summary>
      {lines.length ? (
        <ul>
          {lines.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      ) : (
        <p>{copy["actEnd.summary.empty"]}</p>
      )}
      <button className="quiet" onClick={() => openOverlay({ kind: "map" })}>
        {copy["actEnd.summary.map"]}
      </button>
    </details>
  );
}
