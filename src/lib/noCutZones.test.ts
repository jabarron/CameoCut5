import { describe, expect, it } from "vitest";
import { noCutZonesSVG, withNoCutZones } from "./noCutZones";
import { getRegmarkKeepoutRects } from "./regmarks";

describe("no-cut zone overlay", () => {
  it("shades the edge band and one square per registration mark", () => {
    const svg = noCutZonesSVG(215.9, 279.4, 12, getRegmarkKeepoutRects(215.9, 279.4, false));
    expect(svg).toContain('fill-rule="evenodd"');
    expect(svg.match(/<rect x="[^"]+" y="[^"]+" width="30\.000" height="30\.000"/g)).toHaveLength(3);
    expect(svg).toContain('pointer-events="none"');
  });

  it("adds a fourth corner for four-corner marks", () => {
    const svg = noCutZonesSVG(215.9, 279.4, 12, getRegmarkKeepoutRects(215.9, 279.4, true));
    expect(svg.match(/width="30\.000" height="30\.000"/g)).toHaveLength(4);
  });

  it("is inserted inside the sheet SVG, before its closing tag", () => {
    const out = withNoCutZones("<svg><g id=\"print\"/></svg>", "<g id=\"noCutZones\"/>");
    expect(out).toBe("<svg><g id=\"print\"/><g id=\"noCutZones\"/></svg>");
  });
});
