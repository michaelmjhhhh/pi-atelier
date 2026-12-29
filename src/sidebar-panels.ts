import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { parseHexColor } from "./palette.js";
import { isRecord, sanitizeInline } from "./text.js";
import type {
	BuiltinSidebarPanelId,
	ContributedSidebarPanelId,
	SidebarPanelId,
	SidebarPanelLayout,
	SidebarPanelLayoutEntry,
} from "./types.js";

/** The event channel used by the public sidebar contribution protocol. */
export const SIDEBAR_PANEL_EVENT_CHANNEL = "pi-atelier:sidebar-panels" as const;
export const SIDEBAR_PANEL_PROTOCOL_VERSION = 1 as const;

/** Maximum visible characters retained for a contributed panel title. */
export const SIDEBAR_PANEL_MAX_TITLE_CHARS = 48;
/** Maximum structured rows retained for one contributed panel. */
export const SIDEBAR_PANEL_MAX_ROWS = 24;
/** Maximum visible characters retained for one contributed row. */
export const SIDEBAR_PANEL_MAX_ROW_CHARS = 160;
/**
 * Maximum raw UTF-16 code units inspected for a contributed panel title.
 *
 * Raw input is bounded before ANSI/control sanitization and Unicode iteration;
 * the allowance above the visible limit covers modest formatting overhead.
 */
export const SIDEBAR_PANEL_MAX_RAW_TITLE_CODE_UNITS = SIDEBAR_PANEL_MAX_TITLE_CHARS * 8;
/** Maximum raw UTF-16 code units inspected for a contributed row string or row.text. */
export const SIDEBAR_PANEL_MAX_RAW_ROW_CODE_UNITS = SIDEBAR_PANEL_MAX_ROW_CHARS * 8;
/** Maximum characters accepted for a namespaced contributed panel ID. */
export const SIDEBAR_PANEL_MAX_ID_CHARS = 128;
/** Maximum raw UTF-16 code units accepted for a discovery correlation token. */
export const SIDEBAR_PANEL_MAX_RAW_REQUEST_ID_CODE_UNITS = 256;
/** Maximum characters accepted for a contributed panel source name. */
export const SIDEBAR_PANEL_MAX_SOURCE_CHARS = 128;
/** Maximum contributed panels retained by one registry. */
export const SIDEBAR_PANEL_MAX_PANELS = 64;
/** Maximum distinct event sources tracked by one registry. */
export const SIDEBAR_PANEL_MAX_TRACKED_SOURCES = SIDEBAR_PANEL_MAX_PANELS;

/** Built-in panels remain available even when their optional content is empty. */
export const BUILTIN_SIDEBAR_PANEL_IDS = [
	"session",
	"agent",
	"activity",
	"alerts",
	"todos",
	"context",
	"prefill",
	"workspace",
	"usage",
	"subagents",
	"tools",
] as const;

/** Agent, Usage, and Tools repeat the footer; Session is opt-in. All stay off until turned on. */
const HIDDEN_BY_DEFAULT: ReadonlySet<string> = new Set(["session", "agent", "usage", "tools"]);
/** Opt-in built-ins that join a saved layout predating them switched off. */
const JOINS_HIDDEN: ReadonlySet<string> = new Set(["session"]);

export const DEFAULT_SIDEBAR_PANEL_LAYOUT: SidebarPanelLayout = BUILTIN_SIDEBAR_PANEL_IDS.map((id) => ({
	id,
	visible: !HIDDEN_BY_DEFAULT.has(id),
}));

const BUILTIN_IDS = new Set<string>(BUILTIN_SIDEBAR_PANEL_IDS);
/** Built-in panel ids as plain strings, and their position in product order. */
const BUILTIN_PANEL_ORDER: readonly string[] = BUILTIN_SIDEBAR_PANEL_IDS;
const BUILTIN_PANEL_RANKS = new Map<string, number>(BUILTIN_PANEL_ORDER.map((id, index) => [id, index]));
// Use a strict end-of-input assertion; JavaScript's `$` also matches before a final line terminator.
const NAMESPACED_ID = /^[a-z][a-z0-9_-]*:[a-z][a-z0-9_-]*(?![\s\S])/;
const PANEL_ROLE_VALUES = [
	"primary",
	"accent",
	"muted",
	"dim",
	"ready",
	"working",
	"success",
	"caution",
	"warning",
	"error",
	"input",
	"output",
	"cache",
	"context",
] as const;
const PANEL_ROLES = new Set<string>(PANEL_ROLE_VALUES);

export type SidebarPanelRole = (typeof PANEL_ROLE_VALUES)[number];

export interface SidebarPanelRow {
	text: string;
	role?: SidebarPanelRole;
	/** Optional exact color (`#rrggbb`) on named themes with color enabled; `role` remains the fallback. */
	color?: string;
}

/** Responsive label/value rows, laid out by Atelier at the current sidebar width. */
export interface SidebarPanelKeyValueRow {
	label: string;
	value: string;
	labelRole?: SidebarPanelRole;
	valueRole?: SidebarPanelRole;
	/** Optional finite fraction from 0 to 1, inclusive. Invalid values are ignored. */
	progress?: number;
	/** Optional exact colors (`#rrggbb`) on named themes with color enabled; the roles remain the fallback. */
	labelColor?: string;
	valueColor?: string;
	/**
	 * Optional 2–8 `#rrggbb` stops spread evenly across the whole meter track. Each filled cell takes the
	 * color at its own position, so a fuller bar reaches further along the gradient. Invalid lists are ignored.
	 */
	progressGradient?: readonly string[];
	/** `ghost`: the track shows the gradient darkened, so the whole scale stays visible. Needs a gradient. */
	progressTrack?: "ghost";
	/** `half`: lower-half blocks in half-cell steps, which keep stacked meters visually apart. */
	progressShape?: "half";
	/** Optional tick at this finite fraction (0–1) of the track, e.g. elapsed time in a quota window. */
	progressMarker?: number;
	/** `lit`: with a ghost track, light the track up to the marker; a faint cap only where the fill covers it. */
	progressMarkerStyle?: "cap" | "lit";
	/**
	 * Optional colored columns of `value`: their texts joined by single spaces must equal `value`, which
	 * stays the fallback. Atelier right-aligns each column across the panel's meter rows, and across plain
	 * rows with the same number of columns.
	 */
	valueSegments?: readonly SidebarPanelTextSegment[];
	/** Render as a section heading: the label, a rule across the free width, then the value. */
	heading?: boolean;
	/** Exact rule color (`#rrggbb`) for a heading row; dim otherwise. */
	ruleColor?: string;
	/**
	 * Optional history drawn in the meter column instead of a bar: 2–96 values from 0 to 1 (or null for
	 * no data), oldest first. Colored by level with `progressGradient` where exact colors apply.
	 */
	sparkline?: readonly (number | null)[];
}

export interface SidebarPanelTextSegment {
	text: string;
	/** Optional exact color (`#rrggbb`); the row's value color or role remains the fallback. */
	color?: string;
}

const SIDEBAR_PANEL_MAX_SEGMENTS = 6;

const isHexColor = (value: unknown): value is string => parseHexColor(value) !== undefined;
const colorField = <K extends string>(key: K, value: unknown): Partial<Record<K, string>> =>
	isHexColor(value) ? ({ [key]: value.toLowerCase() } as Record<K, string>) : {};

/** Structured, presentation-only data accepted from another extension. */
export interface SidebarPanelContribution {
	id: ContributedSidebarPanelId;
	title: string;
	rows: readonly (string | SidebarPanelRow)[];
	/** Optional preferred representation; rows remain the compatibility fallback. */
	keyValues?: readonly SidebarPanelKeyValueRow[];
	role?: SidebarPanelRole;
}

interface SanitizedSidebarPanelContribution {
	id: ContributedSidebarPanelId;
	title: string;
	rows: SidebarPanelRow[];
	keyValues?: SidebarPanelKeyValueRow[];
	role?: SidebarPanelRole;
}

export interface SidebarPanelData extends Omit<SidebarPanelContribution, "rows"> {
	rows: readonly SidebarPanelRow[];
	source: string;
}

export type { SidebarPanelLayout, SidebarPanelLayoutEntry };

export interface SidebarPanelRegisterEvent {
	version: typeof SIDEBAR_PANEL_PROTOCOL_VERSION;
	type: "register";
	source: string;
	revision: number;
	panel: SidebarPanelContribution;
	/** Optional correlation token used by load-order discovery. */
	requestId?: string;
}

export interface SidebarPanelUnregisterEvent {
	version: typeof SIDEBAR_PANEL_PROTOCOL_VERSION;
	type: "unregister";
	source: string;
	revision: number;
	id: ContributedSidebarPanelId;
}

export interface SidebarPanelDiscoveryEvent {
	version: typeof SIDEBAR_PANEL_PROTOCOL_VERSION;
	type: "discover";
	requestId: string;
}

export type SidebarPanelEvent =
	| SidebarPanelRegisterEvent
	| SidebarPanelUnregisterEvent
	| SidebarPanelDiscoveryEvent;

export interface SidebarPanelEventTransport {
	on(channel: string, handler: (data: unknown) => void): () => void;
	emit(channel: string, data: unknown): void;
}

export interface SidebarPanelRegistry {
	register(panel: SidebarPanelContribution, source?: string): boolean;
	unregister(id: ContributedSidebarPanelId, source?: string): boolean;
	getAvailable(): readonly SidebarPanelData[];
	get(id: string): SidebarPanelData | undefined;
	/** Handle a public event directly; useful for runtime and public-seam tests. */
	handleEvent(data: unknown): void;
	requestDiscovery(): void;
	dispose(): void;
}

export interface SidebarPanelRegistryOptions {
	events?: SidebarPanelEventTransport;
	onChange?: () => void;
	/**
	 * Prefix used only in discovery request IDs; it does not identify this
	 * registry or filter contributor event sources.
	 */
	instanceId?: string;
}

export function isSidebarPanelContributionId(value: unknown): value is ContributedSidebarPanelId {
	return typeof value === "string" && value.length <= SIDEBAR_PANEL_MAX_ID_CHARS && NAMESPACED_ID.test(value);
}

export function isSidebarPanelId(value: unknown): value is SidebarPanelId {
	return typeof value === "string" && (BUILTIN_IDS.has(value) || isSidebarPanelContributionId(value));
}

export const isBuiltinSidebarPanelId = (value: unknown): value is BuiltinSidebarPanelId =>
	typeof value === "string" && BUILTIN_IDS.has(value);

/** Validate the source name retained with a contributed panel and its events. */
export function isSidebarPanelSource(value: unknown): value is string {
	return typeof value === "string" && value.length <= SIDEBAR_PANEL_MAX_SOURCE_CHARS && value.trim() !== "";
}

/** Validate a discovery correlation token before it is echoed across the event bus. */
export function isSidebarPanelRequestId(value: unknown): value is string {
	if (
		typeof value !== "string" ||
		value.length === 0 ||
		value.length > SIDEBAR_PANEL_MAX_RAW_REQUEST_ID_CODE_UNITS ||
		value.trim() === ""
	)
		return false;
	for (let index = 0; index < value.length; index += 1) {
		const codeUnit = value.charCodeAt(index);
		if (codeUnit < 0x20 || (codeUnit >= 0x7f && codeUnit <= 0x9f)) return false;
		if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
			const next = value.charCodeAt(index + 1);
			if (!Number.isInteger(next) || next < 0xdc00 || next > 0xdfff) return false;
			index += 1;
		} else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
			return false;
		}
	}
	return true;
}

export function isSidebarPanelRole(value: unknown): value is SidebarPanelRole {
	return typeof value === "string" && PANEL_ROLES.has(value);
}

/**
 * Normalizes persisted layout while retaining valid namespaced IDs that are not
 * currently available. A built-in that an older config omits joins the built-in it
 * follows in product order; newly discovered contributed panels are intentionally
 * not appended here and therefore remain hidden until explicitly enabled.
 */
export function normalizeSidebarPanelLayout(
	entries: readonly { id: unknown; visible: boolean }[],
	warnings: string[] = [],
): SidebarPanelLayout {
	const normalized: SidebarPanelLayout = [];
	const seen = new Set<string>();
	for (const entry of entries) {
		if (!isSidebarPanelId(entry.id)) {
			warnings.push(`Unknown sidebar panel: ${String(entry.id)}`);
			continue;
		}
		if (seen.has(entry.id)) {
			warnings.push(`Ignoring duplicate sidebar panel: ${entry.id}`);
			continue;
		}
		seen.add(entry.id);
		normalized.push({ id: entry.id, visible: entry.visible });
	}
	// A built-in that a saved layout predates joins the built-in beside it in product order, so
	// Prefill lands after Context instead of below Workspace. A built-in with no listed neighbour
	// keeps the old behaviour and is appended in product order. Contributed panels hold their place.
	for (const id of BUILTIN_SIDEBAR_PANEL_IDS) {
		if (seen.has(id)) continue;
		const rank = BUILTIN_PANEL_RANKS.get(id) ?? 0;
		const before = BUILTIN_PANEL_ORDER[rank - 1];
		const after = BUILTIN_PANEL_ORDER[rank + 1];
		const precedingIndex = before === undefined ? -1 : normalized.findIndex((entry) => entry.id === before);
		const followingIndex = after === undefined ? -1 : normalized.findIndex((entry) => entry.id === after);
		const visible = !JOINS_HIDDEN.has(id);
		if (precedingIndex >= 0) {
			normalized.splice(precedingIndex + 1, 0, { id, visible });
		} else if (followingIndex >= 0) {
			normalized.splice(followingIndex, 0, { id, visible });
		} else {
			normalized.push({ id, visible });
		}
		seen.add(id);
	}
	if (!normalized.some((entry) => entry.visible)) {
		warnings.push("sidebarPanelLayout must include at least one visible panel; restoring activity");
		const activity = normalized.find((entry) => entry.id === "activity");
		if (activity) activity.visible = true;
	}
	return normalized;
}

export const isSidebarPanelTextWithinRawLimit = (value: unknown, maxCodeUnits: number): value is string =>
	typeof value === "string" && value.length <= maxCodeUnits;

/** Segments survive only when every run is valid and their texts join to the sanitized value. */
function sanitizeSegments(value: unknown, text: string): { valueSegments?: SidebarPanelTextSegment[] } {
	if (!Array.isArray(value) || value.length === 0 || value.length > SIDEBAR_PANEL_MAX_SEGMENTS) return {};
	const segments: SidebarPanelTextSegment[] = [];
	for (const segment of value) {
		if (
			!isRecord(segment) ||
			!isSidebarPanelTextWithinRawLimit(segment.text, SIDEBAR_PANEL_MAX_RAW_ROW_CODE_UNITS)
		)
			return {};
		const cleaned = sanitizeInline(segment.text);
		if (!cleaned || (segment.color !== undefined && !isHexColor(segment.color))) return {};
		segments.push({ text: cleaned, ...colorField("color", segment.color) });
	}
	return segments.map((segment) => segment.text).join(" ") === text ? { valueSegments: segments } : {};
}

function sanitizeKeyValues(value: unknown): SidebarPanelKeyValueRow[] | undefined {
	if (!Array.isArray(value) || value.length === 0 || value.length > SIDEBAR_PANEL_MAX_ROWS) return undefined;
	const rows: SidebarPanelKeyValueRow[] = [];
	for (const row of value) {
		if (
			!isRecord(row) ||
			!isSidebarPanelTextWithinRawLimit(row.label, SIDEBAR_PANEL_MAX_RAW_ROW_CODE_UNITS) ||
			!isSidebarPanelTextWithinRawLimit(row.value, SIDEBAR_PANEL_MAX_RAW_ROW_CODE_UNITS)
		)
			return undefined;
		const label = sanitizeInline(row.label);
		const text = sanitizeInline(row.value);
		if (
			Array.from(label).length > SIDEBAR_PANEL_MAX_ROW_CHARS ||
			Array.from(text).length > SIDEBAR_PANEL_MAX_ROW_CHARS
		)
			return undefined;
		if (!label && !text) continue;
		rows.push({
			label,
			value: text,
			...(typeof row.progress === "number" &&
			Number.isFinite(row.progress) &&
			row.progress >= 0 &&
			row.progress <= 1
				? { progress: row.progress }
				: {}),
			...(isSidebarPanelRole(row.labelRole) ? { labelRole: row.labelRole } : {}),
			...(isSidebarPanelRole(row.valueRole) ? { valueRole: row.valueRole } : {}),
			...colorField("labelColor", row.labelColor),
			...colorField("valueColor", row.valueColor),
			...(Array.isArray(row.progressGradient) &&
			row.progressGradient.length >= 2 &&
			row.progressGradient.length <= 8 &&
			row.progressGradient.every(isHexColor)
				? { progressGradient: row.progressGradient.map((stop: string) => stop.toLowerCase()) }
				: {}),
			...(row.progressTrack === "ghost" ? { progressTrack: "ghost" as const } : {}),
			...(row.progressShape === "half" ? { progressShape: "half" as const } : {}),
			...(typeof row.progressMarker === "number" &&
			Number.isFinite(row.progressMarker) &&
			row.progressMarker >= 0 &&
			row.progressMarker <= 1
				? { progressMarker: row.progressMarker }
				: {}),
			...(row.progressMarkerStyle === "cap" || row.progressMarkerStyle === "lit"
				? { progressMarkerStyle: row.progressMarkerStyle }
				: {}),
			...sanitizeSegments(row.valueSegments, text),
			...(row.heading === true ? { heading: true } : {}),
			...colorField("ruleColor", row.ruleColor),
			...(Array.isArray(row.sparkline) &&
			row.sparkline.length >= 2 &&
			row.sparkline.length <= 96 &&
			row.sparkline.every(
				(point: unknown) =>
					point === null || (typeof point === "number" && Number.isFinite(point) && point >= 0 && point <= 1),
			)
				? { sparkline: [...row.sparkline] }
				: {}),
		});
	}
	return rows.length ? rows : undefined;
}

function sanitizeContribution(value: unknown): SanitizedSidebarPanelContribution | undefined {
	if (
		!isRecord(value) ||
		!isSidebarPanelContributionId(value.id) ||
		!isSidebarPanelTextWithinRawLimit(value.title, SIDEBAR_PANEL_MAX_RAW_TITLE_CODE_UNITS) ||
		!Array.isArray(value.rows) ||
		value.rows.length > SIDEBAR_PANEL_MAX_ROWS
	)
		return undefined;
	const title = sanitizeInline(value.title);
	if (Array.from(title).length > SIDEBAR_PANEL_MAX_TITLE_CHARS) return undefined;
	const rows: SidebarPanelRow[] = [];
	for (const row of value.rows) {
		const text =
			typeof row === "string" ? row : isRecord(row) && typeof row.text === "string" ? row.text : undefined;
		if (!isSidebarPanelTextWithinRawLimit(text, SIDEBAR_PANEL_MAX_RAW_ROW_CODE_UNITS)) return undefined;
		const cleaned = sanitizeInline(text);
		if (Array.from(cleaned).length > SIDEBAR_PANEL_MAX_ROW_CHARS) return undefined;
		rows.push({
			text: cleaned,
			...(isRecord(row) && isSidebarPanelRole(row.role) ? { role: row.role } : {}),
			...(isRecord(row) ? colorField("color", row.color) : {}),
		});
	}
	const keyValues = sanitizeKeyValues(value.keyValues);
	return {
		id: value.id,
		title,
		rows,
		...(keyValues ? { keyValues } : {}),
		...(isSidebarPanelRole(value.role) ? { role: value.role } : {}),
	};
}

/** The namespace of a validated contributed panel ID is its default source. */
function sourceFor(id: ContributedSidebarPanelId): string {
	return id.slice(0, id.indexOf(":"));
}

function isEvent(value: unknown): value is Record<string, unknown> {
	return (
		isRecord(value) && value.version === SIDEBAR_PANEL_PROTOCOL_VERSION && typeof value.type === "string"
	);
}

// Revision numbers are part of the event protocol's per-source ordering, not
// of an individual publisher. Keep the allocator scoped to each transport so
// separate Pi runtimes (and test buses) cannot affect one another, while the
// weak key avoids retaining an event bus after its runtime is gone.
//
// Source entries are bounded tombstones: disposed publishers keep their last
// revision so a later publisher reusing that source cannot reset to one and
// resurrect stale events. A new source beyond the cap becomes an inert
// publisher because this API cannot report allocation failure to its caller.
const sidebarPanelRevisionAllocators = new WeakMap<object, Map<string, number>>();

function nextSidebarPanelRevision(events: SidebarPanelEventTransport, source: string): number | undefined {
	if (!isSidebarPanelSource(source)) return undefined;
	let revisions = sidebarPanelRevisionAllocators.get(events);
	if (!revisions) {
		revisions = new Map<string, number>();
		sidebarPanelRevisionAllocators.set(events, revisions);
	}
	const previous = revisions.get(source);
	if (previous === undefined && revisions.size >= SIDEBAR_PANEL_MAX_TRACKED_SOURCES) return undefined;
	const next = (previous ?? 0) + 1;
	revisions.set(source, next);
	return next;
}

function stringArrayEqual(
	first: readonly string[] | undefined,
	second: readonly string[] | undefined,
): boolean {
	if (first === second) return true;
	if (!first || !second || first.length !== second.length) return false;
	for (let i = 0; i < first.length; i += 1) {
		if (first[i] !== second[i]) return false;
	}
	return true;
}

function sparklineEqual(
	first: readonly (number | null)[] | undefined,
	second: readonly (number | null)[] | undefined,
): boolean {
	if (first === second) return true;
	if (!first || !second || first.length !== second.length) return false;
	for (let i = 0; i < first.length; i += 1) {
		if (first[i] !== second[i]) return false;
	}
	return true;
}

function segmentsEqual(
	first: readonly SidebarPanelTextSegment[] | undefined,
	second: readonly SidebarPanelTextSegment[] | undefined,
): boolean {
	if (first === second) return true;
	if (!first || !second || first.length !== second.length) return false;
	for (let i = 0; i < first.length; i += 1) {
		if (first[i]?.text !== second[i]?.text || first[i]?.color !== second[i]?.color) return false;
	}
	return true;
}

function keyValuesEqual(
	first: readonly SidebarPanelKeyValueRow[] | undefined,
	second: readonly SidebarPanelKeyValueRow[] | undefined,
): boolean {
	if (first === second) return true;
	if (!first || !second || first.length !== second.length) return false;
	for (let i = 0; i < first.length; i += 1) {
		const a = first[i];
		const b = second[i];
		if (!a || !b) return false;
		if (
			a.label !== b.label ||
			a.value !== b.value ||
			a.labelRole !== b.labelRole ||
			a.valueRole !== b.valueRole ||
			a.progress !== b.progress ||
			a.labelColor !== b.labelColor ||
			a.valueColor !== b.valueColor ||
			a.progressTrack !== b.progressTrack ||
			a.progressShape !== b.progressShape ||
			a.progressMarker !== b.progressMarker ||
			a.progressMarkerStyle !== b.progressMarkerStyle ||
			a.heading !== b.heading ||
			a.ruleColor !== b.ruleColor ||
			!stringArrayEqual(a.progressGradient, b.progressGradient) ||
			!segmentsEqual(a.valueSegments, b.valueSegments) ||
			!sparklineEqual(a.sparkline, b.sparkline)
		) {
			return false;
		}
	}
	return true;
}

function sidebarPanelDataEqual(first: SidebarPanelData, second: SidebarPanelData): boolean {
	return (
		first.id === second.id &&
		first.title === second.title &&
		first.role === second.role &&
		first.source === second.source &&
		first.rows.length === second.rows.length &&
		first.rows.every(
			(row, index) =>
				row.text === second.rows[index]?.text &&
				row.role === second.rows[index]?.role &&
				row.color === second.rows[index]?.color,
		) &&
		keyValuesEqual(first.keyValues, second.keyValues)
	);
}

/** Create a lifecycle-safe registry backed only by Pi's public event bus. */
export function createSidebarPanelRegistry(options: SidebarPanelRegistryOptions = {}): SidebarPanelRegistry {
	const panels = new Map<string, SidebarPanelData>();
	const revisions = new Map<string, number>();
	let availableCache: readonly SidebarPanelData[] = [];
	let disposed = false;
	let requestSequence = 0;
	const requestPrefix = options.instanceId ?? "atelier";
	let unsubscribe: (() => void) | undefined;

	const changed = (): void => {
		availableCache = [...panels.values()];
		try {
			options.onChange?.();
		} catch {
			// Rendering invalidation is best effort and must not break event handling.
		}
	};
	const canAcceptRevision = (source: string, revision: number): boolean =>
		revision > (revisions.get(source) ?? 0);
	const trackRevision = (source: string, revision: number): void => {
		revisions.set(source, revision);
	};
	const canTrackSource = (source: string): boolean =>
		revisions.has(source) || revisions.size < SIDEBAR_PANEL_MAX_TRACKED_SOURCES;
	const canRegister = (panel: SidebarPanelContribution, source: string): boolean => {
		const owner = panels.get(panel.id)?.source;
		if (owner !== undefined && owner !== source) return false;
		return panels.has(panel.id) || panels.size < SIDEBAR_PANEL_MAX_PANELS;
	};
	const applyRegister = (safe: SanitizedSidebarPanelContribution, resolvedSource: string): boolean => {
		const next: SidebarPanelData = { ...safe, source: resolvedSource };
		const previous = panels.get(safe.id);
		if (previous && sidebarPanelDataEqual(previous, next)) return false;
		panels.set(safe.id, next);
		changed();
		return true;
	};
	const register = (panel: SidebarPanelContribution, source?: string): boolean => {
		if (disposed) return false;
		const safe = sanitizeContribution(panel);
		if (!safe) return false;
		const resolvedSource = source ?? sourceFor(safe.id);
		if (!isSidebarPanelSource(resolvedSource) || !canRegister(safe, resolvedSource)) return false;
		return applyRegister(safe, resolvedSource);
	};
	const canUnregister = (id: ContributedSidebarPanelId, source: string): boolean =>
		panels.get(id)?.source === source;
	const applyUnregister = (id: ContributedSidebarPanelId): boolean => {
		const removed = panels.delete(id);
		changed();
		return removed;
	};
	const unregister = (id: ContributedSidebarPanelId, source?: string): boolean => {
		if (disposed) return false;
		const resolvedSource = source ?? sourceFor(id);
		if (!isSidebarPanelSource(resolvedSource) || !canUnregister(id, resolvedSource)) return false;
		return applyUnregister(id);
	};
	const handleEvent = (data: unknown): void => {
		if (disposed || !isEvent(data)) return;
		if (data.type === "discover") return;
		if (
			!isSidebarPanelSource(data.source) ||
			typeof data.revision !== "number" ||
			!Number.isSafeInteger(data.revision) ||
			(data.type === "register" && data.requestId !== undefined && !isSidebarPanelRequestId(data.requestId))
		)
			return;
		const source = data.source;
		const revision = data.revision;
		let panel: SanitizedSidebarPanelContribution | undefined;
		let id: ContributedSidebarPanelId | undefined;
		if (data.type === "register") {
			panel = sanitizeContribution(data.panel);
			if (!panel) return;
		} else {
			if (data.type !== "unregister" || !isSidebarPanelContributionId(data.id)) return;
			id = data.id;
		}
		if (!canTrackSource(source) || !canAcceptRevision(source, revision)) return;
		if (panel) {
			if (!canRegister(panel, source)) return;
			trackRevision(source, revision);
			applyRegister(panel, source);
		} else if (id !== undefined) {
			if (!canUnregister(id, source)) return;
			trackRevision(source, revision);
			applyUnregister(id);
		}
	};
	if (options.events) {
		unsubscribe = options.events.on(SIDEBAR_PANEL_EVENT_CHANNEL, handleEvent);
	}
	const requestDiscovery = (): void => {
		if (disposed || !options.events) return;
		requestSequence += 1;
		const requestId = `${requestPrefix}-${requestSequence}`;
		options.events.emit(SIDEBAR_PANEL_EVENT_CHANNEL, {
			version: SIDEBAR_PANEL_PROTOCOL_VERSION,
			type: "discover",
			requestId,
		});
	};
	requestDiscovery();
	return {
		register,
		unregister,
		handleEvent,
		requestDiscovery,
		// Stored panels are rebuilt on every change and never mutated in place.
		getAvailable: () => availableCache,
		get: (id) => panels.get(id),
		dispose: () => {
			if (disposed) return;
			disposed = true;
			unsubscribe?.();
			unsubscribe = undefined;
			panels.clear();
			availableCache = [];
		},
	};
}

/**
 * Convenience publisher for contributing extensions. It replays registration
 * when Atelier asks for discovery, so loading either extension first works.
 */
export function registerSidebarPanel(
	pi: Pick<ExtensionAPI, "events">,
	panel: SidebarPanelContribution,
	options: { source?: string } = {},
): { update(panel: SidebarPanelContribution): void; dispose(): void } {
	const initial = sanitizeContribution(panel);
	const stableId: ContributedSidebarPanelId | undefined = initial?.id;
	const requestedSource = options.source ?? (stableId ? sourceFor(stableId) : undefined);
	const source =
		stableId && requestedSource !== undefined && isSidebarPanelSource(requestedSource)
			? requestedSource
			: undefined;
	let current = source && stableId && initial ? initial : undefined;
	let disposed = false;
	const emitRegister = (requestId?: string): void => {
		if (disposed || !source || !current || (requestId !== undefined && !isSidebarPanelRequestId(requestId)))
			return;
		const revision = nextSidebarPanelRevision(pi.events, source);
		if (revision === undefined) return;
		pi.events.emit(SIDEBAR_PANEL_EVENT_CHANNEL, {
			version: SIDEBAR_PANEL_PROTOCOL_VERSION,
			type: "register",
			source,
			revision,
			panel: current,
			...(requestId ? { requestId } : {}),
		});
	};
	const unsubscribe = source
		? pi.events.on(SIDEBAR_PANEL_EVENT_CHANNEL, (data) => {
				if (!isEvent(data) || data.type !== "discover" || !isSidebarPanelRequestId(data.requestId)) return;
				emitRegister(data.requestId);
			})
		: () => undefined;
	if (current) emitRegister();
	return {
		update(next) {
			if (disposed || !source || !stableId) return;
			const safe = sanitizeContribution(next);
			// A publisher owns one stable ID for its whole lifetime. Ignore an
			// invalid payload and treat an attempted ID change as an update to that ID.
			if (!safe) return;
			current = { ...safe, id: stableId };
			emitRegister();
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			unsubscribe();
			if (!source || !current) return;
			const revision = nextSidebarPanelRevision(pi.events, source);
			if (revision === undefined) return;
			pi.events.emit(SIDEBAR_PANEL_EVENT_CHANNEL, {
				version: SIDEBAR_PANEL_PROTOCOL_VERSION,
				type: "unregister",
				source,
				revision,
				id: current.id,
			});
		},
	};
}
