import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	type OverlayHandle,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { DEFAULT_CONFIG } from "./config.js";
import { contextRole, FOOTER_ICONS } from "./footer.js";
import { type PrefillSnapshot, formatPrefillRows } from "./prefill.js";
import { hasCapturingOverlay } from "./image-compositor.js";
import { formatTokens } from "./metrics.js";
import {
	type AtelierPalette,
	createPalette,
	gradientRgb,
	mixRgb,
	type PaletteRole,
	parseHexColor,
	type Rgb,
	type ThemeLike,
} from "./palette.js";
import {
	EMPTY_RUN_ACTIVITY,
	formatDuration,
	isCompletionGlowing,
	responsePerformanceValues,
	type RunActivitySnapshot,
	type ToolActivity,
} from "./run-activity.js";
import {
	isBuiltinSidebarPanelId,
	type SidebarPanelData,
	type SidebarPanelKeyValueRow,
} from "./sidebar-panels.js";
import { formatAge, formatRecapCost, type SessionRecapView } from "./session-recap.js";
import { createSplitPaneController, type SidebarMode, type SidebarStatus } from "./split-pane.js";
import { createInertAtelierState } from "./state.js";
import { type SubagentCostChartGraphics, subagentCostChart } from "./subagent-cost-chart.js";
import { clipToWidth, errorMessage, fitToWidth, PLACEHOLDER, sanitizeInline } from "./text.js";
import type {
	AtelierConfig,
	AtelierState,
	BuiltinSidebarPanelId,
	NormalizedTodo,
	SidebarAnchor,
	SidebarStyle,
	WorkspacePulseState,
} from "./types.js";
import type { ChangedFile } from "./workspace-pulse.js";

export interface SidebarSnapshotInput {
	state: AtelierState;
	sessionName?: string;
	activeToolCount: number;
	availableToolCount: number;
	activeToolNames?: readonly string[];
	runActivity?: RunActivitySnapshot;
	todos?: readonly NormalizedTodo[];
	sidebarPanels?: readonly SidebarPanelData[];
	/** Live prefill progress for the current provider request; absent whenever nothing is prefilling. */
	prefill?: PrefillSnapshot;
	/** What the session is about and where it stopped. */
	sessionRecap?: SessionPanelState;
}

/** The Session panel's content, plus whether a recap is being written. */
export interface SessionPanelState extends SessionRecapView {
	summarizing?: boolean;
}

export interface SidebarSnapshot extends AtelierState {
	sessionName?: string;
	activeToolCount: number;
	availableToolCount: number;
	activeToolNames: readonly string[];
	runActivity: RunActivitySnapshot;
	todos: readonly NormalizedTodo[];
	sidebarPanels: readonly SidebarPanelData[];
	prefill?: PrefillSnapshot;
	sessionRecap: SessionPanelState;
}

export function buildSidebarSnapshot(input: SidebarSnapshotInput): SidebarSnapshot {
	return {
		...input.state,
		...(input.sessionName ? { sessionName: input.sessionName } : {}),
		activeToolCount: input.activeToolCount,
		availableToolCount: input.availableToolCount,
		activeToolNames: [...new Set((input.activeToolNames ?? []).map(sanitizeInline).filter(Boolean))].sort(
			(a, b) => a.localeCompare(b, "en"),
		),
		runActivity: input.runActivity ?? EMPTY_RUN_ACTIVITY,
		todos: input.todos ?? [],
		sidebarPanels: input.sidebarPanels ?? [],
		...(input.prefill ? { prefill: input.prefill } : {}),
		sessionRecap: input.sessionRecap ?? {},
	};
}

const COMPACT_SIDEBAR_MAX_WIDTH = 39;
const LABEL_COLUMN_WIDTH = 12;
/** A lit frame's jewel alternates once per animation tick while the agent works. */
const SIDEBAR_ANIMATION_INTERVAL_MS = 1_000;
/** Running tools listed during a turn; the rest are counted. */
const MAX_ACTIVE_TOOLS = 3;
/** Tool rows Activity keeps when they are reserved: as many as the recent tools it lists. */
const RESERVED_TOOL_ROWS = 3;
/** Changed files listed before the rest are counted. */
const MAX_LISTED_FILES = 5;
/** Open todos listed before the rest are counted. */
const MAX_LISTED_TODOS = 8;

/**
 * Nerd Font panel icons, in place of the ✦ jewel. Codicons, except the footer's own icons for
 * the facts it also shows (model, context) and Prefill, which Codicons have no fitting shape for.
 * All sit in the Basic Multilingual Plane, which every Nerd Font build covers at one column.
 */
const PANEL_ICONS: Record<BuiltinSidebarPanelId, string> = {
	session: "\ueb4b", // nf-cod-pin
	agent: FOOTER_ICONS.model,
	activity: "\ueb31", // nf-cod-pulse
	alerts: "\uea6c", // nf-cod-warning
	todos: "\ueab3", // nf-cod-checklist
	context: FOOTER_ICONS.context,
	prefill: "\uf252", // nf-fa-hourglass_half
	workspace: "\ueae1", // nf-cod-diff
	usage: "\ueb03", // nf-cod-graph
	subagents: "\uea7e", // nf-cod-organization
	tools: "\ueb6d", // nf-cod-tools
};
const CONTRIBUTED_PANEL_ICON = "\ueae6"; // nf-cod-extensions
const EMPTY_SIDEBAR_ICON = "\uebd2"; // nf-cod-layers

/** Status marks at the start of a row: Unicode shapes in Plain text, the panel icons' family in Nerd Font. */
interface SidebarGlyphs {
	working: string;
	ready: string;
	error: string;
	toolRunning: string;
	toolDone: string;
	toolFailed: string;
	todoDone: string;
	todoActive: string;
	todoPending: string;
	alertError: string;
	alertWarning: string;
	/** Leads the Session panel's status line. */
	statusLead: string;
}

const PLAIN_GLYPHS: SidebarGlyphs = {
	working: "◆",
	ready: "●",
	error: "×",
	toolRunning: "◐",
	toolDone: "✓",
	toolFailed: "✗",
	todoDone: "✓",
	todoActive: "◐",
	todoPending: "○",
	alertError: "✕",
	alertWarning: "▲",
	statusLead: "›",
};

const NERD_GLYPHS: SidebarGlyphs = {
	working: "\uea77", // nf-cod-sync
	ready: "\ueba4", // nf-cod-pass
	error: "\uea87", // nf-cod-error
	toolRunning: "\uea77", // nf-cod-sync
	toolDone: "\ueab2", // nf-cod-check
	toolFailed: "\uea76", // nf-cod-close
	todoDone: "\uebb3", // nf-cod-pass_filled
	todoActive: "\uf042", // nf-fa-circle_half_stroke
	todoPending: "\uebb5", // nf-cod-circle_large
	alertError: "\uea87", // nf-cod-error
	alertWarning: "\uea6c", // nf-cod-warning
	statusLead: "\ueab6", // nf-cod-chevron_right
};

/** Text, or the placeholder (painted dim) when there is none. */
function valueRow(value: string | undefined, palette: AtelierPalette, role: PaletteRole): string {
	const text = value === undefined ? "" : sanitizeInline(value);
	return text ? palette.paint(role, text) : palette.paint("dim", PLACEHOLDER);
}

function renderDock(
	rows: string[],
	width: number,
	height: number,
	palette: AtelierPalette,
	resizing: boolean,
	anchor: SidebarAnchor = "top",
	preFitted = false,
): string[] {
	const contentWidth = Math.max(0, width - 2);
	const edge = resizing ? `${palette.paint("warning", "│")} ` : "  ";
	// Bottom-anchored, the stack sits flush on the footer: the last panel's spacer goes,
	// and blank rows fill the space above. A stack taller than the dock still clips at the foot.
	const stack = anchor === "bottom" && rows.at(-1) === "" ? rows.slice(0, -1) : rows;
	const topPad = anchor === "bottom" ? Math.max(0, height - stack.length) : 0;
	const blankLine =
		width >= 2
			? `${edge}${" ".repeat(contentWidth)}`
			: clipToWidth(`${edge}${" ".repeat(contentWidth)}`, width);
	const result = new Array<string>(height);
	if (width < 2) {
		for (let index = 0; index < height; index += 1) {
			const row = index < topPad ? "" : (stack[index - topPad] ?? "");
			result[index] = clipToWidth(`${edge}${fitToWidth(row, contentWidth)}`, width);
		}
		return result;
	}
	for (let index = 0; index < height; index += 1) {
		if (index < topPad) {
			result[index] = blankLine;
			continue;
		}
		const row = stack[index - topPad];
		if (!row) {
			result[index] = blankLine;
			continue;
		}
		result[index] = preFitted ? `${edge}${row}` : `${edge}${fitToWidth(row, contentWidth)}`;
	}
	return result;
}

/** Painted text on both ends of one row. The right side stays whole and the left gives way first. */
function splitRow(left: string, right: string, width: number): string {
	if (!right) return clipToWidth(left, width, "…");
	const rightWidth = visibleWidth(right);
	if (rightWidth + 1 >= width) return clipToWidth(right, width, "…");
	const maxLeft = width - rightWidth - 1;
	const fittedLeft = clipToWidth(left, maxLeft, "…");
	const leftWidth = visibleWidth(fittedLeft);
	return `${fittedLeft}${" ".repeat(Math.max(1, width - leftWidth - rightWidth))}${right}`;
}

/** Keep the end of a path, where the file name is, when it is too long for the row. */
function truncateStart(text: string, width: number): string {
	if (visibleWidth(text) <= width) return text;
	if (width <= 1) return "…".slice(0, width);
	const characters = [...text];
	let tail = "";
	for (let index = characters.length - 1; index >= 0; index -= 1) {
		const next = `${characters[index]}${tail}`;
		if (visibleWidth(next) > width - 1) break;
		tail = next;
	}
	return `…${tail}`;
}

/**
 * Fit a path to `width`, giving up whole leading directories first (`…/sidebar.ts`).
 * A file name that still does not fit keeps its start and its extension around a middle ellipsis.
 */
function fitPath(path: string, width: number): string {
	if (visibleWidth(path) <= width) return path;
	const directories = path.split("/");
	const name = directories.pop() ?? path;
	let tail = name;
	for (let index = directories.length - 1; index >= 0; index -= 1) {
		const next = `${directories[index]}/${tail}`;
		if (visibleWidth(next) + 2 > width) break;
		tail = next;
	}
	if (visibleWidth(tail) + 2 <= width) return `…/${tail}`;
	if (visibleWidth(name) <= width) return name;
	if (width <= 3) return truncateStart(name, width);
	const end = truncateStart(name, Math.floor((width - 1) / 2) + 1).slice(1);
	return `${truncateToWidth(name, width - visibleWidth(end) - 1, "")}…${end}`;
}

/** One fact per row: the label on the left, the value on the right. */
function labeledRow(
	label: string,
	value: string,
	width: number,
	palette: AtelierPalette,
	role: PaletteRole = "primary",
	labelRole: PaletteRole = "muted",
	progress?: MeterOptions,
	colors: { label?: Rgb | undefined; value?: Rgb | undefined } = {},
	/** Shared label/value widths so a panel's meters start and end in the same columns. */
	columns?: { label: number; value: number },
	/** Colored value columns, padded to shared widths; the plain value is the fallback. */
	segments?: Segments,
	/** History drawn in the meter column instead of a bar. */
	sparkline?: { points: readonly (number | null)[]; gradient?: readonly Rgb[] },
): string {
	const left = clipToWidth(label, Math.min(LABEL_COLUMN_WIDTH, Math.max(0, width - 8)), "…");
	const leftWidth = visibleWidth(left);
	const columnText = segments ? alignedSegments(segments) : undefined;
	const room = Math.max(0, width - leftWidth - 1);
	const columnWidth = columnText !== undefined ? visibleWidth(columnText) : Number.POSITIVE_INFINITY;
	const segmented = columnText !== undefined && columnWidth <= room;
	const right = segmented ? columnText : clipToWidth(value, room, "…");
	const rightWidth = segmented ? columnWidth : visibleWidth(right);
	let meterWidth = width - leftWidth - rightWidth - 2;
	let labelPad = "";
	let valuePad = "";
	if ((progress !== undefined || sparkline !== undefined) && columns) {
		const labelColumn = Math.max(leftWidth, Math.min(columns.label, LABEL_COLUMN_WIDTH));
		const valueColumn = Math.max(rightWidth, columns.value);
		const aligned = width - labelColumn - valueColumn - 2;
		// Alignment never costs a usable meter: fall back to the row's own widths when it would.
		if (aligned >= 4) {
			labelPad = " ".repeat(labelColumn - leftWidth);
			valuePad = " ".repeat(valueColumn - rightWidth);
			meterWidth = aligned;
		}
	}
	const paintedLeft = palette.paintColor(colors.label, labelRole, left) + labelPad;
	const paintedRight =
		valuePad +
		(segmented && segments
			? paintSegments(segments, palette, colors.value, role)
			: palette.paintColor(colors.value, role, right));
	if (sparkline !== undefined && meterWidth >= 4) {
		return `${paintedLeft} ${sparklineCells(sparkline, meterWidth, palette, role)} ${paintedRight}`;
	}
	if (progress !== undefined && meterWidth >= 4) {
		return `${paintedLeft} ${progressMeter(progress, meterWidth, palette, role)} ${paintedRight}`;
	}
	const gap = width - leftWidth - rightWidth;
	if (gap >= 1) return `${paintedLeft}${" ".repeat(gap)}${paintedRight}`;
	return clipToWidth(`${paintedLeft} ${paintedRight}`, width);
}

type Segments = { parts: readonly { text: string; color?: Rgb | undefined }[]; widths?: readonly number[] };

/** Value columns, each right-aligned to its shared width and separated by one space. */
function joinSegments(
	segments: Segments,
	paint: (part: Segments["parts"][number]) => string = (part) => part.text,
): string {
	return segments.parts
		.map(
			(part, index) =>
				" ".repeat(Math.max(0, (segments.widths?.[index] ?? 0) - visibleWidth(part.text))) + paint(part),
		)
		.join(" ");
}

const alignedSegments = (segments: Segments): string => joinSegments(segments);

/** A section heading: the label, a rule across the free width, then the value. */
function headingRow(
	label: string,
	value: string,
	width: number,
	palette: AtelierPalette,
	roles: { label: PaletteRole; value: PaletteRole },
	colors: { label?: Rgb | undefined; value?: Rgb | undefined; rule?: Rgb | undefined },
	segments?: Segments,
): string {
	const left = clipToWidth(label, Math.max(0, width - 2), "…");
	const leftWidth = visibleWidth(left);
	const columnText = segments ? alignedSegments(segments) : undefined;
	const room = Math.max(0, width - leftWidth - 3);
	const columnWidth = columnText !== undefined ? visibleWidth(columnText) : Number.POSITIVE_INFINITY;
	const segmented = columnText !== undefined && columnWidth <= room;
	const right = segmented ? columnText : clipToWidth(value, room, "…");
	const rightWidth = segmented ? columnWidth : visibleWidth(right);
	const ruleWidth = width - leftWidth - rightWidth - (right ? 2 : 1);
	if (ruleWidth < 1)
		return labeledRow(label, value, width, palette, roles.value, roles.label, undefined, colors);
	const paintedRight =
		segmented && segments
			? paintSegments(segments, palette, colors.value, roles.value)
			: palette.paintColor(colors.value, roles.value, right);
	const rule = palette.paintColor(colors.rule, "dim", "─".repeat(ruleWidth));
	return `${palette.paintColor(colors.label, roles.label, left)} ${rule}${right ? ` ${paintedRight}` : ""}`;
}

const SPARK_GLYPHS = "▁▂▃▄▅▆▇█";

/** Resample to the column width (each cell shows the highest point it covers) and draw by level. */
function sparklineCells(
	sparkline: { points: readonly (number | null)[]; gradient?: readonly Rgb[] },
	width: number,
	palette: AtelierPalette,
	role: PaletteRole,
): string {
	const { points } = sparkline;
	const gradient =
		sparkline.gradient && sparkline.gradient.length >= 2 && palette.tinted ? sparkline.gradient : undefined;
	let painted = "";
	for (let cell = 0; cell < width; cell++) {
		const from = Math.floor((cell * points.length) / width);
		const to = Math.max(from + 1, Math.floor(((cell + 1) * points.length) / width));
		const covered = points.slice(from, to).filter((point): point is number => point !== null);
		if (covered.length === 0) {
			painted += palette.paint("dim", "·");
			continue;
		}
		const level = Math.max(...covered);
		const glyph =
			SPARK_GLYPHS[Math.min(SPARK_GLYPHS.length - 1, Math.round(level * (SPARK_GLYPHS.length - 1)))] ?? "▁";
		painted += gradient
			? palette.paintColor(gradientRgb(gradient, level), role, glyph)
			: palette.paint(role, glyph);
	}
	return painted;
}

function paintSegments(
	segments: Segments,
	palette: AtelierPalette,
	fallback: Rgb | undefined,
	role: PaletteRole,
): string {
	return joinSegments(segments, (part) => palette.paintColor(part.color ?? fallback, role, part.text));
}

/** Validated `#rrggbb` stops to RGB (sanitization already rejected invalid lists). */
function hexStops(stops: readonly string[]): Rgb[] {
	return stops.map(parseHexColor).filter((stop): stop is Rgb => stop !== undefined);
}

/** Framed panels keep the solid bar in eighth-cell steps; the minimal style draws a thin rule in half cells. */
const METER_GLYPHS: Record<SidebarStyle, { full: string; partial: string; track: string }> = {
	framed: { full: "█", partial: "▏▎▍▌▋▊▉", track: "░" },
	minimal: { full: "━", partial: "╸", track: "─" },
};

export interface MeterOptions {
	fraction: number;
	style: SidebarStyle;
	gradient?: readonly Rgb[];
	track?: "ghost";
	shape?: "half";
	marker?: number;
	/**
	 * `cap` (default): a bright cap at the marker. `lit` (ghost tracks): the track is lit up to the marker,
	 * and a faint cap shows the marker only where the fill already covers it.
	 */
	markerStyle?: "cap" | "lit";
}

/** Lower-half blocks keep stacked meters apart; the quadrant is the half-cell step. */
const HALF_GLYPHS = { full: "▄", partial: "▖", track: "▄" } as const;
/** The `gradient` meter scale: green (0 %) through yellow to red (100 %). */
const USAGE_GRADIENT: readonly Rgb[] = [
	[0, 255, 0],
	[255, 255, 0],
	[255, 0, 0],
];
/** Ghost tracks darken the gradient toward this base. */
const GHOST_BASE: Rgb = [26, 29, 36];
const GHOST_STRENGTH = 0.28;
/** `lit` marker style: track strength up to the marker and after it. */
const LIT_STRENGTH = 0.55;
const UNLIT_STRENGTH = 0.18;
const MARKER_COLOR: Rgb = [214, 218, 226];
const FAINT_MARKER_COLOR: Rgb = [96, 104, 120];
/** Eighth steps; the boundary cell blends fill and track colors instead of a partial glyph. */
const BLEND_STEPS = 8;

function progressMeter(
	meter: MeterOptions,
	meterWidth: number,
	palette: AtelierPalette,
	role: PaletteRole,
): string {
	const percent = meter.fraction * 100;
	const gradient =
		meter.gradient && meter.gradient.length >= 2 && palette.tinted ? meter.gradient : undefined;
	const markerCell =
		meter.marker === undefined ? -1 : Math.min(meterWidth - 1, Math.floor(meter.marker * meterWidth));
	if (meter.track === undefined && meter.shape === undefined && markerCell < 0) {
		// The plain meter (also the gradient one): unchanged for rows without the shape fields.
		const glyphs = METER_GLYPHS[meter.style];
		const steps = glyphs.partial.length + 1;
		const units = Math.min(
			meterWidth * steps,
			Math.max(percent > 0 ? 1 : 0, Math.round((percent * meterWidth * steps) / 100)),
		);
		const full = Math.floor(units / steps);
		const partial = units % steps;
		const fill = glyphs.full.repeat(full) + (partial ? (glyphs.partial[partial - 1] ?? "") : "");
		const track = palette.paint("dim", glyphs.track.repeat(meterWidth - full - (partial ? 1 : 0)));
		if (!gradient) return `${palette.paint(role, fill)}${track}`;
		// Each filled cell takes the color at its own position on the whole track.
		let painted = "";
		for (let cell = 0; cell < fill.length; cell += 1) {
			painted += palette.paintColor(gradientRgb(gradient, (cell + 0.5) / meterWidth), role, fill[cell]!);
		}
		return `${painted}${track}`;
	}
	const ghostTrack = gradient !== undefined && meter.track === "ghost";
	// Half blocks tell fill from track by color alone, so without color the meter keeps its plain blocks.
	const half = meter.shape === "half" && palette.colorEnabled;
	const glyphs = half ? HALF_GLYPHS : METER_GLYPHS[meter.style];
	// A half-height meter over a ghost track blends its boundary cell; other meters use partial glyphs.
	const blended = half && ghostTrack;
	const steps = blended ? BLEND_STEPS : glyphs.partial.length + 1;
	const units = Math.min(
		meterWidth * steps,
		Math.max(percent > 0 ? 1 : 0, Math.round((percent * meterWidth * steps) / 100)),
	);
	const full = Math.floor(units / steps);
	const partial = units % steps;
	const trackGlyph = ghostTrack && !half && meter.style === "framed" ? "█" : glyphs.track;
	// Without a marker there is nothing to light up to, so `lit` keeps the plain ghost track.
	const lit = ghostTrack && meter.markerStyle === "lit" && markerCell >= 0;
	let painted = "";
	for (let cell = 0; cell < meterWidth; cell++) {
		const color = gradient ? gradientRgb(gradient, (cell + 0.5) / meterWidth) : undefined;
		const strength = lit ? (cell <= markerCell ? LIT_STRENGTH : UNLIT_STRENGTH) : GHOST_STRENGTH;
		const ghost = ghostTrack && color ? mixRgb(color, GHOST_BASE, strength) : undefined;
		// What this cell shows without a marker: fill, boundary, or track.
		let glyph: string;
		let cellColor: Rgb | undefined;
		let cellRole: PaletteRole = role;
		if (cell < full) {
			glyph = glyphs.full;
			cellColor = color;
		} else if (cell === full && partial > 0) {
			if (blended && color && ghost) {
				glyph = glyphs.full;
				cellColor = mixRgb(color, ghost, partial / steps);
			} else {
				glyph = glyphs.partial[partial - 1] ?? "";
				cellColor = color;
			}
		} else {
			glyph = trackGlyph;
			cellColor = ghost;
			cellRole = "dim";
		}
		if (cell !== markerCell || (lit && cell >= full)) {
			// A lit marker inside the track is the lit band's end; it needs no glyph.
			painted += cellColor ? palette.paintColor(cellColor, cellRole, glyph) : palette.paint(cellRole, glyph);
		} else if (lit && cellColor) {
			painted += palette.paintColors(FAINT_MARKER_COLOR, cellColor, "muted", "▀");
		} else if (half && cellColor && palette.tinted) {
			// A cap on top of the bar: the upper half is the marker, the lower half keeps the bar's color.
			painted += palette.paintColors(MARKER_COLOR, cellColor, "muted", "▀");
		} else {
			painted += palette.paint(cell < full ? "primary" : "muted", "│");
		}
	}
	return painted;
}

/** The run time, with the "last run" or "Turn N" context that leads it when there is room. */
function runSummary(
	activity: RunActivitySnapshot,
	now: number,
): { context: string; elapsed: string } | undefined {
	if (activity.phase === "idle") return undefined;
	const elapsed = formatDuration(
		activity.phase === "settled"
			? (activity.durationMs ?? now - (activity.startedAt ?? now))
			: now - (activity.startedAt ?? now),
	);
	if (activity.phase === "settled") return { context: "last run ", elapsed };
	return { context: activity.turnNumber === undefined ? "" : `Turn ${activity.turnNumber}  `, elapsed };
}

/** The one line that says whether the agent is working, ready, or failed. */
function statusRow(
	snapshot: SidebarSnapshot,
	width: number,
	palette: AtelierPalette,
	theme: ThemeLike,
	now: number,
	glyphs: SidebarGlyphs,
): string {
	const working = snapshot.activity === "working";
	const failed = snapshot.activity === "error";
	const glyph = working ? glyphs.working : failed ? glyphs.error : glyphs.ready;
	const label = working ? "Working" : failed ? "Error" : "Ready";
	const status = `${palette.paint(snapshot.activity, glyph)} ${theme.bold(palette.paint(snapshot.activity, label))}`;
	const summary = runSummary(snapshot.runActivity, now);
	if (!summary) return splitRow(status, "", width);
	// The status word stays whole; on a narrow sidebar the run time sheds its context first.
	const full = `${summary.context}${summary.elapsed}`;
	const fits = visibleWidth(status) + 1 + visibleWidth(full) <= width;
	return splitRow(status, palette.paint("muted", fits ? full : summary.elapsed), width);
}

const TOOL_STATUS = {
	running: { role: "working", glyph: "toolRunning" },
	done: { role: "ready", glyph: "toolDone" },
	failed: { role: "error", glyph: "toolFailed" },
} as const satisfies Record<ToolActivity["status"], { role: PaletteRole; glyph: keyof SidebarGlyphs }>;

const MIN_TOOL_SUMMARY_COLUMNS = 6;

/** Shared across rows so summaries line up in one column. */
function toolNameWidth(tools: readonly ToolActivity[], contentWidth: number): number {
	const widest = Math.max(4, ...tools.map((tool) => visibleWidth(tool.name || "tool")));
	return Math.min(widest, 10, Math.max(0, contentWidth));
}

function toolActivityRow(
	tool: ToolActivity,
	contentWidth: number,
	nameWidth: number,
	palette: AtelierPalette,
	now: number,
	glyphs: SidebarGlyphs,
): string {
	const status = TOOL_STATUS[tool.status];
	const glyph = palette.paint(status.role, glyphs[status.glyph]);
	const elapsed = tool.durationMs ?? now - tool.startedAt;
	// Successful tools under a second carry no timing worth reading; failures always keep theirs.
	const trailing = tool.status !== "done" || elapsed >= 1_000 ? formatDuration(elapsed) : "";
	const trailingWidth = trailing ? visibleWidth(trailing) + 1 : 0;
	// Glyph and trailing timing are kept whole. On narrow rows the name gives way
	// first, then the summary is dropped rather than shown as a lone ellipsis.
	const available = Math.max(0, contentWidth - trailingWidth - 2);
	if (!tool.summary) {
		const name = sanitizeInline(tool.name || "tool");
		return clipToWidth(
			[
				glyph,
				palette.paint("muted", clipToWidth(name, available, "…")),
				trailing ? palette.paint(tool.status === "done" ? "muted" : status.role, trailing) : "",
			]
				.filter(Boolean)
				.join(" "),
			contentWidth,
		);
	}
	let fittedNameWidth = Math.min(
		nameWidth,
		Math.max(Math.min(4, available), available - MIN_TOOL_SUMMARY_COLUMNS - 1),
	);
	let summaryWidth = available - fittedNameWidth - 1;
	if (summaryWidth < 3) {
		fittedNameWidth = Math.min(nameWidth, available);
		summaryWidth = 0;
	}
	const nameText = sanitizeInline(clipToWidth(tool.name || "tool", fittedNameWidth, "…"));
	const summaryText = summaryWidth > 0 ? sanitizeInline(clipToWidth(tool.summary, summaryWidth, "…")) : "";
	const name =
		fittedNameWidth > 0
			? `${palette.paint("muted", nameText)}${" ".repeat(Math.max(0, fittedNameWidth - visibleWidth(nameText)))}`
			: "";
	const summary =
		summaryWidth > 0
			? `${palette.paint("primary", summaryText)}${" ".repeat(Math.max(0, summaryWidth - visibleWidth(summaryText)))}`
			: "";
	const row = [
		glyph,
		name,
		summary,
		trailing ? palette.paint(tool.status === "done" ? "muted" : status.role, trailing) : "",
	]
		.filter(Boolean)
		.join(" ");
	return clipToWidth(row, contentWidth);
}

function toolCountRow(activity: RunActivitySnapshot, palette: AtelierPalette): string {
	const total = activity.completedCount + activity.failedCount;
	const tools = `${total} ${total === 1 ? "tool" : "tools"}`;
	return activity.failedCount > 0
		? `${palette.paint("muted", `${tools}, `)}${palette.paint("error", `${activity.failedCount} failed`)}`
		: palette.paint("muted", tools);
}

/** First-token time and output speed of the latest response; dim placeholders until it reports them. */
function responsePerformanceRows(
	activity: RunActivitySnapshot,
	width: number,
	palette: AtelierPalette,
): string[] {
	const { ttft, tps } = responsePerformanceValues(activity.performance);
	return [
		labeledRow("First token", ttft.text, width, palette, ttft.available ? "output" : "dim"),
		labeledRow(
			width < 25 ? "Speed" : "Output speed",
			tps.available ? `${tps.text} tok/s` : tps.text,
			width,
			palette,
			tps.available ? "output" : "dim",
		),
	];
}

const TODO_CHECK = {
	completed: { role: "ready", glyph: "todoDone" },
	in_progress: { role: "warning", glyph: "todoActive" },
	pending: { role: "dim", glyph: "todoPending" },
} as const satisfies Record<NormalizedTodo["status"], { role: PaletteRole; glyph: keyof SidebarGlyphs }>;

/** Rows for one panel, and the summary shown beside its title. */
interface SectionContent {
	summary?: string;
	compactSummary?: string;
	rows: string[];
}

function todoSection(
	snapshot: SidebarSnapshot,
	width: number,
	palette: AtelierPalette,
	glyphs: SidebarGlyphs,
): SectionContent {
	const todos = snapshot.todos;
	if (todos.length === 0) return { rows: [] };
	const done = todos.filter((todo) => todo.status === "completed").length;
	// A long list keeps the open work in view; the summary still counts what is done.
	const listed =
		todos.length > MAX_LISTED_TODOS ? todos.filter((todo) => todo.status !== "completed") : todos;
	const shown = listed.slice(0, MAX_LISTED_TODOS);
	const overflow = listed.length - shown.length;
	return {
		summary: palette.paint(done === todos.length ? "ready" : "muted", `${done} of ${todos.length}`),
		rows: [
			...shown.map((todo) => {
				const check = TODO_CHECK[todo.status];
				const text = truncateToWidth(sanitizeInline(todo.text), Math.max(0, width - 2), "…");
				return `${palette.paint(check.role, glyphs[check.glyph])} ${palette.paint(todo.status === "completed" ? "dim" : "primary", text)}`;
			}),
			...(overflow > 0 ? [palette.paint("muted", `${overflow} more`)] : []),
		],
	};
}

const ERROR_STATUS = /\b(error|failed?|failure|offline|unavailable)\b/i;
const WARNING_STATUS = /\b(warn(?:ing)?|blocked|degraded)\b/i;

/** Extension statuses that need attention, most severe kind first. */
function statusAlerts(snapshot: SidebarSnapshot): { role: "error" | "warning"; text: string }[] {
	return snapshot.extensionStatuses
		.map(sanitizeInline)
		.flatMap((text): { role: "error" | "warning"; text: string }[] => {
			if (ERROR_STATUS.test(text)) return [{ role: "error", text }];
			if (WARNING_STATUS.test(text)) return [{ role: "warning", text }];
			return [];
		});
}

/** Context rests in its own hue in the sidebar; the warning and danger roles stay shared. */
function sidebarContextRole(percent: number | null, config: AtelierConfig): PaletteRole {
	const role = contextRole(percent, config, "dim");
	return role === "context" ? "cache" : role;
}

function contextSection(
	snapshot: SidebarSnapshot,
	config: AtelierConfig,
	width: number,
	palette: AtelierPalette,
	theme: ThemeLike,
): SectionContent {
	const { metrics } = snapshot;
	if (metrics.contextTokens === null || metrics.contextPercent === null) {
		return { rows: [palette.paint("dim", "Unavailable")] };
	}
	const role = sidebarContextRole(metrics.contextPercent, config);
	const percent = Math.max(0, metrics.contextPercent);
	const percentText = `${percent.toFixed(1)}%`;
	const meterWidth = width - visibleWidth(percentText) - 1;
	const gradient = config.sidebarMeters === "gradient";
	const percentage = theme.bold(
		gradient
			? palette.paintColor(gradientRgb(USAGE_GRADIENT, percent / 100), role, percentText)
			: palette.paint(role, percentText),
	);
	const meter: MeterOptions = gradient
		? {
				fraction: percent / 100,
				style: config.sidebarStyle,
				gradient: USAGE_GRADIENT,
				track: "ghost",
				shape: "half",
			}
		: { fraction: percent / 100, style: config.sidebarStyle };
	const windowText = metrics.contextWindow > 0 ? formatTokens(metrics.contextWindow) : PLACEHOLDER;
	return {
		summary: palette.paint("muted", `${formatTokens(metrics.contextTokens)} of ${windowText}`),
		compactSummary: palette.paint("muted", `${formatTokens(metrics.contextTokens)}/${windowText}`),
		rows: [meterWidth >= 4 ? `${progressMeter(meter, meterWidth, palette, role)} ${percentage}` : percentage],
	};
}

/** The transient Prefill panel: the same bar Context uses, plus the queued-token rows. */
function prefillRows(
	snapshot: SidebarSnapshot,
	config: AtelierConfig,
	width: number,
	palette: AtelierPalette,
	theme: ThemeLike,
): string[] {
	const prefill = snapshot.prefill;
	if (!prefill) return [];
	const percentText = config.prefillViews.includes("percent") ? `${Math.round(prefill.percent * 100)}%` : "";
	const percentWidth = percentText ? visibleWidth(percentText) : 0;
	const meterWidth = Math.max(0, width - percentWidth - (percentText ? 1 : 0));
	const meter = progressMeter(
		{ fraction: prefill.percent, style: config.sidebarStyle },
		meterWidth,
		palette,
		"working",
	);
	const percentage = theme.bold(palette.paint("working", percentText));
	return [
		percentText && meterWidth > 0 ? `${meter} ${percentage}` : percentText || meter,
		...formatPrefillRows(prefill, config.prefillViews).map((row) =>
			labeledRow(row.label, row.value, width, palette, "primary", "muted"),
		),
	];
}

/** The right-hand +/− columns of a changed-file row, sized once for the whole list. */
interface DiffColumns {
	added: number;
	removed: number;
	width: number;
}

/** A line count with its sign, such as `+12` or `−3`; empty for zero. */
const signedCount = (sign: "+" | "−", count: number | undefined): string =>
	count ? `${sign}${formatTokens(count)}` : "";

function addedText(file: ChangedFile): string {
	if (file.status === "new") return "new";
	if (file.status === "binary") return "binary";
	if (file.status === "conflict" && file.added === undefined) return "conflict";
	return signedCount("+", file.added);
}

function removedText(file: ChangedFile): string {
	if (file.status !== "modified" && file.status !== "conflict") return "";
	return signedCount("−", file.removed);
}

/** Labels such as "binary" span both columns; line counts size them. */
function diffColumns(files: readonly ChangedFile[], totals: { added: number; removed: number }): DiffColumns {
	const counted = files.filter((file) => file.status === "modified" || file.added !== undefined);
	const added = Math.max(
		0,
		...counted.map((file) => visibleWidth(addedText(file))),
		visibleWidth(signedCount("+", totals.added)),
	);
	const removed = Math.max(
		0,
		...counted.map((file) => visibleWidth(removedText(file))),
		visibleWidth(signedCount("−", totals.removed)),
	);
	const labels = files.filter((file) => !counted.includes(file)).map((file) => visibleWidth(addedText(file)));
	const numeric = added + (removed ? removed + 1 : 0);
	return { added, removed, width: Math.max(numeric, ...labels) };
}

function diffCells(
	added: string,
	removed: string,
	columns: DiffColumns,
	palette: AtelierPalette,
	addedRole: PaletteRole,
): string {
	const addedCell = palette.paint(addedRole, added.padStart(columns.added));
	return columns.removed
		? `${addedCell} ${palette.paint("error", removed.padStart(columns.removed))}`
		: addedCell;
}

function changedFileRow(
	file: ChangedFile,
	columns: DiffColumns,
	width: number,
	palette: AtelierPalette,
): string {
	const conflict = file.status === "conflict";
	const right =
		file.status === "modified" || (conflict && file.added !== undefined)
			? diffCells(addedText(file), removedText(file), columns, palette, conflict ? "error" : "chartGreen")
			: palette.paint(
					file.status === "new" ? "chartGreen" : conflict ? "error" : "muted",
					addedText(file).padStart(columns.width),
				);
	const room = Math.max(1, width - visibleWidth(right) - 1);
	const path = fitPath(sanitizeInline(file.path) || PLACEHOLDER, room);
	// The file name carries the row; its directory recedes.
	const nameStart = path.lastIndexOf("/") + 1;
	const left = conflict
		? palette.paint("error", path)
		: `${palette.paint("muted", path.slice(0, nameStart))}${palette.paint("primary", path.slice(nameStart))}`;
	return splitRow(left, right, width);
}

interface ChangedFilesSection {
	summary?: string;
	/** Always shown while the section is: the state, or the most important file. */
	lead: string[];
	/** Further files, most important first. */
	files: string[];
	/** Counts files beyond the list. */
	more: string[];
	stale: string[];
}

function changedFilesSection(
	pulse: WorkspacePulseState,
	width: number,
	palette: AtelierPalette,
): ChangedFilesSection {
	const empty = { files: [], more: [], stale: [] };
	switch (pulse.status) {
		case "inspecting":
			return { ...empty, lead: [palette.paint("dim", "Checking…")] };
		case "not-repo":
			return { ...empty, lead: [palette.paint("dim", "Not a Git repository")] };
		case "unavailable":
			return { ...empty, lead: [palette.paint("warning", "Git unavailable")] };
	}
	const git = pulse.data.snapshot;
	const stale = pulse.status === "stale" ? [palette.paint("dim", "May be out of date")] : [];
	const changedCount = git.trackedFiles - git.submodules + git.untrackedFiles;
	if (pulse.status === "clean" || changedCount <= 0) {
		return { ...empty, stale, lead: [palette.paint("dim", "No changes")] };
	}
	const files = git.files ?? [];
	const totals = { added: git.linesAdded, removed: git.linesRemoved };
	const shown = files.slice(0, MAX_LISTED_FILES);
	const columns = diffColumns(shown, totals);
	const summary =
		totals.added || totals.removed
			? diffCells(
					signedCount("+", totals.added),
					signedCount("−", totals.removed),
					columns,
					palette,
					"chartGreen",
				)
			: undefined;
	const rows = shown.map((file) => changedFileRow(file, columns, width, palette));
	const remaining = changedCount - shown.length;
	const more =
		remaining > 0
			? [palette.paint("muted", rows.length > 0 ? `${remaining} more` : `${remaining} changed files`)]
			: [];
	return {
		...(summary ? { summary } : {}),
		lead: rows.slice(0, 1),
		files: rows.slice(1),
		more,
		stale,
	};
}

/** Usage counts keep one decimal (and reach billions) where the rail rounds harder. */
function formatUsageTokens(count: number): string {
	if (count < 1_000) return Math.trunc(count).toString();
	if (count < 1_000_000) return `${(count / 1_000).toFixed(1)}k`;
	if (count < 1_000_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
	return `${(count / 1_000_000_000).toFixed(1)}B`;
}

function agentRows(
	snapshot: SidebarSnapshot,
	width: number,
	palette: AtelierPalette,
	theme: ThemeLike,
): string[] {
	const knownModel = Boolean(snapshot.modelId || snapshot.provider);
	const value = (text: string | undefined) => (text ? sanitizeInline(text) || PLACEHOLDER : PLACEHOLDER);
	return [
		splitRow(
			palette.paint("muted", "Model"),
			theme.bold(valueRow(snapshot.modelId, palette, "primary")),
			width,
		),
		labeledRow("Provider", value(snapshot.provider), width, palette, snapshot.provider ? "primary" : "dim"),
		labeledRow(
			"Thinking",
			value(snapshot.thinkingLevel),
			width,
			palette,
			snapshot.thinkingLevel ? "primary" : "dim",
		),
		labeledRow(
			"Billing",
			knownModel ? (snapshot.metrics.subscription ? "Subscription" : "Metered") : PLACEHOLDER,
			width,
			palette,
			knownModel ? "primary" : "dim",
		),
		...(snapshot.sessionName
			? [labeledRow("Session", sanitizeInline(snapshot.sessionName), width, palette)]
			: []),
	];
}

/** Lines a Session field may wrap to before it ends in an ellipsis. */
/** Lines the goal may wrap to before it ends in an ellipsis; it is a title, so it stays short. */
const SESSION_GOAL_MAX_LINES = 2;
/** Lines the status may wrap to: it is what changed since you last looked, so it gets the most room. */
const SESSION_STATUS_MAX_LINES = 3;

/** `text` wrapped to `width`, at most `maxLines` lines, the last ending in an ellipsis when cut. */
function wrapLines(text: string, width: number, maxLines: number): string[] {
	const safeWidth = Math.max(1, width);
	const wrapped = wrapTextWithAnsi(sanitizeInline(text), safeWidth);
	const lines = wrapped.slice(0, maxLines).map((line) => truncateToWidth(line, safeWidth, "…"));
	if (wrapped.length > lines.length) {
		const last = lines.length - 1;
		lines[last] = truncateToWidth(`${lines[last] ?? ""} …`, safeWidth, "…");
	}
	return lines;
}

/**
 * Session panel: the goal as the panel's headline, the stopping point led by a mark and hung
 * under it, and the age of the last run on the crown. Three tones keep them apart without label
 * rows: the goal bright and bold, the status in the secondary grey, the recap's model and cost dim.
 */
function sessionSection(
	snapshot: SidebarSnapshot,
	config: AtelierConfig,
	width: number,
	palette: AtelierPalette,
	theme: ThemeLike,
	glyphs: SidebarGlyphs,
	now: number,
): SectionContent & { goal: string[]; status: string[] } {
	const recap = snapshot.sessionRecap;
	const goal = recap.goal
		? wrapLines(recap.goal.text, width, SESSION_GOAL_MAX_LINES).map((line) =>
				// A goal the user or a recap wrote is the headline; a session name is only a stand-in.
				recap.goal?.source === "name"
					? palette.paint("primary", line)
					: theme.bold(palette.paint("primary", line)),
			)
		: wrapLines(
				config.sessionRecap ? "Goal is written once the task is clear" : "Set a goal with /atelier goal",
				width,
				SESSION_GOAL_MAX_LINES,
			).map((line) => palette.paint("dim", line));
	const status: string[] = [];
	if (recap.status) {
		const todo = recap.status.source === "todo";
		// The mark wears the panel's own color, so the status reads as part of this panel at a glance.
		const mark = todo
			? palette.paint("working", glyphs.todoActive)
			: palette.paint(PANEL_HUE.session, glyphs.statusLead);
		const indent = visibleWidth(todo ? glyphs.todoActive : glyphs.statusLead) + 1;
		const role: PaletteRole = todo ? "working" : "muted";
		for (const [index, line] of wrapLines(
			recap.status.text,
			width - indent,
			SESSION_STATUS_MAX_LINES,
		).entries()) {
			status.push(`${index === 0 ? `${mark} ` : " ".repeat(indent)}${palette.paint(role, line)}`);
		}
	}
	const summary = recap.summarizing
		? palette.paint("dim", "updating…")
		: snapshot.activity !== "working" && recap.lastRunAt !== undefined
			? palette.paint("dim", formatAge(now - recap.lastRunAt))
			: undefined;
	return {
		...(summary ? { summary } : {}),
		// A narrow frame still shows that a recap is being written.
		...(recap.summarizing ? { compactSummary: palette.paint("dim", "…") } : {}),
		goal,
		status,
		rows: [...goal, ...status],
	};
}

/** `claude-haiku-4-5` from `anthropic/claude-haiku-4-5-20251001`: no provider, no date stamp. */
function shortModelName(model: string): string {
	return model.slice(model.indexOf("/") + 1).replace(/[-@]\d{8}$/, "");
}

/** Columns kept between the recap's model and its cost, so the two never read as one string. */
const RECAP_ROW_GAP = 2;

/**
 * Who wrote the recap lines and what they cost: the model on the left, the cost kept whole on the
 * right. When both do not fit with a clear gap, the model gives way to the word `recap`.
 */
function recapByRow(snapshot: SidebarSnapshot, width: number, palette: AtelierPalette): string[] {
	const by = snapshot.sessionRecap.recapBy;
	if (!by) return [];
	// A subscription bills plan usage; the footer marks such costs the same way.
	const cost = by.cost === undefined ? "" : `${formatRecapCost(by.cost)}${by.subscription ? " (sub)" : ""}`;
	const model = by.model ? sanitizeInline(shortModelName(by.model)) : "";
	const left =
		model && visibleWidth(model) + RECAP_ROW_GAP + visibleWidth(cost) <= width
			? model
			: cost
				? "recap"
				: model;
	if (!left && !cost) return [];
	return [palette.paint("dim", splitRow(left, cost, width))];
}

function usageRows(
	snapshot: SidebarSnapshot,
	config: AtelierConfig,
	width: number,
	palette: AtelierPalette,
): string[] {
	const { metrics } = snapshot;
	const rows: string[] = [];
	if (metrics.usageAvailable) {
		const hit = metrics.cacheHitPercent === undefined ? undefined : `${metrics.cacheHitPercent.toFixed(1)}%`;
		rows.push(
			// The same colors as the footer's token counts.
			labeledRow("Input", formatUsageTokens(metrics.input), width, palette, "input"),
			labeledRow("Output", formatUsageTokens(metrics.output), width, palette, "output"),
			labeledRow("Cache read", formatUsageTokens(metrics.cacheRead), width, palette, "cache"),
			labeledRow("Cache hit", hit ?? PLACEHOLDER, width, palette, hit ? "primary" : "dim"),
		);
	}
	if (metrics.costAvailable) {
		rows.push(
			labeledRow(
				"Cost",
				`$${Math.max(0, metrics.cost).toFixed(config.currencyDecimals)}`,
				width,
				palette,
				"cost",
			),
		);
	}
	return rows;
}

function subagentRows(
	snapshot: SidebarSnapshot,
	config: AtelierConfig,
	width: number,
	palette: AtelierPalette,
	chartGraphics: SubagentCostChartGraphics,
): string[] {
	const usage = snapshot.subagentUsage;
	if (!usage || (!usage.runs.length && !usage.unavailable && !usage.pending && !usage.limited)) return [];
	return [
		...subagentCostChart(usage, width, config.currencyDecimals, config.nerdFont, palette, chartGraphics),
		...(usage.pending ? [palette.paint("dim", "Running · curves update on reply")] : []),
		...(usage.unavailable || usage.limited
			? [palette.paint("warning", "Partial · metadata unavailable")]
			: []),
		palette.paint("dim", "/atelier usage · expand graph"),
	];
}

function activeToolNameRows(
	snapshot: SidebarSnapshot,
	contentWidth: number,
	palette: AtelierPalette,
): string[] {
	const rawNames = snapshot.activeToolNames;
	let leftColumnWidth = 0;
	let rightColumnWidth = 0;
	const widths = new Int32Array(rawNames.length);
	for (let index = 0; index < rawNames.length; index += 1) {
		const w = visibleWidth(rawNames[index]!);
		widths[index] = w;
		if (index % 2 === 0) leftColumnWidth = Math.max(leftColumnWidth, w);
		else rightColumnWidth = Math.max(rightColumnWidth, w);
	}
	const columnGap = "  ";
	if (leftColumnWidth + 2 + rightColumnWidth > contentWidth) {
		return rawNames.map((name) => palette.paint("primary", clipToWidth(name, contentWidth)));
	}

	const rows: string[] = [];
	for (let index = 0; index < rawNames.length; index += 2) {
		const leftName = rawNames[index]!;
		const paintedLeft = palette.paint("primary", leftName);
		const rightName = rawNames[index + 1];
		if (rightName === undefined) {
			rows.push(paintedLeft);
		} else {
			const pad = " ".repeat(Math.max(0, leftColumnWidth - widths[index]!));
			rows.push(`${paintedLeft}${pad}${columnGap}${palette.paint("primary", rightName)}`);
		}
	}
	return rows;
}

/**
 * Lower ranks give way first when the sidebar is short. Required groups use
 * Infinity and are only cut by the dock once every optional group is gone.
 */
const DROP_RANK = {
	/** Placeholders hold no information, so they are the first thing a short sidebar gives up. */
	reservedToolRow: -1,
	toolName: 0,
	moreFiles: 3,
	listedFile: 5,
	staleFiles: 6,
	toolsStatus: 10,
	subagents: 18,
	usage: 20,
	contributed: 25,
	agent: 28,
	/** The whole point of switching back to a session; it outlasts the counters and lists. */
	session: 88,
	/** Without the goal a status cannot say which session it belongs to, so it goes first. */
	sessionStatus: 87,
	/** Who wrote the recap, and the space above it, is the first thing a short Session panel gives up. */
	sessionRecapBy: 15,
	workspace: 30,
	olderRecentTool: 50,
	aggregate: 60,
	/** Running tools past the cap matter more during a run than the count of finished ones. */
	moreRunning: 65,
	latestRecentTool: 70,
	activeTool: 75,
	alerts: 80,
	/** No footer preset shows response timing, so it outlasts the tool rows. */
	performance: 85,
	todos: 90,
	/** Transient section with a row cap: it outranks every optional section, so a short terminal
	 * loses Changed files or Todos before it loses the one thing the user is waiting for. */
	prefill: 100,
	required: Number.POSITIVE_INFINITY,
} as const;

/** One Sidebar panel: framed with a crown and bottom border, or a heading in the minimal style. */
interface Section {
	id: string;
	title: string;
	/** Painted text on the right of the crown. */
	summary?: string;
	/** A shorter summary to try when the full one does not fit beside the title. */
	compactSummary?: string;
	/** Rows already carry the summary's information, so it can be dropped rather than moved into a row. */
	summaryOptional?: boolean;
	/** The panel's own color, worn by its title and jewel while its frame stays grey. */
	hue?: PaletteRole;
	/** Nerd Font icon worn before the title, in place of the ✦ jewel; absent in Plain text mode. */
	icon?: string;
	/** The state that lights this frame; it overrides the hue while it lasts. */
	lit?: PaletteRole;
}

/**
 * Each built-in panel's own color. Orange, red, and green are left to state,
 * so a lit frame never looks like a panel's resting color.
 */
const PANEL_HUE: Record<BuiltinSidebarPanelId, PaletteRole> = {
	session: "context",
	agent: "input",
	activity: "ready",
	alerts: "warning",
	todos: "chartPink",
	context: "cache",
	prefill: "working",
	workspace: "accent",
	usage: "chartGold",
	subagents: "output",
	tools: "chartPink",
};

interface SidebarGroup {
	name: string;
	/** Section shared by adjacent groups with the same section ID. */
	section?: Section;
	/** Materialized rows; omit when `renderRows` builds rows lazily after height composition. */
	rows?: string[];
	/** Row count used during height composition; defaults to `rows.length` when `rows` is present. */
	rowCount?: number;
	/** Deferred row builder invoked only if the group survives height composition. */
	renderRows?: () => string[];
	/** Row prepended when a narrow crown moves its summary into the panel body. */
	prependedRow?: string;
	dropRank: number;
	/** Shown only once one of these groups has been dropped; a summary of rows still visible adds nothing. */
	summarizes?: readonly string[];
	/** Shown only while every one of these groups is; a footnote is dropped with the lines it annotates. */
	requires?: readonly string[];
}

const groupRowCount = (group: SidebarGroup): number =>
	(group.rowCount ?? group.rows?.length ?? 0) + (group.prependedRow !== undefined ? 1 : 0);

function materializeGroupRows(group: SidebarGroup): string[] {
	const base = group.rows ?? group.renderRows?.() ?? [];
	return group.prependedRow !== undefined ? [group.prependedRow, ...base] : base;
}

function activityGroups(
	snapshot: SidebarSnapshot,
	width: number,
	palette: AtelierPalette,
	theme: ThemeLike,
	now: number,
	glyphs: SidebarGlyphs,
	reserveToolRows: boolean,
): SidebarGroup[] {
	const lit: PaletteRole | undefined =
		snapshot.activity !== "ready"
			? snapshot.activity
			: isCompletionGlowing(snapshot.runActivity, now)
				? "success"
				: undefined;
	const section: Section = { id: "activity", title: "Activity", ...(lit ? { lit } : {}) };
	const activity = snapshot.runActivity;
	const running = activity.phase === "running";
	const activeIds = new Set(activity.activeTools.map((tool) => tool.id));
	const sortedActive = activity.activeTools
		.map((tool, index) => ({ index, tool }))
		.sort((left, right) => left.tool.startedAt - right.tool.startedAt || left.index - right.index)
		.map(({ tool }) => tool);
	// The newest running tools stay in view; older ones are counted.
	const visibleActive = running ? sortedActive.slice(-MAX_ACTIVE_TOOLS) : sortedActive;
	const hiddenActive = sortedActive.length - visibleActive.length;
	// Finished tools stay listed while the run goes on: a slow model can spend most of a run
	// generating, and a list that only shows running tools would look empty the whole time.
	const recent = activity.recentTools.filter((tool) => !activeIds.has(tool.id)).slice(0, 3);
	// Only rows with a summary need their names aligned; a bare name never widens the column.
	const nameWidth = toolNameWidth(
		[...visibleActive, ...recent].filter((tool) => tool.summary),
		width,
	);
	const moreRunning = hiddenActive > 0 ? [palette.paint("muted", `${hiddenActive} more running`)] : [];
	const toolCount = activity.completedCount + activity.failedCount;
	const aggregate = toolCount === 0 ? [] : [toolCountRow(activity, palette)];
	// When every counted tool has its own row, the count only matters once a row is dropped for height.
	const summarizes =
		toolCount > recent.length ? undefined : recent.map((tool) => `activityRecent:${tool.id}`);
	// Reserved rows hold the panel's height from run to run. A short sidebar sheds them
	// before any row with content, the lowest placeholder first.
	const filled = visibleActive.length + moreRunning.length + recent.length;
	const placeholders = reserveToolRows
		? Array.from({ length: Math.max(0, RESERVED_TOOL_ROWS - filled) }, (_, index) => filled + index)
		: [];
	return [
		{
			name: "activityStatus",
			section,
			rows: [statusRow(snapshot, width, palette, theme, now, glyphs)],
			dropRank: DROP_RANK.required,
		},
		{
			name: "activityPerformance",
			section,
			rows:
				activity.phase === "idle" && !reserveToolRows
					? []
					: responsePerformanceRows(activity, width, palette),
			// Before the first run, reserved timing rows are placeholders too; they go right after the tool ones.
			dropRank: activity.phase === "idle" ? DROP_RANK.reservedToolRow + 0.5 : DROP_RANK.performance,
		},
		...visibleActive.map((tool, index) => ({
			name: `activityActive:${tool.id}`,
			section,
			rows: [toolActivityRow(tool, width, nameWidth, palette, now, glyphs)],
			dropRank: DROP_RANK.activeTool + (index + 1) / 100,
		})),
		{ name: "activityMoreRunning", section, rows: moreRunning, dropRank: DROP_RANK.moreRunning },
		...recent.map((tool, index) => ({
			name: `activityRecent:${tool.id}`,
			section,
			rows: [toolActivityRow(tool, width, nameWidth, palette, now, glyphs)],
			dropRank:
				index === 0 ? DROP_RANK.latestRecentTool : DROP_RANK.olderRecentTool + (recent.length - index - 1),
		})),
		...placeholders.map((slot) => ({
			name: `activityReserved:${slot}`,
			section,
			// With no tools at all, the first reserved row says so; the rest stay blank.
			rows: [
				slot === 0
					? palette.paint(
							"dim",
							truncateToWidth(activity.phase === "settled" ? "No tools used" : "No tools yet", width, "…"),
						)
					: "",
			],
			dropRank: DROP_RANK.reservedToolRow - slot / 100,
		})),
		{
			name: "activityAggregate",
			section,
			rows: aggregate,
			dropRank: DROP_RANK.aggregate,
			...(summarizes ? { summarizes } : {}),
		},
	];
}

/** Rows each panel adds around its content: crown, bottom border, and spacer; or heading and spacer. */
const CHROME_ROWS: Record<SidebarStyle, number> = { framed: 3, minimal: 2 };

const CROWN_PREFIX_WIDTH = visibleWidth("╭─ ✦ ");

/** The title as its heading shows it: a minimal heading leads with the icon; a crown sets its own jewel. */
function headingTitle(section: Section, style: SidebarStyle): string {
	return style === "minimal" && section.icon ? `${section.icon} ${section.title}` : section.title;
}

/** Whether a summary fits beside the title: on the crown with one rule column, or on a heading row. */
function summaryFits(
	section: Section,
	text: string | undefined,
	width: number,
	style: SidebarStyle,
): boolean {
	if (!text) return true;
	const title = visibleWidth(headingTitle(section, style));
	const summary = visibleWidth(text);
	return style === "framed"
		? width - CROWN_PREFIX_WIDTH - title - 1 - summary - 3 >= 1
		: title + 2 + summary <= width;
}

/**
 * A summary too wide for its crown becomes the panel's first row, right-aligned,
 * so a narrow sidebar keeps the value. Runs before height is measured.
 */
function placeSummaries(
	groups: readonly SidebarGroup[],
	headingWidth: number,
	innerWidth: number,
	style: SidebarStyle,
): SidebarGroup[] {
	const moved = new Map<string, Section>();
	const seen = new Set<string>();
	return groups.map((group) => {
		const section = group.section;
		if (!section) return group;
		if (!seen.has(section.id)) {
			seen.add(section.id);
			if (!summaryFits(section, section.summary, headingWidth, style)) {
				const { summary, compactSummary, summaryOptional, ...rest } = section;
				// Prefer the short form beside the title; otherwise drop or move the summary.
				const replacement: Section =
					compactSummary && summaryFits(section, compactSummary, headingWidth, style)
						? { ...rest, summary: compactSummary }
						: rest;
				moved.set(section.id, replacement);
				return replacement.summary || summaryOptional
					? { ...group, section: replacement }
					: {
							...group,
							section: replacement,
							prependedRow: splitRow("", summary ?? "", innerWidth),
						};
			}
		}
		const replacement = moved.get(section.id);
		return replacement ? { ...group, section: replacement } : group;
	});
}

function composeGroups(groups: readonly SidebarGroup[], height: number, style: SidebarStyle): SidebarGroup[] {
	const available = groups.filter((group) => groupRowCount(group) > 0);
	const count = available.length;
	if (count === 0) return [];
	const chrome = CHROME_ROWS[style];
	const rowCounts = new Int32Array(count);
	const sectionIds = new Array<string | undefined>(count);
	const dropRanks = new Float64Array(count);
	const nameToIndex = new Map<string, number>();
	for (let i = 0; i < count; i += 1) {
		const group = available[i]!;
		rowCounts[i] = groupRowCount(group);
		sectionIds[i] = group.section?.id;
		dropRanks[i] = group.dropRank;
		nameToIndex.set(group.name, i);
	}
	// Resolve conditional group references to integer indices once so measurement allocates nothing.
	const summarizesIndices: (number[] | undefined)[] = new Array(count);
	const requiresIndices: (number[] | undefined)[] = new Array(count);
	const summarizesMissing = new Uint8Array(count);
	const requiresMissing = new Uint8Array(count);
	for (let i = 0; i < count; i += 1) {
		const group = available[i]!;
		if (group.summarizes) {
			const indices: number[] = [];
			let hasAbsent = false;
			for (const name of group.summarizes) {
				const idx = nameToIndex.get(name);
				if (idx === undefined) hasAbsent = true;
				else indices.push(idx);
			}
			summarizesIndices[i] = indices;
			if (hasAbsent) summarizesMissing[i] = 1;
		}
		if (group.requires) {
			const indices: number[] = [];
			let hasAbsent = false;
			for (const name of group.requires) {
				const idx = nameToIndex.get(name);
				if (idx === undefined) hasAbsent = true;
				else indices.push(idx);
			}
			requiresIndices[i] = indices;
			if (hasAbsent) requiresMissing[i] = 1;
		}
	}

	const kept = new Uint8Array(count);
	kept.fill(1);
	let hasConditional = false;
	for (let i = 0; i < count; i += 1) {
		if (summarizesIndices[i] !== undefined || requiresIndices[i] !== undefined) {
			hasConditional = true;
			break;
		}
	}
	const isActive = (index: number): boolean => {
		if (kept[index] === 0) return false;
		if (!hasConditional) return true;
		if (requiresMissing[index] === 1) return false;
		const req = requiresIndices[index];
		if (req) {
			for (let j = 0; j < req.length; j += 1) {
				if (kept[req[j]!] === 0) return false;
			}
		}
		const sum = summarizesIndices[index];
		if (sum && summarizesMissing[index] === 0) {
			let anyDropped = false;
			for (let j = 0; j < sum.length; j += 1) {
				if (kept[sum[j]!] === 0) {
					anyDropped = true;
					break;
				}
			}
			if (!anyDropped) return false;
		}
		return true;
	};
	const measureActive = (): number => {
		let total = 0;
		let prevSectionId: string | undefined;
		for (let i = 0; i < count; i += 1) {
			if (!isActive(i)) continue;
			total += rowCounts[i]!;
			const sid = sectionIds[i];
			if (sid !== undefined && sid !== prevSectionId) total += chrome;
			prevSectionId = sid;
		}
		return total;
	};

	let currentHeight = measureActive();
	if (currentHeight <= height) {
		if (!hasConditional) return available;
		const result: SidebarGroup[] = [];
		for (let i = 0; i < count; i += 1) {
			if (isActive(i)) result.push(available[i]!);
		}
		return result;
	}

	const dropped: number[] = [];
	if (!hasConditional) {
		// Without conditional groups, dropping in ascending dropRank order (ties broken by index)
		// matches the linear scan order in O(N log N) and updates height in O(1) when each group
		// owns a distinct section, falling back to measureActive only when adjacent sections merge.
		const order = Array.from({ length: count }, (_, i) => i)
			.filter((i) => dropRanks[i]! < DROP_RANK.required)
			.sort((a, b) => dropRanks[a]! - dropRanks[b]! || a - b);
		for (let k = 0; k < order.length && currentHeight > height; k += 1) {
			const idx = order[k]!;
			kept[idx] = 0;
			dropped.push(idx);
			// Fast O(1) height delta when this group's section is not shared by another group.
			const sid = sectionIds[idx];
			let shared = false;
			if (sid !== undefined) {
				if (idx > 0 && sectionIds[idx - 1] === sid) shared = true;
				else if (idx + 1 < count && sectionIds[idx + 1] === sid) shared = true;
			}
			if (!shared) {
				currentHeight -= rowCounts[idx]! + (sid !== undefined ? chrome : 0);
			} else {
				currentHeight = measureActive();
			}
		}
		for (let d = dropped.length - 1; d >= 0; d -= 1) {
			const idx = dropped[d]!;
			const minAdded = rowCounts[idx]!;
			if (currentHeight + minAdded > height) continue;
			const sid = sectionIds[idx];
			let shared = false;
			if (sid !== undefined) {
				if (idx > 0 && sectionIds[idx - 1] === sid) shared = true;
				else if (idx + 1 < count && sectionIds[idx + 1] === sid) shared = true;
			}
			if (!shared) {
				const delta = minAdded + (sid !== undefined ? chrome : 0);
				if (currentHeight + delta <= height) {
					kept[idx] = 1;
					currentHeight += delta;
				}
			} else {
				kept[idx] = 1;
				const nextHeight = measureActive();
				if (nextHeight <= height) currentHeight = nextHeight;
				else kept[idx] = 0;
			}
		}
	} else {
		while (currentHeight > height) {
			let dropIndex = -1;
			let lowestRank: number = DROP_RANK.required;
			for (let i = 0; i < count; i += 1) {
				if (!isActive(i)) continue;
				const rank = dropRanks[i]!;
				if (rank < lowestRank) {
					lowestRank = rank;
					dropIndex = i;
				}
			}
			// Only required rows remain; the dock clips whatever still does not fit.
			if (dropIndex < 0) break;
			kept[dropIndex] = 0;
			dropped.push(dropIndex);
			currentHeight = measureActive();
		}
		// A tall group dropped late can free room for smaller ones dropped before it; take them back, best first.
		for (let d = dropped.length - 1; d >= 0; d -= 1) {
			const idx = dropped[d]!;
			kept[idx] = 1;
			const nextHeight = measureActive();
			if (nextHeight <= height) currentHeight = nextHeight;
			else kept[idx] = 0;
		}
	}
	const result: SidebarGroup[] = [];
	for (let i = 0; i < count; i += 1) {
		if (isActive(i)) result.push(available[i]!);
	}
	return result;
}

/** Paint a frame piece: neutral grey at rest, the state's own color when lit. */
function paintFrame(section: Section, palette: AtelierPalette, text: string): string {
	return section.lit ? palette.paint(section.lit, text) : palette.paintTint("muted", text, 0);
}

function panelRows(
	section: Section,
	rows: readonly string[],
	width: number,
	palette: AtelierPalette,
	theme: ThemeLike,
	pulse: boolean,
): string[] {
	const safeWidth = Math.max(4, width);
	const innerWidth = safeWidth - 4;
	const title = theme.bold(palette.paint(section.lit ?? section.hue ?? "primary", section.title));
	const tail = section.summary
		? ` ${section.summary}${paintFrame(section, palette, " ╮")}`
		: paintFrame(section, palette, "╮");
	const tailWidth = section.summary ? 1 + visibleWidth(section.summary) + 2 : 1;
	const fill = Math.max(0, safeWidth - CROWN_PREFIX_WIDTH - visibleWidth(section.title) - 1 - tailWidth);
	const jewelRole: PaletteRole = section.lit ?? section.hue ?? "muted";
	// A working frame's jewel pulses: ✦ hollows to ✧, and an icon, whose shape carries meaning, dims instead.
	const breathing = section.lit === "working" && pulse;
	const jewel = section.icon
		? breathing
			? palette.paintTint(jewelRole, section.icon, 0.3)
			: palette.paint(jewelRole, section.icon)
		: palette.paint(jewelRole, breathing ? "✧" : "✦");
	const rawCrown = `${paintFrame(section, palette, "╭─ ")}${jewel} ${title} ${paintFrame(section, palette, "─".repeat(fill))}${tail}`;
	const crown = fill > 0 ? rawCrown : fitToWidth(rawCrown, safeWidth);
	const edge = paintFrame(section, palette, "│");
	const result = new Array<string>(rows.length + 3);
	result[0] = crown;
	for (let i = 0; i < rows.length; i += 1) {
		result[i + 1] = `${edge} ${fitToWidth(rows[i]!, innerWidth)} ${edge}`;
	}
	result[rows.length + 1] = paintFrame(section, palette, `╰${"─".repeat(safeWidth - 2)}╯`);
	result[rows.length + 2] = "";
	return result;
}

/** The frameless style: a heading that takes the state color when lit, rows, and a spacer. */
function headingRows(
	section: Section,
	rows: readonly string[],
	width: number,
	palette: AtelierPalette,
	theme: ThemeLike,
): string[] {
	const role = section.lit ?? section.hue ?? "primary";
	const title = theme.bold(palette.paint(role, section.title));
	const heading = section.icon ? `${palette.paint(role, section.icon)} ${title}` : title;
	return [splitRow(heading, section.summary ?? "", width), ...rows, ""];
}

function renderGroups(
	groups: readonly SidebarGroup[],
	width: number,
	palette: AtelierPalette,
	theme: ThemeLike,
	now: number,
	style: SidebarStyle,
	preFitUnsectioned: boolean,
): string[] {
	const rendered: string[] = [];
	const pulse = Math.floor(now / SIDEBAR_ANIMATION_INTERVAL_MS) % 2 === 1;
	let index = 0;
	while (index < groups.length) {
		const group = groups[index];
		if (!group?.section) {
			const groupRows = group ? materializeGroupRows(group) : [];
			for (const row of groupRows) {
				rendered.push(preFitUnsectioned && row !== "" ? fitToWidth(row, width) : row);
			}
			index += 1;
			continue;
		}
		const section = group.section;
		const rows: string[] = [];
		while (groups[index]?.section?.id === section.id) {
			rows.push(...materializeGroupRows(groups[index]!));
			index += 1;
		}
		rendered.push(
			...(style === "framed"
				? panelRows(section, rows, width, palette, theme, pulse)
				: headingRows(section, rows, width, palette, theme)),
		);
	}
	return rendered;
}

export interface SidebarRenderOptions {
	colorEnabled?: boolean;
	now?: number;
	resizing?: boolean;
	chartGraphics?: SubagentCostChartGraphics;
}

export function renderSidebarLines(
	snapshot: SidebarSnapshot,
	config: AtelierConfig,
	theme: ThemeLike,
	width: number,
	height: number,
	{ colorEnabled = true, now = Date.now(), resizing = false, chartGraphics = {} }: SidebarRenderOptions = {},
): string[] {
	const palette = createPalette(theme, colorEnabled);
	const safeWidth = Math.max(0, Math.trunc(width));
	const safeHeight = Math.max(0, Math.trunc(height));
	if (safeWidth <= 0 || safeHeight <= 0) return [];
	const style = config.sidebarStyle;
	const panelWidth = Math.max(0, safeWidth - 2);
	// Framed rows sit inside two border columns with a space of padding on each side;
	// frameless rows keep one column of margin from the terminal edge.
	const contentWidth = Math.max(0, panelWidth - (style === "framed" ? 4 : 1));
	// A frame's crown spans the whole panel; a minimal heading spans the content.
	const headingWidth = style === "framed" ? panelWidth : contentWidth;
	const alerts = statusAlerts(snapshot);
	const glyphs = config.nerdFont ? NERD_GLYPHS : PLAIN_GLYPHS;
	const builtinPanels: Record<BuiltinSidebarPanelId, () => SidebarGroup[]> = {
		session: () => {
			const { summary, compactSummary, goal, status } = sessionSection(
				snapshot,
				config,
				contentWidth,
				palette,
				theme,
				glyphs,
				now,
			);
			const recapBy = recapByRow(snapshot, contentWidth, palette);
			const section: Section = {
				id: "session",
				title: "Session",
				...(summary ? { summary } : {}),
				...(compactSummary ? { compactSummary } : {}),
				summaryOptional: true,
			};
			return [
				{ name: "sessionGoal", section, rows: goal, dropRank: DROP_RANK.session },
				{ name: "sessionStatus", section, rows: status, dropRank: DROP_RANK.sessionStatus },
				// The recap row is a footnote to the lines above: a blank line sets it apart, and the two
				// come and go together so a short panel never keeps the space without the row.
				{
					name: "sessionRecapBy",
					section,
					rows: recapBy.length > 0 ? ["", ...recapBy] : [],
					dropRank: DROP_RANK.sessionRecapBy,
					requires: ["sessionStatus"],
				},
			];
		},
		agent: () => [
			{
				name: "agent",
				section: { id: "agent", title: "Agent" },
				rows: agentRows(snapshot, contentWidth, palette, theme),
				dropRank: DROP_RANK.agent,
			},
		],
		activity: () =>
			activityGroups(snapshot, contentWidth, palette, theme, now, glyphs, config.reserveSidebarToolRows),
		alerts: () => [
			{
				name: "alerts",
				section: {
					id: "alerts",
					title: "Alerts",
					lit: alerts.some((alert) => alert.role === "error") ? "error" : "warning",
				},
				rows: alerts.map(({ role, text }) =>
					palette.paint(
						role,
						truncateToWidth(
							`${role === "error" ? glyphs.alertError : glyphs.alertWarning} ${text}`,
							contentWidth,
							"…",
						),
					),
				),
				dropRank: DROP_RANK.alerts,
			},
		],
		todos: () => {
			const { summary, rows } = todoSection(snapshot, contentWidth, palette, glyphs);
			return [
				{
					name: "todos",
					section: { id: "todos", title: "Todos", ...(summary ? { summary } : {}) },
					rows,
					dropRank: DROP_RANK.todos,
				},
			];
		},
		context: () => {
			const { summary, compactSummary, rows } = contextSection(
				snapshot,
				config,
				contentWidth,
				palette,
				theme,
			);
			// The frame lights only past the configured warning and danger thresholds.
			const role = sidebarContextRole(snapshot.metrics.contextPercent, config);
			const lit = role === "warning" || role === "error" ? role : undefined;
			return [
				{
					name: "context",
					section: {
						id: "context",
						title: "Context",
						...(summary ? { summary } : {}),
						...(compactSummary ? { compactSummary } : {}),
						...(lit ? { lit } : {}),
					},
					rows,
					dropRank: DROP_RANK.required,
				},
			];
		},
		prefill: () => [
			{
				name: "prefill",
				section: { id: "prefill", title: "Prefill", lit: "working" },
				rows: prefillRows(snapshot, config, contentWidth, palette, theme),
				// Transient, but the last optional group to go while it is shown.
				dropRank: DROP_RANK.prefill,
			},
		],
		workspace: () => {
			const files = changedFilesSection(snapshot.workspacePulse, contentWidth, palette);
			const section: Section = {
				id: "workspace",
				title: "Changed files",
				...("data" in snapshot.workspacePulse && snapshot.workspacePulse.data.snapshot.conflicts > 0
					? { lit: "error" as const }
					: {}),
				...(files.summary ? { summary: files.summary } : {}),
				// Every listed file shows its own counts, so the totals can go on a narrow frame.
				summaryOptional: true,
			};
			return [
				{ name: "changedFilesLead", section, rows: files.lead, dropRank: DROP_RANK.workspace },
				...files.files.map((row, index) => ({
					name: `changedFile:${index}`,
					section,
					rows: [row],
					dropRank: DROP_RANK.listedFile + (files.files.length - index) / 100,
				})),
				{ name: "changedFilesMore", section, rows: files.more, dropRank: DROP_RANK.moreFiles },
				{ name: "changedFilesStale", section, rows: files.stale, dropRank: DROP_RANK.staleFiles },
			];
		},
		usage: () => [
			{
				name: "usage",
				section: { id: "usage", title: "Usage" },
				rows: usageRows(snapshot, config, contentWidth, palette),
				dropRank: DROP_RANK.usage,
			},
		],
		subagents: () => [
			{
				name: "subagentCostChart",
				section: { id: "subagents", title: "Subagents" },
				rows: subagentRows(snapshot, config, contentWidth, palette, chartGraphics),
				dropRank: DROP_RANK.subagents,
			},
		],
		tools: () => {
			const showToolNames = config.showSidebarToolNames && safeWidth > COMPACT_SIDEBAR_MAX_WIDTH;
			const nameRows = showToolNames ? activeToolNameRows(snapshot, contentWidth, palette) : [];
			const count = `${snapshot.activeToolCount} of ${snapshot.availableToolCount}`;
			// Above a list of names the count sits beside the heading; on its own it is a labeled row.
			const section: Section = {
				id: "tools",
				title: "Tools",
				...(nameRows.length > 0 ? { summary: palette.paint("muted", count) } : {}),
			};
			return [
				{
					name: "toolsStatus",
					section,
					rows: nameRows.length > 0 ? [] : [labeledRow("Enabled", count, contentWidth, palette)],
					dropRank: DROP_RANK.toolsStatus,
				},
				...nameRows.map((row, index) => ({
					name: `activeToolNames:${index}`,
					section,
					rows: [row],
					dropRank: DROP_RANK.toolName + (nameRows.length - index) / 100,
				})),
			];
		},
	};

	// The user-owned layout is the only source of top-to-bottom order, and only
	// visible panels are built. Saved contributed panels without a current
	// registration stay in the layout, so Settings can still list them as unavailable.
	const contributed = new Map(snapshot.sidebarPanels.map((panel) => [panel.id, panel]));
	const ordered: SidebarGroup[] = resizing
		? [
				{
					name: "resize",
					rows: [palette.paint("warning", "RESIZE · drag divider"), ""],
					dropRank: DROP_RANK.required,
				},
			]
		: [];
	let availableVisible = false;
	for (const entry of config.sidebarPanelLayout) {
		if (!entry.visible) continue;
		if (isBuiltinSidebarPanelId(entry.id)) {
			availableVisible = true;
			const hue = PANEL_HUE[entry.id];
			const icon = config.nerdFont ? { icon: PANEL_ICONS[entry.id] } : {};
			ordered.push(
				...builtinPanels[entry.id]().map((group) =>
					group.section ? { ...group, section: { ...group.section, hue, ...icon } } : group,
				),
			);
			continue;
		}
		const panel = contributed.get(entry.id);
		if (!panel) continue;
		availableVisible = true;
		let nonEmptyRowCount = 0;
		if (panel.keyValues?.length) {
			nonEmptyRowCount = panel.keyValues.length;
		} else {
			for (let i = 0; i < panel.rows.length; i += 1) {
				if (panel.rows[i]?.text) nonEmptyRowCount += 1;
			}
		}
		const rowCount = nonEmptyRowCount > 0 ? nonEmptyRowCount : 1;
		ordered.push({
			name: `contributed:${panel.id}`,
			section: {
				id: panel.id,
				title: panel.title || panel.id,
				hue: panel.role ?? "accent",
				...(config.nerdFont ? { icon: CONTRIBUTED_PANEL_ICON } : {}),
			},
			rowCount,
			renderRows: () => {
				if (!panel.keyValues?.length) {
					const plainRows: string[] = [];
					for (let i = 0; i < panel.rows.length; i += 1) {
						const row = panel.rows[i]!;
						if (!row.text) continue;
						plainRows.push(
							palette.paintColor(
								parseHexColor(row.color),
								row.role ?? panel.role ?? "primary",
								clipToWidth(row.text, contentWidth),
							),
						);
					}
					return plainRows.length > 0 ? plainRows : [palette.paint("dim", "No data")];
				}
				const metered = panel.keyValues.filter(
					(row) => (row.progress !== undefined || row.sparkline !== undefined) && !row.heading,
				);
				// Value columns align only when every segmented meter row has the same number of columns.
				const segmentCounts = new Set(
					metered.flatMap((row) => (row.valueSegments ? [row.valueSegments.length] : [])),
				);
				const segmentWidths =
					segmentCounts.size === 1
						? Array.from({ length: [...segmentCounts][0] ?? 0 }, (_, index) =>
								Math.max(0, ...metered.map((row) => visibleWidth(row.valueSegments?.[index]?.text ?? ""))),
							)
						: undefined;
				// Plain (unmetered) rows align per column count: rows with the same number of columns share widths.
				const plain = panel.keyValues.filter(
					(row) => row.progress === undefined && row.sparkline === undefined && !row.heading,
				);
				const plainWidthsByCount = new Map<number, number[]>();
				for (const count of new Set(
					plain.flatMap((row) => (row.valueSegments ? [row.valueSegments.length] : [])),
				)) {
					const group = plain.filter((row) => row.valueSegments?.length === count);
					if (group.length < 2) continue;
					plainWidthsByCount.set(
						count,
						Array.from({ length: count }, (_, index) =>
							Math.max(0, ...group.map((row) => visibleWidth(row.valueSegments?.[index]?.text ?? ""))),
						),
					);
				}
				const segmentsOf = (row: SidebarPanelKeyValueRow): Segments | undefined => {
					if (!row.valueSegments) return undefined;
					const widths = row.heading
						? undefined
						: row.progress !== undefined || row.sparkline !== undefined
							? segmentWidths
							: plainWidthsByCount.get(row.valueSegments.length);
					return {
						parts: row.valueSegments.map((part) => ({ text: part.text, color: parseHexColor(part.color) })),
						...(widths && row.valueSegments.length === widths.length ? { widths } : {}),
					};
				};
				// Meters share label and value columns only in panels that opt in with value columns, so panels
				// without `valueSegments` keep their current layout.
				const columns =
					metered.length > 1 && metered.some((row) => row.valueSegments)
						? {
								label: Math.max(0, ...metered.map((row) => visibleWidth(row.label))),
								value: Math.max(
									0,
									...metered.map((row) => {
										const segments = segmentsOf(row);
										return segments ? visibleWidth(alignedSegments(segments)) : visibleWidth(row.value);
									}),
								),
							}
						: undefined;
				return panel.keyValues.map((row) =>
					row.heading
						? headingRow(
								row.label,
								row.value,
								contentWidth,
								palette,
								{ label: row.labelRole ?? "muted", value: row.valueRole ?? panel.role ?? "primary" },
								{
									label: parseHexColor(row.labelColor),
									value: parseHexColor(row.valueColor),
									rule: parseHexColor(row.ruleColor),
								},
								segmentsOf(row),
							)
						: labeledRow(
								row.label,
								row.value,
								contentWidth,
								palette,
								row.valueRole ?? panel.role ?? "primary",
								row.labelRole ?? "muted",
								row.progress === undefined
									? undefined
									: {
											fraction: row.progress,
											style,
											...(row.progressGradient ? { gradient: hexStops(row.progressGradient) } : {}),
											...(row.progressTrack ? { track: row.progressTrack } : {}),
											...(row.progressShape ? { shape: row.progressShape } : {}),
											...(row.progressMarker !== undefined ? { marker: row.progressMarker } : {}),
											...(row.progressMarkerStyle ? { markerStyle: row.progressMarkerStyle } : {}),
										},
								{ label: parseHexColor(row.labelColor), value: parseHexColor(row.valueColor) },
								columns,
								segmentsOf(row),
								row.sparkline
									? {
											points: row.sparkline,
											...(row.progressGradient ? { gradient: hexStops(row.progressGradient) } : {}),
										}
									: undefined,
							),
				);
			},
			dropRank: DROP_RANK.contributed,
		});
	}
	if (!availableVisible) {
		ordered.push({
			name: "empty",
			section: {
				id: "__empty__",
				title: "Sidebar",
				...(config.nerdFont ? { icon: EMPTY_SIDEBAR_ICON } : {}),
			},
			rows: ["No available panels", "Open /atelier Settings"],
			dropRank: DROP_RANK.required,
		});
	}
	const anchor = config.sidebarAnchor;
	// Bottom-anchored, the last panel's spacer is not drawn, so the stack has one more row to use.
	const stackHeight = anchor === "bottom" ? safeHeight + 1 : safeHeight;
	const preFitted = style === "framed" && panelWidth >= 4;
	return renderDock(
		renderGroups(
			composeGroups(placeSummaries(ordered, headingWidth, contentWidth, style), stackHeight, style),
			headingWidth,
			palette,
			theme,
			now,
			style,
			preFitted,
		),
		safeWidth,
		safeHeight,
		palette,
		resizing,
		anchor,
		preFitted,
	);
}

export interface SidebarComponentOptions {
	getSnapshot(): SidebarSnapshot;
	getConfig(): AtelierConfig;
	getHeight(): number;
	isResizing?(): boolean;
	canRenderImages?(): boolean;
	theme: ThemeLike;
	colorEnabled?: boolean;
}

function renderSidebarError(error: unknown, width: number, height: number, resizing: boolean): string[] {
	let detail = "Unknown error";
	try {
		detail = sanitizeInline(errorMessage(error)) || detail;
	} catch {
		// Keep the fallback render path safe even for unusual thrown values.
	}
	const safeWidth = Math.max(0, Math.trunc(width));
	const safeHeight = Math.max(0, Math.trunc(height));
	if (safeWidth <= 0 || safeHeight <= 0) return [];
	const plain: AtelierPalette = {
		colorEnabled: false,
		tinted: false,
		paint: (_role, text) => text,
		paintTint: (_role, text) => text,
		paintColor: (_color, _role, text) => text,
		paintColors: (_fg, _bg, _role, text) => text,
	};
	return renderDock(["Sidebar unavailable", detail], safeWidth, safeHeight, plain, resizing);
}

/** Bucket `now` to the finest wall-clock unit that can visibly change the rendered sidebar. */
function sidebarTimeBucket(snapshot: SidebarSnapshot, now: number): number {
	if (snapshot.activity === "working" || snapshot.runActivity.phase === "running") {
		return Math.floor(now / SIDEBAR_ANIMATION_INTERVAL_MS);
	}
	if (isCompletionGlowing(snapshot.runActivity, now)) return -1;
	if (snapshot.sessionRecap.lastRunAt !== undefined) {
		return -2 - Math.floor(Math.max(0, now - snapshot.sessionRecap.lastRunAt) / 60_000);
	}
	return 0;
}

export function createSidebarComponent(options: SidebarComponentOptions): Component {
	const imageOwner = {};
	const colorEnabled = options.colorEnabled ?? true;
	let cached:
		| {
				snapshot: SidebarSnapshot;
				config: AtelierConfig;
				width: number;
				height: number;
				resizing: boolean;
				suspendPlot: boolean;
				timeBucket: number;
				lines: string[];
		  }
		| undefined;
	return {
		render(width) {
			const height = options.getHeight();
			let resizing = false;
			try {
				resizing = options.isResizing?.() ?? false;
				const snapshot = options.getSnapshot();
				const config = options.getConfig();
				const suspendPlot = options.canRenderImages?.() === false;
				const now = Date.now();
				const timeBucket = sidebarTimeBucket(snapshot, now);
				if (
					cached &&
					cached.snapshot === snapshot &&
					cached.config === config &&
					cached.width === width &&
					cached.height === height &&
					cached.resizing === resizing &&
					cached.suspendPlot === suspendPlot &&
					cached.timeBucket === timeBucket
				) {
					return cached.lines;
				}
				const lines = renderSidebarLines(snapshot, config, options.theme, width, height, {
					colorEnabled,
					now,
					resizing,
					chartGraphics: {
						imageOwner: options.canRenderImages ? imageOwner : undefined,
						suspendPlot,
					},
				});
				cached = { snapshot, config, width, height, resizing, suspendPlot, timeBucket, lines };
				return lines;
			} catch (error) {
				cached = undefined;
				return renderSidebarError(error, width, height, resizing);
			}
		},
		invalidate() {
			cached = undefined;
		},
	};
}

export interface SidebarController {
	show(): void;
	setMode(mode: SidebarMode): void;
	getStatus(): SidebarStatus;
	hide(): void;
	toggle(): void;
	isVisible(): boolean;
	beginResize(): boolean;
	isResizing(): boolean;
	requestRender(): void;
	dispose(): void;
}

export interface SidebarControllerOptions {
	ctx: ExtensionContext;
	getSnapshot(): SidebarSnapshot;
	getConfig(): AtelierConfig;
	colorEnabled?: boolean;
	shouldAnimate?(): boolean;
	/** Preferred sidebar width when the session starts. */
	initialWidth?: number;
	/** A confirmed resize changed the preferred width. */
	onResizeCommit?(width: number): void;
	onWarning?(message: string): void;
	onError?(error: unknown): void;
}

/** Reads live data until detached, then serves the last plain copy to a stale overlay. */
function createRetirableSidebarBinding(options: SidebarControllerOptions): {
	getSnapshot(): SidebarSnapshot;
	getConfig(): AtelierConfig;
	detach(): void;
} {
	let readSnapshot: (() => SidebarSnapshot) | undefined = options.getSnapshot;
	let readConfig: (() => AtelierConfig) | undefined = options.getConfig;
	let snapshot = buildSidebarSnapshot({
		state: createInertAtelierState(null),
		activeToolCount: 0,
		availableToolCount: 0,
	});
	let config = structuredClone(DEFAULT_CONFIG);
	return {
		getSnapshot: () => (readSnapshot ? readSnapshot() : snapshot),
		getConfig: () => (readConfig ? readConfig() : config),
		detach: () => {
			if (readSnapshot) {
				try {
					snapshot = structuredClone(readSnapshot());
				} catch {
					// The inert snapshot is already detached from the retired runtime.
				}
			}
			if (readConfig) {
				try {
					config = structuredClone(readConfig());
				} catch {
					// Keep the last plain configuration snapshot.
				}
			}
			readSnapshot = undefined;
			readConfig = undefined;
		},
	};
}

export function createSidebarController(options: SidebarControllerOptions): SidebarController {
	const binding = createRetirableSidebarBinding(options);
	let enabled = false;
	let disposed = false;
	let generation = 0;
	let closeOverlay: (() => void) | undefined;
	let restoreStoppedCursor: (() => void) | undefined;
	let requestOverlayRender: (() => void) | undefined;
	let overlayHandle: OverlayHandle | undefined;
	let animationTimer: ReturnType<typeof setInterval> | undefined;

	const reportError = (error: unknown) => {
		try {
			options.onError?.(error);
		} catch {
			// External error reporting must not interrupt lifecycle cleanup.
		}
	};

	const safely = (action: () => unknown): boolean => {
		try {
			action();
			return true;
		} catch (error) {
			reportError(error);
			return false;
		}
	};

	const split = createSplitPaneController({
		...(options.initialWidth === undefined ? {} : { initialWidth: options.initialWidth }),
		subscribeInput: (handler) => options.ctx.ui.onTerminalInput(handler),
		onVisibilityChange: () => syncAnimation(),
		onResizeChange: () => {
			safely(() => requestOverlayRender?.());
		},
		...(options.onResizeCommit ? { onResizeCommit: options.onResizeCommit } : {}),
		...(options.onWarning ? { onWarning: options.onWarning } : {}),
		...(options.onError ? { onError: options.onError } : {}),
	});

	const stopAnimation = () => {
		if (!animationTimer) return;
		clearInterval(animationTimer);
		animationTimer = undefined;
	};

	const syncAnimation = () => {
		if (
			!enabled ||
			split.getStatus().presentation !== "shown" ||
			!options.shouldAnimate?.() ||
			!requestOverlayRender
		) {
			stopAnimation();
			return;
		}
		if (animationTimer) return;
		animationTimer = setInterval(() => {
			safely(() => requestOverlayRender?.());
			// Animation can end without an event, such as when a completion glow fades.
			syncAnimation();
		}, SIDEBAR_ANIMATION_INTERVAL_MS);
		animationTimer.unref();
	};

	const clearOverlayCallbacks = () => {
		closeOverlay = undefined;
		restoreStoppedCursor = undefined;
		requestOverlayRender = undefined;
		overlayHandle = undefined;
	};

	/** Abandon a show attempt that failed or was superseded. */
	const abandonShow = () => {
		enabled = false;
		stopAnimation();
		clearOverlayCallbacks();
		safely(split.hide);
	};

	const hide = () => {
		if (!enabled && !closeOverlay && !overlayHandle && !split.isEnabled()) return;
		enabled = false;
		generation += 1;
		stopAnimation();
		safely(split.cancelResize);
		const close = closeOverlay;
		const handle = overlayHandle;
		const restoreCursor = restoreStoppedCursor;
		clearOverlayCallbacks();
		if (close) safely(close);
		else if (handle) safely(() => handle.hide());
		safely(split.hide);
		if (restoreCursor) safely(restoreCursor);
	};

	const show = () => {
		if (disposed || enabled) return;
		if (options.ctx.mode !== "tui") {
			reportError(new Error("Pi Atelier sidebar requires TUI mode"));
			return;
		}

		enabled = true;
		const currentGeneration = ++generation;
		if (!safely(split.show)) {
			abandonShow();
			return;
		}
		try {
			const pending = options.ctx.ui.custom<void>(
				(tui, theme, _keybindings, done) => {
					let closed = false;
					const close = () => {
						if (closed) return;
						closed = true;
						done(undefined);
					};
					if (!safely(() => split.attach(tui))) {
						generation += 1;
						abandonShow();
						safely(close);
					} else if (!enabled || generation !== currentGeneration) {
						close();
					} else {
						closeOverlay = close;
						restoreStoppedCursor = () => {
							// Pi can close overlays after stop() restored the terminal (#72).
							// The internal flag is optional; never change the cursor of a live TUI.
							if ((tui as { stopped?: boolean }).stopped) tui.terminal.showCursor();
						};
						requestOverlayRender = () => tui.requestRender();
						syncAnimation();
					}
					return createSidebarComponent({
						getSnapshot: binding.getSnapshot,
						getConfig: binding.getConfig,
						getHeight: () => tui.terminal.rows,
						isResizing: split.isResizing,
						canRenderImages: () => !hasCapturingOverlay(tui),
						theme,
						...(options.colorEnabled === undefined ? {} : { colorEnabled: options.colorEnabled }),
					});
				},
				{
					overlay: true,
					overlayOptions: () => split.overlayOptions(),
					onHandle: (handle) => {
						if (enabled && generation === currentGeneration) {
							overlayHandle = handle;
							syncAnimation();
						} else {
							safely(() => handle.hide());
						}
					},
				},
			);
			void pending
				.catch((error: unknown) => {
					reportError(error);
				})
				.finally(() => {
					if (generation === currentGeneration) abandonShow();
				});
		} catch (error) {
			if (generation === currentGeneration) abandonShow();
			reportError(error);
		}
	};

	return {
		show: () => show(),
		hide,
		setMode(mode) {
			safely(() => split.setMode(mode));
			syncAnimation();
		},
		getStatus: split.getStatus,
		toggle() {
			if (enabled) hide();
			else show();
		},
		isVisible() {
			return enabled && split.getStatus().presentation === "shown";
		},
		beginResize: split.beginResize,
		isResizing: split.isResizing,
		requestRender() {
			// Still refresh the overlay if adapter reconciliation fails.
			if (!safely(split.requestRender)) safely(() => requestOverlayRender?.());
			syncAnimation();
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			hide();
			binding.detach();
			safely(split.dispose);
		},
	};
}
