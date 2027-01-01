import { describe, expect, it } from "vitest";
import {
  firstSide,
  headOff,
  shoulderSide,
  standsToTry,
  TALK,
} from "./talkShot";

// the angle off the line of sight (to the face `distance` beyond the head) of the player's shoulder, at the head's depth
const shoulderOff = (side: number, distance: number) =>
  Math.atan((side - TALK.shoulder) / TALK.back) -
  Math.atan(side / (TALK.back + distance));

describe("the conversation shot in portrait", () => {
  const fov = 42;
  const aspect = 390 / 844;
  const half = Math.atan(Math.tan((fov * Math.PI) / 360) * aspect);
  for (const distance of [0.85, 1.2, 1.4, 2, 3]) {
    it(`at ${distance} m: the player's head out of frame, the shoulder in`, () => {
      const side = shoulderSide(distance, fov, aspect);
      expect(headOff(side, distance, TALK.back)).toBeGreaterThanOrEqual(half);
      expect(shoulderOff(side, distance)).toBeLessThan(half);
    });
  }

  it("something in the way: the other shoulder, then the person alone, the player's head behind the camera", () => {
    const [right, left, ...singles] = standsToTry(0.5, 0.75);
    expect([right, left]).toEqual([
      { side: 0.5, back: 0.75 },
      { side: -0.5, back: 0.75 },
    ]);
    for (const s of singles) expect(s.back).toBeLessThan(0);
    expect(singles.map((s) => Math.sign(s.side))).toEqual([1, -1]);
  });

  it("a staff in the right hand: over the left shoulder first", () => {
    expect(standsToTry(firstSide(true) * 0.5, 0.75)[0]!.side).toBe(-0.5);
    expect(firstSide(false)).toBe(1);
  });
});
