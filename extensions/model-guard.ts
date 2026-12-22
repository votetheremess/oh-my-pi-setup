/**
 * Model guard: the check behind rule 1 of RULES.md, done by code instead of by the model.
 *
 * A main chat is expected to run on EXPECTED_MODEL at EXPECTED_EFFORT. When it
 * does, this add-on does nothing and adds nothing to the conversation. When it
 * does not, the user gets a choice with two answers:
 *
 *   - "Stop, so I can switch back" (preselected). The message that was about
 *     to be sent is dropped before any request goes to the provider, and omp
 *     hands the typed text back to the editor.
 *   - "Go on with this model for this conversation". The message goes through.
 *     The answer is saved in the session (a hidden "model-guard" entry), so the
 *     same model and effort are not asked about again in that conversation,
 *     also after a resume. The model is told once, by a hidden note, that the
 *     user chose this.
 *
 * No answer is a stop: Escape, a closed dialog, or ANSWER_SECONDS without a
 * choice. Where nobody can answer (`omp -p`, `--mode json`, `--mode rpc
 * --no-ui`) a mismatch is a stop too, with one line on stderr and, in print
 * mode, exit code EXIT_CODE_DROPPED. A script that is meant to run on another
 * model says so by setting MODEL_GUARD_MODEL (and MODEL_GUARD_EFFORT) for
 * that run.
 *
 * When it checks, and the omp feature each check depends on:
 *
 *   - session_start and session_switch (a chat starts, is resumed, or /new):
 *     the choice is shown at once, without holding anything. omp does not wait
 *     for this dialog, so it has no time limit.
 *   - before_agent_start (before every message reaches the provider): the one
 *     place that holds. omp awaits this handler and, when the handler calls
 *     ctx.abort() inside it, drops the message (agent-session.ts,
 *     #prepareAgentStart: the abort bumps the prompt generation, isCurrent()
 *     turns false, the prompt returns "not sent"). omp gives a handler 30
 *     seconds (EXTENSION_HANDLER_TIMEOUT_MS in runner.ts) and would send the
 *     message after that, which is why the wait here ends at ANSWER_SECONDS.
 *   - A model or effort changed by hand (/model, Ctrl+P, Shift+Tab) fires no
 *     event an add-on can hear. It is caught at the next message. A change made
 *     while a reply is running is not stopped; see "Limits".
 *   - before_provider_request (every request, in main chats and in helpers):
 *     a request that omp sends again after a failed one (it announces each
 *     such try with auto_retry_start) and that carries another effort than
 *     the chat's request before it, while the chat's own effort has not
 *     changed, goes out with the reasoning settings of that request before
 *     it. omp 19.5.0 and later sends such a request by itself: when the
 *     provider's safety check has ended a reply twice in a row during
 *     thinking, it tries once more at the model's lowest effort
 *     (session/turn-recovery.ts, "using lower effort on one request"; the
 *     agent's getReasoning hands that effort to one request; read in 19.7.1).
 *     No setting turns that off, and rule 1 allows another effort only on the
 *     user's word. A handler's return value
 *     replaces the request's body (extensions/runner.ts,
 *     emitBeforeProviderRequest). The user sees one warning line, and the
 *     session gets a hidden "model-guard-effort" entry. The conversation may
 *     have grown between the two requests (a message typed meanwhile is
 *     delivered with the new try), so the two are matched by model and number
 *     of tools, not by their messages.
 *
 * Limits (read in omp 18.19.0; the handler limit, the drop on abort and the
 * request hook read again in 19.7.1):
 *
 *   - The question is put in main chats only. Helper sessions have no screen
 *     (their dialogs answer "nothing" at once), so nothing is asked inside
 *     them; RULES.md keeps the sentence for helpers. The check of each
 *     request's effort runs in helpers too.
 *   - A process started without add-ons (`omp -p --no-extensions`, or with
 *     `--no-tools`, which loads none) is not checked at all.
 *   - Requests omp makes on its own for a main chat (titles, compaction,
 *     commit messages) use the model roles in config.yml and are not checked.
 *   - A model changed in the middle of a running reply keeps running until
 *     that reply ends; the question comes with the next message.
 *
 * Environment: MODEL_GUARD_MODEL and MODEL_GUARD_EFFORT replace the two
 * expected values (for a scripted run on another model, and for testing);
 * MODEL_GUARD_ANSWER_SECONDS shortens the wait (testing).
 */

import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";

const EXPECTED_MODEL = process.env.MODEL_GUARD_MODEL || "anthropic/claude-opus-5-6";
const EXPECTED_EFFORT = process.env.MODEL_GUARD_EFFORT || "xhigh";
/** How long a held message waits for the choice. Must stay under omp's 30 s handler limit. */
const ANSWER_SECONDS = Math.min(Number(process.env.MODEL_GUARD_ANSWER_SECONDS) || 25, 28);

const STOP = "Stop, so I can switch back";
const GO_ON = "Go on with this model for this conversation";
/** Session entry that records a "go on" (not sent to the model). */
const APPROVAL_TYPE = "model-guard";
/** Hidden message that tells the model the user chose to go on. */
const NOTE_TYPE = "model-guard-note";
const STATUS_KEY = "model-guard";
/** Session entry that records a request kept at the chat's effort (not sent to the model). */
const EFFORT_KEPT_TYPE = "model-guard-effort";
/** Exit code of `omp -p` when the guard dropped the message (omp itself would exit 0 with no output). */
const EXIT_CODE_DROPPED = 4;

interface Running {
	model: string;
	effort: string;
}

/** The reasoning settings a chat's last request carried, and the chat's effort at that moment. */
interface Sent {
	level: string;
	effort: unknown;
	thinking: unknown;
	maxTokens: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export default function modelGuard(pi: ExtensionAPI) {
	pi.setLabel("Model guard");

	/** "Go on" answers given in this process, as "<session id> <model> <effort>". */
	const approvedHere = new Set<string>();
	/** The open dialog per session, so a second check joins it instead of opening another. */
	const open = new Map<string, Promise<boolean>>();

	function running(ctx: ExtensionContext): Running {
		return {
			model: `${ctx.model?.provider}/${ctx.model?.id}`,
			effort: pi.getThinkingLevel() ?? "none",
		};
	}

	function asExpected(now: Running): boolean {
		return now.model === EXPECTED_MODEL && now.effort === EXPECTED_EFFORT;
	}

	function approved(ctx: ExtensionContext, now: Running): boolean {
		const sessionId = ctx.sessionManager.getSessionId();
		if (approvedHere.has(`${sessionId} ${now.model} ${now.effort}`)) return true;
		const entries = ctx.sessionManager.getBranch() as Array<{ type: string; customType?: string; data?: Partial<Running> }>;
		return entries.some(
			(entry) =>
				entry.type === "custom" &&
				entry.customType === APPROVAL_TYPE &&
				entry.data?.model === now.model &&
				entry.data?.effort === now.effort,
		);
	}

	/** True when the note for this model and effort is in the conversation since the last compaction or reset. */
	function noteIsLive(ctx: ExtensionContext, now: Running): boolean {
		const branch = ctx.sessionManager.getBranch() as Array<{ type: string; customType?: string; details?: Partial<Running> }>;
		for (let i = branch.length - 1; i >= 0; i--) {
			const entry = branch[i]!;
			if (entry.type === "compaction" || entry.type === "reset_boundary") return false;
			if (entry.type === "custom_message" && entry.customType === NOTE_TYPE) {
				return entry.details?.model === now.model && entry.details?.effort === now.effort;
			}
		}
		return false;
	}

	function describe(now: Running): string {
		return `this chat is on ${now.model} (effort ${now.effort}), not on ${EXPECTED_MODEL} (effort ${EXPECTED_EFFORT})`;
	}

	/** Shows the choice (one dialog per session at a time). Resolves true only for "go on". */
	function ask(ctx: ExtensionContext, now: Running, timeoutMs?: number): Promise<boolean> {
		const sessionId = ctx.sessionManager.getSessionId();
		const pending = open.get(sessionId);
		if (pending) return pending;
		const dialog = (async () => {
			try {
				const answer = await ctx.ui.select(
					`Model guard: ${describe(now)}`,
					[
						{ label: STOP, description: "Nothing is sent. Switch with /model or /effort, then send your message again." },
						{ label: GO_ON, description: "Not asked again for this model and effort in this conversation." },
					],
					{ initialIndex: 0, timeout: timeoutMs },
				);
				if (answer !== GO_ON) return false;
				approvedHere.add(`${sessionId} ${now.model} ${now.effort}`);
				pi.appendEntry(APPROVAL_TYPE, now);
				return true;
			} catch {
				return false;
			} finally {
				open.delete(sessionId);
			}
		})();
		open.set(sessionId, dialog);
		return dialog;
	}

	function showStatus(ctx: ExtensionContext, text: string | undefined): void {
		if (ctx.hasUI) ctx.ui.setStatus(STATUS_KEY, text);
	}

	/** A chat started, was resumed or was replaced: show the choice right away, holding nothing. */
	async function checkAtStart(ctx: ExtensionContext): Promise<void> {
		if (ctx.agent.kind !== "main" || !ctx.hasUI || !ctx.model) return;
		const now = running(ctx);
		if (asExpected(now) || approved(ctx, now)) return showStatus(ctx, undefined);
		showStatus(ctx, `Model guard: ${now.model} ${now.effort}`);
		void ask(ctx, now).then((goOn) => {
			if (!goOn) ctx.ui.notify(`Model guard: stopped, ${describe(now)}. You are asked again with your next message.`, "warning");
		});
	}

	pi.on("session_start", async (_event, ctx) => checkAtStart(ctx));
	pi.on("session_switch", async (_event, ctx) => checkAtStart(ctx));

	pi.on("before_agent_start", async (event, ctx) => {
		// With no model selected omp refuses the message itself, so there is nothing to guard.
		if (ctx.agent.kind !== "main" || event.reason !== "prompt" || !ctx.model) return;
		const now = running(ctx);
		if (asExpected(now)) return showStatus(ctx, undefined);
		showStatus(ctx, `Model guard: ${now.model} ${now.effort}`);

		if (!approved(ctx, now)) {
			let goOn = false;
			if (ctx.hasUI) {
				const limit = ANSWER_SECONDS * 1000;
				// The dialog opened when the chat started has no time limit, so the wait is bounded here as well.
				const timeUp = Promise.withResolvers<boolean>();
				const timer = setTimeout(() => timeUp.resolve(false), limit);
				goOn = await Promise.race([ask(ctx, now, limit), timeUp.promise]);
				clearTimeout(timer);
			}
			if (!goOn) {
				ctx.abort();
				const line = `Model guard: nothing was sent, ${describe(now)}.`;
				// On screen, omp redraws the conversation while it hands the typed text back, which would wipe a notice shown now.
				if (ctx.hasUI) ctx.setTimeout(() => ctx.ui.notify(`${line} Switch back, or send your message again and choose to go on.`, "warning"), 400);
				else {
					process.stderr.write(`${line} Nobody can be asked in this mode, so the message was dropped.\n`);
					// omp ends such a run with exit code 0 and no output; a script must be able to tell that nothing ran.
					process.once("exit", () => {
						process.exitCode = EXIT_CODE_DROPPED;
					});
				}
				return;
			}
		}

		if (noteIsLive(ctx, now)) return;
		return {
			message: {
				customType: NOTE_TYPE,
				display: false,
				content: `<system-reminder>\nModel guard: ${describe(now)}. The user was asked and chose to go on with it for this conversation.\n</system-reminder>`,
				details: now,
			},
		};
	});

	/** Per session and kind of request (model and number of tools): what the last such request carried. */
	const lastSent = new Map<string, Sent>();
	/** Sessions in which omp has announced that it sends a failed request again, until that request goes out. */
	const retryAnnounced = new Set<string>();

	pi.on("auto_retry_start", (_event, ctx) => {
		retryAnnounced.add(ctx.sessionManager.getSessionId());
	});
	pi.on("auto_retry_end", (_event, ctx) => {
		retryAnnounced.delete(ctx.sessionManager.getSessionId());
	});

	pi.on("before_provider_request", (event, ctx) => {
		const payload = event.payload;
		if (!isRecord(payload) || !Array.isArray(payload.messages)) return;
		const sessionId = ctx.sessionManager.getSessionId();
		const kind = `${sessionId} ${String(payload.model)} ${Array.isArray(payload.tools) ? payload.tools.length : 0}`;
		const outputConfig = isRecord(payload.output_config) ? payload.output_config : undefined;
		const now: Sent = {
			level: pi.getThinkingLevel() ?? "none",
			effort: outputConfig?.effort,
			thinking: payload.thinking,
			maxTokens: payload.max_tokens,
		};
		const before = lastSent.get(kind);
		// A request of a kind not seen before is not the chat's own next try (a title, a summary): it leaves the announcement standing.
		const isRetry = before !== undefined && retryAnnounced.delete(sessionId);
		if (!isRetry || before.level !== now.level || before.effort === undefined || before.effort === now.effort) {
			lastSent.set(kind, now);
			// Undefined is required: returning anything would replace the request's body.
			return;
		}
		const line = `Model guard: omp was about to send a request again at effort ${String(now.effort ?? "none")}; it goes out at effort ${String(before.effort)}, like the request before it.`;
		if (ctx.hasUI) ctx.ui.notify(line, "warning");
		else process.stderr.write(`${line}\n`);
		pi.appendEntry(EFFORT_KEPT_TYPE, { from: now.effort ?? null, kept: before.effort });
		return {
			...payload,
			output_config: { ...outputConfig, effort: before.effort },
			thinking: before.thinking,
			max_tokens: before.maxTokens,
		};
	});
}
