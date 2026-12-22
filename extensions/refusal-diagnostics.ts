/**
 * Refusal diagnostics: records what surrounds a reply that Anthropic's safety
 * check ended. Off unless a chat is switched on; metadata only. Never changes a
 * request, retries a turn, or adds model context.
 *
 * Switch a chat on: put its session id into
 * ~/.omp/logs/refusal-diagnostics/enabled-sessions.json = { "sessionIds": [...] }
 * and type /restart, which restores the same saved conversation (/new and /clear
 * do not switch it on). `/refusal-log` says whether it records this chat, and an
 * `activated` record in <sessionId>-<pid>.jsonl beside that file proves it.
 * Only main chats on Anthropic's models are recorded, never helpers.
 *
 * What is saved, as it arrives: request ids, response ids, refusal categories,
 * sizes of input and output, tool names and target paths (cut to 240 characters,
 * without query strings; of a remote target only the scheme). Never saved: text,
 * thinking, signatures, headers, commands, or tool argument bodies. The folder
 * has mode 700, the files 600; a file stops growing at 4 MiB, and nothing is
 * deleted or uploaded. A failed write warns and never blocks a model request.
 *
 * Reading it: a request id and a response id are never paired, because requests
 * run side by side. A /handoff's own error stands only in omp's normal log,
 * because an add-on sees the headers of that request and no end event.
 */
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";

type RecordValue = Record<string, unknown>;
type Options = { directory: string; sessionIds: readonly string[]; maxBytes?: number };
type State = { sequence: number; refusals: number; failure?: string };
const MAX_TOOLS = 16;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
const CATEGORIES: Record<string, true> = { reasoning_extraction: true, cyber: true, bio: true, frontier_llm: true, general_harms: true };
const SESSION_ID = /^[a-zA-Z0-9-]{1,80}$/;
const DEFAULT_DIRECTORY = path.resolve(import.meta.dir, "..", "..", "logs", "refusal-diagnostics");

function object(value: unknown): RecordValue {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
}
function textSize(value: unknown): number {
	return typeof value === "string" ? value.length : 0;
}
function number(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}
function identifier(value: unknown): string | undefined {
	return typeof value === "string" && /^[a-zA-Z0-9_.:/-]{1,160}$/.test(value) ? value : undefined;
}
function nativeId(value: unknown, prefix: string): string | undefined {
	const id = identifier(value);
	return id?.startsWith(prefix) ? id : undefined;
}
function target(value: unknown): RecordValue | undefined {
	if (typeof value !== "string") return undefined;
	const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(value);
	// Remote URIs may embed passwords or query tokens. Only name their scheme.
	if (scheme && !["xd", "local", "out", "proc", "skill", "cfg"].includes(scheme[1])) {
		return { scheme: scheme[1] };
	}
	return { path: value.split(/[?#]/, 1)[0].replace(/[\x00-\x1f\x7f]/g, "?").slice(0, 240) };
}
function blocksSummary(blocks: unknown): RecordValue {
	let textCodeUnits = 0, thinkingCodeUnits = 0, thinkingBlocks = 0, signedThinkingBlocks = 0;
	let redactedThinkingBlocks = 0, images = 0;
	if (typeof blocks === "string") return { textCodeUnits: blocks.length };
	if (!Array.isArray(blocks)) return {};
	for (const item of blocks) {
		const b = object(item);
		if (b.type === "text") textCodeUnits += textSize(b.text);
		if (b.type === "thinking") {
			thinkingBlocks++;
			thinkingCodeUnits += textSize(b.thinking);
			if (textSize(b.signature) || textSize(b.thinkingSignature)) signedThinkingBlocks++;
		}
		if (b.type === "redactedThinking" || b.type === "redacted_thinking") redactedThinkingBlocks++;
		if (b.type === "image") images++;
	}
	return { textCodeUnits, thinkingCodeUnits, thinkingBlocks, signedThinkingBlocks, redactedThinkingBlocks, images };
}
function requestSummary(payload: unknown): RecordValue {
	const p = object(payload), thinking = object(p.thinking), output = object(p.output_config);
	const choice = typeof p.tool_choice === "string" ? p.tool_choice : object(p.tool_choice).type;
	const messages = Array.isArray(p.messages) ? p.messages : [];
	const roles: Record<string, number> = { user: 0, assistant: 0, system: 0, other: 0 };
	const totals: Record<string, number> = {};
	for (const item of messages) {
		const message = object(item);
		const role = ["user", "assistant", "system"].includes(String(message.role)) ? String(message.role) : "other";
		roles[role]++;
		for (const [key, value] of Object.entries(blocksSummary(message.content))) {
			totals[key] = (totals[key] ?? 0) + (value as number);
		}
	}
	return {
		messageCount: messages.length, roles, content: totals,
		system: blocksSummary(p.system), toolCount: Array.isArray(p.tools) ? p.tools.length : 0,
		maxTokens: number(p.max_tokens),
		toolChoice: typeof choice === "string" && ["auto", "any", "none", "tool"].includes(choice) ? choice : undefined,
		thinking: typeof thinking.type === "string" && ["adaptive", "enabled", "disabled", "between_tools"].includes(thinking.type) ? thinking.type : undefined,
		display: typeof thinking.display === "string" && ["summarized", "omitted"].includes(thinking.display) ? thinking.display : undefined,
		effort: typeof output.effort === "string" && ["low", "medium", "high", "xhigh", "max"].includes(output.effort) ? output.effort : undefined,
	};
}
function turnSummary(message: RecordValue): RecordValue {
	const content = Array.isArray(message.content) ? message.content : [];
	const tools: RecordValue[] = [];
	let toolCount = 0;
	for (const item of content) {
		const b = object(item);
		if (b.type !== "toolCall") continue;
		toolCount++;
		if (tools.length >= MAX_TOOLS) continue;
		const args = object(b.arguments);
		tools.push({
			name: identifier(b.name), id: nativeId(b.id, "toolu_"), target: target(args.path),
			argumentFields: Object.keys(args).length,
			contentCodeUnits: textSize(args.content), codeCodeUnits: textSize(args.code),
			inputCodeUnits: textSize(args.input), commandCodeUnits: textSize(args.command),
		});
	}
	const usage = object(message.usage);
	const details = object(message.stopDetails);
	return {
		responseId: nativeId(message.responseId, "msg_"), stop: identifier(message.stopReason),
		category: typeof details.category === "string" && CATEGORIES[details.category] === true ? details.category : undefined,
		content: blocksSummary(content), toolCount, tools,
		usage: { input: number(usage.input), output: number(usage.output), cacheRead: number(usage.cacheRead), cacheWrite: number(usage.cacheWrite) },
	};
}

/** Options let the offline checks use an isolated log directory and session. */
export function registerDiagnostics(pi: ExtensionAPI, options: Options): void {
	if (!options.sessionIds.every(id => SESSION_ID.test(id))) throw new Error("Invalid refusal diagnostic session scope");
	const enabled = new Set(options.sessionIds);
	const states = new Map<string, State>();
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
	let writes = Promise.resolve();
	function scoped(ctx: ExtensionContext): { id: string; state: State } | undefined {
		const id = ctx.sessionManager.getSessionId();
		if (ctx.agent.kind !== "main" || !enabled.has(id)) return undefined;
		let state = states.get(id);
		if (!state) { state = { sequence: 0, refusals: 0 }; states.set(id, state); }
		return { id, state };
	}
	function event(id: string, state: State, kind: string, data: RecordValue): RecordValue {
		return { schema: 1, at: new Date().toISOString(), pid: process.pid, sessionId: id, sequence: ++state.sequence, kind, ...data };
	}
	function save(id: string, state: State, records: RecordValue[], ctx: ExtensionContext): void {
		if (state.failure) return;
		const body = records.map(record => JSON.stringify(record)).join("\n") + "\n";
		writes = writes.then(async () => {
			if (state.failure) return;
			await fs.mkdir(options.directory, { recursive: true, mode: 0o700 });
			await fs.chmod(options.directory, 0o700);
			const file = await fs.open(path.join(options.directory, `${id}-${process.pid}.jsonl`),
				constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
			try {
				await file.chmod(0o600);
				if ((await file.stat()).size + Buffer.byteLength(body) > maxBytes) {
					throw Object.assign(new Error("Diagnostic file limit reached"), { code: "LOG_LIMIT" });
				}
				await file.writeFile(body);
			} finally { await file.close(); }
		}).catch(error => {
			const code = object(error).code;
			state.failure = typeof code === "string" && /^[A-Z_0-9]{1,30}$/.test(code) ? code : "WRITE_FAILED";
			// No error.message: it can contain paths or values supplied by an external service.
			try { ctx.ui.notify(`Refusal diagnostics stopped writing (${state.failure}). Requests are unchanged.`, "warning"); } catch { /* Headless teardown may have no UI. */ }
		});
	}
	pi.on("session_start", (_evt, ctx) => {
		const s = scoped(ctx); if (!s) return;
		save(s.id, s.state, [event(s.id, s.state, "activated", { metadataOnly: true, revision: 2 })], ctx);
	});
	pi.on("before_provider_request", (evt, ctx) => {
		const s = scoped(ctx); if (!s || ctx.model?.provider !== "anthropic") return;
		save(s.id, s.state, [event(s.id, s.state, "request", { model: identifier(ctx.model.id), ...requestSummary(evt.payload) })], ctx);
		// Undefined is required: returning anything would replace the provider payload.
	});
	pi.on("after_provider_response", (evt, ctx) => {
		const s = scoped(ctx); if (!s || ctx.model?.provider !== "anthropic") return;
		save(s.id, s.state, [event(s.id, s.state, "http_response", {
			model: identifier(ctx.model.id), status: number(evt.status), requestId: nativeId(evt.requestId, "req_"),
		})], ctx);
	});
	pi.on("turn_end", (evt, ctx) => {
		const s = scoped(ctx); if (!s) return;
		const message = object(evt.message);
		if (message.role !== "assistant" || message.provider !== "anthropic") return;
		const stopType = object(message.stopDetails).type;
		const refusal = message.stopReason === "error" && (stopType === "refusal" || stopType === "sensitive");
		const record = event(s.id, s.state, refusal ? "refusal" : "turn", {
			model: identifier(message.model), ...turnSummary(message),
		});
		if (refusal) s.state.refusals++;
		save(s.id, s.state, [record], ctx);
	});
	pi.on("session_shutdown", async () => { await writes; });
	pi.registerCommand("refusal-log", {
		description: "Show passive refusal diagnostic status; never sends a model request",
		handler: async (_args, ctx) => {
			await writes;
			const s = scoped(ctx);
			if (!s) { ctx.ui.notify("Refusal diagnostics are not enabled for this session.", "info"); return; }
			ctx.ui.notify(s.state.failure
				? `Refusal diagnostics could not write (${s.state.failure}).`
				: `Refusal diagnostics enabled (revision 2): ${s.state.refusals} main-turn refusals and ${s.state.sequence} metadata events observed. Logs: ${options.directory}`, s.state.failure ? "warning" : "info");
		},
	});
}

export default async function refusalDiagnostics(pi: ExtensionAPI): Promise<void> {
	let sessions: string[] = [];
	try {
		const config = object(JSON.parse(await fs.readFile(path.join(DEFAULT_DIRECTORY, "enabled-sessions.json"), "utf8")));
		if (!Array.isArray(config.sessionIds) || !config.sessionIds.every(id => typeof id === "string" && SESSION_ID.test(id))) {
			throw new Error("Invalid refusal diagnostic session scope");
		}
		sessions = config.sessionIds;
	} catch (error) { if (object(error).code !== "ENOENT") throw error; }
	registerDiagnostics(pi, { directory: DEFAULT_DIRECTORY, sessionIds: sessions });
}
