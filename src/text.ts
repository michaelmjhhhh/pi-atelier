import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

// OSC (hyperlinks, titles), CSI (colors, cursor), C1 CSI, and two-byte ESC sequences.
const TERMINAL_SEQUENCE =
	/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|\u009b[0-?]*[ -/]*[@-~]|\u001b[@-Z\\-_]/g;

/** Strip terminal sequences and control characters, collapsing the text to one trimmed line. */
export function sanitizeInline(text: string): string {
	const len = text.length;
	if (len === 0) return "";
	if (text.charCodeAt(0) !== 0x20 && text.charCodeAt(len - 1) !== 0x20) {
		let clean = true;
		let prevSpace = false;
		for (let i = 0; i < len; i += 1) {
			const c = text.charCodeAt(i);
			if (c < 0x20 || c > 0x7e) {
				clean = false;
				break;
			}
			if (c === 0x20) {
				if (prevSpace) {
					clean = false;
					break;
				}
				prevSpace = true;
			} else {
				prevSpace = false;
			}
		}
		if (clean) return text;
	}
	return text
		.replace(TERMINAL_SEQUENCE, "")
		.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/** Truncate only when `text` actually exceeds `width`, avoiding costly ANSI truncation on fitting strings. */
export function clipToWidth(text: string, width: number, ellipsis = ""): string {
	const safeWidth = Math.max(0, Math.trunc(width));
	if (safeWidth === 0 || text.length === 0) return "";
	if (visibleWidth(text) <= safeWidth) return text;
	return truncateToWidth(text, safeWidth, ellipsis);
}

/** Truncate and pad to exactly `width` visible columns. */
export function fitToWidth(text: string, width: number): string {
	const safeWidth = Math.max(0, Math.trunc(width));
	if (safeWidth === 0) return "";
	if (text.length === 0) return " ".repeat(safeWidth);
	const currentWidth = visibleWidth(text);
	if (currentWidth === safeWidth) return text;
	if (currentWidth < safeWidth) return `${text}${" ".repeat(safeWidth - currentWidth)}`;
	return truncateToWidth(text, safeWidth, "", true);
}

export const errorMessage = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** https://no-color.org: any non-empty NO_COLOR disables color. */
export const isColorEnabled = (): boolean => !process.env.NO_COLOR;

export const clamp = (value: number, minimum: number, maximum: number): number =>
	Math.min(maximum, Math.max(minimum, value));

/** Placeholder for a value that is not available yet. */
export const PLACEHOLDER = "—";
