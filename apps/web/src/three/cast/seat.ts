// Sitting and kneeling for the realistic bodies (castle.md 3.2): their clips only stand, walk and run, so the legs and
// arms are turned after the clips have played. Every limb turns by the shortest way from where the clip left it, which
// keeps its twist (the knees stay in front). Directions are the person's own: x to their left, y up, z forward.
import { Quaternion, Vector3, type Object3D } from "three";

export type Seat = "throne" | "ground" | "knee";
type Dir = [number, number, number];
type Limbs = { thigh: Dir; calf: Dir; upperarm?: Dir; lowerarm?: Dir };
// hips: the pelvis above the floor (metres); flat: the feet stay on the floor as the clip has them
type Pose = { hips: number; l: Limbs; r: Limbs; flat: [boolean, boolean] };

const mirrored = (l: Limbs): Limbs => {
  const m = ([x, y, z]: Dir): Dir => [-x, y, z];
  return {
    thigh: m(l.thigh),
    calf: m(l.calf),
    ...(l.upperarm ? { upperarm: m(l.upperarm) } : {}),
    ...(l.lowerarm ? { lowerarm: m(l.lowerarm) } : {}),
  };
};
const both = (hips: number, l: Limbs): Pose => ({
  hips,
  l,
  r: mirrored(l),
  flat: [true, true],
});

export const SEATS: Record<Seat, Pose> = {
  // upright, the feet on the footstool, the forearms along the arms of the chair
  throne: both(0.57, {
    thigh: [0.16, 0.06, 1],
    calf: [0, -1, 0.22],
    upperarm: [0.32, -0.9, 0.25],
    lowerarm: [0.06, -0.12, 1],
  }),
  // on the floor, knees drawn up, the wrists together before them
  ground: both(0.16, {
    thigh: [0.2, 0.66, 0.76],
    calf: [0.02, -0.88, 0.42],
    upperarm: [0.14, -0.72, 0.6],
    lowerarm: [-0.42, 0.12, 0.9],
  }),
  // down on the right knee
  knee: {
    hips: 0.52,
    l: { thigh: [0.1, -0.02, 1], calf: [0, -1, 0] },
    r: { thigh: [-0.05, -1, 0.05], calf: [0, -0.06, -1] },
    flat: [true, false],
  },
};

const UP = new Vector3(0, 1, 0);
const to = new Vector3();
const from = new Vector3();
const world = new Quaternion();
const parent = new Quaternion();
const turn = new Quaternion();

const setWorld = (bone: Object3D, q: Quaternion) => {
  bone.parent!.getWorldQuaternion(parent);
  bone.quaternion.copy(parent.invert().multiply(q));
};

// the bone (its own y runs along it) turned towards dir, by the share w
function aim(bone: Object3D, dir: Dir, facing: Quaternion, w: number): void {
  bone.getWorldQuaternion(world);
  from.copy(UP).applyQuaternion(world);
  to.set(...dir)
    .normalize()
    .applyQuaternion(facing);
  turn.setFromUnitVectors(from, to);
  setWorld(bone, new Quaternion().slerp(turn, w).multiply(world));
}

/** root: the body inside the person's group, after its clips have played this frame. w: 0 standing .. 1 down. */
export function sit(
  group: Object3D,
  root: Object3D,
  seat: Seat,
  w: number,
): void {
  const pelvis = root.getObjectByName("pelvis");
  if (!pelvis) return;
  const pose = SEATS[seat];
  const facing = group.getWorldQuaternion(new Quaternion());
  const ground = group.getWorldPosition(from).y;
  root.position.y = 0;
  const hips = pelvis.getWorldPosition(to).y - ground;
  root.position.y = -Math.max(0, hips - pose.hips) * w;
  (["l", "r"] as const).forEach((side, i) => {
    const bone = (name: string) => root.getObjectByName(`${name}_${side}`);
    const limbs = pose[side];
    const foot = bone("foot");
    const flat = foot?.getWorldQuaternion(new Quaternion());
    for (const name of ["thigh", "calf", "upperarm", "lowerarm"] as const) {
      const dir = limbs[name];
      const b = bone(name);
      if (dir && b) aim(b, dir, facing, w);
    }
    if (foot && flat && pose.flat[i]) setWorld(foot, flat);
  });
}
