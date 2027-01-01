// A flame as a soft additive card (castle.md 3.1): the castle's lamps and the ending's torches.
import {
  AdditiveBlending,
  CanvasTexture,
  Color,
  Sprite,
  SpriteMaterial,
  type Texture,
} from "three";

export function flameTexture(): Texture {
  const c = document.createElement("canvas");
  c.width = 32;
  c.height = 64;
  const g = c.getContext("2d")!;
  // a round body and a narrow tongue above it, both gone before the card's edges (no square glow)
  for (const [y, rx, ry] of [
    [44, 15, 19],
    [30, 8, 29],
  ] as const) {
    g.setTransform(rx, 0, 0, ry, 16, y);
    const r = g.createRadialGradient(0, 0.2, 0.03, 0, 0, 1);
    r.addColorStop(0, "rgba(255,240,200,1)");
    r.addColorStop(0.3, "rgba(255,170,70,0.8)");
    r.addColorStop(0.65, "rgba(220,90,20,0.25)");
    r.addColorStop(1, "rgba(120,30,0,0)");
    g.fillStyle = r;
    g.fillRect(-1, -1, 2, 2);
  }
  return new CanvasTexture(c);
}

export function flameSprite(map: Texture): Sprite {
  return new Sprite(
    new SpriteMaterial({
      map,
      color: new Color(3.2, 1.7, 0.7),
      blending: AdditiveBlending,
      depthWrite: false,
      transparent: true,
      fog: false,
    }),
  );
}
