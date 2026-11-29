Feature: pi-slate-tui-insights
Branch: feat/pi-slate-tui-insights
Created from: dev @ d4b76ad; rebased onto upstream/main @ 1f3645e

## Specs

S1. Source notes from the operator, quoted verbatim:
> "I've been building pi-slate for the past few months, a minimal TUI for Pi".
> "richer visuals with Kitty Graphics and a few statistics I personally care about".
> "without adding anything to the model's context".
> "I've also benchmarked it against native Pi to keep its rendering performance optimal for TUI."
> "I originally built this for myself to improve my everyday experience with Pi."
> "As much as I love its minimalism".
> "I don't always want to open a JSON file just to change a simple setting".
> "then I started adding few more things I care about".
> "Speed's my favorite stat to look at, gives me another reason to yell at GPT models."
> "Install: pi install npm:pi-slate".
> "Wider monorepo: https://github.com/GaganSD/coding-agent-toolkit".

S2. Goal, quoted verbatim:
> "Recupera le informazioni da pi-slate per implementarle in pi-atelier."
> "Valuta le estensioni del monorepo per dottev in questo host."
> "Implementa le idee che migliorano la TUI e mantengono il contesto del modello invariato."

S3. Sources, quoted verbatim:
> "https://github.com/GaganSD/coding-agent-toolkit/tree/main/pi-slate"
> "https://github.com/GaganSD/coding-agent-toolkit"

S4. Requirements, quoted verbatim:
> "Identifica funzioni TUI, statistiche, impostazioni e risultati benchmark di pi-slate."
> "Confronta le estensioni del monorepo con le estensioni già installate."
> "Installa o integra in dottev in questo host le estensioni del monorepo utili e non sovrapposte."
> "Verifica ogni modifica con comandi disponibili e test locali."
> "Mantieni l'esperienza minimale e il contesto del modello invariati."

S5. Output, quoted verbatim:
> "Restituisci un report breve."
> "Includi informazioni recuperate, modifiche implementate e file cambiati."
> "Includi estensioni valutate, installate, integrate e sovrapposizioni trovate."
> "Includi test eseguiti, comandi usati e elementi non verificati."

## Tasks

- T1 — S1, S2, S3 — Research pi-slate and the wider monorepo from primary sources; extract TUI features, statistics, settings, benchmarks, Kitty Graphics details, and installable extensions. Route: generalist explorer. Commit: none (research only).
- T2 — S4 — Audit this host's live dotenv configuration and installed extensions; identify overlaps and safe integration points. Route: read-only explorer. Commit: none (audit only).
- T3 — S1, S2, S4, S5 — Implement the smallest pi-atelier TUI improvements supported by the research, preserving minimalism and model context. Route: parent inline. Commits: b83f756, e4aec68, 536e312.
- T4 — S3, S4 — Install or integrate only useful, non-overlapping monorepo extensions in the correct host dotenv. Route: parent inline. Commit: none (no qualifying extension).
- T5 — S4, S5 — Update documentation and changelog, run focused checks, and report verified versus unverified items. Route: parent inline. Commits: b83f756, 3c4f9d1, cdfb69b, e4aec68, 536e312.

## Log

L1. User request verbatim:
> "procedi ma anceh da dover implemetare questi GitHub: https://github.com/GaganSD/coding-agent-toolkit/tree/main/pi-slate
>
> I've been building pi-slate for the past few months, a minimal TUI for Pi with richer visuals with Kitty Graphics and a few statistics I personally care about, without adding anything to the model's context.
>
> I've also benchmarked it against native Pi to keep its rendering performance optimal for TUI.
>
> I originally built this for myself to improve my everyday experience with Pi. As much as I love its minimalism, I don't always want to open a JSON file just to change a simple setting then I started adding few more things I care about. Speed's my favorite stat to look at, gives me another reason to yell at GPT models.
>
> Install: pi install npm:pi-slate
>
> Wider monorepo: https://github.com/GaganSD/coding-agent-toolkit poter recuperare le informazioni di P slate da poter poi implementare in P atelier che possono essere utili e capire se nel monorepo ci sono delle estensioni utili da poter installare, da poter integrare nel dottev in questo host, oppure quelle estensioni si sovrappongono a delle altre che abbiamo già installato"

L2. Primary-source research evidence, 2026-11-29: `GaganSD/coding-agent-toolkit@main@d12707cbaf126ffd27a6b48ae63b9a98fb30d3df`, MIT. `pi-slate` 0.4.2 exposes six owned surfaces, split sidebar, resizable/focused layout, tool cards, 63 themes, image preview with Kitty Graphics fallback, settings in `<agentDir>/pi-slate.json`, and speed/context/cache statistics. Installable monorepo packages are `npm:pi-slate`, `npm:@gagansd/pi-ask`, `npm:@gagansd/pi-web-search`, `npm:@gagansd/pi-subagents`, `npm:@gagansd/pi-automode`. `herdr-insights` is private Herdr app code, not a Pi extension. Published benchmark: 200×50 native vs Slate idle p95 5.1/7.4 ms, scroll CPU 1.56/2.30 s, busy p95 10.2/8.4 ms.

L3. Host audit evidence: live Pi configuration is `/root/.pi/agent`. No `/root/git/personale/**/dotenv` candidate is byte-identical to live; each is stale relative to runtime registrations. `npm:pi-atelier` owns footer/editor components, `npm:gentle-pi` still provides `gentle-shell.ts`, and installed tools already cover search, subagents, structured questions, TPS and safety. Installing pi-slate or the monorepo tool extensions would duplicate owned surfaces or installed capabilities; `pi-automode` also changes permission behavior. Decision: do not install or sync any monorepo extension in this task. No canonical dotenv owner was proven, so live-only config edits were avoided.

L4. Implemented TUI evidence: the existing `performance` segment already reports TTFT and TPS from UI-only `FooterState.performance`; no session entry or model-context field was added. The default editorial preset now includes `performance`; narrow rails still drop it through the existing responsive logic. README and Unreleased changelog were updated. Work unit committed as `b83f756` after rebasing onto upstream/main @ `1f3645e`; evidence commit `3c4f9d1`.

L5. Verification evidence: RED observed in `tests/config.test.ts` before the source edit, then GREEN after adding `performance` to the editorial template. After rebasing onto `upstream/main@1f3645e`, the focused suite passed 1074/1074 tests across 36 files. Full `npm test` ended with 3188/3189 tests passing; the remaining failures are the untouched `.worktrees/height-collapse-label/tests/split-pane.test.ts` `too-short`/`too-narrow` mismatch and the untouched `agents/gga-pi/init-repo.test.mjs` suite-discovery error. `npm run typecheck` still reports only the known `src/split-pane.ts(336,3)` `OverlayHandle` error; `npm run format:check` fails on the Biome 2.5.4 schema against CLI 2.6.4 and pre-existing import-order diagnostics. `npm run check:pack`, `check:audit`, `check:install`, and `git diff --check upstream/main...HEAD` passed. An isolated packed install loaded one extension in a fake TUI session and rendered `TTFT —  TPS —` at 160 columns.

L6. Delivery evidence: target policy required an issue before a non-trivial change. Opened issue #143 and PR #144 against `michaelmjhhhh/pi-atelier`; PR is OPEN with base `main` and head `darkrei08:feat/pi-slate-tui-insights`. No checks were reported by GitHub on the head branch. Manual interactive TUI validation was not run.
