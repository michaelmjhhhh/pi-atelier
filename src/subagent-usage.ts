import { opendir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { readBoundedFile } from "./bounded-file.js";
import {
	readSubagentCostHistory,
	type SubagentCostSeries,
	type SubagentCostSource,
} from "./subagent-cost-history.js";
import { isRecord } from "./text.js";

export const SUBAGENT_METADATA_ENTRY = "pi-atelier:subagent-metadata";
/** Bound on references, status files, steps, and metadata candidates per refresh. */
const MAX_FILES = 1_000;
const MAX_DIRECTORY_ENTRIES = 20_000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PATH_LENGTH = 4096;
const RUN_ID = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,160}$/;
const SUBAGENT_TOOLS: ReadonlySet<unknown> = new Set(["subagent", "bg_wait"]);
const TERMINAL_STATES: ReadonlySet<unknown> = new Set([
	"complete",
	"completed",
	"failed",
	"aborted",
	"stopped",
	"cancelled",
	"interrupted",
	"paused",
]);

interface MetadataReferences {
	runIds: string[];
	paths: string[];
	asyncDirs: string[];
}
interface SubagentUsageRun {
	id: string;
	runId: string;
	agent: string;
	metadataPath: string;
	/** Reported cost; zero with `priced: false` when the child reported none. */
	cost: number;
	priced: boolean;
}
export interface SubagentUsageSnapshot {
	runs: SubagentUsageRun[];
	unavailable: number;
	pending: number;
	limited: boolean;
	costHistory: SubagentCostSeries[];
	historyUnavailable: number;
}
export const emptySubagentUsage = (): SubagentUsageSnapshot => ({
	runs: [],
	unavailable: 0,
	pending: 0,
	limited: false,
	costHistory: [],
	historyUnavailable: 0,
});
const record = (value: unknown): Record<string, unknown> | undefined => (isRecord(value) ? value : undefined);
const nonNegative = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const isRunId = (value: unknown): value is string => typeof value === "string" && RUN_ID.test(value);
const isBoundedAbsolutePath = (value: unknown): value is string =>
	typeof value === "string" && value.length <= MAX_PATH_LENGTH && isAbsolute(value);
const isMetadataPath = (value: unknown): value is string =>
	isBoundedAbsolutePath(value) && value.endsWith("_meta.json");

/** Project only artifact references, never prompts/output or reported usage. */
export function subagentMetadataReferences(value: unknown): MetadataReferences {
	const runIds = new Set<string>();
	const paths = new Set<string>();
	const asyncDirs = new Set<string>();
	let remaining = 10_000;
	const visit = (value: unknown, depth: number): void => {
		if (depth > 8 || --remaining < 0) return;
		if (Array.isArray(value)) {
			for (const item of value.slice(0, MAX_FILES)) visit(item, depth + 1);
			return;
		}
		const item = record(value);
		if (!item) return;
		for (const key of ["runId", "asyncId", "childRunId"]) {
			const id = item[key];
			if (isRunId(id)) runIds.add(id);
		}
		if (isBoundedAbsolutePath(item.asyncDir)) asyncDirs.add(item.asyncDir);
		const path = record(item.artifactPaths)?.metadataPath;
		if (isMetadataPath(path)) paths.add(path);
		for (const key of ["results", "completions", "workflowChildren", "children", "result", "details"])
			visit(item[key], depth + 1);
	};
	visit(value, 0);
	return { runIds: [...runIds], paths: [...paths], asyncDirs: [...asyncDirs] };
}

function sessionSubagentReferences(entries: readonly unknown[]): MetadataReferences {
	const runIds = new Set<string>();
	const paths = new Set<string>();
	const asyncDirs = new Set<string>();
	for (const raw of entries) {
		const entry = record(raw);
		const message = record(entry?.message);
		let refs: MetadataReferences | undefined;
		if (entry?.type === "custom" && entry.customType === SUBAGENT_METADATA_ENTRY) {
			// Saved entries live in the session file, so re-validate them like any other input.
			const data = record(entry.data);
			const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
			refs = {
				asyncDirs: list(data?.asyncDirs).filter(isBoundedAbsolutePath),
				runIds: list(data?.runIds).filter(isRunId),
				paths: list(data?.paths).filter(isMetadataPath),
			};
		} else if (
			(entry?.type === "message" && message?.role === "toolResult" && SUBAGENT_TOOLS.has(message.toolName)) ||
			(entry?.type === "custom_message" && entry.customType === "subagent-slash-result")
		) {
			refs = subagentMetadataReferences(entry.type === "message" ? message?.details : entry.details);
		}
		for (const id of refs?.runIds ?? []) runIds.add(id);
		for (const path of refs?.paths ?? []) paths.add(path);
		for (const dir of refs?.asyncDirs ?? []) asyncDirs.add(dir);
	}
	return { runIds: [...runIds], paths: [...paths], asyncDirs: [...asyncDirs] };
}

function tempArtifactsDirectory(): string | undefined {
	const override = process.env.PI_SUBAGENTS_TEMP_ROOT?.trim();
	if (override) return join(resolve(override), "artifacts");
	if (process.getuid) return join(tmpdir(), `pi-subagents-uid-${process.getuid()}`, "artifacts");
	const user = process.env.USERNAME || process.env.USER || process.env.LOGNAME;
	if (!user) return undefined;
	const safe =
		user
			.trim()
			.replace(/[^A-Za-z0-9._-]+/g, "-")
			.replace(/^-+|-+$/g, "") || "unknown";
	return join(tmpdir(), `pi-subagents-user-${safe}`, "artifacts");
}

function matchesSubagentSession(
	owner: unknown,
	session: { sessionFile?: string; sessionId?: string },
): boolean {
	return (
		typeof owner === "string" &&
		owner.length > 0 &&
		(owner === session.sessionFile || owner === session.sessionId)
	);
}

/** Ownerless lifecycle hints are accepted only for a run already recorded in this session. */
export function isSubagentUsageEventForSession(
	data: unknown,
	entries: readonly unknown[],
	session: { sessionFile?: string; sessionId?: string },
): boolean {
	const event = record(data);
	if (!event) return false;
	if (event.sessionId !== undefined) return matchesSubagentSession(event.sessionId, session);
	return typeof event.runId === "string" && sessionSubagentReferences(entries).runIds.includes(event.runId);
}

async function readArtifactJson(
	path: string,
	signal?: AbortSignal,
): Promise<Record<string, unknown> | undefined> {
	return record(JSON.parse((await readBoundedFile(path, MAX_BYTES, signal)).toString("utf8")));
}

interface SessionIdentity {
	sessionFile?: string;
	sessionId?: string;
}

interface StatusExpansion {
	runIds: Set<string>;
	paths: string[];
	workflowRoots: Set<string>;
	pendingRuns: Set<string>;
	historySources: SubagentCostSource[];
}

const IO_CONCURRENCY = 16;

async function mapConcurrent<T, R>(
	items: readonly T[],
	limit: number,
	worker: (item: T) => Promise<R>,
): Promise<R[]> {
	const results = new Array<R>(items.length);
	let nextIndex = 0;
	const runWorker = async (): Promise<void> => {
		while (nextIndex < items.length) {
			const current = nextIndex;
			nextIndex += 1;
			results[current] = await worker(items[current]!);
		}
	};
	const workerCount = Math.min(limit, items.length);
	await Promise.all(Array.from({ length: workerCount }, runWorker));
	return results;
}

interface ProjectedStatus {
	asyncDir: string;
	runId: string;
	childRunIds: string[];
	childPaths: string[];
	pendingRuns: string[];
	isWorkflow: boolean;
	historySource?: SubagentCostSource;
	receiptRunIds?: string[];
}

type ProjectedStatusResult =
	| ({ kind: "resolved" } & ProjectedStatus)
	| { kind: "deferred"; asyncDir: string; runId: string };

/** Follow session-owned async status files to child runs, workflow receipts, and history sources. */
async function expandAsyncStatuses(
	refs: MetadataReferences,
	session: SessionIdentity,
	signal: AbortSignal | undefined,
): Promise<StatusExpansion | undefined> {
	const expansion: StatusExpansion = {
		runIds: new Set(refs.runIds),
		paths: [...refs.paths],
		workflowRoots: new Set(),
		pendingRuns: new Set(),
		historySources: [],
	};
	const seenDirs = new Set(refs.asyncDirs.slice(0, MAX_FILES));
	const deferredByRunId = new Map<string, string[]>();
	let frontier = [...seenDirs];
	const enqueue = (asyncDir: string, rootId: string, id: string, nextWave: string[]): void => {
		if (id === rootId || seenDirs.size >= MAX_FILES) return;
		const candidate = join(dirname(asyncDir), id);
		if (seenDirs.has(candidate)) return;
		seenDirs.add(candidate);
		nextWave.push(candidate);
	};
	while (frontier.length > 0) {
		if (signal?.aborted) return undefined;
		const nextWave: string[] = [];
		// Process in bounded batches and project each status/receipt inside the worker so large JSON stays transient.
		for (let offset = 0; offset < frontier.length; offset += IO_CONCURRENCY) {
			if (signal?.aborted) return undefined;
			const batch = frontier.slice(offset, offset + IO_CONCURRENCY);
			const projected = await mapConcurrent(
				batch,
				IO_CONCURRENCY,
				async (asyncDir): Promise<ProjectedStatusResult | undefined> => {
					if (signal?.aborted) return undefined;
					let status: Record<string, unknown> | undefined;
					try {
						status = await readArtifactJson(join(asyncDir, "status.json"), signal);
					} catch {
						// The reference stays unresolved and is counted as unavailable later.
						return undefined;
					}
					if (signal?.aborted) return undefined;
					const runId = status?.runId;
					if (!status || typeof runId !== "string") return undefined;
					if (!matchesSubagentSession(status.sessionId, session)) return undefined;
					if (!expansion.runIds.has(runId)) {
						// A parent workflow in the same batch may still introduce this run ID; defer and retry once known.
						return { kind: "deferred", asyncDir, runId };
					}
					const steps = (Array.isArray(status.steps) ? status.steps : []).slice(0, MAX_FILES);
					const childRefs = subagentMetadataReferences({
						results: steps,
						workflowChildren: status.workflowChildren,
					});
					const pendingRuns: string[] = [];
					if (typeof status.state === "string" && !TERMINAL_STATES.has(status.state)) {
						pendingRuns.push(runId);
						for (const step of steps.map(record)) {
							if (typeof step?.runId === "string" && !TERMINAL_STATES.has(step.status))
								pendingRuns.push(step.runId);
						}
					}
					if (status.mode !== "workflow") {
						return {
							kind: "resolved",
							asyncDir,
							runId,
							childRunIds: childRefs.runIds,
							childPaths: childRefs.paths,
							pendingRuns,
							isWorkflow: false,
							historySource: {
								runId,
								directory: asyncDir,
								startedAt: nonNegative(status.startedAt),
								steps: steps.map((raw) => {
									const step = record(raw);
									return {
										agent: typeof step?.agent === "string" ? step.agent : "",
										startedAt: nonNegative(step?.startedAt),
									};
								}),
							},
						};
					}
					// Ownership and run membership are verified above before opening the optional receipt.
					const receiptRunIds: string[] = [];
					if (!signal?.aborted) {
						try {
							const receipt = await readArtifactJson(join(asyncDir, "workflow-receipt.json"), signal);
							if (!signal?.aborted && receipt?.workflowRunId === runId) {
								for (const entry of Object.values(record(receipt.entries) ?? {})
									.slice(0, MAX_FILES)
									.map(record)) {
									const continuation = record(entry?.continuation)?.runIds;
									for (const id of [
										entry?.latestRunId,
										...(Array.isArray(continuation) ? continuation : []),
									]) {
										if (isRunId(id)) receiptRunIds.push(id);
									}
								}
							}
						} catch {
							// Status still provides current children if an optional receipt is absent.
						}
					}
					return {
						kind: "resolved",
						asyncDir,
						runId,
						childRunIds: childRefs.runIds,
						childPaths: childRefs.paths,
						pendingRuns,
						isWorkflow: true,
						receiptRunIds,
					};
				},
			);
			if (signal?.aborted) return undefined;
			for (const item of projected) {
				if (!item) continue;
				if (item.kind === "deferred") {
					const list = deferredByRunId.get(item.runId);
					if (list) list.push(item.asyncDir);
					else deferredByRunId.set(item.runId, [item.asyncDir]);
					continue;
				}
				for (const id of item.childRunIds) expansion.runIds.add(id);
				expansion.paths.push(...item.childPaths);
				for (const pendingId of item.pendingRuns) expansion.pendingRuns.add(pendingId);
				if (!item.isWorkflow) {
					if (item.historySource) expansion.historySources.push(item.historySource);
					continue;
				}
				// A workflow root coordinates children and has no LLM metadata of its own.
				expansion.workflowRoots.add(item.runId);
				for (const childId of item.childRunIds) enqueue(item.asyncDir, item.runId, childId, nextWave);
				for (const id of item.receiptRunIds ?? []) {
					expansion.runIds.add(id);
					enqueue(item.asyncDir, item.runId, id, nextWave);
				}
			}
			// Re-queue any deferred directory whose run ID was introduced by another item in this batch.
			for (const [deferredRunId, dirs] of deferredByRunId) {
				if (!expansion.runIds.has(deferredRunId)) continue;
				deferredByRunId.delete(deferredRunId);
				for (const dir of dirs) nextWave.push(dir);
			}
		}
		frontier = nextWave;
	}
	return expansion;
}

/** Collect referenced metadata files from explicit paths and the known artifact directories. */
async function findMetadataCandidates(
	expansion: StatusExpansion,
	options: { cwd: string; sessionFile?: string; signal?: AbortSignal },
): Promise<{ candidates: Set<string>; limited: boolean } | undefined> {
	const paths = expansion.paths.slice(0, MAX_FILES);
	const candidates = new Set(paths);
	const directories = new Set(paths.map(dirname));
	if (options.sessionFile) directories.add(join(dirname(options.sessionFile), "subagent-artifacts"));
	directories.add(join(options.cwd, ".pi", "subagents", "artifacts"));
	const temp = tempArtifactsDirectory();
	if (temp) directories.add(temp);
	let limited = expansion.paths.length > MAX_FILES;
	let inspected = 0;
	for (const directory of directories) {
		if (options.signal?.aborted) return undefined;
		try {
			for await (const entry of await opendir(directory)) {
				if (options.signal?.aborted) return undefined;
				if (++inspected > MAX_DIRECTORY_ENTRIES || candidates.size >= MAX_FILES) {
					limited = true;
					break;
				}
				if (entry.isFile() && isReferencedMetadataName(entry.name, expansion.runIds))
					candidates.add(join(directory, entry.name));
			}
		} catch {
			// Missing or disabled artifact directories are normal.
		}
		if (limited) break;
	}
	return { candidates, limited };
}

function isReferencedMetadataName(name: string, runIds: ReadonlySet<string>): boolean {
	if (!name.endsWith("_meta.json")) return false;
	const separator = name.indexOf("_");
	// Run IDs may themselves contain underscores, so test every prefix that ends at one.
	for (let index = separator; index >= 0; index = name.indexOf("_", index + 1)) {
		if (runIds.has(name.slice(0, index))) return true;
	}
	return false;
}

/** One metadata file's projection, or undefined when it is not a referenced run's own file. */
function parseMetadataRun(
	path: string,
	data: Record<string, unknown> | undefined,
	runIds: ReadonlySet<string>,
): SubagentUsageRun | "invalid" | undefined {
	if (typeof data?.runId !== "string" || !runIds.has(data.runId)) return undefined;
	if (typeof data.agent !== "string" || data.agent.length === 0 || data.agent.length > 512) return "invalid";
	const name = basename(path);
	const expected = `${data.runId}_${data.agent.replace(/[^\w.-]/g, "_")}`;
	if (!name.startsWith(expected) || !/^(_\d+)?_meta\.json$/.test(name.slice(expected.length)))
		return undefined;
	const usage = record(data.usage);
	// Token counts are not displayed, but a record without them is not a usage record.
	if (
		[usage?.input, usage?.output, usage?.cacheRead, usage?.cacheWrite].some(
			(value) => nonNegative(value) === undefined,
		)
	)
		return "invalid";
	const cost = nonNegative(usage?.cost);
	return {
		id: `${data.runId}/${name}`,
		runId: data.runId,
		agent: data.agent,
		metadataPath: path,
		cost: cost ?? 0,
		priced: cost !== undefined,
	};
}

const COST_TOLERANCE = 1e-8;

/** Read session-owned metadata and project numeric usage history from native diagnostic events. */
export async function readSubagentUsage(options: {
	entries: readonly unknown[];
	cwd: string;
	sessionFile?: string;
	sessionId?: string;
	signal?: AbortSignal;
}): Promise<SubagentUsageSnapshot> {
	const snapshot = emptySubagentUsage();
	const refs = sessionSubagentReferences(options.entries);
	if (refs.runIds.length === 0) return snapshot;
	const expansion = await expandAsyncStatuses(refs, options, options.signal);
	if (!expansion) return snapshot;
	snapshot.pending = expansion.pendingRuns.size;
	const found = await findMetadataCandidates(expansion, options);
	if (!found) return snapshot;
	snapshot.limited = found.limited;

	const foundRuns = new Set<string>();
	const runs = new Map<string, { run: SubagentUsageRun; timestamp: number }>();
	const seenPaths = new Set<string>();
	const resolvedCandidates = await mapConcurrent([...found.candidates], IO_CONCURRENCY, async (candidate) => {
		if (options.signal?.aborted) return { aborted: true as const };
		try {
			const path = await realpath(candidate);
			if (!isReferencedMetadataName(basename(path), expansion.runIds)) return { skipped: true as const };
			return { path };
		} catch {
			return { failed: true as const };
		}
	});
	if (options.signal?.aborted) return snapshot;
	const uniquePaths: string[] = [];
	for (const item of resolvedCandidates) {
		if ("failed" in item) {
			snapshot.unavailable++;
			continue;
		}
		if (!("path" in item) || seenPaths.has(item.path)) continue;
		seenPaths.add(item.path);
		uniquePaths.push(item.path);
	}
	const [projectedMeta, history] = await Promise.all([
		mapConcurrent(uniquePaths, IO_CONCURRENCY, async (path) => {
			if (options.signal?.aborted) return { kind: "aborted" as const };
			try {
				const data = await readArtifactJson(path, options.signal);
				if (options.signal?.aborted) return { kind: "aborted" as const };
				const run = parseMetadataRun(path, data, expansion.runIds);
				if (run === undefined) return { kind: "skip" as const };
				if (run === "invalid") return { kind: "invalid" as const };
				// Project inside the worker so parsed metadata objects are eligible for GC immediately.
				return { kind: "run" as const, run, timestamp: nonNegative(data?.timestamp) ?? 0 };
			} catch {
				return { kind: "failed" as const };
			}
		}),
		readSubagentCostHistory(expansion.historySources, options.signal),
	]);
	if (options.signal?.aborted) return snapshot;
	for (const entry of projectedMeta) {
		if (entry.kind === "failed" || entry.kind === "invalid") {
			snapshot.unavailable++;
			continue;
		}
		if (entry.kind !== "run") continue;
		// A rewritten metadata file replaces its earlier snapshot.
		const existing = runs.get(entry.run.id);
		if (!existing || entry.timestamp > existing.timestamp) {
			runs.set(entry.run.id, { run: entry.run, timestamp: entry.timestamp });
		}
		foundRuns.add(entry.run.runId);
	}
	snapshot.runs = [...runs.values()].map(({ run }) => run);

	const runsByKey = new Map<string, SubagentUsageRun[]>();
	for (const run of snapshot.runs) {
		const key = `${run.runId}\0${run.agent}`;
		const list = runsByKey.get(key);
		if (list) list.push(run);
		else runsByKey.set(key, [run]);
	}
	let historyUnavailable = history.unavailable;
	snapshot.costHistory = history.series.filter((series) => {
		const matches = runsByKey.get(`${series.runId}\0${series.agent}`) ?? [];
		const saved =
			matches.length === 1
				? matches[0]
				: matches.find((run) => run.metadataPath.endsWith(`_${series.stepIndex}_meta.json`));
		// Drop a curve that disagrees with the child's own final accounting.
		const consistent =
			!saved?.priced || Math.abs(saved.cost - (series.points.at(-1)?.cost ?? 0)) <= COST_TOLERANCE;
		if (!consistent) historyUnavailable++;
		return consistent;
	});
	snapshot.historyUnavailable = historyUnavailable;
	// Missing run IDs are not zero-cost runs. This is a reference count, not a child count.
	snapshot.unavailable += [...expansion.runIds].filter(
		(id) => !foundRuns.has(id) && !expansion.workflowRoots.has(id) && !expansion.pendingRuns.has(id),
	).length;
	return snapshot;
}
