import { stat } from "node:fs/promises";
import { join } from "node:path";
import { readBoundedFile } from "./bounded-file.js";
import { isRecord } from "./text.js";

const MAX_EVENTS_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_POINTS = 2048;
const MAX_CACHE_ENTRIES = 128;

interface SubagentCostPoint {
	at: number;
	cost: number;
}
export interface SubagentCostSeries {
	id: string;
	runId: string;
	stepIndex: number;
	agent: string;
	startedAt: number;
	points: SubagentCostPoint[];
	partial: boolean;
}
export interface SubagentCostSource {
	runId: string;
	directory: string;
	startedAt?: number | undefined;
	steps: { agent: string; startedAt?: number | undefined }[];
}
const object = (value: unknown): Record<string, unknown> | undefined => (isRecord(value) ? value : undefined);
const numeric = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value) && value >= 0;

interface CachedEventsFile {
	ino: bigint;
	size: bigint;
	mtimeNs: bigint;
	ctimeNs: bigint;
	sourceKey: string;
	runs: SubagentCostSeries[];
}
const eventsFileCache = new Map<string, CachedEventsFile>();

function sourceSignature(source: SubagentCostSource): string {
	return `${source.runId}\0${source.startedAt ?? ""}\0${source.steps.map((s) => `${s.agent}:${s.startedAt ?? ""}`).join(",")}`;
}

function cloneSeries(runs: readonly SubagentCostSeries[]): SubagentCostSeries[] {
	return runs.map((run) => ({
		...run,
		points: run.points.map((point) => ({ ...point })),
	}));
}

function parseEventsText(text: string, source: SubagentCostSource): SubagentCostSeries[] {
	const runs = new Map<number, SubagentCostSeries>();
	// Ignore an append in progress. Re-reading after the next refresh recovers it.
	const lastNewline = text.lastIndexOf("\n");
	const lines = lastNewline >= 0 ? text.slice(0, lastNewline + 1).split("\n") : [];
	let corrupt = false;
	// Reserve identities before their first reply so curves do not change colors as siblings report.
	for (const [index, step] of source.steps.entries()) {
		const startedAt = step.startedAt ?? source.startedAt;
		if (numeric(startedAt))
			runs.set(index, {
				id: `${source.runId}:${index}`,
				runId: source.runId,
				stepIndex: index,
				agent: step.agent,
				startedAt,
				points: [{ at: startedAt, cost: 0 }],
				partial: false,
			});
	}

	const seen = new Set<string>();
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i];
		if (!line) continue;
		// Most JSONL lines are large streaming/tool events; skip JSON.parse on well-framed non-message_end lines.
		if (
			line.charCodeAt(0) === 123 &&
			line.charCodeAt(line.length - 1) === 125 &&
			!line.includes('"message_end"')
		) {
			continue;
		}
		let event: Record<string, unknown> | undefined;
		try {
			event = object(JSON.parse(line));
		} catch {
			corrupt = true;
			continue;
		}
		const index = event?.subagentStepIndex;
		if (
			event?.type !== "message_end" ||
			event.subagentSource !== "child" ||
			event.subagentRunId !== source.runId ||
			typeof index !== "number"
		)
			continue;
		const step = source.steps[index];
		const message = object(event.message);
		if (!step || event.subagentAgent !== step.agent || message?.role !== "assistant") continue;
		// Project accounting fields only. No content, prompt or tool arguments leave this reader.
		const at = event.observedAt;
		const cost = object(object(message.usage)?.cost)?.total;
		const run = runs.get(index);
		if (!run) continue;
		if (!numeric(at) || !numeric(cost) || at < run.startedAt) {
			run.partial = true;
			continue;
		}
		// The same mirrored accounting event must not add cost twice.
		const key = `${index}|${at}|${String(message.timestamp ?? "")}|${cost}`;
		if (seen.has(key)) continue;
		seen.add(key);
		// Every run starts with its zero-cost baseline, so a previous point always exists.
		const previous = run.points[run.points.length - 1] ?? { at: run.startedAt, cost: 0 };
		if (at < previous.at || run.points.length >= MAX_POINTS) {
			run.partial = true;
			continue;
		}
		const total = previous.cost + cost;
		if (!Number.isFinite(total)) {
			run.partial = true;
			continue;
		}
		// Distinct replies may share a millisecond; keep every observation and the zero baseline.
		run.points.push({ at, cost: total });
	}
	const result: SubagentCostSeries[] = [];
	for (const run of runs.values()) {
		run.partial ||= corrupt;
		result.push(run);
	}
	return result;
}

/** Sources must already have passed the session-owner and referenced-run checks. */
export async function readSubagentCostHistory(
	sources: readonly SubagentCostSource[],
	signal?: AbortSignal,
): Promise<{ series: SubagentCostSeries[]; unavailable: number }> {
	const series: SubagentCostSeries[] = [];
	let unavailable = 0;
	let remainingBytes = MAX_TOTAL_BYTES;
	for (const source of sources) {
		if (signal?.aborted) break;
		const filePath = join(source.directory, "events.jsonl");
		const maxBytes = Math.min(MAX_EVENTS_BYTES, remainingBytes);
		const sig = sourceSignature(source);
		try {
			const info = await stat(filePath, { bigint: true });
			if (signal?.aborted) break;
			if (!info.isFile() || info.size > BigInt(maxBytes)) {
				unavailable++;
				continue;
			}
			const cached = eventsFileCache.get(filePath);
			if (
				cached &&
				cached.sourceKey === sig &&
				cached.ino === info.ino &&
				cached.size === info.size &&
				cached.mtimeNs === info.mtimeNs &&
				cached.ctimeNs === info.ctimeNs
			) {
				remainingBytes -= Number(info.size);
				series.push(...cloneSeries(cached.runs));
				continue;
			}
			const buffer = await readBoundedFile(filePath, maxBytes, signal);
			remainingBytes -= buffer.length;
			if (signal?.aborted) break;
			const parsed = parseEventsText(buffer.toString("utf8"), source);
			if (eventsFileCache.size >= MAX_CACHE_ENTRIES && !eventsFileCache.has(filePath)) {
				const oldest = eventsFileCache.keys().next().value;
				if (oldest !== undefined) eventsFileCache.delete(oldest);
			}
			eventsFileCache.set(filePath, {
				ino: info.ino,
				size: BigInt(buffer.length),
				mtimeNs: info.mtimeNs,
				ctimeNs: info.ctimeNs,
				sourceKey: sig,
				runs: cloneSeries(parsed),
			});
			series.push(...parsed);
		} catch {
			unavailable++;
		}
	}
	const unique = new Map<string, SubagentCostSeries>();
	for (const run of series) {
		const previous = unique.get(run.id);
		if (!previous || (run.points.at(-1)?.at ?? 0) > (previous.points.at(-1)?.at ?? 0))
			unique.set(run.id, run);
	}
	return {
		series: [...unique.values()].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id)),
		unavailable,
	};
}
