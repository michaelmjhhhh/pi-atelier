import { describe, expect, it } from "vitest";
import { createPalette, gradientRgb, parseHexColor } from "../src/palette.js";

describe("contributor colors", () => {
	it("parses only #rrggbb", () => {
		expect(parseHexColor("#00ff7F")).toEqual([0, 255, 127]);
		for (const value of ["00ff00", "#0f0", "#00ff0g", "red", 7, undefined])
			expect(parseHexColor(value)).toBeUndefined();
	});

	it("blends evenly spaced stops: green, yellow, red", () => {
		const stops = [
			[0, 255, 0],
			[255, 255, 0],
			[255, 0, 0],
		] as const;
		expect(gradientRgb(stops, 0)).toEqual([0, 255, 0]);
		expect(gradientRgb(stops, 0.25)).toEqual([128, 255, 0]);
		expect(gradientRgb(stops, 0.5)).toEqual([255, 255, 0]);
		expect(gradientRgb(stops, 1)).toEqual([255, 0, 0]);
		expect(gradientRgb(stops, 7)).toEqual([255, 0, 0]);
		expect(gradientRgb(stops, -1)).toEqual([0, 255, 0]);
	});

	it("paints the exact color on a named theme, and the role fallback otherwise", () => {
		const theme = { name: "dark", fg: (_role: string, text: string) => `<${_role}>${text}` };
		expect(createPalette(theme, true).paintColor([1, 2, 3], "accent", "x")).toBe(
			"\u001b[38;2;1;2;3mx\u001b[39m",
		);
		expect(createPalette(theme, true).paintColor(undefined, "accent", "x")).not.toContain("38;2;1;2;3");
		expect(createPalette({ ...theme, name: "" }, true).paintColor([1, 2, 3], "accent", "x")).not.toContain(
			"38;2;1;2;3",
		);
		expect(createPalette(theme, false).paintColor([1, 2, 3], "accent", "x")).not.toContain("38;2");
	});
});
