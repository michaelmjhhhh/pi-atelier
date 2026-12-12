export type PaletteRole =
	| "accent"
	| "primary"
	| "muted"
	| "dim"
	| "ready"
	| "working"
	| "input"
	| "output"
	| "cache"
	| "cost"
	| "context"
	| "menu"
	| "success"
	| "caution"
	| "warning"
	| "error"
	| "chartPink"
	| "chartGreen"
	| "chartGold";

export interface PaletteTheme {
	readonly name?: string;
	fg(color: string, text: string): string;
}

/** The subset of Pi's theme that Atelier renders with. */
export interface ThemeLike extends PaletteTheme {
	bold(text: string): string;
}

export type Rgb = readonly [number, number, number];

const GREEN: Rgb = [74, 222, 128];
const GOLD: Rgb = [234, 200, 110];

/** Truecolor values used for every named theme, and by graphics that need RGB. */
export const PALETTE_RGB: Record<PaletteRole, Rgb> = {
	accent: [177, 140, 255],
	primary: [212, 212, 212],
	muted: [128, 128, 128],
	dim: [102, 102, 102],
	ready: [110, 168, 254],
	working: [255, 159, 67],
	input: [110, 168, 254],
	output: [177, 140, 255],
	cache: [125, 211, 252],
	cost: [255, 159, 67],
	context: [110, 168, 254],
	menu: [177, 140, 255],
	success: GREEN,
	caution: GOLD,
	warning: [255, 159, 67],
	error: [255, 93, 115],
	chartPink: [244, 114, 182],
	chartGreen: GREEN,
	chartGold: GOLD,
};

const UNNAMED_THEME: Record<PaletteRole, string> = {
	accent: "accent",
	primary: "text",
	muted: "muted",
	dim: "dim",
	ready: "thinkingLow",
	working: "mdHeading",
	input: "thinkingLow",
	output: "thinkingHigh",
	cache: "syntaxType",
	cost: "mdHeading",
	context: "thinkingLow",
	menu: "thinkingHigh",
	success: "success",
	caution: "warning",
	warning: "warning",
	error: "error",
	chartPink: "syntaxString",
	chartGreen: "success",
	chartGold: "syntaxFunction",
};

/** Without color, only structural roles keep their own theme key; the rest read as plain text. */
const NO_COLOR_ROLES: ReadonlySet<PaletteRole> = new Set(["accent", "muted", "dim", "warning", "error"]);

export interface AtelierPalette {
	readonly colorEnabled: boolean;
	/** Whether paintTint renders role shades rather than falling back to dim. */
	readonly tinted: boolean;
	paint(role: PaletteRole, text: string): string;
	/** A subdued shade of a role for chrome (panel frames, meter tracks); dim without truecolor. */
	paintTint(role: PaletteRole, text: string, strength?: number): string;
	/** An exact color from a contributor; the role on unnamed themes and with color disabled. */
	paintColor(color: Rgb | undefined, fallback: PaletteRole, text: string): string;
	/** Exact foreground and background in one cell; the role alone on unnamed themes and with color disabled. */
	paintColors(foreground: Rgb, background: Rgb, fallback: PaletteRole, text: string): string;
}

/** `#rrggbb` to RGB; undefined for anything else. */
export function parseHexColor(value: unknown): Rgb | undefined {
	if (typeof value !== "string" || !/^#[0-9a-f]{6}$/i.test(value)) return undefined;
	const n = Number.parseInt(value.slice(1), 16);
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Linear blend between evenly spaced stops at `position` (0 to 1). */
export function gradientRgb(stops: readonly Rgb[], position: number): Rgb {
	const first = stops[0];
	if (!first) return [255, 255, 255];
	if (stops.length === 1) return first;
	const scaled = Math.min(1, Math.max(0, position)) * (stops.length - 1);
	const index = Math.min(stops.length - 2, Math.floor(scaled));
	const from = stops[index] ?? first;
	const to = stops[index + 1] ?? from;
	const t = scaled - index;
	const mix = (channel: 0 | 1 | 2) => Math.round(from[channel] + (to[channel] - from[channel]) * t);
	return [mix(0), mix(1), mix(2)];
}

/** The neutral every tint fades toward; mid-grey so tints stay legible on dark and light backgrounds. */
const TINT_BASE: Rgb = [92, 96, 102];

function tintRgb(role: PaletteRole, strength = 0.4): Rgb {
	const mix = (index: 0 | 1 | 2) =>
		Math.round(TINT_BASE[index] + (PALETTE_RGB[role][index] - TINT_BASE[index]) * strength);
	return [mix(0), mix(1), mix(2)];
}

/** `strength` of `color` over `base`: 0 is the base, 1 is the color. */
export function mixRgb(color: Rgb, base: Rgb, strength: number): Rgb {
	const mix = (channel: 0 | 1 | 2) => Math.round(base[channel] + (color[channel] - base[channel]) * strength);
	return [mix(0), mix(1), mix(2)];
}

export function paintRgb([red, green, blue]: Rgb, text: string): string {
	return `\u001b[38;2;${red};${green};${blue}m${text}\u001b[39m`;
}

export function createPalette(theme: PaletteTheme, colorEnabled: boolean): AtelierPalette {
	const tinted = colorEnabled && Boolean(theme.name);
	const paint = (role: PaletteRole, text: string): string => {
		if (!colorEnabled) return theme.fg(NO_COLOR_ROLES.has(role) ? role : "text", text);
		if (!theme.name) return theme.fg(UNNAMED_THEME[role], text);
		return paintRgb(PALETTE_RGB[role], text);
	};
	return {
		colorEnabled,
		tinted,
		paint,
		paintTint(role, text, strength) {
			if (!tinted) return theme.fg("dim", text);
			return paintRgb(tintRgb(role, strength), text);
		},
		paintColor(color, fallback, text) {
			if (!color || !tinted) return paint(fallback, text);
			return paintRgb(color, text);
		},
		paintColors(foreground, background, fallback, text) {
			if (!tinted) return this.paint(fallback, text);
			const [red, green, blue] = background;
			return `\u001b[48;2;${red};${green};${blue}m${paintRgb(foreground, text)}\u001b[49m`;
		},
	};
}
