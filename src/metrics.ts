import type { AtelierMetrics } from "./types.js";

export interface UsageMessage {
	usage?: {
		input?: number;
		output?: number;
		cacheRead?: number;
		cacheWrite?: number;
		cost?: { total?: number };
	};
}

export interface AggregateOptions {
	subscription: boolean;
	context?: { tokens: number | null; contextWindow: number; percent: number | null };
	autoCompact: boolean | null;
}

const isFiniteNumber = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value);
const finite = (value: number | undefined): number => (isFiniteNumber(value) ? value : 0);
const finiteOrNull = (value: number | null | undefined): number | null =>
	isFiniteNumber(value) ? value : null;

export interface MetricsAccumulator {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	cacheHitPercent: number | undefined;
	usageAvailable: boolean;
	costAvailable: boolean;
}

export function createMetricsAccumulator(): MetricsAccumulator {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0,
		cacheHitPercent: undefined,
		usageAvailable: false,
		costAvailable: false,
	};
}

export function accumulateUsageMessage(acc: MetricsAccumulator, message: UsageMessage): void {
	const usage = message.usage;
	const messageInput = usage?.input;
	const messageOutput = usage?.output;
	const messageCacheRead = usage?.cacheRead;
	const messageCacheWrite = usage?.cacheWrite;
	if (
		!isFiniteNumber(messageInput) ||
		!isFiniteNumber(messageOutput) ||
		!isFiniteNumber(messageCacheRead) ||
		!isFiniteNumber(messageCacheWrite)
	)
		return;
	acc.usageAvailable = true;
	const messageCost = usage?.cost?.total;
	if (isFiniteNumber(messageCost)) {
		acc.costAvailable = true;
		acc.cost += messageCost;
	}
	acc.input += messageInput;
	acc.output += messageOutput;
	acc.cacheRead += messageCacheRead;
	acc.cacheWrite += messageCacheWrite;
	const prompt = messageInput + messageCacheRead + messageCacheWrite;
	// Cache hit describes the latest request, not the session aggregate.
	acc.cacheHitPercent = prompt > 0 ? (messageCacheRead / prompt) * 100 : undefined;
}

export function finalizeMetrics(acc: MetricsAccumulator, options: AggregateOptions): AtelierMetrics {
	const context = options.context;
	return {
		usageAvailable: acc.usageAvailable,
		costAvailable: acc.costAvailable,
		input: acc.input,
		output: acc.output,
		cacheRead: acc.cacheRead,
		cacheWrite: acc.cacheWrite,
		...(acc.cacheHitPercent === undefined ? {} : { cacheHitPercent: acc.cacheHitPercent }),
		cost: acc.cost,
		subscription: options.subscription,
		contextTokens: finiteOrNull(context?.tokens),
		contextWindow: finite(context?.contextWindow),
		contextPercent: finiteOrNull(context?.percent),
		autoCompact: options.autoCompact,
	};
}

export function aggregateMetrics(
	messages: readonly UsageMessage[],
	options: AggregateOptions,
): AtelierMetrics {
	const acc = createMetricsAccumulator();
	for (const message of messages) accumulateUsageMessage(acc, message);
	return finalizeMetrics(acc, options);
}

/** Compact count: `999`, `1.2k`, `12k`, `1.2M`, `12M`. */
export function formatTokens(count: number): string {
	const safe = Math.max(0, finite(count));
	if (safe < 1_000) return safe.toString();
	if (safe < 10_000) return `${(safe / 1_000).toFixed(1)}k`;
	if (safe < 1_000_000) return `${Math.round(safe / 1_000)}k`;
	if (safe < 10_000_000) return `${(safe / 1_000_000).toFixed(1)}M`;
	return `${Math.round(safe / 1_000_000)}M`;
}
