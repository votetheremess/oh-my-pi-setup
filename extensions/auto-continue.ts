/**
 * Auto-continue: goes on by itself after the provider's safety check ends a reply.
 *
 * When the provider ends a reply with stop reason "refusal" (or "sensitive"),
 * omp 19.7.1 sends the same request again by itself, up to twice
 * (session/turn-recovery.ts: a new sample of a reply stopped in the middle,
 * then one try it would send at the model's lowest effort, which the model
 * guard keeps at the chat's own effort). When that fails too, the reply ends:
 * the only other built-in retry moves to another model, which
 * `retry.modelFallback: false` switches off here. An unattended chat then
 * sits idle until someone types. (omp 18.19.0 sent nothing again.)
 *
 * This add-on types for them. When a chat's reply ends that way, it sends the
 * message "continue", on the same model, and changes nothing else: no model,
 * no setting, no wording of the work. omp never keeps the refused reply in the
 * conversation, so the model sees the work up to the last finished step and
 * then "continue".
 *
 * The limit counts only "continue" messages that came close together. It sends
 * up to MAX_CONTINUES_CLOSE_TOGETHER of them; when the reply after the last one
 * ends the same way, the add-on stops and tells the user on screen (in
 * `omp -p`, on stderr). A "continue" that is followed by RESET_AFTER_MINUTES
 * minutes without another interrupted reply has worked, so the count starts
 * again at one: a long job that is interrupted now and then, hours apart, goes
 * on every time, and only interruptions in quick succession stop it. A reply
 * that ends any other way also starts the count again.
 *
 * Which chats: main chats always. Helper chats only when ALSO_IN_HELPERS is
 * true; then a helper goes on by itself in the same way, and the chat that
 * started it sees a failure only when the helper used up all its tries.
 * With it false, a helper whose reply is refused ends at once, and the chat
 * that started it gets "failed" with the refusal line as the helper's result.
 *
 * What omp does with the message: at the moment a reply ends the chat still
 * counts as busy, so omp queues "continue" and delivers it as the next
 * message with its own line in front ("User interjection during work: ...").
 * A message sent after waiting for the chat to be idle arrives bare, but then
 * `omp -p` has already exited, so the queue is used.
 *
 * omp features this depends on: `agent_end` carrying the refused assistant
 * message with `stopReason: "error"` and `stopDetails.type` (pi-ai,
 * providers/anthropic.ts, message_delta), and `pi.sendUserMessage` being
 * delivered when called from inside that handler. `agent_end` also comes
 * after every reply that omp then sends again itself; `auto_retry_start`
 * comes before that `agent_end`, and `auto_retry_end` before the last one
 * (seen in 19.7.1). So a reply that omp is still trying again
 * is left alone: a "continue" sent then was added to omp's own next try.
 *
 * For testing: AUTO_CONTINUE_HELPERS=1 sets ALSO_IN_HELPERS, and
 * AUTO_CONTINUE_RESET_SECONDS=<n> replaces the RESET_AFTER_MINUTES window.
 */

import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

/** How many "continue" are sent close together before the add-on stops and tells the user. */
const MAX_CONTINUES_CLOSE_TOGETHER = 3;
/** A "continue" followed by this long without another interrupted reply has worked: the count starts again. */
const RESET_AFTER_MINUTES = 15;
const RESET_AFTER_MS = (Number(process.env.AUTO_CONTINUE_RESET_SECONDS) || RESET_AFTER_MINUTES * 60) * 1000;
const WINDOW = RESET_AFTER_MS >= 60_000 ? `${Math.round(RESET_AFTER_MS / 60_000)} minutes` : `${RESET_AFTER_MS / 1000} seconds`;
/** Whether helper chats go on by themselves too. */
const ALSO_IN_HELPERS = process.env.AUTO_CONTINUE_HELPERS === "1";
const CONTINUE_MESSAGE = "continue";

export default function autoContinue(pi: ExtensionAPI) {
	pi.setLabel("Auto-continue");

	/** Per chat: how many "continue" were sent close together, and when the last one went out. */
	const closeTogether = new Map<string, { sent: number; lastAt: number }>();
	/** Chats in which omp has announced that it sends the failed request again by itself (omp 19). */
	const ompRetries = new Set<string>();

	pi.on("auto_retry_start", (_event, ctx) => {
		ompRetries.add(ctx.sessionManager.getSessionId());
	});
	pi.on("auto_retry_end", (_event, ctx) => {
		ompRetries.delete(ctx.sessionManager.getSessionId());
	});

	pi.on("agent_end", async (event, ctx) => {
		const helper = ctx.agent.kind !== "main";
		if (helper && !ALSO_IN_HELPERS) return;
		const chat = ctx.sessionManager.getSessionId();
		// omp is sending this request again itself; a "continue" now would be added to that try.
		if (ompRetries.has(chat)) return;
		const last = event.messages.findLast((message) => message.role === "assistant");
		const stop = last?.role === "assistant" && last.stopReason === "error" ? last.stopDetails : undefined;
		if (stop?.type !== "refusal" && stop?.type !== "sensitive") {
			closeTogether.delete(chat);
			return;
		}
		const what = stop.type === "sensitive" ? "flagged as sensitive" : stop.category ? `Refusal, ${stop.category}` : "Refusal";
		// A helper has no screen; the chat that started it gets the failure as the helper's result.
		const tell = (line: string, level: "info" | "warning") => {
			if (ctx.hasUI) ctx.ui.notify(line, level);
			else if (!helper && level === "warning") process.stderr.write(`${line}\n`);
		};

		const now = Date.now();
		const earlier = closeTogether.get(chat);
		// The last "continue" held for the whole window, so it worked: count from zero again.
		const sent = earlier && now - earlier.lastAt < RESET_AFTER_MS ? earlier.sent : 0;
		if (sent >= MAX_CONTINUES_CLOSE_TOGETHER) {
			closeTogether.delete(chat);
			tell(
				`Auto-continue: the provider's safety check ended the reply again (${what}) after ${sent} automatic "continue" less than ${WINDOW} apart. Nothing more was sent and no other model was tried. The work is where the last finished step left it; send a message to go on.`,
				"warning",
			);
			return;
		}

		closeTogether.set(chat, { sent: sent + 1, lastAt: now });
		tell(`Auto-continue: the provider's safety check ended the reply (${what}). Sending "continue" on the same model (${sent + 1} of ${MAX_CONTINUES_CLOSE_TOGETHER}).`, "info");
		// Not awaited: omp gives this handler 30 seconds, and the turn "continue" starts can run far longer.
		pi.sendUserMessage(CONTINUE_MESSAGE).catch((error) => {
			tell(`Auto-continue: "continue" was not delivered (${error instanceof Error ? error.message : String(error)}).`, "warning");
		});
	});
}
