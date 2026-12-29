import { existsSync } from "node:fs";
import nodePath from "node:path";
import type { ExecOptions, ExecResult } from "@earendil-works/pi-coding-agent";
import { toDisplayPath } from "./display-path.js";

const GIT_TIMEOUT_MS = 2_000;
/** Git's well-known empty tree, the diff baseline for a repository without commits. */
const EMPTY_TREE_HASH = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** Result reported for a command skipped because inspection was cancelled. */
export const SKIPPED_EXEC_RESULT: ExecResult = { stdout: "", stderr: "", code: 1, killed: true };

/** One changed path, relative to the repository root. Line counts are absent for new and binary files. */
export interface ChangedFile {
	path: string;
	status: "modified" | "binary" | "new" | "conflict";
	added?: number;
	removed?: number;
}

/** Changed files kept per inspection; the sidebar shows only the first few. */
const MAX_CHANGED_FILES = 50;

interface WorkspacePulseSnapshot {
	trackedFiles: number;
	untrackedFiles: number;
	linesAdded: number;
	linesRemoved: number;
	binaryFiles: number;
	submodules: number;
	conflicts: number;
	/** Conflicts first, then tracked files by lines changed, then new files; at most MAX_CHANGED_FILES. */
	files?: readonly ChangedFile[];
}

export interface WorkspacePulseData {
	root: string;
	relativeCwd: string;
	branch?: string;
	snapshot: WorkspacePulseSnapshot;
}

export type WorkspacePulseInspection =
	| ({ kind: "available" } & WorkspacePulseData)
	| { kind: "not-repo" }
	| { kind: "unavailable" };

type WorkspacePulseExec = (command: string, args: string[], options?: ExecOptions) => Promise<ExecResult>;

interface InspectWorkspacePulseOptions {
	exec: WorkspacePulseExec;
	cwd: string;
	/** Previously verified repository root for `cwd`; skips `rev-parse` until a command fails. */
	knownRoot?: string;
	signal?: AbortSignal;
}

export interface WorkspacePulseRefresh {
	request(): void;
	flush(): Promise<void>;
	setEnabled(enabled: boolean): void;
	dispose(): void;
}

interface WorkspacePulseRefreshOptions {
	inspect(signal: AbortSignal): Promise<WorkspacePulseInspection>;
	publish(inspection: WorkspacePulseInspection): void;
	delayMs?: number;
}

/** Release a waiter on suspension without forgetting the still-running inspection. */
function waitForInspection(running: Promise<void>, signal: AbortSignal): Promise<void> {
	if (signal.aborted) return Promise.resolve();
	return new Promise((resolve, reject) => {
		const aborted = () => resolve();
		signal.addEventListener("abort", aborted, { once: true });
		void running.then(
			() => {
				signal.removeEventListener("abort", aborted);
				resolve();
			},
			(error: unknown) => {
				signal.removeEventListener("abort", aborted);
				reject(error);
			},
		);
	});
}

/** Owns coalescing, serialization, and freshness for Workspace Pulse inspections. */
export function createWorkspacePulseRefresh(options: WorkspacePulseRefreshOptions): WorkspacePulseRefresh {
	const delayMs = options.delayMs ?? 250;
	let disposed = false;
	let enabled = true;
	let lifetime = new AbortController();
	let requestedVersion = 0;
	let completedVersion = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let inFlight: Promise<void> | undefined;
	const isActive = (current: typeof lifetime): boolean =>
		!disposed && enabled && lifetime === current && !current.signal.aborted;

	const clearTimer = (): void => {
		if (timer) clearTimeout(timer);
		timer = undefined;
	};

	const runInspection = (): Promise<void> => {
		const version = requestedVersion;
		const current = lifetime;
		const running = (async () => {
			let inspection: WorkspacePulseInspection;
			try {
				inspection = await options.inspect(current.signal);
			} catch {
				inspection = { kind: "unavailable" };
			}
			if (!isActive(current)) return;
			completedVersion = Math.max(completedVersion, version);
			options.publish(inspection);
		})();
		inFlight = running;
		// Clear on either outcome without creating an unhandled rejection like `.finally()` would.
		const clear = (): void => {
			if (inFlight === running) inFlight = undefined;
		};
		void running.then(clear, clear);
		return running;
	};

	const runScheduled = async (version: number, current: typeof lifetime): Promise<void> => {
		if (!isActive(current) || version !== requestedVersion) return;
		while (inFlight && isActive(current)) await waitForInspection(inFlight, current.signal);
		if (!isActive(current) || version !== requestedVersion || completedVersion >= version) return;
		await runInspection();
	};

	return {
		request() {
			if (!isActive(lifetime)) return;
			const version = ++requestedVersion;
			const current = lifetime;
			clearTimer();
			timer = setTimeout(() => {
				timer = undefined;
				void runScheduled(version, current);
			}, delayMs);
			timer.unref();
		},
		async flush() {
			const current = lifetime;
			if (!isActive(current)) return;
			const targetVersion = ++requestedVersion;
			clearTimer();
			while (isActive(current) && completedVersion < targetVersion) {
				await waitForInspection(inFlight ?? runInspection(), current.signal);
			}
		},
		setEnabled(next) {
			if (disposed || enabled === next) return;
			enabled = next;
			requestedVersion += 1;
			clearTimer();
			if (enabled) lifetime = new AbortController();
			else lifetime.abort();
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			requestedVersion += 1;
			clearTimer();
			lifetime.abort();
		},
	};
}

function hasGitMarker(cwd: string): boolean {
	let current = nodePath.resolve(cwd);
	while (true) {
		if (existsSync(nodePath.join(current, ".git"))) return true;
		const parent = nodePath.dirname(current);
		if (parent === current) return false;
		current = parent;
	}
}

/**
 * Verify `knownRoot` still has its own `.git` marker and contains `cwd` without any nearer
 * `.git` marker between them (e.g. nested `git init` or removing a nested `.git` directory).
 */
function canReuseKnownRoot(cwd: string, knownRoot: string): boolean {
	const resolvedCwd = nodePath.resolve(cwd);
	const resolvedRoot = nodePath.resolve(knownRoot);
	if (!existsSync(nodePath.join(resolvedRoot, ".git"))) return false;
	const rel = nodePath.relative(resolvedRoot, resolvedCwd);
	if (rel.startsWith("..") || nodePath.isAbsolute(rel)) return false;
	let current = resolvedCwd;
	while (current !== resolvedRoot) {
		if (existsSync(nodePath.join(current, ".git"))) return false;
		const parent = nodePath.dirname(current);
		if (parent === current) return false;
		current = parent;
	}
	return true;
}

function discoveryOutput(output: string): { inside: boolean; root?: string } {
	const separator = output.indexOf("\n");
	if (separator < 0) return { inside: false };
	const inside = output.slice(0, separator).replace(/\r$/, "") === "true";
	let root = output.slice(separator + 1);
	if (root.endsWith("\n")) root = root.slice(0, -1);
	if (root.endsWith("\r")) root = root.slice(0, -1);
	return { inside, ...(root ? { root } : {}) };
}

interface ParsedStatus {
	branch?: string;
	oid?: string;
	valid: boolean;
	unborn: boolean;
	trackedFiles: number;
	untrackedFiles: number;
	conflicts: number;
	submodulePaths: Set<string>;
	untrackedPaths: string[];
	conflictPaths: string[];
}

function parseStatus(output: string): ParsedStatus {
	const parsed: ParsedStatus = {
		valid: false,
		unborn: false,
		trackedFiles: 0,
		untrackedFiles: 0,
		conflicts: 0,
		submodulePaths: new Set(),
		untrackedPaths: [],
		conflictPaths: [],
	};
	let sawBranchOid = false;
	let sawBranchHead = false;
	const records = output.split("\0");
	for (let index = 0; index < records.length; index += 1) {
		const record = records[index] ?? "";
		if (record.startsWith("# branch.oid ")) {
			sawBranchOid = true;
			const oid = record.slice("# branch.oid ".length).trim();
			parsed.unborn = oid === "(initial)";
			if (oid && !parsed.unborn && !oid.startsWith("(")) parsed.oid = oid;
			continue;
		}
		if (record.startsWith("# branch.head ")) {
			sawBranchHead = true;
			const branch = record.slice("# branch.head ".length).trim();
			if (branch) parsed.branch = branch === "(detached)" ? "detached" : branch;
			continue;
		}
		if (record.startsWith("? ")) {
			parsed.untrackedFiles += 1;
			if (parsed.untrackedPaths.length < MAX_CHANGED_FILES) parsed.untrackedPaths.push(record.slice(2));
			continue;
		}
		const kind = record[0];
		if ((kind !== "1" && kind !== "2" && kind !== "u") || record[1] !== " ") continue;
		parsed.trackedFiles += 1;
		if (kind === "u") parsed.conflicts += 1;
		const fields = record.split(" ");
		const submodule = fields[2] ?? "";
		const pathIndex = kind === "u" ? 10 : kind === "2" ? 9 : 8;
		const path = fields.slice(pathIndex).join(" ");
		if (submodule.startsWith("S") && path) parsed.submodulePaths.add(path);
		if (
			kind === "u" &&
			path &&
			!submodule.startsWith("S") &&
			parsed.conflictPaths.length < MAX_CHANGED_FILES
		) {
			parsed.conflictPaths.push(path);
		}
		if (kind === "2") index += 1;
	}
	parsed.valid = sawBranchOid && sawBranchHead;
	return parsed;
}

interface ParsedNumstat {
	linesAdded: number;
	linesRemoved: number;
	binaryFiles: number;
	files: ChangedFile[];
}

function parseNumstat(output: string, submodulePaths: ReadonlySet<string>): ParsedNumstat {
	let linesAdded = 0;
	let linesRemoved = 0;
	let binaryFiles = 0;
	const files: ChangedFile[] = [];
	const records = output.split("\0");
	for (let index = 0; index < records.length; index += 1) {
		const record = records[index] ?? "";
		if (!record) continue;
		const firstTab = record.indexOf("\t");
		const secondTab = firstTab < 0 ? -1 : record.indexOf("\t", firstTab + 1);
		if (firstTab < 0 || secondTab < 0) continue;
		const added = record.slice(0, firstTab);
		const removed = record.slice(firstTab + 1, secondTab);
		let path = record.slice(secondTab + 1);
		if (!path) {
			index += 2;
			path = records[index] ?? "";
		}
		if (submodulePaths.has(path)) continue;
		if (added === "-" && removed === "-") {
			binaryFiles += 1;
			files.push({ path, status: "binary" });
			continue;
		}
		const fileAdded = Number.parseInt(added, 10) || 0;
		const fileRemoved = Number.parseInt(removed, 10) || 0;
		linesAdded += fileAdded;
		linesRemoved += fileRemoved;
		files.push({ path, status: "modified", added: fileAdded, removed: fileRemoved });
	}
	return { linesAdded, linesRemoved, binaryFiles, files };
}

const churn = (file: ChangedFile): number => (file.added ?? 0) + (file.removed ?? 0);

/** Conflicts first, then the most-changed tracked files, then new files in path order. */
function changedFiles(status: ParsedStatus, numstat: readonly ChangedFile[]): ChangedFile[] {
	const conflicts = new Set(status.conflictPaths);
	const tracked = numstat
		.map((file): ChangedFile => (conflicts.has(file.path) ? { ...file, status: "conflict" } : file))
		.sort(
			(left, right) =>
				Number(right.status === "conflict") - Number(left.status === "conflict") ||
				churn(right) - churn(left) ||
				left.path.localeCompare(right.path, "en"),
		);
	const listed = new Set(tracked.map((file) => file.path));
	const unlistedConflicts = status.conflictPaths
		.filter((path) => !listed.has(path))
		.map((path): ChangedFile => ({ path, status: "conflict" }));
	const untracked = [...status.untrackedPaths]
		.sort((left, right) => left.localeCompare(right, "en"))
		.map((path): ChangedFile => ({ path, status: "new" }));
	return [...unlistedConflicts, ...tracked, ...untracked].slice(0, MAX_CHANGED_FILES);
}

async function inspectWorkspace(options: InspectWorkspacePulseOptions): Promise<WorkspacePulseInspection> {
	let root =
		options.knownRoot && canReuseKnownRoot(options.cwd, options.knownRoot) ? options.knownRoot : undefined;
	let status: ExecResult | undefined;

	if (root) {
		const candidate = await options.exec(
			"git",
			[
				"--no-optional-locks",
				"-C",
				root,
				"status",
				"--porcelain=v2",
				"-z",
				"--branch",
				"--untracked-files=all",
			],
			{ timeout: GIT_TIMEOUT_MS },
		);
		if (candidate.killed || options.signal?.aborted) return { kind: "unavailable" };
		if (candidate.code === 0) {
			status = candidate;
		} else {
			// Repository root may have moved or been deleted; fall back to full discovery.
			root = undefined;
		}
	}

	if (!root) {
		const discovery = await options.exec("git", ["rev-parse", "--is-inside-work-tree", "--show-toplevel"], {
			cwd: options.cwd,
			timeout: GIT_TIMEOUT_MS,
		});
		if (discovery.code !== 0 || discovery.killed) {
			const explicitNotRepo = /not a git repository/i.test(`${discovery.stderr}\n${discovery.stdout}`);
			return !discovery.killed && (explicitNotRepo || (discovery.code === 128 && !hasGitMarker(options.cwd)))
				? { kind: "not-repo" }
				: { kind: "unavailable" };
		}
		const discovered = discoveryOutput(discovery.stdout);
		root = discovered.root;
		if (!discovered.inside || !root) return { kind: "unavailable" };
	}

	if (!status) {
		status = await options.exec(
			"git",
			[
				"--no-optional-locks",
				"-C",
				root,
				"status",
				"--porcelain=v2",
				"-z",
				"--branch",
				"--untracked-files=all",
			],
			{ timeout: GIT_TIMEOUT_MS },
		);
		// A command already running when inspection is cancelled still completes normally.
		if (status.code !== 0 || status.killed || options.signal?.aborted) return { kind: "unavailable" };
	}

	const parsedStatus = parseStatus(status.stdout);
	if (!parsedStatus.valid) return { kind: "unavailable" };
	let numstat: ParsedNumstat = { linesAdded: 0, linesRemoved: 0, binaryFiles: 0, files: [] };
	// Untracked files have no HEAD diff. Conflicts and changed submodules count as tracked.
	if (parsedStatus.trackedFiles > 0) {
		// `# branch.oid` already gives the exact HEAD commit OID (or `(initial)` for unborn repos),
		// avoiding a separate `git rev-parse --verify HEAD^{tree}` subprocess on every dirty refresh.
		let baseline = parsedStatus.unborn ? EMPTY_TREE_HASH : (parsedStatus.oid ?? "");
		if (!baseline) {
			const head = await options.exec("git", ["-C", root, "rev-parse", "--verify", "HEAD^{tree}"], {
				timeout: GIT_TIMEOUT_MS,
			});
			if (head.killed) return { kind: "unavailable" };
			baseline = head.code === 0 ? head.stdout.trim() : "";
			if (!baseline) return { kind: "unavailable" };
		}

		const diff = await options.exec(
			"git",
			["--no-optional-locks", "-C", root, "diff", "--numstat", "-z", "--find-renames", baseline, "--"],
			{ timeout: GIT_TIMEOUT_MS },
		);
		if (diff.code !== 0 || diff.killed) return { kind: "unavailable" };

		numstat = parseNumstat(diff.stdout, parsedStatus.submodulePaths);
	}

	return {
		kind: "available",
		root,
		relativeCwd: toDisplayPath(nodePath.relative(root, options.cwd)),
		...(parsedStatus.branch ? { branch: parsedStatus.branch } : {}),
		snapshot: {
			trackedFiles: parsedStatus.trackedFiles,
			untrackedFiles: parsedStatus.untrackedFiles,
			conflicts: parsedStatus.conflicts,
			submodules: parsedStatus.submodulePaths.size,
			linesAdded: numstat.linesAdded,
			linesRemoved: numstat.linesRemoved,
			binaryFiles: numstat.binaryFiles,
			files: changedFiles(parsedStatus, numstat.files),
		},
	};
}

export async function inspectWorkspacePulse(
	options: InspectWorkspacePulseOptions,
): Promise<WorkspacePulseInspection> {
	try {
		return await inspectWorkspace({
			...options,
			exec: (command, args, execOptions) =>
				options.signal?.aborted
					? Promise.resolve(SKIPPED_EXEC_RESULT)
					: options.exec(command, args, {
							...execOptions,
							...(options.signal ? { signal: options.signal } : {}),
						}),
		});
	} catch {
		return { kind: "unavailable" };
	}
}
