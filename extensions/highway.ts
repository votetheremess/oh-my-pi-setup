/**
 * Highway: OMP-native continuity for long-running projects.
 *
 * A project's highway (HIGHWAY.md) is a short state file: objective, current
 * state, decisions, next steps, gotchas, pointers. History goes to LOG.md
 * beside it and is never injected. This extension keeps the highway in the
 * main agent's context at every boundary where context is lost:
 *
 *   - before_agent_start: before every prompt (including the synthetic
 *     "plan approved" prompt), make sure the current highway is present in
 *     the live context. "Live" means after the latest compaction or reset
 *     boundary of the active branch. This one rule covers launch, resume,
 *     /new, /clear, plan "Approve and execute", and compaction that happened
 *     while idle. A highway already present after the boundary is not
 *     re-injected, except once per process when the file changed since
 *     (for example after a long break).
 *   - session_compact while the agent is running (mid-turn compaction):
 *     inject with deliverAs "aside", so the highway arrives at the next step
 *     boundary instead of waiting for the user's next message.
 *   - auto_compaction_start + session_before_compact: refresh exactly once,
 *     right before automatic compaction. When omp starts an automatic
 *     compaction because the context reached the trigger ("threshold"), the
 *     first attempt is cancelled and the agent is asked to refresh the
 *     highway now (deliverAs "aside": the next step boundary when running, a
 *     new turn when idle). omp tries again at its next check; once
 *     HIGHWAY.md has changed the attempt goes through, unless its "Decisions"
 *     then holds two lines on one subject (`- **Subject** ...`): the agent is
 *     told which at once, so an order that was replaced never stays beside the
 *     new one. If the agent has not refreshed by the time the context has grown
 *     ASK_AGAIN_TOKENS past the first attempt, it is asked once more and the
 *     user is warned on screen; the hold then stays until the highway is
 *     refreshed, with no limit. Never held: overflow, idle and other
 *     automatic reasons, manual /compact, and plan "Approve and compact
 *     context" (a cancel there stops the plan).
 *     When one of those compacts while a hold is unrefreshed, the user is
 *     warned and the next highway copy says the highway is behind.
 *     A new hold also needs new conversation since the last compaction
 *     (REARM_WINDOW_SHARE of the window), so a compaction that leaves the
 *     context above the trigger cannot turn into a refresh-compact loop.
 *     omp waits at most 30 s for this handler, so the refresh itself cannot
 *     run inside it; holding one attempt lets the agent do it with its full
 *     context. Before every compaction that goes ahead, a deterministic stamp
 *     (time, context size, git HEAD, dirty files) is written at the bottom of
 *     HIGHWAY.md. omp skips background (speculative) compaction while any
 *     add-on listens to session_before_compact, so every automatic
 *     compaction of new conversation passes through here.
 *   - Compactions that lose text: snapcompact keeps old text as pictures
 *     until its archive is full, then drops the oldest. From the first such
 *     compaction since the last /handoff the status label says "/handoff
 *     advised"; at that one and at every tenth after it (ADVISE_EVERY) the
 *     user gets a notice and the next highway copy asks the agent to say so
 *     in its report. Nothing is handed off by itself: the user decides.
 *   - Status line: a "Highway" label with a Nerd Font highway icon
 *     (ctx.ui.setStatus, key "highway") while the add-on runs in a project
 *     that has a highway, "Highway: waiting for refresh" or "Highway: on hold
 *     until refreshed" during a hold, "Highway: /handoff advised" once old
 *     text drops out. omp draws it inside the bar, in the
 *     bar's own colors, only where statusLine lists the built-in "status"
 *     segment (needs statusLine.preset: custom); statusLine.showHookStatus:
 *     false stops a second copy printing under the bar. omp strips color codes
 *     from add-on statuses, so the icon is the only styling the add-on chooses.
 *     A project with a highway but no label means the add-on is not running.
 *     RULES.md backs this up: the agent reports a highway that did not arrive.
 *
 * Every injected copy names the highway file, its LOG.md, this session's
 * transcript, the previous session's transcript after a session switch (the
 * planning conversation after a plan approval), and the transcript folder,
 * so the agent can look up exact wording when it matters. Copies also carry
 * maintenance notes when the file is over budget, stale, or holds two lines
 * on one subject in "Decisions".
 *
 * Only the main interactive session is served: every handler is gated on
 * ctx.hasUI, which is false for subagents and print/headless runs.
 *
 * Storage: <agent dir>/highways/<slug>/HIGHWAY.md where <agent dir> is the
 * folder above this extension's folder (~/.omp/agent for the live install)
 * and <slug> is the project folder with "/" replaced by "-". The project
 * folder is the git top level of the working directory, falling back to the
 * working directory itself, so chats started in a subfolder find the same
 * highway. For testing: HIGHWAY_ROOT uses another highways folder and
 * HIGHWAY_ASK_AGAIN_TOKENS changes when the second request goes out.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

const AGENT_DIR = path.resolve(import.meta.dir, "..");
const HIGHWAY_ROOT = process.env.HIGHWAY_ROOT || path.join(AGENT_DIR, "highways");
/** How far the context may grow past the first held attempt before the agent is asked again and the user warned. */
const ASK_AGAIN_TOKENS = Number(process.env.HIGHWAY_ASK_AGAIN_TOKENS) || 25_000;
/**
 * A new hold needs at least this much new conversation (as a share of the
 * context window) since the last compaction. Without it, a compaction that
 * leaves the context above the trigger would ask for a refresh, compact, ask
 * again, and loop (seen in testing with a trigger below the post-compaction
 * size).
 */
const REARM_WINDOW_SHARE = 0.1;

/** Size budget for HIGHWAY.md. Over it, injected copies ask for a trim. */
const BUDGET_BYTES = 50_000;
/** An in-progress highway untouched this long is flagged as possibly stale. */
const STALE_DAYS = 14;
/** Once compactions drop old text, the user is told at the first of them and again at every this many. */
const ADVISE_EVERY = 10;
const REFRESH_TYPE = "highway-refresh";
const STATUS_KEY = "highway";
/** Nerd Font md-highway (U+F05F7), the same icon range omp's own "nerd" symbols use. */
const STATUS_ICON = "\u{f05f7}";

const RESUME_TYPE = "highway-resume";
const STAMP_HEADING = "## Pre-compaction stamp (auto)";

interface Highway {
	file: string;
	content: string;
	hash: string;
	mtimeMs: number;
	status: string | undefined;
	updated: string | undefined;
}

function slugFor(dir: string): string {
	return dir.replace(/\//g, "-") || "root";
}

function parseFrontmatter(content: string): Record<string, string> {
	const match = content.match(/^---\n([\s\S]*?)\n---/);
	if (!match?.[1]) return {};
	const out: Record<string, string> = {};
	for (const line of match[1].split("\n")) {
		const idx = line.indexOf(":");
		if (idx === -1) continue;
		out[line.slice(0, idx).trim()] = line.slice(idx + 1).replace(/\s+#.*$/, "").trim();
	}
	return out;
}

function readHighwayFile(file: string): Highway | undefined {
	try {
		const content = fs.readFileSync(file, "utf-8");
		const stat = fs.statSync(file);
		const fm = parseFrontmatter(content);
		return {
			file,
			content,
			hash: crypto.createHash("sha256").update(content).digest("hex").slice(0, 16),
			mtimeMs: stat.mtimeMs,
			status: fm.status,
			updated: fm.updated,
		};
	} catch {
		return undefined;
	}
}

/**
 * Remove (or replace) the machine-written stamp section. It is always the
 * last section, so cutting from its heading to the end is safe.
 */
function upsertStamp(content: string, stampBody: string): string {
	const idx = content.indexOf(STAMP_HEADING);
	const base = (idx === -1 ? content : content.slice(0, idx)).trimEnd();
	return (
		`${base}\n\n${STAMP_HEADING}\n` +
		`<!-- machine-written by the highway extension before each compaction; delete freely, never hand-maintain -->\n` +
		`${stampBody}\n`
	);
}

/** Hash of the highway without the machine-written stamp, so a stamp never counts as a refresh. */
function bodyHash(content: string): string {
	const idx = content.indexOf(STAMP_HEADING);
	const body = (idx === -1 ? content : content.slice(0, idx)).trimEnd();
	return crypto.createHash("sha256").update(body).digest("hex").slice(0, 16);
}

/**
 * Subjects with more than one line in the highway's "Decisions" (`- **Subject** ...`, its `###` parts taken together).
 * Lines without a bold subject are not looked at.
 */
function decisionClashes(content: string): string[] {
	const section = content.match(/^## Decisions\b[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1] ?? "";
	const lines = new Map<string, string[]>();
	for (const [, subject = ""] of section.matchAll(/^- \*\*(.+?)\*\*/gm)) {
		const key = subject.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
		if (key) lines.set(key, [...(lines.get(key) ?? []), subject]);
	}
	return [...lines.values()].filter((same) => same.length > 1).map((same) => same[0]!);
}

function clashNote(clashes: string[]): string {
	return (
		`"Decisions" holds more than one line on: ${clashes.join("; ")}. Keep one line a subject, the order in force ` +
		`(check which one in the user's own words), and move the replaced line to LOG.md.`
	);
}

/** True for a compaction whose picture archive was full, so that old text dropped out. */
function droppedText(entry: { preserveData?: Record<string, unknown> }): boolean {
	const archive = entry.preserveData?.snapcompact as { truncatedChars?: number } | undefined;
	return (archive?.truncatedChars ?? 0) > 0;
}

/** Maintenance notes shown to the agent with the highway, empty when healthy. */
function maintenanceNotes(highway: Highway): string[] {
	const notes: string[] = [];
	const bytes = Buffer.byteLength(highway.content);
	if (bytes > BUDGET_BYTES) {
		notes.push(
			`The highway is ${Math.round(bytes / 1000)} KB, over its ${BUDGET_BYTES / 1000} KB budget. At the next refresh, ` +
				`move history and finished items to LOG.md and keep only current state (skill://highway).`,
		);
	}
	const ageDays = (Date.now() - highway.mtimeMs) / 86_400_000;
	if (highway.status === "in_progress" && ageDays > STALE_DAYS) {
		notes.push(
			`The highway has not changed in ${Math.floor(ageDays)} days. Confirm it is still current before relying on it.`,
		);
	}
	const updatedMs = highway.updated ? Date.parse(highway.updated) : Number.NaN;
	if (Number.isFinite(updatedMs) && highway.mtimeMs - updatedMs > 6 * 3_600_000) {
		notes.push("Its `updated` field is older than the file itself; set it at the next refresh.");
	}
	const next = highway.content.match(/^## Next steps\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1] ?? "";
	const logLike = next
		.split("\n")
		.filter((l) => /^\s*(?:\d+[a-z]?\.|-)\s+(?:\*\*)?(?:\d{4}-\d{2}-\d{2}|[A-Z][A-Z ]{3,}(?:DONE|APPLIED|ANSWERS))/.test(l));
	if (logLike.length > 0) {
		notes.push(
			`${logLike.length} "Next steps" item(s) read like dated log entries. Next steps hold only actions still to do; move the rest to LOG.md.`,
		);
	}
	const clashes = decisionClashes(highway.content);
	if (clashes.length > 0) notes.push(clashNote(clashes));
	return notes;
}

export default function highwayExtension(pi: ExtensionAPI) {
	pi.setLabel("Highway");

	/** Resolved highway file per working directory. */
	const fileForCwd = new Map<string, string>();
	/** Sessions that already received a highway copy from this process. */
	const servedSessions = new Set<string>();
	/** Previous transcript for the current session, set on session_switch. */
	let previousSessionFile: string | undefined;
	/** Compaction entry that already received an "aside" copy. */
	let asideForBoundary: string | undefined;
	/** Reason of the automatic compaction now being decided; undefined for manual and plan compactions. */
	let autoReason: string | undefined;
	/** An automatic compaction held for a refresh: context size then, the highway body it must differ from, whether the second request went out, and the last rewrite refused for a clash. */
	let hold: { tokens: number; baseline: string; askedAgain: boolean; refused?: string } | undefined;
	/** A compaction went ahead while a hold was unrefreshed: the next highway copy says the highway is behind. */
	let behind = false;
	/** The next highway copy asks the agent to advise a /handoff, unless one came first. */
	let adviseHandoff = false;
	/** Context size at the first model response after the last compaction; "pending" until that response arrives. */
	let afterCompaction: number | "pending" | undefined;

	async function highwayFile(cwd: string): Promise<string> {
		const cached = fileForCwd.get(cwd);
		if (cached) return cached;
		const byCwd = path.join(HIGHWAY_ROOT, slugFor(cwd), "HIGHWAY.md");
		let file = byCwd;
		try {
			const top = await pi.exec("git", ["rev-parse", "--show-toplevel"], { cwd, timeout: 3000 });
			const root = top.code === 0 ? top.stdout.trim() : "";
			if (root && root !== cwd) {
				const byRoot = path.join(HIGHWAY_ROOT, slugFor(root), "HIGHWAY.md");
				if (fs.existsSync(byRoot) || !fs.existsSync(byCwd)) file = byRoot;
			}
		} catch {
			// not a git repo: keep the cwd-based file
		}
		fileForCwd.set(cwd, file);
		return file;
	}

	async function loadHighway(cwd: string): Promise<Highway | undefined> {
		const highway = readHighwayFile(await highwayFile(cwd));
		if (!highway || highway.status === "done") return undefined;
		return highway;
	}

	/**
	 * Status-line label. Shown whenever this add-on runs in a project that has
	 * a highway, so a missing label in such a project means the add-on is not
	 * running. During a hold it says compaction is waiting for the refresh.
	 */
	async function updateStatus(ctx: {
		hasUI: boolean;
		cwd: string;
		ui: { setStatus(key: string, text: string | undefined): void };
		sessionManager: ExtensionContextLike;
	}): Promise<void> {
		if (!ctx.hasUI) return;
		let text: string | undefined;
		if (await loadHighway(ctx.cwd)) {
			let label = lossyCompactions(ctx) > 0 ? "Highway: /handoff advised" : "Highway";
			if (hold) label = hold.askedAgain ? "Highway: on hold until refreshed" : "Highway: waiting for refresh";
			text = `${STATUS_ICON} ${label}`;
		}
		ctx.ui.setStatus(STATUS_KEY, text);
	}

	pi.on("session_start", async (_event, ctx) => {
		await updateStatus(ctx);
	});

	function render(highway: Highway, reason: string, ctx: { sessionManager: ExtensionContextLike }): string {
		const sessionFile = ctx.sessionManager.getSessionFile();
		const sessionDir = ctx.sessionManager.getSessionDir();
		const lines = [
			`<system-reminder>`,
			`${reason} This is the project highway: the continuity state for this project. Treat it as prior state and check its claims against the repo before acting on them.`,
			`- Highway: ${highway.file} (history log, not loaded: ${path.join(path.dirname(highway.file), "LOG.md")})`,
		];
		if (behind) {
			behind = false;
			lines.push(
				`- This highway was NOT refreshed before the last compaction, so it may be behind. Before other work, refresh it with skill://highway, using the transcripts named here for what happened since its \`updated\` time.`,
			);
		}
		if (adviseHandoff) {
			adviseHandoff = false;
			const lossy = lossyCompactions(ctx);
			if (lossy > 0) {
				lines.push(
					`- Compactions have started to drop this chat's oldest text (${lossy} since the last /handoff did). Tell the user in your next report that a /handoff makes sense now; it is their decision, and the work goes on either way.`,
				);
			}
		}
		if (sessionFile) lines.push(`- This session's transcript: ${sessionFile}`);
		if (previousSessionFile) {
			lines.push(
				`- Previous session's transcript (the planning conversation if a plan was just approved): ${previousSessionFile}`,
			);
		}
		if (sessionDir) {
			lines.push(
				`- Earlier transcripts for this project: ${sessionDir}. Search them when exact wording or an earlier decision matters.`,
			);
		}
		const notes = maintenanceNotes(highway);
		if (notes.length > 0) lines.push("", "Maintenance notes:", ...notes.map((n) => `- ${n}`));
		lines.push("", highway.content.trimEnd(), `</system-reminder>`);
		return lines.join("\n");
	}

	/** Compactions since the last /handoff or reset, on the active branch, whose full picture archive dropped old text. */
	function lossyCompactions(ctx: { sessionManager: ExtensionContextLike }): number {
		const branch = ctx.sessionManager.getBranch() as Array<{
			type: string;
			method?: string;
			preserveData?: Record<string, unknown>;
		}>;
		let count = 0;
		for (let i = branch.length - 1; i >= 0; i--) {
			const entry = branch[i]!;
			if (entry.type === "reset_boundary" || (entry.type === "compaction" && entry.method === "handoff")) break;
			if (entry.type === "compaction" && droppedText(entry)) count++;
		}
		return count;
	}

	/** Latest boundary entry (compaction or reset) on the active branch, and the custom messages after it. */
	function liveCopies(ctx: { sessionManager: ExtensionContextLike }): { boundaryId?: string; hashes: string[] } {
		const branch = ctx.sessionManager.getBranch() as Array<{
			type: string;
			id?: string;
			customType?: string;
			details?: { hash?: string };
		}>;
		const hashes: string[] = [];
		for (let i = branch.length - 1; i >= 0; i--) {
			const entry = branch[i]!;
			if (entry.type === "compaction" || entry.type === "reset_boundary") {
				return { boundaryId: entry.id, hashes };
			}
			if (entry.type === "custom_message" && entry.customType === RESUME_TYPE) {
				hashes.push(entry.details?.hash ?? "");
			}
		}
		return { hashes };
	}

	/**
	 * True when the newest conversation message is a tool result: the agent is
	 * mid-reply and will take another step. Hidden "custom" messages are
	 * skipped: omp appends its own (for example the eval-state reminder) right
	 * after a compaction, before session_compact fires.
	 */
	function endsWithToolResult(ctx: { sessionManager: ExtensionContextLike }): boolean {
		const branch = ctx.sessionManager.getBranch() as Array<{ type: string; message?: { role?: string } }>;
		for (let i = branch.length - 1; i >= 0; i--) {
			const entry = branch[i]!;
			if (entry.type !== "message") continue;
			const role = entry.message?.role;
			if (role === "toolResult") return true;
			if (role === "user" || role === "assistant") return false;
		}
		return false;
	}

	pi.on("session_switch", async (event, ctx) => {
		previousSessionFile = event.previousSessionFile;
		asideForBoundary = undefined;
		autoReason = undefined;
		hold = undefined;
		afterCompaction = undefined;
		adviseHandoff = false;
		await updateStatus(ctx);
	});

	pi.on("before_agent_start", async (event, ctx) => {
		if (!ctx.hasUI) return;
		await updateStatus(ctx);
		if (event.reason !== "prompt") return;
		const highway = await loadHighway(ctx.cwd);
		if (!highway) return;

		const sessionId = ctx.sessionManager.getSessionId();
		const { boundaryId, hashes } = liveCopies(ctx);
		const firstThisProcess = !servedSessions.has(sessionId);
		const asidePending = boundaryId !== undefined && boundaryId === asideForBoundary;

		let reason: string | undefined;
		if (hashes.length === 0 && !asidePending) {
			reason = boundaryId ? "Context was compacted or reset." : "A new session started.";
		} else if (firstThisProcess && hashes[0] !== highway.hash) {
			reason = "This session was resumed and the highway changed since it was last loaded.";
		}
		servedSessions.add(sessionId);
		if (!reason) return;

		return {
			message: {
				customType: RESUME_TYPE,
				display: false,
				content: render(highway, reason, ctx),
				details: { hash: highway.hash },
			},
		};
	});

	pi.on("session_compact", async (event, ctx) => {
		hold = undefined;
		afterCompaction = "pending";
		if (!ctx.hasUI) return;
		await updateStatus(ctx);
		const highway = await loadHighway(ctx.cwd);
		if (!highway) return;
		if (droppedText(event.compactionEntry) && lossyCompactions(ctx) % ADVISE_EVERY === 1) {
			adviseHandoff = true;
			ctx.ui.notify("Highway: this chat has started to lose its oldest text. A /handoff would give it a clean start; you decide.", "info");
		}
		// Mid-reply (the newest message is a tool result, so the agent takes
		// another step): deliver at the next step boundary so the agent is not
		// working without it. After a finished reply: do nothing; the next
		// prompt's presence check injects it. An "aside" sent there would start
		// an unprompted turn (seen in testing: ctx.isIdle() is still false while
		// omp compacts at the end of a reply).
		if (ctx.isIdle() || !endsWithToolResult(ctx)) return;
		const { boundaryId } = liveCopies(ctx);
		asideForBoundary = boundaryId;
		pi.sendMessage(
			{
				customType: RESUME_TYPE,
				display: false,
				content: render(highway, "Context was just compacted.", ctx),
				details: { hash: highway.hash },
			},
			{ deliverAs: "aside" },
		);
	});

	pi.on("after_provider_response", async (_event, ctx) => {
		if (afterCompaction !== "pending" || !ctx.hasUI) return;
		const tokens = ctx.getContextUsage()?.tokens;
		if (typeof tokens === "number" && tokens > 0) afterCompaction = tokens;
	});

	// omp announces an automatic compaction (with its reason) before it asks
	// session_before_compact; manual /compact and plan approval never do.
	pi.on("auto_compaction_start", async (event) => {
		autoReason = event.reason;
	});
	pi.on("auto_compaction_end", async () => {
		autoReason = undefined;
	});

	function refreshRequest(file: string, state: "due" | "late" | "clash", clashes: string[]): string {
		const lead = {
			due: `This session has reached its compaction point. Compaction is waiting until the project highway (${file}) is refreshed.`,
			late: `Compaction is still on hold because the project highway (${file}) has not been refreshed. It stays on hold until it is, and the user has been told.`,
			clash: `Compaction is still on hold: the project highway (${file}) was refreshed, but one thing is left to put right.`,
		}[state];
		return [
			`<system-reminder>`,
			lead,
			...(clashes.length > 0 ? [clashNote(clashes)] : []),
			state === "clash"
				? `Do it now in a single write of HIGHWAY.md. Compaction runs at the next check after it.`
				: `Refresh it now with skill://highway, all steps, but write HIGHWAY.md last and in a single write, and set its \`updated\` even if nothing else changed. Compaction runs at the next check after HIGHWAY.md changes, so anything after that write (the cold read, the commit) happens after compaction.`,
			state === "late" ? `If you cannot refresh it, stop and tell the user why in your reply.` : `Then carry on with what you were doing.`,
			`</system-reminder>`,
		].join("\n");
	}

	pi.on("session_before_compact", async (event, ctx) => {
		if (!ctx.hasUI) return;
		const reason = autoReason;
		autoReason = undefined;
		const file = await highwayFile(ctx.cwd);
		const highway = readHighwayFile(file);
		if (!highway || highway.status === "done") return;

		if (reason === "threshold") {
			const usage = ctx.getContextUsage();
			const tokens = usage?.tokens ?? 0;
			const body = bodyHash(highway.content);
			const clashes = decisionClashes(highway.content);
			const grownSinceCompaction =
				afterCompaction === undefined ||
				(afterCompaction !== "pending" &&
					tokens - afterCompaction >= (usage?.contextWindow ?? 0) * REARM_WINDOW_SHARE);
			if (!hold && grownSinceCompaction) {
				hold = { tokens, baseline: body, askedAgain: false };
				await updateStatus(ctx);
				ctx.ui.notify("Highway: compaction is waiting while the agent refreshes the highway.", "info");
				pi.sendMessage(
					{ customType: REFRESH_TYPE, display: false, content: refreshRequest(file, "due", clashes) },
					{ deliverAs: "aside" },
				);
				return { cancel: true };
			}
			if (hold && (body === hold.baseline || clashes.length > 0)) {
				const rewritten = body !== hold.baseline;
				const late = !hold.askedAgain && tokens >= hold.tokens + ASK_AGAIN_TOKENS;
				if (late) {
					hold.askedAgain = true;
					await updateStatus(ctx);
					ctx.ui.notify(
						rewritten
							? "Highway: the refreshed highway still holds two lines on one subject. Compaction stays on hold until one is left."
							: "Highway: the agent has not refreshed the highway. Compaction stays on hold until it does.",
						"warning",
					);
				}
				if (late || (rewritten && body !== hold.refused)) {
					if (rewritten) hold.refused = body;
					pi.sendMessage(
						{ customType: REFRESH_TYPE, display: false, content: refreshRequest(file, rewritten ? "clash" : "late", clashes) },
						{ deliverAs: "aside" },
					);
				}
				return { cancel: true };
			}
		} else if (hold && bodyHash(highway.content) === hold.baseline) {
			behind = true;
			ctx.ui.notify(
				reason === "overflow"
					? "Highway: the context ran out of room, so oh-my-pi compacted before the highway was refreshed."
					: "Highway: compacting before the highway was refreshed. The agent will be told to bring it up to date.",
				"warning",
			);
		}
		hold = undefined;
		await updateStatus(ctx);
		await writeStamp(file, event.signal, ctx);
	});

	/**
	 * Deterministic, model-free stamp before a compaction that goes ahead. Short
	 * timeouts and every failure swallowed: a stamp never delays or blocks
	 * compaction. Git runs first and the file is read right before writing, so
	 * a concurrent edit is not overwritten.
	 */
	async function writeStamp(
		file: string,
		signal: AbortSignal,
		ctx: { cwd: string; getContextUsage(): { tokens: number; contextWindow?: number } | undefined },
	): Promise<void> {
		try {
			const lines: string[] = [`- when: ${new Date().toISOString()}`];
			const usage = ctx.getContextUsage();
			if (usage?.contextWindow) lines.push(`- context: ${usage.tokens.toLocaleString()} tokens`);
			try {
				const opts = { signal, timeout: 3000, cwd: ctx.cwd };
				const head = await pi.exec("git", ["rev-parse", "--short", "HEAD"], opts);
				if (head.code === 0) lines.push(`- git HEAD: ${head.stdout.trim()}`);
				const status = await pi.exec("git", ["status", "--porcelain"], opts);
				if (status.code === 0) {
					const dirty = status.stdout.trim();
					if (!dirty) lines.push("- working tree: clean");
					else {
						const files = dirty.split("\n");
						lines.push("- dirty files:", ...files.slice(0, 20).map((f) => `  - ${f.trim()}`));
						if (files.length > 20) lines.push(`  - …${files.length - 20} more`);
					}
				}
			} catch {
				// not a git repo or git unavailable: stamp what we have
			}
			const highway = readHighwayFile(file);
			if (!highway || highway.status === "done") return;
			fs.writeFileSync(file, upsertStamp(highway.content, lines.join("\n")));
		} catch {
			// stamping is best-effort; compaction always proceeds
		}
	}

	pi.registerCommand("highway", {
		description: "Show this project's continuity highway, or refresh it now",
		handler: async (args, ctx) => {
			if (args.trim() === "refresh") {
				// Since omp 18.18.2 this rejects when the message is dropped before a turn begins.
				try {
					await pi.sendUserMessage("Refresh the project highway now. Follow skill://highway exactly.", { deliverAs: "steer" });
				} catch (error) {
					ctx.ui.notify(`Highway: the refresh request was not delivered (${error instanceof Error ? error.message : String(error)}).`, "warning");
				}
				return;
			}
			const file = await highwayFile(ctx.cwd);
			const highway = readHighwayFile(file);
			if (!highway) {
				ctx.ui.notify(`No highway yet for this project (${file}). Run /highway refresh to create one.`, "info");
				return;
			}
			const fm = parseFrontmatter(highway.content);
			const notes = maintenanceNotes(highway);
			ctx.ui.notify(
				`Highway lap ${fm.lap ?? "?"} · ${fm.status ?? "?"} · updated ${fm.updated ?? "?"} · ` +
					`${Math.round(Buffer.byteLength(highway.content) / 1000)} KB of ${BUDGET_BYTES / 1000} KB\n` +
					`${fm.objective ?? ""}${notes.length ? `\n${notes.join("\n")}` : ""}`,
				notes.length ? "warning" : "info",
			);
		},
	});
}

/** The read-only session manager methods this extension uses. */
interface ExtensionContextLike {
	getSessionFile(): string | undefined;
	getSessionDir(): string;
	getSessionId(): string;
	getBranch(): unknown[];
}
