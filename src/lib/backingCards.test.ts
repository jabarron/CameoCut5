import { describe, expect, it } from "vitest";
import { cardRect, minGapForCards, roundedRectContour } from "./backingCards";
import { boundingBox } from "./geometry";

describe("backing cards", () => {
  it("grows the sticker box by the border on every side", () => {
    expect(cardRect({ x: 20, y: 30, w: 50, h: 40 }, 3)).toEqual({ x: 17, y: 27, w: 56, h: 46 });
  });

  it("draws a rounded rectangle that fills exactly its box", () => {
    const rect = { x: 10, y: 10, w: 40, h: 30 };
    const b = boundingBox([roundedRectContour(rect, 3)]);
    expect(b.minX).toBeCloseTo(10);
    expect(b.minY).toBeCloseTo(10);
    expect(b.maxX).toBeCloseTo(50);
    expect(b.maxY).toBeCloseTo(40);
  });

  it("cuts the corners off (no point at the box corner)", () => {
    const pts = roundedRectContour({ x: 0, y: 0, w: 20, h: 20 }, 3);
    expect(pts.some(([x, y]) => x === 0 && y === 0)).toBe(false);
  });

  it("falls back to a plain rectangle with radius 0 and clamps big radii", () => {
    expect(roundedRectContour({ x: 0, y: 0, w: 10, h: 10 }, 0)).toHaveLength(4);
    const b = boundingBox([roundedRectContour({ x: 0, y: 0, w: 10, h: 6 }, 99)]);
    expect(b.maxX).toBeCloseTo(10);
    expect(b.maxY).toBeCloseTo(6);
  });

  it("asks for a gap of two borders plus a little backing between cards", () => {
    expect(minGapForCards(3)).toBe(7);
  });
});
