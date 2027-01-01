// The conversation's over-the-shoulder shot (ux-design 6.3): how far to the side of the player's head the camera goes
// in portrait so that only the shoulder shows. The camera aims at the other person's face, so its line of sight
// crosses the player's head closer in the nearer the two stand: the side offset grows as they come closer.
export const TALK = {
  back: 0.75, // camera behind the player's head, metres
  headR: 0.13, // a head's radius, with a little margin
  shoulder: 0.18, // the shoulder's distance to the side of the head's centre
};
const SIDE_MIN = 0.35;
const SIDE_MAX = 1;

// how far (radians) the player's head's inner edge is off the line of sight to a face `distance` beyond the head, with
// the camera `side` metres to the side and `back` behind
export const headOff = (side: number, distance: number, back: number) =>
  Math.atan(side / back) -
  Math.atan(side / (back + distance)) -
  Math.asin(Math.min(1, TALK.headR / Math.hypot(back, side)));

// portrait: the smallest side offset that puts the player's head just out of the frame, its shoulder still in at the
// left edge; where none does (very close together), the one that comes nearest. `distance`: head to the other person's
// face (level), `fov` the vertical field of view in degrees, `aspect` w / h
export function shoulderSide(
  distance: number,
  fov: number,
  aspect: number,
  back = TALK.back,
): number {
  const half = Math.atan(Math.tan((fov * Math.PI) / 360) * aspect); // half the horizontal field of view
  const d = Math.max(0.5, distance);
  let best = SIDE_MIN;
  for (let s = SIDE_MIN; s <= SIDE_MAX + 1e-9; s += 0.01) {
    if (headOff(s, d, back) >= half) return s;
    if (headOff(s, d, back) > headOff(best, d, back)) best = s;
  }
  return best;
}

// where the camera may stand, in order, until nothing (a stall's post, a wall) is between it and the person's face: over
// one shoulder, over the other, then beside the player's head, which leaves the person alone in the picture (ux-design
// 6.3). Not closer in behind the head: there it covers the face.
export type Stand = { side: number; back: number };
const SINGLE = { side: 0.22, back: -0.12 };
export const standsToTry = (side: number, back: number): Stand[] => [
  { side, back },
  { side: -side, back },
  { side: Math.sign(side) * SINGLE.side, back: SINGLE.back },
  { side: -Math.sign(side) * SINGLE.side, back: SINGLE.back },
];

// which shoulder first: the right one (positive), or the left for who holds something long in the right hand
export const firstSide = (holdsRight: boolean): 1 | -1 => (holdsRight ? -1 : 1);
