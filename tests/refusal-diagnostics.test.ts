import { afterEach, beforeEach, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { registerDiagnostics } from "../extensions/refusal-diagnostics";

const SESSION = "test-refusal-session";
type TestContext = {
	agent: { kind: string };
	model: { provider: string; id: string };
	sessionManager: { getSessionId(): string };
	ui: { notify(message: string): void };
};
type Handler = (event: unknown, context: TestContext) => unknown;
type Harness = {
	context: TestContext;
	notifications: string[];
	directory: string;
	file: string;
	setSession(value: string): void;
	emit(name: string, event?: object): Promise<unknown>;
	status(): Promise<unknown>;
	rows(): Promise<Record<string, unknown>[]>;
};
let root: string;
let harness: Harness | undefined;
beforeEach(async () => { root = await fs.mkdtemp(path.join(tmpdir(), "omp-refusal-test-")); });
afterEach(async () => {
	await harness?.emit("session_shutdown");
	harness = undefined;
	await fs.rm(root, { recursive: true, force: true });
});
function createHarness(directory = path.join(root, "logs"), maxBytes?: number): Harness {
	const handlers = new Map<string, Handler>();
	const commands = new Map<string, { handler: Handler }>();
	const notifications: string[] = [];
	let session = SESSION;
	const context = {
		agent: { kind: "main" },
		model: { provider: "anthropic", id: "claude-fable-5-2" },
		sessionManager: { getSessionId: () => session },
		ui: { notify: (message: string) => { notifications.push(message); } },
	};
	// The offline harness implements only the registration surface this extension uses.
	const api = {
		on: (name: string, handler: Handler) => { handlers.set(name, handler); },
		registerCommand: (name: string, command: { handler: Handler }) => { commands.set(name, command); },
	} as unknown as ExtensionAPI;
	registerDiagnostics(api, { directory, sessionIds: [SESSION], maxBytes });
	return {
		context, notifications, directory,
		setSession: (value: string) => { session = value; },
		emit: async (name: string, event: object = {}) => handlers.get(name)!({ type: name, ...event }, context),
		status: async () => commands.get("refusal-log")!.handler("", context),
		file: path.join(directory, `${SESSION}-${process.pid}.jsonl`),
		rows: async () => {
			await handlers.get("session_shutdown")!({}, context);
			return (await fs.readFile(path.join(directory, `${SESSION}-${process.pid}.jsonl`), "utf8"))
				.trim().split("\n").map(line => {
					const row: unknown = JSON.parse(line);
					if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("Invalid diagnostic record");
					return row as Record<string, unknown>;
				});
		},
	};
}
function refusal(extra: object = {}) {
	return {
		message: {
			role: "assistant", provider: "anthropic", model: "claude-fable-5-2",
			stopReason: "error", responseId: "msg_failed",
			stopDetails: { type: "refusal", category: "reasoning_extraction" },
			content: [], ...extra,
		},
	};
}

test("keeps useful refusal evidence but excludes private text, signatures, headers and argument bodies", async () => {
	harness = createHarness();
	const secrets = ["PROMPT_SECRET", "SYSTEM_SECRET", "THINKING_SECRET", "SIGNATURE_SECRET", "HEADER_SECRET", "CODE_SECRET", "EXPLANATION_SECRET"];
	const payload = {
		system: [{ type: "text", text: secrets[1] }],
		messages: [
			{ role: "user", content: secrets[0] },
			{ role: "assistant", content: [{ type: "thinking", thinking: secrets[2], signature: secrets[3] }] },
		],
		metadata: { password: secrets[4] }, tools: [{ name: "write", description: secrets[5] }],
		thinking: { type: "adaptive", display: "summarized" }, output_config: { effort: "xhigh" }, max_tokens: 8000,
	};
	const failed = refusal({
		errorMessage: secrets[6],
		stopDetails: { type: "refusal", category: "reasoning_extraction", explanation: secrets[6] },
		content: [
			{ type: "thinking", thinking: secrets[2], thinkingSignature: secrets[3] },
			{ type: "toolCall", id: "toolu_pending", name: "write", arguments: { path: "src/example.ts", content: secrets[5], apiKey: secrets[4] } },
		],
	});
	const originalPayload = structuredClone(payload), originalFailure = structuredClone(failed);
	expect(await harness.emit("session_start")).toBeUndefined();
	expect(await harness.emit("before_provider_request", { payload })).toBeUndefined();
	expect(await harness.emit("after_provider_response", { status: 200, requestId: "req_native", headers: { authorization: secrets[4] }, metadata: { token: secrets[4] } })).toBeUndefined();
	expect(await harness.emit("turn_end", failed)).toBeUndefined();
	const rows = await harness.rows();
	const encoded = JSON.stringify(rows);
	for (const secret of secrets) expect(encoded).not.toContain(secret);
	expect(payload).toEqual(originalPayload);
	expect(failed).toEqual(originalFailure);
	expect(rows.map(row => row.kind)).toEqual(["activated", "request", "http_response", "refusal"]);
	expect(rows[1]).toMatchObject({ messageCount: 2, toolCount: 1, effort: "xhigh", display: "summarized", content: { thinkingBlocks: 1, signedThinkingBlocks: 1 } });
	expect(rows[2]).toMatchObject({ requestId: "req_native", status: 200 });
	expect(rows[3]).toMatchObject({ responseId: "msg_failed", category: "reasoning_extraction", toolCount: 1,
		tools: [{ name: "write", id: "toolu_pending", target: { path: "src/example.ts" }, contentCodeUnits: secrets[5].length }] });
	expect((await fs.stat(harness.directory)).mode & 0o777).toBe(0o700);
	expect((await fs.stat(harness.file)).mode & 0o777).toBe(0o600);
});

test("does not record other sessions, helpers or providers", async () => {
	harness = createHarness();
	harness.setSession("unrelated-session");
	await harness.emit("session_start"); await harness.emit("turn_end", refusal());
	harness.setSession(SESSION); harness.context.agent.kind = "sub";
	await harness.emit("session_start"); await harness.emit("turn_end", refusal());
	harness.context.agent.kind = "main"; harness.context.model.provider = "openai-codex";
	await harness.emit("before_provider_request", { payload: { messages: [] } });
	await harness.emit("turn_end", refusal({ provider: "openai-codex" }));
	await harness.emit("session_shutdown");
	await expect(fs.stat(harness.directory)).rejects.toMatchObject({ code: "ENOENT" });
});

test("saves successful-turn metadata without answer text and excludes credentials from remote targets", async () => {
	harness = createHarness();
	await harness.emit("session_start");
	await harness.emit("turn_end", refusal({ stopReason: "stop", content: [{ type: "text", text: "PRIVATE_ANSWER" }] }));
	expect((await harness.rows()).map(row => row.kind)).toEqual(["activated", "turn"]);
	await harness.emit("turn_end", refusal({ content: [
		{ type: "toolCall", name: "read", id: "toolu_url", arguments: { path: "https://user:URL_PASSWORD@example.com/private?token=URL_TOKEN" } },
		{ type: "toolCall", name: "read", id: "toolu_device", arguments: { path: "xd://service?token=DEVICE_TOKEN" } },
	] }));
	const rows = await harness.rows();
	expect(rows.map(row => row.kind)).toEqual(["activated", "turn", "refusal"]);
	expect(rows[2].tools).toMatchObject([{ target: { scheme: "https" } }, { target: { path: "xd://service" } }]);
	for (const secret of ["PRIVATE_ANSWER", "URL_PASSWORD", "URL_TOKEN", "DEVICE_TOKEN"]) expect(JSON.stringify(rows)).not.toContain(secret);
});

test("caps per-turn tool details without losing the total count", async () => {
	harness = createHarness();
	await harness.emit("session_start");
	await harness.emit("turn_end", refusal({ content: Array.from({ length: 20 }, (_, i) => ({
		type: "toolCall", name: "write", id: `toolu_${i}`, arguments: { path: `src/${i}.ts` },
	})) }));
	const rows = await harness.rows();
	const last = rows.at(-1)!;
	expect(last.toolCount).toBe(20);
	expect(last.tools).toHaveLength(16);
	expect(last.tools).toMatchObject(Array.from({ length: 16 }, (_, i) => ({ id: `toolu_${i}` })));
});

test("interleaved HTTP responses are recorded independently rather than falsely joined to a refusal", async () => {
	harness = createHarness();
	await harness.emit("before_provider_request", { payload: { max_tokens: 100 } });
	await harness.emit("before_provider_request", { payload: { max_tokens: 200 } });
	await harness.emit("after_provider_response", { status: 200, requestId: "req_second" });
	await harness.emit("after_provider_response", { status: 200, requestId: "req_first" });
	await harness.emit("turn_end", refusal());
	const rows = await harness.rows();
	expect(rows.filter(row => row.kind === "http_response").map(row => row.requestId)).toEqual(["req_second", "req_first"]);
	expect(rows.at(-1)).not.toHaveProperty("requestId");
});

test("filesystem failure is reported without throwing into the agent or exposing error text", async () => {
	const blocked = path.join(root, "blocked"); await fs.writeFile(blocked, "unchanged");
	harness = createHarness(blocked);
	expect(await harness.emit("session_start")).toBeUndefined();
	expect(await harness.emit("turn_end", refusal())).toBeUndefined();
	await harness.emit("session_shutdown");
	expect(await fs.readFile(blocked, "utf8")).toBe("unchanged");
	expect(harness.notifications).toEqual(["Refusal diagnostics stopped writing (EEXIST). Requests are unchanged."]);
});

test("does not follow a log-file symlink", async () => {
	harness = createHarness();
	await fs.mkdir(harness.directory);
	const other = path.join(root, "not-a-log"); await fs.writeFile(other, "KEEP_THIS");
	await fs.symlink(other, harness.file);
	await harness.emit("session_start"); await harness.emit("session_shutdown");
	expect(await fs.readFile(other, "utf8")).toBe("KEEP_THIS");
	expect(harness.notifications).toEqual(["Refusal diagnostics stopped writing (ELOOP). Requests are unchanged."]);
});

test("a full log preserves existing evidence rather than rotating or truncating it", async () => {
	harness = createHarness(undefined, 128);
	await fs.mkdir(harness.directory);
	const existing = JSON.stringify({ evidence: "keep".repeat(40) }) + "\n";
	await fs.writeFile(harness.file, existing);
	await harness.emit("session_start"); await harness.emit("turn_end", refusal());
	await harness.emit("session_shutdown");
	expect(await fs.readFile(harness.file, "utf8")).toBe(existing);
	expect(harness.notifications).toEqual(["Refusal diagnostics stopped writing (LOG_LIMIT). Requests are unchanged."]);
});

test("persists handoff request IDs even when no agent-loop completion event arrives", async () => {
	harness = createHarness();
	await harness.emit("session_start");
	const payload = {
		messages: [{ role: "user", content: "PRIVATE_HANDOFF_INSTRUCTIONS" }],
		tool_choice: { type: "none" }, max_tokens: 4096,
	};
	const original = structuredClone(payload);
	expect(await harness.emit("before_provider_request", { payload })).toBeUndefined();
	expect(await harness.emit("after_provider_response", { status: 200, requestId: "req_handoff" })).toBeUndefined();
	// A handoff may refuse inside its oneshot stream without ever emitting turn_end.
	const rows = await harness.rows();
	expect(rows.map(row => row.kind)).toEqual(["activated", "request", "http_response"]);
	expect(rows[0].revision).toBe(2);
	expect(rows[1].toolChoice).toBe("none");
	expect(rows[2].requestId).toBe("req_handoff");
	expect(JSON.stringify(rows)).not.toContain("PRIVATE_HANDOFF_INSTRUCTIONS");
	expect(payload).toEqual(original);
});
