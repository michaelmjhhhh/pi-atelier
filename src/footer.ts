import { type Component, visibleWidth } from "@earendil-works/pi-tui";
import { DEFAULT_CONFIG } from "./config.js";
import { isFooterFieldId } from "./display.js";
import { formatTokens } from "./metrics.js";
import { type AtelierPalette, createPalette, type PaletteRole, type ThemeLike } from "./palette.js";
import { responsePerformanceValues } from "./run-activity.js";
import { clipToWidth, PLACEHOLDER, sanitizeInline } from "./text.js";
import type {
	AtelierConfig,
	AtelierMetrics,
	AtelierState,
	DisplayValue,
	FooterFieldId,
	FooterState,
	SegmentId,
} from "./types.js";

const WORKING_DOT_FRAMES = ["...", "..", "."] as const;
const WORKING_ANIMATION_INTERVAL_MS = 400;

// Nerd Font glyphs, matching the icon vocabulary used by shell prompts. The Sidebar reuses
// the ones for facts it also shows, so one fact keeps one icon.
export const FOOTER_ICONS = {
	brand: "\ue795", // nf-dev-terminal
	model: "\ueb08", // nf-cod-hubot
	thinking: "\uf0eb", // nf-fa-lightbulb
	git: "\uf418", // nf-oct-git_branch (Starship's Nerd Font preset)
	workspace: "\uf07b", // nf-fa-folder
	input: "\uf019", // nf-fa-download
	output: "\uf093", // nf-fa-upload
	cache: "\uf1c0", // nf-fa-database
	performance: "\uf017", // nf-fa-clock
	speed: "\uf0e7", // nf-fa-bolt
	context: "\uf2db", // nf-fa-microchip
	autoCompact: "\uf021", // nf-fa-refresh
	menu: "\uf013", // nf-fa-gear
	separator: "\ue0b1", // nf-pl-right_soft_divider
} as const;

const PLAIN_SYMBOLS: Record<keyof typeof FOOTER_ICONS, string> = {
	brand: "",
	model: "",
	thinking: "think",
	git: "git",
	workspace: "",
	input: "in",
	output: "out",
	cache: "cache",
	performance: "TTFT",
	speed: "TPS",
	context: "ctx",
	autoCompact: "auto",
	menu: "",
	separator: "|",
};
type FooterSymbols = typeof PLAIN_SYMBOLS;

type FooterZone = "left" | "right";
type FooterItemId =
	| "pi"
	| "brand"
	| "status"
	| "activity"
	| "model"
	| "thinking"
	| "workspace"
	| "git"
	| "input"
	| "output"
	| "performance"
	| "cache"
	| "cost"
	| "context"
	| "menu";

interface FooterItem {
	id: FooterItemId;
	full: string;
	compact: string;
}

type FooterSurface = "all" | "header" | "telemetry";

/**
 * Placement per item. Related readings share a `group` (a quiet space between
 * them); lower `dropRank` items give way first and `Infinity` marks ones no width
 * drops. Display settings can still hide any of them.
 */
const ITEM_META: Record<
	FooterItemId,
	{ zone: FooterZone; group: string; dropRank: number; header: boolean }
> = {
	pi: { zone: "left", group: "pi", dropRank: 5, header: true },
	brand: { zone: "left", group: "brand", dropRank: 0, header: true },
	status: { zone: "left", group: "status", dropRank: 0, header: true },
	activity: { zone: "left", group: "activity", dropRank: Number.POSITIVE_INFINITY, header: true },
	model: { zone: "left", group: "model", dropRank: 60, header: true },
	thinking: { zone: "left", group: "model", dropRank: 10, header: true },
	workspace: { zone: "left", group: "workspace", dropRank: 50, header: true },
	git: { zone: "left", group: "workspace", dropRank: 55, header: true },
	input: { zone: "right", group: "usage", dropRank: 40, header: false },
	output: { zone: "right", group: "usage", dropRank: 40, header: false },
	cache: { zone: "right", group: "usage", dropRank: 50, header: false },
	cost: { zone: "right", group: "usage", dropRank: 20, header: false },
	performance: { zone: "right", group: "performance", dropRank: 45, header: false },
	context: { zone: "right", group: "context", dropRank: Number.POSITIVE_INFINITY, header: true },
	menu: { zone: "right", group: "menu", dropRank: 0, header: false },
};

const isRequired = (item: FooterItem): boolean => ITEM_META[item.id].dropRank === Number.POSITIVE_INFINITY;

function paintValue(value: DisplayValue, role: PaletteRole, palette: AtelierPalette): string {
	return palette.paint(value.available ? role : "dim", value.text);
}

function metric(label: string, value: DisplayValue, palette: AtelierPalette, role: PaletteRole): string {
	return `${palette.paint("muted", label)} ${paintValue(value, role, palette)}`;
}

function availableValue(available: boolean, value: number): DisplayValue {
	return available ? { text: formatTokens(value), available: true } : { text: PLACEHOLDER, available: false };
}

function percentValue(value: number | null | undefined, decimals: number): DisplayValue {
	return value !== null && value !== undefined
		? { text: `${value.toFixed(decimals)}%`, available: true }
		: { text: PLACEHOLDER, available: false };
}

function costValue(metrics: AtelierMetrics, decimals: number): DisplayValue {
	if (!metrics.costAvailable) return { text: `$${PLACEHOLDER}`, available: false };
	return { text: `$${metrics.cost.toFixed(decimals)}`, available: true };
}

/** Threshold color for context usage; `fallback` covers an unknown percentage. */
export function contextRole(
	percent: number | null,
	config: Pick<AtelierConfig, "contextWarning" | "contextDanger">,
	fallback: PaletteRole,
): PaletteRole {
	if (percent === null) return fallback;
	if (percent >= config.contextDanger) return "error";
	if (percent >= config.contextWarning) return "warning";
	return "context";
}

function activityText(
	state: AtelierState,
	palette: AtelierPalette,
	theme: ThemeLike,
	workingDots: string,
	compact: boolean,
	nerdFont: boolean,
): string {
	const fallback = state.activity.toUpperCase();
	const label = state.activity === "working" && !compact ? (state.workingLabel ?? fallback) : fallback;
	const dots =
		state.activity === "working" && !compact ? workingDots.padEnd(WORKING_DOT_FRAMES[0].length, " ") : "";
	const marker = state.activity === "error" ? "× " : nerdFont ? "● " : "";
	return palette.paint(state.activity, theme.bold(`${marker}${sanitizeInline(label)}${dots}`));
}

interface ItemContext {
	state: FooterState;
	config: AtelierConfig;
	theme: ThemeLike;
	palette: AtelierPalette;
	symbols: FooterSymbols;
	workingDots: string;
	shows(field: FooterFieldId): boolean;
}

const item = (id: FooterItemId, full: string, compact = full): FooterItem => ({ id, full, compact });

function iconFor(palette: AtelierPalette) {
	return (symbol: string, text: string, role: PaletteRole = "muted"): string =>
		symbol ? `${palette.paint(role, symbol)} ${text}` : text;
}

const SEGMENT_ITEMS: Record<SegmentId, (context: ItemContext) => FooterItem[]> = {
	brand: ({ palette, symbols }) => [
		item("brand", iconFor(palette)(symbols.brand, palette.paint("muted", "ATELIER"), "accent")),
	],
	pi: ({ palette, theme }) => [item("pi", palette.paint("accent", theme.bold("π")))],
	activity: ({ state, palette, theme, workingDots, config }) => [
		item(
			"activity",
			activityText(state, palette, theme, workingDots, false, config.nerdFont),
			activityText(state, palette, theme, workingDots, true, config.nerdFont),
		),
	],
	model: ({ state, palette, theme, symbols, shows }) => {
		const icon = iconFor(palette);
		const items: FooterItem[] = [];
		const model = state.modelId && shows("model") ? sanitizeInline(state.modelId) : "";
		if (model) {
			const paint = (text: string) =>
				icon(symbols.model, palette.paint("accent", theme.bold(text)), "accent");
			items.push(item("model", paint(model), paint(clipToWidth(model, 24, "…"))));
		}
		const thinking = state.thinkingLevel && shows("thinking") ? sanitizeInline(state.thinkingLevel) : "";
		if (thinking) {
			const role = thinking === "off" ? "dim" : "accent";
			items.push(item("thinking", icon(symbols.thinking, palette.paint(role, thinking), role)));
		}
		return items;
	},
	git: ({ state, palette, symbols, shows }) => {
		const icon = iconFor(palette);
		const items: FooterItem[] = [];
		const workspace = state.workspaceLabel && shows("workspace") ? sanitizeInline(state.workspaceLabel) : "";
		if (workspace) {
			const paint = (text: string) => icon(symbols.workspace, palette.paint("cache", text), "cache");
			items.push(item("workspace", paint(workspace), paint(clipToWidth(workspace, 18, "…"))));
		}
		const branch = state.branch && shows("branch") ? sanitizeInline(state.branch) : "";
		if (branch) {
			const dirty = state.dirty ? palette.paint("warning", "*") : "";
			const paint = (text: string) => icon(symbols.git, `${palette.paint("input", text)}${dirty}`, "input");
			items.push(item("git", paint(branch), paint(clipToWidth(branch, 18, "…"))));
		}
		return items;
	},
	statuses: ({ state, palette }) => {
		const statuses = state.extensionStatuses.map(sanitizeInline).filter(Boolean).join(" ");
		return statuses ? [item("status", palette.paint("muted", statuses))] : [];
	},
	metrics: ({ state: { metrics }, config, palette, symbols, shows }) => {
		const icon = iconFor(palette);
		const input = availableValue(metrics.usageAvailable, metrics.input);
		const output = availableValue(metrics.usageAvailable, metrics.output);
		const cache = percentValue(metrics.cacheHitPercent, 0);
		const cacheDetail = [
			metric("read", availableValue(metrics.usageAvailable, metrics.cacheRead), palette, "cache"),
			metrics.cacheWrite > 0
				? metric("write", availableValue(metrics.usageAvailable, metrics.cacheWrite), palette, "cache")
				: "",
			metric("hit", percentValue(metrics.cacheHitPercent, 1), palette, "cache"),
		]
			.filter(Boolean)
			.join(" ");
		const cost = `${paintValue(costValue(metrics, config.currencyDecimals), "cost", palette)}${
			metrics.subscription ? palette.paint("muted", " (sub)") : ""
		}`;
		return [
			item(
				"input",
				icon(symbols.input, paintValue(input, "input", palette), input.available ? "input" : "dim"),
				icon(symbols.input, paintValue(input, "input", palette)),
			),
			item(
				"output",
				icon(symbols.output, paintValue(output, "output", palette), output.available ? "output" : "dim"),
				icon(symbols.output, paintValue(output, "output", palette)),
			),
			item(
				"cache",
				icon(
					symbols.cache,
					config.preset === "classic" ? cacheDetail : paintValue(cache, "cache", palette),
					cache.available ? "cache" : "dim",
				),
				icon(symbols.cache, paintValue(cache, "cache", palette)),
			),
			item("cost", cost),
		].filter(({ id }) => !isFooterFieldId(id) || shows(id));
	},
	performance: ({ state, config, palette, symbols, shows }) => {
		const icon = iconFor(palette);
		const values = responsePerformanceValues(state.performance);
		const speedUnit = values.tps.available && config.nerdFont ? palette.paint("muted", "/s") : "";
		const parts = [
			shows("ttft") ? icon(symbols.performance, paintValue(values.ttft, "output", palette)) : "",
			shows("tps") ? icon(symbols.speed, paintValue(values.tps, "output", palette) + speedUnit) : "",
		].filter(Boolean);
		return parts.length > 0 ? [item("performance", parts.join("  "))] : [];
	},
	context: ({ state: { metrics }, config, palette, symbols, shows }) => {
		const role = contextRole(metrics.contextPercent, config, "context");
		const compact = iconFor(palette)(
			symbols.context,
			paintValue(percentValue(metrics.contextPercent, 1), role, palette),
			role,
		);
		const window =
			metrics.contextWindow > 0 && shows("contextWindow")
				? palette.paint("muted", ` / ${formatTokens(metrics.contextWindow)}`)
				: "";
		const autoCompact =
			metrics.autoCompact && shows("autoCompact") ? ` ${palette.paint("muted", symbols.autoCompact)}` : "";
		return [item("context", `${compact}${window}${autoCompact}`, compact)];
	},
	menu: ({ config, palette, symbols }) => {
		const defaultLabel = DEFAULT_CONFIG.shortcut.toUpperCase();
		const configured = sanitizeInline(config.shortcut).toLowerCase();
		const shortcut =
			configured && configured !== DEFAULT_CONFIG.shortcut
				? `${defaultLabel} / ${configured.toUpperCase()}`
				: defaultLabel;
		const rendered = palette.paint("menu", shortcut);
		return [item("menu", iconFor(palette)(symbols.menu, rendered, "menu"), rendered)];
	},
};

function buildItems(context: ItemContext): FooterItem[] {
	const compactDensity = context.config.density === "compact";
	return context.config.segmentLayout
		.filter((entry) => entry.visible)
		.flatMap((entry) => SEGMENT_ITEMS[entry.id](context))
		.map((footerItem) => (compactDensity ? { ...footerItem, full: footerItem.compact } : footerItem));
}

function renderZone(
	items: readonly PlacedItem[],
	activeFlags: Uint8Array,
	compactFlags: Uint8Array,
	side: FooterZone,
	palette: AtelierPalette,
	separator: string,
): { text: string; width: number } {
	let text = "";
	let prevGroup: string | undefined;
	let width = 0;
	const sepPainted = palette.paint("dim", ` ${separator} `);
	const dotPainted = palette.paint("dim", " · ");
	const sepWidth = visibleWidth(separator) + 2;
	for (let i = 0; i < items.length; i += 1) {
		if (activeFlags[i] === 0) continue;
		const placed = items[i]!;
		if (placed.zone !== side) continue;
		const useCompact = compactFlags[i] === 1;
		const piece = useCompact ? placed.compact : placed.full;
		const pieceWidth = useCompact ? placed.compactWidth : placed.fullWidth;
		const group = ITEM_META[placed.id].group;
		if (prevGroup !== undefined) {
			if (prevGroup !== group) {
				text += sepPainted;
				width += sepWidth;
			} else if (group === "model" || group === "workspace") {
				text += dotPainted;
				width += 3;
			} else {
				text += "  ";
				width += 2;
			}
		}
		text += piece;
		width += pieceWidth;
		prevGroup = group;
	}
	return { text, width };
}

interface PlacedItem extends FooterItem {
	zone: FooterZone;
	fullWidth: number;
	compactWidth: number;
}

/** Fit items to `width`: drop optional items, then fall back to compact forms. */
function compose(
	items: readonly PlacedItem[],
	width: number,
	palette: AtelierPalette,
	separator: string,
	flow: boolean,
): string {
	const count = items.length;
	if (count === 0) return "";
	const activeFlags = new Uint8Array(count);
	activeFlags.fill(1);
	const compactFlags = new Uint8Array(count);
	const sepWidth = visibleWidth(separator) + 2;
	const flowGap = sepWidth;

	const measured = (): number => {
		let leftW = 0;
		let rightW = 0;
		let hasLeft = false;
		let hasRight = false;
		let prevLeftGroup: string | undefined;
		let prevRightGroup: string | undefined;
		for (let i = 0; i < count; i += 1) {
			if (activeFlags[i] === 0) continue;
			const placed = items[i]!;
			const w = compactFlags[i] === 1 ? placed.compactWidth : placed.fullWidth;
			const group = ITEM_META[placed.id].group;
			if (placed.zone === "left") {
				if (hasLeft) {
					leftW += prevLeftGroup !== group ? sepWidth : group === "model" || group === "workspace" ? 3 : 2;
				}
				leftW += w;
				hasLeft = true;
				prevLeftGroup = group;
			} else {
				if (hasRight) {
					rightW += prevRightGroup !== group ? sepWidth : group === "model" || group === "workspace" ? 3 : 2;
				}
				rightW += w;
				hasRight = true;
				prevRightGroup = group;
			}
		}
		return leftW + rightW + (hasLeft && hasRight ? (flow ? flowGap : 2) : 0);
	};

	const dropped: number[] = [];
	const drop = (indices: readonly number[]): void => {
		for (let i = 0; i < indices.length; i += 1) {
			if (measured() <= width) return;
			const idx = indices[i]!;
			if (activeFlags[idx] === 0) continue;
			activeFlags[idx] = 0;
			dropped.push(idx);
		}
	};

	const droppable: number[] = [];
	for (let i = 0; i < count; i += 1) {
		if (!isRequired(items[i]!)) droppable.push(i);
	}
	droppable.sort((a, b) => ITEM_META[items[a]!.id].dropRank - ITEM_META[items[b]!.id].dropRank);

	// Response performance yields before contributed statuses and the menu.
	drop(droppable.filter((i) => items[i]!.id === "performance"));
	// Long contributed statuses must not force the rest of the rail into compact form.
	drop(droppable.filter((i) => ITEM_META[items[i]!.id].dropRank === 0));

	// Give up secondary detail first; retain the model and prompt icons.
	if (measured() > width) {
		for (let i = 0; i < count; i += 1) {
			if (items[i]!.id === "context") compactFlags[i] = 1;
		}
	}
	if (measured() > width) {
		for (let i = 0; i < count; i += 1) {
			if (activeFlags[i] === 0) continue;
			const placed = items[i]!;
			if (placed.id !== "activity" && placed.full !== placed.compact) compactFlags[i] = 1;
		}
	}
	drop(droppable);
	for (let i = 0; i < count; i += 1) {
		if (activeFlags[i] === 0) continue;
		const placed = items[i]!;
		if (!isRequired(placed)) continue;
		if (measured() <= width) break;
		if (placed.full !== placed.compact) compactFlags[i] = 1;
	}
	// Dropping stops at the first fit, so a wide late drop can free room for a narrow early one,
	// such as Pi. Bring dropped items back, most important first, wherever they still fit.
	for (let d = dropped.length - 1; d >= 0; d -= 1) {
		if (measured() > width) break;
		const idx = dropped[d]!;
		activeFlags[idx] = 1;
		if (measured() > width) activeFlags[idx] = 0;
	}

	// A clipped header would hide essential state from the complete footer below.
	if (flow && measured() > width) return "";

	const left = renderZone(items, activeFlags, compactFlags, "left", palette, separator);
	const right = renderZone(items, activeFlags, compactFlags, "right", palette, separator);
	if (flow) {
		const joined =
			left.text && right.text
				? `${left.text}${palette.paint("dim", ` ${separator} `)}${right.text}`
				: left.text || right.text;
		return clipToWidth(joined, width);
	}
	const gap = width - left.width - right.width;
	if (left.text && right.text && gap >= 2) return `${left.text}${" ".repeat(gap)}${right.text}`;
	const joined = left.text && right.text ? `${left.text}  ${right.text}` : left.text || right.text;
	return clipToWidth(joined, width);
}

export interface FooterRenderOptions {
	colorEnabled?: boolean;
	workingDots?: string;
	surface?: FooterSurface;
}

interface RenderedFooter {
	line: string;
	/** Full-width working activity text, when the layout shows it. */
	workingActivity: string | undefined;
}

function renderFooter(
	state: FooterState,
	config: AtelierConfig,
	theme: ThemeLike,
	width: number,
	{ colorEnabled = true, workingDots = WORKING_DOT_FRAMES[0], surface = "all" }: FooterRenderOptions,
): RenderedFooter {
	if (width <= 0) return { line: "", workingActivity: undefined };
	const palette = createPalette(theme, colorEnabled);
	const symbols = config.nerdFont ? FOOTER_ICONS : PLAIN_SYMBOLS;
	const hidden = new Set(config.hiddenFooterFields);
	const shows = (field: FooterFieldId): boolean => !hidden.has(field);
	const items = buildItems({ state, config, theme, palette, symbols, workingDots, shows });
	const workingActivity =
		state.activity === "working" && config.density !== "compact"
			? items.find((footerItem) => footerItem.id === "activity")?.full
			: undefined;
	const toPlaced = (footerItem: FooterItem, zone: FooterZone): PlacedItem => {
		const fullWidth = visibleWidth(footerItem.full);
		return {
			...footerItem,
			zone,
			fullWidth,
			compactWidth: footerItem.compact === footerItem.full ? fullWidth : visibleWidth(footerItem.compact),
		};
	};
	let placed: PlacedItem[];
	if (surface === "telemetry") {
		const { metrics } = state;
		const performance = responsePerformanceValues(state.performance);
		const available: Partial<Record<FooterItemId, boolean>> = {
			input: metrics.usageAvailable,
			output: metrics.usageAvailable,
			cache: metrics.cacheHitPercent !== undefined || (config.preset === "classic" && metrics.usageAvailable),
			cost: metrics.costAvailable,
			// Wait for a reading the user shows, not one they hid.
			performance:
				(shows("ttft") && performance.ttft.available) || (shows("tps") && performance.tps.available),
		};
		placed = items
			.filter((footerItem) => !ITEM_META[footerItem.id].header && available[footerItem.id] !== false)
			.map((footerItem) =>
				toPlaced(footerItem, footerItem.id === "performance" || footerItem.id === "menu" ? "right" : "left"),
			);
	} else {
		placed = items
			.filter((footerItem) => surface === "all" || ITEM_META[footerItem.id].header)
			.map((footerItem) => toPlaced(footerItem, ITEM_META[footerItem.id].zone));
	}
	const line = compose(placed, width, palette, symbols.separator, surface === "header");
	if (
		surface === "telemetry" &&
		placed.length > 0 &&
		placed.every((footerItem) => footerItem.zone === "right")
	) {
		return { line: `${" ".repeat(Math.max(0, width - visibleWidth(line)))}${line}`, workingActivity };
	}
	return { line: clipToWidth(line, width), workingActivity };
}

export function renderFooterLine(
	state: FooterState,
	config: AtelierConfig,
	theme: ThemeLike,
	width: number,
	options: FooterRenderOptions = {},
): string {
	return renderFooter(state, config, theme, width, options).line;
}

export interface FooterComponentOptions {
	getState(): FooterState;
	getConfig(): AtelierConfig;
	colorEnabled?: boolean;
	requestRender(): void;
	onBranchChange(callback: () => void): () => void;
	theme: ThemeLike;
}

export interface AtelierFooterComponent extends Component {
	renderHeader(width: number): string;
	renderTelemetry(width: number): string[];
	dispose(): void;
}

export function createFooterComponent(options: FooterComponentOptions): AtelierFooterComponent {
	let disposed = false;
	let frameIndex = 0;
	let animationTimer: ReturnType<typeof setInterval> | undefined;
	const unsubscribe = options.onBranchChange(options.requestRender);

	const stopAnimation = (): void => {
		if (animationTimer) {
			clearInterval(animationTimer);
			animationTimer = undefined;
		}
		frameIndex = 0;
	};

	const syncAnimation = (visible: boolean): void => {
		if (disposed || !visible) {
			stopAnimation();
			return;
		}
		if (animationTimer) return;
		animationTimer = setInterval(() => {
			if (disposed) return;
			frameIndex = (frameIndex + 1) % WORKING_DOT_FRAMES.length;
			options.requestRender();
		}, WORKING_ANIMATION_INTERVAL_MS);
	};

	const colorEnabled = options.colorEnabled ?? true;
	interface SurfaceCache {
		state: FooterState;
		config: AtelierConfig;
		width: number;
		workingDots: string;
		line: string;
		animating: boolean;
	}
	const surfaceCache: Record<FooterSurface, SurfaceCache | undefined> = {
		all: undefined,
		header: undefined,
		telemetry: undefined,
	};

	const renderSurface = (width: number, surface: FooterSurface): string => {
		const state = options.getState();
		const config = options.getConfig();
		const workingDots = WORKING_DOT_FRAMES[frameIndex] ?? WORKING_DOT_FRAMES[0];
		const cached = surfaceCache[surface];
		if (
			cached &&
			cached.state === state &&
			cached.config === config &&
			cached.width === width &&
			cached.workingDots === workingDots
		) {
			if (surface !== "telemetry") syncAnimation(cached.animating);
			return cached.line;
		}
		const { line, workingActivity } = renderFooter(state, config, options.theme, width, {
			colorEnabled,
			workingDots,
			surface,
		});
		const animating = workingActivity !== undefined && line.includes(workingActivity);
		// Animate only while the full working label is on screen; the telemetry row never shows it.
		if (surface !== "telemetry") syncAnimation(animating);
		surfaceCache[surface] = { state, config, width, workingDots, line, animating };
		return line;
	};

	return {
		render(width) {
			return [renderSurface(width, "all")];
		},
		renderHeader(width) {
			return renderSurface(width, "header");
		},
		renderTelemetry(width) {
			const line = renderSurface(Math.max(0, width - 4), "telemetry");
			return line ? [`  ${line}  `] : [];
		},
		invalidate() {
			surfaceCache.all = undefined;
			surfaceCache.header = undefined;
			surfaceCache.telemetry = undefined;
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			stopAnimation();
			unsubscribe();
		},
	};
}
