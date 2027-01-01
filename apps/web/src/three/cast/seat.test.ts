import { Group, Object3D, Quaternion, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { sit } from "./seat";

// a body as the packs have it: every bone's own y runs along it, legs straight down, feet forward
function body() {
  const group = new Group();
  const root = new Group();
  group.add(root);
  const bone = (
    parent: Object3D,
    name: string,
    at: [number, number, number],
    dir: [number, number, number],
  ) => {
    const b = new Object3D();
    b.name = name;
    parent.add(b);
    parent.updateWorldMatrix(true, false);
    b.position.copy(parent.worldToLocal(new Vector3(...at)));
    const q = new Quaternion().setFromUnitVectors(
      new Vector3(0, 1, 0),
      new Vector3(...dir).normalize(),
    );
    b.quaternion
      .copy(parent.getWorldQuaternion(new Quaternion()).invert())
      .multiply(q);
    return b;
  };
  const pelvis = bone(root, "pelvis", [0, 1, 0], [0, 1, 0]);
  for (const [s, x] of [
    ["l", 0.1],
    ["r", -0.1],
  ] as const) {
    const thigh = bone(pelvis, `thigh_${s}`, [x, 1, 0], [0, -1, 0]);
    const calf = bone(thigh, `calf_${s}`, [x, 0.5, 0], [0, -1, 0]);
    bone(calf, `foot_${s}`, [x, 0.07, 0], [0, -0.4, 1]);
  }
  return { group, root };
}

const where = (g: Group, name: string) =>
  g.worldToLocal(g.getObjectByName(name)!.getWorldPosition(new Vector3()));

describe("sitting and kneeling", () => {
  it("on the throne: hips on the seat, knees in front, feet low and as flat as standing, whichever way they face", () => {
    const { group, root } = body();
    group.position.set(13, 0.9, 0);
    group.rotation.y = -Math.PI / 2;
    const toes = () =>
      group
        .getObjectByName("foot_l")!
        .getWorldQuaternion(new Quaternion())
        .normalize();
    const before = toes();
    sit(group, root, "throne", 1);
    expect(where(group, "pelvis").y).toBeCloseTo(0.57);
    for (const s of ["l", "r"]) {
      expect(where(group, `calf_${s}`).z).toBeGreaterThan(0.45);
      expect(where(group, `foot_${s}`).y).toBeLessThan(0.25);
    }
    expect(toes().angleTo(before)).toBeCloseTo(0);
  });

  it("on the floor the knees stand up; on one knee, one is down and the other in front", () => {
    const a = body();
    sit(a.group, a.root, "ground", 1);
    expect(where(a.group, "pelvis").y).toBeCloseTo(0.16);
    expect(where(a.group, "calf_l").y).toBeGreaterThan(0.4);
    expect(where(a.group, "foot_l").y).toBeGreaterThan(0);
    const b = body();
    sit(b.group, b.root, "knee", 1);
    expect(where(b.group, "calf_r").y).toBeLessThan(0.1);
    expect(where(b.group, "foot_r").z).toBeLessThan(-0.3);
    expect(where(b.group, "calf_l").z).toBeGreaterThan(0.45);
  });

  it("standing again leaves no trace", () => {
    const { group, root } = body();
    sit(group, root, "ground", 0);
    expect(where(group, "pelvis").y).toBeCloseTo(1);
    expect(where(group, "foot_l").y).toBeCloseTo(0.07);
  });
});
