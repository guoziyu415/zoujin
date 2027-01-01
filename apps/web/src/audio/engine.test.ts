// The engine while its worklets are still loading (a slow phone): what the characters say meanwhile is kept and played,
// unless the player left, took it back, or the safety card came up. On a stubbed Web Audio.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioEngine } from "./engine";

type Posted = { pcm?: Float32Array; flush?: true };
let posted: Posted[];
let addModule: () => Promise<void>;

const param = () => ({
  value: 1,
  cancelScheduledValues() {},
  setValueAtTime() {},
  linearRampToValueAtTime() {},
});
const node = () => ({
  connect: <T>(n: T): T => n,
  disconnect() {},
  gain: param(),
});

beforeEach(() => {
  posted = [];
  vi.useFakeTimers();
  vi.stubGlobal("navigator", {});
  vi.stubGlobal(
    "AudioContext",
    class {
      state = "running";
      sampleRate = 48_000;
      currentTime = 0;
      destination = {};
      audioWorklet = { addModule: () => addModule() };
      resume = async () => {};
      createBuffer = () => ({});
      createBufferSource = () => ({ connect() {}, start() {}, stop() {} });
      createGain = node;
    },
  );
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      port = { postMessage: (m: Posted) => posted.push(m), onmessage: null };
      connect = <T>(n: T): T => n;
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const voice = () => new Float32Array(2400).fill(0.5);
const heard = () => posted.filter((m) => m.pcm).length;

function loading() {
  let done = () => {};
  const gate = new Promise<void>((r) => (done = r));
  addModule = () => gate;
  const e = new AudioEngine({ capture: "c", play: "p" });
  e.unlock();
  e.startTurn(1);
  e.play(1, voice());
  return { e, done: () => (done(), settle()) };
}

describe("voice that comes before the worklets", () => {
  it("is played once they are in", async () => {
    const { e, done } = loading();
    expect(e.playing()).toBe(true); // so whoever stops the voice flushes it
    await done();
    expect(heard()).toBe(1);
  });

  it("is dropped by a flush", async () => {
    const { e, done } = loading();
    e.flush();
    expect(e.playing()).toBe(false);
    await done();
    expect(heard()).toBe(0);
  });

  it("is dropped by the safety card's fade", async () => {
    const { e, done } = loading();
    e.fadeOut(200);
    vi.advanceTimersByTime(1000);
    await done();
    expect(heard()).toBe(0);
  });
});

it("worklets that failed to load are tried again on the next tap", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let n = 0;
  addModule = () =>
    ++n === 1 ? Promise.reject(new Error("offline")) : Promise.resolve();
  const e = new AudioEngine({ capture: "c", play: "p" });
  e.unlock();
  await settle();
  e.unlock();
  await settle();
  e.startTurn(1);
  e.play(1, voice());
  expect(heard()).toBe(1);
});
