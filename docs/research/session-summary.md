# Session summary (Goal / Status) — research for #128

Date: 2026-11-26. Scope: how other agents auto-title or summarize sessions, prompt-cache rules for a "warm cache side call", what Pi 1.6.0 exposes, and a recommendation for the pi-atelier Session panel ([#128](https://github.com/michaelmjhhhh/pi-atelier/issues/128)).

Pi sources are the installed package `@earendil-works/pi-coding-agent@1.6.0` (with `@earendil-works/pi-ai@1.6.0`) at
`~/.local/share/fnm/node-versions/v22.22.2/installation/lib/node_modules/@earendil-works/pi-coding-agent` (abbreviated `PI/`, `PI-AI/` = `PI/node_modules/@earendil-works/pi-ai`). GitHub links are pinned to the commit read.

Items marked **unverified** could not be confirmed from a primary source.

---

## 1. Existing solutions

### Comparison

| Tool | What | Model | Trigger | Input | Prompt / length | Stored / shown | Opt-out |
|---|---|---|---|---|---|---|---|
| Claude Code — title | Session title | "small/fast model, normally a Haiku-class model" ([sessions](https://code.claude.com/docs/en/sessions.md#name-your-sessions)) | Background request after first prompt; replaced on plan accept ([sessions](https://code.claude.com/docs/en/sessions.md#name-your-sessions)) | First prompt | "short, specific names (e.g. "Login button bug")" ([changelog](https://github.com/anthropics/claude-code/blob/4b3e1552c570b952533d9cada2542a916bb60e3c/CHANGELOG.md)); structured outputs used (same changelog: `CLAUDE_CODE_DISABLE_STRUCTURED_OUTPUTS`) | Transcript; picker label order: name → generated title → conversation summary → a prompt ([sessions](https://code.claude.com/docs/en/sessions.md#use-the-session-picker)) | `CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1` ([sessions](https://code.claude.com/docs/en/sessions.md#name-your-sessions)) |
| Claude Code — recap | One-line "where things stand" | Session model; reuses the conversation cache (see below) | Auto: ≥3 min after last completed turn **and** terminal unfocused, ≥3 turns, never twice in a row; `/recap` on demand ([interactive-mode](https://code.claude.com/docs/en/interactive-mode.md#session-recap)) | Full conversation as cached prefix ([prompt-caching](https://code.claude.com/docs/en/prompt-caching.md#running-%2Frecap)) | Capped at 400 chars ([interactive-mode](https://code.claude.com/docs/en/interactive-mode.md#session-recap)) | Appended as command output, history unchanged ([prompt-caching](https://code.claude.com/docs/en/prompt-caching.md#running-%2Frecap)) | On by default; `/config` → Session recap; skipped after replies billed to usage credits ([changelog](https://github.com/anthropics/claude-code/blob/4b3e1552c570b952533d9cada2542a916bb60e3c/CHANGELOG.md)) |
| Codex CLI (TUI) | Thread title | `gpt-5.6-luna` at `low` effort if the provider is OpenAI and it is in the catalog, else the current model ([thread_title.rs:35,104-117](https://github.com/openai/codex/blob/f79875c21bd77d23e36e6dbe6505226f2961f270/codex-rs/tui/src/app/thread_title.rs#L104-L117)) | First user message of an unnamed thread ([thread_routing.rs:2320-2343](https://github.com/openai/codex/blob/f79875c21bd77d23e36e6dbe6505226f2961f270/codex-rs/tui/src/app/thread_routing.rs#L2320-L2343)); rename suggestion from last 8 messages, 960-byte prompt ([thread_title.rs:36-37,494-511](https://github.com/openai/codex/blob/f79875c21bd77d23e36e6dbe6505226f2961f270/codex-rs/tui/src/app/thread_title.rs#L494-L511)) | First message (or recent messages) | ≤36 chars, "under five words", imperative verb, JSON schema output ([thread_title.rs:321-346](https://github.com/openai/codex/blob/f79875c21bd77d23e36e6dbe6505226f2961f270/codex-rs/tui/src/app/thread_title.rs#L321-L346)) | Thread name; first-message line is the fallback ([thread_title.rs:1-5,348-351](https://github.com/openai/codex/blob/f79875c21bd77d23e36e6dbe6505226f2961f270/codex-rs/tui/src/app/thread_title.rs#L348)) | Manual rename cancels pending requests (same file, header). Config switch **unverified** |
| OpenCode | Session title | `title` agent model → else provider "small" model (first of `gpt-luna`, `gemini-flash-lite`, `gemini-flash`, `claude-haiku`) at minimal variant → else primary at lower variant ([context.ts:123-141](https://github.com/anomalyco/opencode/blob/63261c1c5d617002461a06178fdb5b98c26c15b7/packages/core/src/session/context.ts#L123-L141), [model.ts:316-327](https://github.com/anomalyco/opencode/blob/63261c1c5d617002461a06178fdb5b98c26c15b7/packages/core/src/model.ts#L316-L327)); `small_model` config ([config.mdx](https://github.com/anomalyco/opencode/blob/63261c1c5d617002461a06178fdb5b98c26c15b7/services/site/src/docs/v1/content/config.mdx)) | When the first input is promoted into an untitled root session ([llm.ts:205-208](https://github.com/anomalyco/opencode/blob/63261c1c5d617002461a06178fdb5b98c26c15b7/packages/core/src/session/runner/llm.ts#L205-L208)) | First message (≤2,000 chars) or original request + tail of recent text, ≤8,000 chars ([title.ts:21-23,116-142](https://github.com/anomalyco/opencode/blob/63261c1c5d617002461a06178fdb5b98c26c15b7/packages/core/src/session/title.ts#L116-L142)) | "three to five words", sentence case, keep identifiers, examples ([plugin/agent.ts:19-38](https://github.com/anomalyco/opencode/blob/63261c1c5d617002461a06178fdb5b98c26c15b7/packages/core/src/plugin/agent.ts#L19-L38)); truncated to 100 chars | `SessionEvent.Renamed` on the bus; usage recorded with `source: "title"`; skipped if the title changed meanwhile ([title.ts](https://github.com/anomalyco/opencode/blob/63261c1c5d617002461a06178fdb5b98c26c15b7/packages/core/src/session/title.ts)) | **unverified** |
| OpenCode | `summary` agent ("2-3 sentences", PR-description style, preserve trailing question) | — | Defined ([plugin/agent.ts:40-50,110-116](https://github.com/anomalyco/opencode/blob/63261c1c5d617002461a06178fdb5b98c26c15b7/packages/core/src/plugin/agent.ts#L40-L50)); caller in `packages/core` not found — **unverified** | | | | |
| Gemini CLI | One-sentence session summary | `summarizer-default` → `flash-lite`, `maxOutputTokens: 2000` ([defaultModelConfigs.ts:222-228](https://github.com/google-gemini/gemini-cli/blob/60f8082b14ffa7f10b608270232f3f57b5abbec8/packages/core/src/config/defaultModelConfigs.ts#L222-L228)) | Fire-and-forget at startup for the most recent *previous* session lacking one ([sessionSummaryUtils.ts](https://github.com/google-gemini/gemini-cli/blob/60f8082b14ffa7f10b608270232f3f57b5abbec8/packages/core/src/services/sessionSummaryUtils.ts)) | ≤20 messages (first 10 + last 10), each ≤500 chars; 5 s timeout ([sessionSummaryService.ts:16-18](https://github.com/google-gemini/gemini-cli/blob/60f8082b14ffa7f10b608270232f3f57b5abbec8/packages/core/src/services/sessionSummaryService.ts#L16-L33)) | "user's primary intent … ONE sentence (max 80 characters)" (same lines) | `summary` field in the session file | **unverified** |
| Zed agent panel | Thread title | `agent.thread_summary_model` → default fast model → default model ([registry.rs:522-532](https://github.com/zed-industries/zed/blob/a3ce8d5e88e35697b2ba1cf9cb3c6816089b8281/crates/language_model/src/registry.rs#L522-L532)) | After the first completion if untitled and `auto_generate_thread_titles` ([thread.rs:3445-3451](https://github.com/zed-industries/zed/blob/a3ce8d5e88e35697b2ba1cf9cb3c6816089b8281/crates/agent/src/thread.rs#L3445-L3451)) | Full thread messages + appended prompt, `cache: false` on the prompt ([thread.rs:5473-5490](https://github.com/zed-industries/zed/blob/a3ce8d5e88e35697b2ba1cf9cb3c6816089b8281/crates/agent/src/thread.rs#L5473-L5490)) | "concise 3-7 word title" ([summarize_thread_prompt.txt](https://github.com/zed-industries/zed/blob/a3ce8d5e88e35697b2ba1cf9cb3c6816089b8281/crates/agent_settings/src/prompts/summarize_thread_prompt.txt)); separate detailed Markdown summary prompt ([summarize_thread_detailed_prompt.txt](https://github.com/zed-industries/zed/blob/a3ce8d5e88e35697b2ba1cf9cb3c6816089b8281/crates/agent_settings/src/prompts/summarize_thread_detailed_prompt.txt)) | Thread title | `auto_generate_thread_titles` |
| Aider | Chat-history summarization (context, not UI) | `--weak-model` ("commit messages and chat history summarization") | When history exceeds `--max-chat-history-tokens` ([options](https://aider.chat/docs/config/options.html)) | History | — | In-context | Not a UI title |
| Continue | Chat title | Current chat model, `maxTokens = 16` ([chatDescriber.ts](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/util/chatDescriber.ts)) | After first message (docs page did not render; **unverified**) | First message | "3-4 words … no additional text" (same file) | Session title | `disableSessionTitles` / `ui.getChatTitles` per [JSON reference](https://docs.continue.dev/reference/json-reference) — **unverified** (page not fetched as text) |
| VS Code (Copilot/agents) | Chat/fork titles | **unverified** | A fork "can receive an automatically generated title based on the original title and new prompt" ([manage-sessions](https://code.visualstudio.com/docs/agents/run/sessions/manage-sessions.md)) | | | Tab title; manual Rename | **unverified** |
| Amp | Thread title | **unverified** | Agent chooses; "Rename replaces the title the agent chose"; `amp threads rename` ([threads](https://ampcode.com/docs/threads)) | | | Title bar / sidebar | — |
| Cursor | Chat title | **unverified** (closed source; only forum reports of auto titles from the first message and mid-chat retitling) | | | | | |
| Cline / Roo, Warp | — | **unverified** (no primary source found in time budget) | | | | | |

### Precedent for the "warm cache" approach

- Claude Code's `/recap` keeps the cached prefix intact and appends output rather than rewriting history ([prompt-caching](https://code.claude.com/docs/en/prompt-caching.md#running-%2Frecap)). Its prompt suggestions are the closest analogue to #128: "a short request to the model your session is using after Claude responds … reuses the conversation's prompt cache, so it is mostly cache reads plus a few output tokens", skipped near usage limits ([costs](https://code.claude.com/docs/en/costs.md#background-token-usage)). A fix note confirms background requests (compaction, `/recap`, prompt suggestions) are meant to hit the main cache ([changelog](https://github.com/anthropics/claude-code/blob/4b3e1552c570b952533d9cada2542a916bb60e3c/CHANGELOG.md): "missing the prompt cache on background requests (compaction, `/recap`, prompt suggestions)").
- A fork "inherits the parent's system prompt, tools, and conversation history exactly, so its first request reads the parent's cache" ([prompt-caching](https://code.claude.com/docs/en/prompt-caching.md#subagents-and-the-cache)).
- Everyone else (OpenCode, Codex, Gemini CLI, Continue) sends a fresh, bounded transcript to a small model. Zed sends the thread messages without the agent's system/tools, so it cannot share the main request's prefix (inference from [thread.rs:5473-5490](https://github.com/zed-industries/zed/blob/a3ce8d5e88e35697b2ba1cf9cb3c6816089b8281/crates/agent/src/thread.rs#L5473-L5490)).

### Pi ecosystem

Pi has no built-in auto title; `/name` / `--name` / `pi.setSessionName()` only (`PI/docs/sessions.md:32`, `PI/docs/extensions.md:1701-1707`). Official examples:

- `PI/examples/extensions/session-name.ts`: manual `setSessionName`/`getSessionName`.
- `PI/examples/extensions/summarize.ts`: serializes `getBranch()` text + tool calls into one user prompt, `modelRegistry.complete(openai/gpt-5.2, …, { reasoningEffort: "high", cacheRetention: "none", sessionId: uuidv7() })` — the cold, separate-model pattern.
- `PI/examples/extensions/handoff.ts`: `convertToLlm` + `serializeConversation`, `cacheRetention: "none"`, fresh `sessionId`.
- `PI/examples/extensions/titlebar-spinner.ts`: `ctx.ui.setTitle` on `agent_start` / `agent_settled`.

npm (`keywords:pi-package`, searched 2026-11-26 via [registry search](https://registry.npmjs.org/-/v1/search?text=keywords:pi-package%20recap)): >30 title/recap packages. Representative, source read from the tarballs:

| Package | Behavior | Model call |
|---|---|---|
| [pi-away@0.1.4](https://www.npmjs.com/package/pi-away) | One-line recap 3 min after a run (≥3 user turns), `/recap` | **Warm cache**: `streamSimple(ctx.model, normalizeContext({ messages: convertToLlm([...buildSessionProjection().messages, ask]) }), { reasoning: same level, maxTokens: 2000, sessionId: session id })`; no `disableContinuation` |
| [@tmustier/pi-session-recap@0.6.1](https://www.npmjs.com/package/@tmustier/pi-session-recap) | Away recap (focus reporting, idle fallback, on resume); saved as `session-recap` custom entry, reused on reopen while no newer message/compaction | Small model (`claude-haiku-5-5` default for Anthropic), `cacheRetention: "none"` |
| [@tylerho/pi-summaries@0.2.2](https://www.npmjs.com/package/@tylerho/pi-summaries) | Recap + next step per run on `agent_settled` (180 s delay), `summary-recap` entry; heuristic fallback (tool names + last text) on failure | Configured model; JSON `{recap, next}` |
| [@lanlance/pi-recap@0.3.0](https://www.npmjs.com/package/@lanlance/pi-recap) | One line: goal + current state, after 3 turns, "stays put when nothing changed" | `complete`, `cacheRetention: "none"` |
| [pi-session-topics@0.1.3](https://www.npmjs.com/package/pi-session-topics) | Topic (first message, `/topic`) + "Last 3" rolling summary chip | Explicit env list, else session model; never auto-picks |
| [pi-recap@0.8.21](https://www.npmjs.com/package/pi-recap) | Always-visible panel: auto goal (fast LLM) + last 4 turns, `/goal` override | Fast model, `/recap-model` |
| [pi-autoname@0.7.5](https://www.npmjs.com/package/pi-autoname) | Name after first pair, refine on settle, reconsider every 10 min, text-extraction fallback | `streamSimple` |
| [@eagle4302/pi-recap@0.1.1](https://www.npmjs.com/package/@eagle4302/pi-recap) | 2-3 line recap after every exchange, custom entry | Cheap model, `cacheRetention: "none"`, random `sessionId` |

Takeaway: the "Goal + Status after each run, stored as custom entry" design already exists in several forms; only pi-away uses the warm-cache replay.

---

## 2. Prompt-caching rules for a warm side call

### Anthropic ([prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching))

- Prefix order `tools → system → messages`; a change invalidates that level and everything after.
- A `cache_control` breakpoint writes exactly one entry at that block; reads look back up to 20 block positions for entries earlier requests wrote (runs of `tool_use`/`tool_result` count as one position).
- Invalidation table: tool definitions → all; `tool_choice` → messages only; adding/removing images → messages; thinking configuration (mode, `budget_tokens`) → messages, plus tools/system on some models; `output_config.effort` → messages (setting it to the model default equals omitting it); `speed` fast/standard → system + messages.
- `max_tokens` is not in the invalidation table. Pre-warming with `max_tokens: 0` writes entries that follow-ups with normal `max_tokens` read, but the doc requires "the same thinking configuration and `output_config.effort`" ([pre-warming](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#pre-warming-the-cache)). Exception (Pi source): on budget-based thinking models `budget_tokens` is derived from `max_tokens`, so changing `maxTokens` changes the thinking config (`PI-AI/dist/cache-warming.js`, `isCacheWarmingReplayable`).
- Thinking blocks: preserved (cache stays valid when new non-tool-result user content is appended) on Opus ≥4.5, Sonnet ≥4.6, Haiku 5.5, Fable/Mythos; on other models previous thinking blocks are stripped and following messages drop out of the cache. That happens to the next real user turn as well, so the side call behaves like a normal next turn.
- Minimum cacheable: 512 tokens (Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable/Mythos 5.x), 1,024 (Sonnet 5/4.x, Opus 4.8/4.x), 2,048 (Opus 4.7), 4,096 (Opus 4.5/4.6, Haiku 4.5). Shorter prompts are silently uncached.
- TTL 5 min default, 1 h opt-in; lifetime counts from request start; hits refresh at no extra cost.
- Price multipliers: 5 m write 1.25×, 1 h write 2×, read 0.1× (0.05× Opus 5.5 / Sonnet 5.5, 0.025× Fable/Mythos 5.1-5.2). `cache_creation_input_tokens` counts only the newly written span; `input_tokens` is after the last breakpoint.
- Max 4 explicit breakpoints.

**Is "identical tools + system + messages + one appended user message" a cache read?** Yes, if the earlier request wrote an entry within the lookback window and TTL, and thinking/effort/tool_choice/images/speed are unchanged. The new breakpoint lands on the appended message; the lookback finds the entry the last real request wrote (on its final user/tool-result block, `PI-AI/dist/api/anthropic-messages.js:1406-1430`). Only the final assistant reply + the summary prompt are billed as a write. The side call's own entry is not useful to the next real turn (different tail) but costs only the small tail.

### OpenAI ([prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching.md))

- Automatic; minimum 1,024 tokens for GPT-5.6+ (varies with settings for older models).
- GPT-5.6+: implicit breakpoint "at the end of the latest eligible message"; 30 m default lifetime written at 1.25×, 12 h at 2.5× (Responses API); reads 0.1× (0.05× for some GPT-6.x).
- Older models: no write charge; `prompt_cache_retention` `in_memory` (5-10 min, up to 1 h) or `24h`; default `24h` without ZDR, `in_memory` with ZDR.
- Routing: hash of initial tokens incl. tools; >15 req/min per cache may overflow to other machines. `prompt_cache_key` "important for optimizing cache hit rates" before GPT-5.6; on 5.6+ only for separate accounting.
- Settings that change the prefix: `model`, `tools`, `parallel_tool_calls`, `text.format`, `reasoning.effort`, `text.verbosity`, `context_management`. To disable tools without breaking the prefix, set `tool_choice: "none"` or `allowed_tools`. `max_output_tokens` is not listed.
- `previous_response_id` keeps history in the prefix; top-level `instructions` on GPT-6.2+ are appended after input and billed uncached every request.

### Google Gemini ([caching](https://aistudio.google.com/docs/caching), read via fetch summary)

- Implicit caching on by default for Gemini 2.5+; minimum 4,096 tokens (Gemini 4, 3.8/3.6 Flash) or 2,048 (2.5); savings passed on automatically; put shared content first and send similar requests close together; hits in `usage.total_cached_tokens`. Exact discount and TTL **unverified**.

### DeepSeek ([context caching](https://api-docs.deepseek.com/guides/kv_cache))

- Disk cache on by default; only full matches of stored prefix units hit; cleared "within a few hours to a few days"; best-effort; `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`. Prices **unverified** here.

### Answers

| Change in side call | Anthropic | OpenAI |
|---|---|---|
| Append one user message | Hit (lookback) | Hit (prefix) |
| `max_tokens` | No effect, except budget-based thinking where it sets `budget_tokens` | Not listed as affecting |
| Reasoning / effort | Invalidates messages (and maybe tools/system) | `reasoning.effort` changes the prefix |
| `tool_choice` | Invalidates messages | Safe (recommended way to disable tools) |
| Drop tools | Invalidates everything | Invalidates everything |
| Different model | Separate cache | Separate cache |

---

## 3. Pi 1.6.0 specifics

### Model calls from an extension

- `ctx.modelRegistry.streamSimple(model, context, options)` / `complete(...)` resolve configured providers and auth (`PI/docs/extensions.md:1224-1226`). They go straight to `modelRuntime` (`PI/dist/core/model-registry.js:74-78`); they do **not** run the agent's `onPayload` (`before_provider_request`) or its header transform, which are wired only into the agent's `streamFn` (`PI/dist/core/sdk.js:191-273`). They emit no agent events, so no recursion through `agent_start`/`agent_settled`, and they do not start Pi's cache warmer (only agent requests whose `sessionId` equals the session id do, `sdk.js:262-268`).
- Their usage is not written to the session (Pi's own warmer calls `sessionManager.appendUsage`, `PI/dist/core/cache-warmer.js`; the extension `sessionManager` is read-only, `extensions.md:1205`). Side-call cost is invisible to `/session` unless the extension records it.
- `StreamOptions` (`PI-AI/dist/types.d.ts:120-151`): `cacheRetention` (`"none" | "short" | "long"`, default `"short"`, or `PI_CACHE_RETENTION=long`), `sessionId` ("session-based caching … request routing"), `disableContinuation` ("Do not use or record server-side continuation state … Set this for replays such as cache warming"), `maxTokens`.
- How `sessionId` / `cacheRetention` map per API:
  - Anthropic: `cacheRetention` → `cache_control: {type:"ephemeral"}` (+ `ttl:"1h"` for `long` when supported), placed on the system block and on the last user/system message (`anthropic-messages.js:28-46,1076-1136,1406-1430`). With `cacheRetention: "none"` the `sessionId` is dropped (`:580-581`). With `supportsMessageThreads`, the `sessionId` keys server-side message-thread state that "each reply can be continued once"; a side call with the same `sessionId` and no `disableContinuation` would consume/replace it (`:165-330, :635`).
  - OpenAI Responses / Completions: `prompt_cache_key = sessionId` and `prompt_cache_retention` from `cacheRetention` (`openai-responses.js:263-264`, `openai-completions.js:567-570`); affinity headers `x-session-id` etc. when enabled.
  - OpenAI Codex: `prompt_cache_key: sessionId` and a per-session WebSocket continuation (`previous_response_id` delta) (`openai-codex-responses.js:422, 1159-1253`). `disableContinuation` is only read by the Anthropic adapter (grep of `PI-AI/dist/api`), so a same-`sessionId` side call on Codex overwrites the continuation baseline; the next real request then falls back to full input when bodies differ (`:1159-1181`). Correctness preserved; runtime effect **unverified**.

### Can a side call reproduce the agent's prefix?

- Pi 1.6 persists the prompt and tool loadout as `role: "system"` messages in the transcript; replaying them yields the current prompt and tools (`PI/docs/session-format.md:80-87`). Compaction stores a full `systemMessage` checkpoint (`:125-134`).
- `buildSessionProjection()` returns the model-visible messages after compaction and `context_edit`s (`session-format.md:225-248`). The Anthropic adapter reads the prompt and initial `toolsAdded` from the leading system message (`anthropic-messages.js:1076-1090`), so `convertToLlm(projection.messages)` carries system + tools. The in-progress branch `feat/session-panel` (`src/session-recap-runner.ts`) and pi-away rely on this.
- Differences from what the agent actually sent:
  1. Agent requests pass through `transformContext` → extension `context` handlers, then `context_with_system` (`sdk.js:278-283`, `extensions.md:815-844`). Any extension that filters/rewrites context makes the projection diverge.
  2. The agent uses `convertToLlmWithBlockImages` (images replaced with text when `blockImages` is on, `sdk.js:162-188`); plain `convertToLlm` does not.
  3. `before_provider_request` payload rewrites (`extensions.md:864-881`) are not applied to `modelRegistry` calls.
  4. Request options: the agent passes reasoning level, `thinkingBudgets`, transport, retries (`sdk.js:191-206, 284-288`). The side call must use the same model, thinking level and (on Anthropic budget models) the same `maxTokens`.
  - To capture the exact final request instead, a handler on `context_with_system` can snapshot `event.messages` (it is the full transcript incl. leading system message, `extensions.md:829-835`), but later-loaded extensions can still change it, and the final assistant reply must be appended from `agent_end`/projection.
- Pi's own compaction/branch summaries do **not** reuse the prefix: they serialize the conversation into a new prompt and force `cacheRetention: "none"` with the caller's routing id or a fresh `uuidv7()` ("Avoid cache writes for one-off summaries", `PI/dist/core/compaction/compaction.js:463-487`; `PI/docs/compaction.md:23`).
- Pi already keeps the main entry warm: `cacheWarming` default `"idle"` refreshes eligible caches during runs and up to 30 min idle when expected savings ≥ $0.05 (`PI/docs/settings.md:21-23`; `PI-AI/dist/cache-warming.js`). Its refresh replays the last request with `maxTokens: 1, disableContinuation: true, maxRetries: 0` and refuses Anthropic budget-thinking models (`getCacheWarmingRequestOptions`, `isCacheWarmingReplayable`) — the same constraints a summary side call has.

### Lifecycle and storage

- `agent_settled` is the final, notification-only idle signal; `agent_end` may be followed by retries/compaction/queued messages (`extensions.md:330-336, 663-695`). Work requested from settled handlers is deferred until all settled handlers finish.
- `pi.appendEntry(customType, data)` persists data that never enters LLM context; restore on `session_start` (`extensions.md:1683-1699`). Rebuild from `getBranch()`, not all entries (`extensions.md:2176`).
- `ctx.modelRegistry.isUsingOAuth(model)` tells subscription from API-key billing (used in `src/state.ts:293`).

---

## 4. Best practices

- **Format.** Titles: 3-5 words (OpenCode), 3-7 (Zed), 3-4 (Continue), ≤36 chars / <5 words (Codex), ≤80 chars one sentence (Gemini). Recaps: one line ≤400 chars (Claude Code), ≤40 words (pi-away). For a sidebar with ~30 columns: Goal ≤6 words, Status ≤12 words, no Markdown; request JSON or two labeled lines and truncate client-side (Codex uses a JSON schema with `maxLength`).
- **Prompt rules seen in sources.** Name, don't answer ("The message is something to name, not something to answer", OpenCode); keep identifiers/issue numbers verbatim (OpenCode, Codex); user's language (OpenCode, Codex, Claude Code changelog); preserve a trailing question to the user (OpenCode `summary`); prioritize the latest substantive request (Codex rename).
- **When to refresh.** After `agent_settled`, never mid-run (pi-summaries, maintainer proposal). Skip if the last run was aborted/errored (pi-away checks `stopReason === "stop"`), if the session has <3 user turns (Claude Code, pi-away), or if no new message entries since the last summary (pi-session-recap staleness rule). Cancel a pending call on `agent_start` and session switch. Claude Code delays recaps ≥3 min and requires an unfocused terminal; for a always-visible panel, run immediately after settle while the cache is warm, or debounce a few seconds to absorb queued follow-ups.
- **Heuristic fallback.** Maintainer's proposal (/goal → readable session name → hint; Status from in-progress todo → first meaningful sentence of the last reply) matches pi-summaries' fallback (tool names + final text). Keep it as the default and as the failure path.
- **Cost/privacy disclosure.** Claude Code documents background token use and lets users turn recap off ([costs](https://code.claude.com/docs/en/costs.md#background-token-usage)); pi-session-topics refuses to auto-pick a model ("no surprise spend"). Show which model wrote the line and its cost; same-model warm mode sends nothing to a new provider; a different model sends the transcript to that provider.
- **Billing state.** Claude Code skips recaps/prompt suggestions after replies billed to usage credits and near limits ([changelog](https://github.com/anthropics/claude-code/blob/4b3e1552c570b952533d9cada2542a916bb60e3c/CHANGELOG.md), [interactive-mode](https://code.claude.com/docs/en/interactive-mode.md#session-recap)).
- **Failure handling.** Best-effort, no retries (`maxRetries: 0`, as Pi's warmer), abort signal, one warning per cause, keep the previous value. Discard results if the session moved on while generating (OpenCode checks the title did not change; Claude Code fixed lost titles when a message arrived mid-generation).
- **Storage.** `pi.appendEntry("session-summary", { goal, status, model, mode, leafId, usage, ts })`; on `session_start` read the latest on the current branch; mark stale when message/compaction entries follow it. Manual `/goal` should win over generated goal (Claude Code: name > generated title; Codex: manual rename cancels pending generation).
- **No recursion.** Use `modelRegistry` (no agent events). Do not use `pi.sendMessage`/`sendUserMessage`. Ignore your own custom entries when deciding to refresh.

---

## 5. Implications for #128

### Recommendation

Build the maintainer's heuristic panel as the default, plus an **opt-in** "AI summary" mode with two strategies:

1. **`same-model` (default when opt-in).** After `agent_settled`, if the last run ended with `stopReason: "stop"`, ≥2-3 user turns exist, and new message entries landed since the last summary: replay `convertToLlm(buildSessionProjection().messages)` + one user message asking for `{"goal": "...", "status": "..."}` with:
   - same `ctx.model`, same thinking level (`pi.getThinkingLevel()`), no `maxTokens` override on Anthropic budget-thinking models (or skip warm mode there, mirroring `isCacheWarmingReplayable`);
   - `sessionId: ctx.sessionManager.getSessionId()` (needed for OpenAI `prompt_cache_key` routing and affinity headers), `disableContinuation: true` (Anthropic threads), `maxRetries: 0`, abort signal cancelled on `agent_start`/session switch;
   - default `cacheRetention` (short) — `"none"` would drop `sessionId` and cache markers (`anthropic-messages.js:580-581`).
   - Fall back to transcript mode when the projection may diverge: `blockImages` on, other extensions registered `context`/`context_with_system`/`before_provider_request` handlers (not detectable from the API — **unverified**; document as a caveat), or the provider is `openai-codex` (continuation overwrite).
2. **`small-model`.** User-chosen `provider/model` (no auto-pick), bounded transcript (first request + last N turns, ≤8k chars like OpenCode), `cacheRetention: "none"`, fresh `uuidv7()` routing id (Pi's own pattern for one-off summaries).

Defaults: off; refresh only after settle; skip trivial/aborted runs; show the model and last cost on the panel frame and state the cost/privacy trade-off in the setting description; `/goal` overrides the generated Goal; store as a custom entry and reuse it on `/resume` without a call; heuristic fallback on any failure.

### Cost per refresh (50k-token session, 150-token request, 100 output tokens, no reasoning tokens)

Prices: Anthropic from the [prompt-caching pricing table](https://platform.claude.com/docs/en/build-with-claude/prompt-caching#pricing); OpenAI standard short-context from [pricing](https://developers.openai.com/api/docs/pricing.md).

| Setup | Calculation | Cost |
|---|---|---|
| Sonnet 5.5, warm (read $0.10, 5 m write $2.50, out $10 /MTok) | 50,000×0.10 + 250×2.50 (reply tail + request written) + 100×10 | **≈ $0.0066** |
| Sonnet 5.5, cache expired (whole prefix written at $2.50) | 50,250×2.50 + 100×10 | ≈ $0.127 |
| Opus 5.5, warm (read $0.20, write $5, out $20) | 50,000×0.20 + 250×5 + 100×20 | **≈ $0.013** |
| Opus 5.5, cache expired | 50,250×5 + 100×20 | ≈ $0.253 |
| Haiku 5.5 small model, 8k-token transcript, no cache ($0.10 in / $0.50 out, ≤100k tier) | 8,000×0.10 + 100×0.50 | ≈ $0.0009 |
| GPT-5.6 terra, warm (cached $0.20, 30 m write $2.50, out $12) | 50,000×0.20 + 250×2.50 + 100×12 | **≈ $0.012** |
| GPT-5.6 terra, cache expired (written at $2.50) | 50,250×2.50 + 100×12 | ≈ $0.127 |
| GPT-5.6 luna small model, 8k transcript ($0.20 in / $1.20 out) | 8,000×0.20 + 100×1.20 | ≈ $0.0017 |

Notes:
- Warm mode is ~20× cheaper than a cold same-model call; a small model over a bounded transcript is cheaper still but sends the transcript to that model and sees less context.
- Reasoning dominates if the session runs high effort: 1,000 thinking tokens add $0.01 (Sonnet 5.5), $0.02 (Opus 5.5), $0.012 (GPT-5.6 terra). Effort cannot be lowered without breaking the cache (section 2), so warm mode inherits the session's thinking cost.
- Running immediately after `agent_settled` keeps the call inside the 5 m (Anthropic) / 30 m (GPT-5.6) window; Pi's idle cache warming increases the chance of a hit for later refreshes.
- At 40 refreshes/day: ≈ $0.26 (Sonnet 5.5 warm), ≈ $0.48 (GPT-5.6 terra warm), ≈ $0.04 (Haiku 5.5 small).
- Subscriptions (OAuth) spend plan usage instead of dollars; Claude Code skips background requests near limits or on usage credits — worth mirroring.

### Open points

- Detecting other extensions' context transforms is not possible through the documented API (**unverified**); document the limitation.
- Anthropic message threads (beta) and Codex WebSocket continuation behavior with a same-`sessionId` side call should be checked once at runtime with `showCacheMissNotices` / `before_provider_request` logging.
