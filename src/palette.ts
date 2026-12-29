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
	if (typeof value !== "string" || value.length !== 7 || value.charCodeAt(0) !== 35) return undefined;
	let n = 0;
	for (let i = 1; i < 7; i += 1) {
		const c = value.charCodeAt(i);
		const digit =
			c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
		if (digit < 0) return undefined;
		n = (n << 4) | digit;
	}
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
	return [
		Math.round(from[0] + (to[0] - from[0]) * t),
		Math.round(from[1] + (to[1] - from[1]) * t),
		Math.round(from[2] + (to[2] - from[2]) * t),
	];
}

/** The neutral every tint fades toward; mid-grey so tints stay legible on dark and light backgrounds. */
const TINT_BASE: Rgb = [92, 96, 102];

/** `strength` of `color` over `base`: 0 is the base, 1 is the color. */
export function mixRgb(color: Rgb, base: Rgb, strength: number): Rgb {
	return [
		Math.round(base[0] + (color[0] - base[0]) * strength),
		Math.round(base[1] + (color[1] - base[1]) * strength),
		Math.round(base[2] + (color[2] - base[2]) * strength),
	];
}

function tintRgb(role: PaletteRole, strength = 0.4): Rgb {
	return mixRgb(PALETTE_RGB[role], TINT_BASE, strength);
}

const rgbPrefix = ([red, green, blue]: Rgb): string => `\u001b[38;2;${red};${green};${blue}m`;
const TINT_BASE_PREFIX = rgbPrefix(TINT_BASE);
const PALETTE_PREFIX = Object.fromEntries(
	(Object.entries(PALETTE_RGB) as [PaletteRole, Rgb][]).map(([role, rgb]) => [role, rgbPrefix(rgb)]),
) as Record<PaletteRole, string>;
const TINT_DEFAULT_PREFIX = Object.fromEntries(
	(Object.keys(PALETTE_RGB) as PaletteRole[]).map((role) => [role, rgbPrefix(tintRgb(role, 0.4))]),
) as Record<PaletteRole, string>;

export function paintRgb([red, green, blue]: Rgb, text: string): string {
	return `\u001b[38;2;${red};${green};${blue}m${text}\u001b[39m`;
}

interface PaletteCacheEntry {
	name: string | undefined;
	color?: AtelierPalette;
	plain?: AtelierPalette;
}
const paletteCache = new WeakMap<PaletteTheme, PaletteCacheEntry>();

export function createPalette(theme: PaletteTheme, colorEnabled: boolean): AtelierPalette {
	let entry = paletteCache.get(theme);
	if (!entry || entry.name !== theme.name) {
		entry = { name: theme.name };
		paletteCache.set(theme, entry);
	}
	const cached = colorEnabled ? entry.color : entry.plain;
	if (cached) return cached;

	const tinted = colorEnabled && Boolean(theme.name);
	const paint = (role: PaletteRole, text: string): string => {
		if (!colorEnabled) return theme.fg(NO_COLOR_ROLES.has(role) ? role : "text", text);
		if (!theme.name) return theme.fg(UNNAMED_THEME[role], text);
		return `${PALETTE_PREFIX[role]}${text}\u001b[39m`;
	};
	const palette: AtelierPalette = {
		colorEnabled,
		tinted,
		paint,
		paintTint(role, text, strength) {
			if (!tinted) return theme.fg("dim", text);
			if (strength === 0) return `${TINT_BASE_PREFIX}${text}\u001b[39m`;
			if (strength === undefined || strength === 0.4) return `${TINT_DEFAULT_PREFIX[role]}${text}\u001b[39m`;
			return paintRgb(tintRgb(role, strength), text);
		},
		paintColor(color, fallback, text) {
			if (!color || !tinted) return paint(fallback, text);
			return paintRgb(color, text);
		},
		paintColors(foreground, background, fallback, text) {
			if (!tinted) return paint(fallback, text);
			const [red, green, blue] = background;
			return `\u001b[48;2;${red};${green};${blue}m${paintRgb(foreground, text)}\u001b[49m`;
		},
	};
	if (colorEnabled) entry.color = palette;
	else entry.plain = palette;
	return palette;
}
