import { afterAll, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

const root = fs.mkdtempSync(path.join(tmpdir(), "omp-highway-test-"));
const HIGHWAYS = path.join(root, "highways");
process.env.HIGHWAY_ROOT = HIGHWAYS; // read when the add-on loads
const { default: highwayExtension } = await import("../extensions/highway");
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/** One main chat with the add-on loaded, in a project folder of its own that has a highway. */
async function chat(decisions: string) {
	const cwd = fs.mkdtempSync(path.join(root, "project-"));
	const file = path.join(HIGHWAYS, cwd.replace(/\//g, "-"), "HIGHWAY.md");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const write = (lines: string) =>
		fs.writeFileSync(
			file,
			`---\nstatus: in_progress\n---\n\n## Current state\n- **Model** and **Color** are named here too.\n- **Model** again.\n\n## Decisions\n\n${lines}\n\n## Next steps\n1. Go on.\n`,
		);
	write(decisions);

	const handlers = new Map<string, (event: object, ctx: object) => unknown>();
	const branch: object[] = [];
	const sent: string[] = [];
	const notices: string[] = [];
	let label = "";
	let tokens = 600_000;
	const ctx = {
		hasUI: true,
		cwd,
		isIdle: () => false,
		getContextUsage: () => ({ tokens, contextWindow: 1_000_000 }),
		ui: { notify: (text: string) => notices.push(text), setStatus: (_key: string, text = "") => (label = text) },
		sessionManager: {
			getBranch: () => branch,
			getSessionId: () => cwd,
			getSessionFile: () => undefined,
			getSessionDir: () => "",
		},
	};
	// Only the part of oh-my-pi's interface this add-on uses.
	highwayExtension({
		setLabel() {},
		registerCommand() {},
		on: (name: string, handler: (event: object, ctx: object) => unknown) => handlers.set(name, handler),
		sendMessage: (message: { content: string }) => sent.push(message.content),
		exec: async () => ({ code: 1, stdout: "", stderr: "" }), // not a git folder
	} as unknown as ExtensionAPI);
	const emit = async (name: string, event: object = {}) => handlers.get(name)!({ type: name, ...event }, ctx);
	await emit("session_start");

	return {
		write,
		sent,
		notices,
		label: () => label,
		/** An automatic compaction is about to run; true when the add-on lets it. */
		async mayCompact(): Promise<boolean> {
			await emit("auto_compaction_start", { reason: "threshold" });
			const answer = (await emit("session_before_compact", { signal: new AbortController().signal })) as { cancel?: boolean } | undefined;
			await emit("auto_compaction_end");
			return answer?.cancel !== true;
		},
		/** The conversation goes on for this many tokens. */
		grow: (by: number) => (tokens += by),
		/** A compaction went ahead and left this entry; `newest` is the last message then (a tool result: in the middle of a reply). */
		async compacted(entry: object, newest = "toolResult"): Promise<void> {
			const compactionEntry = { type: "compaction", id: `c${branch.length}`, ...entry };
			branch.push({ type: "message", message: { role: newest } }, compactionEntry);
			await emit("session_compact", { compactionEntry });
		},
		/** The user ran /clear. */
		clear: () => branch.push({ type: "reset_boundary", id: `r${branch.length}` }),
		/** The user writes: the highway copy that goes to the agent with that message. */
		async prompt(): Promise<string | undefined> {
			const answer = (await emit("before_agent_start", { reason: "prompt" })) as { message: { content: string } } | undefined;
			return answer?.message.content;
		},
	};
}

test("a compaction waits until every subject in Decisions has one line", async () => {
	const twoOrders = "- **Color** (3): the buttons are blue.\n- **Model**: Opus.\n\n### Later\n- **color:** the buttons are green.";
	const c = await chat(twoOrders);
	expect(await c.mayCompact()).toBe(false);
	expect(c.sent).toHaveLength(1);
	expect(c.sent[0]).toContain("Color");
	expect(c.sent[0]).not.toContain("Model");

	c.write(`${twoOrders}\n- **Font**: serif.`); // refreshed, both orders still there: told at once, and once
	expect(await c.mayCompact()).toBe(false);
	expect(await c.mayCompact()).toBe(false);
	expect(c.sent).toHaveLength(2);
	expect(c.sent[1]).toContain("Color");

	c.grow(25_000);
	expect(await c.mayCompact()).toBe(false);
	expect(c.sent).toHaveLength(3);
	expect(c.notices.at(-1)).toContain("two lines on one subject");
	expect(c.notices.filter(text => text.includes("has not refreshed"))).toHaveLength(0);
	c.write("- **Color**: the buttons are green.\n- **Model**: Opus.");
	expect(await c.mayCompact()).toBe(true);
	expect(c.sent).toHaveLength(3);
});

test("a highway that is not refreshed holds the compaction; the agent is asked once more and the user warned", async () => {
	const c = await chat("- **Model**: Opus.");
	expect(await c.mayCompact()).toBe(false);
	c.grow(24_999);
	expect(await c.mayCompact()).toBe(false);
	expect(c.sent).toHaveLength(1);
	c.grow(1);
	expect(await c.mayCompact()).toBe(false);
	expect(await c.mayCompact()).toBe(false);
	expect(c.sent).toHaveLength(2);
	expect(c.sent[1]).toContain("tell the user why");
	expect(c.notices.filter(text => text.includes("has not refreshed"))).toHaveLength(1);
	expect(c.label()).toContain("on hold until refreshed");
});

test("a refreshed highway with plain lines, marks for subjects, or a subject also named outside Decisions, is let through", async () => {
	const c = await chat("- Use the library, because it is tested.\n- Use the library, because it is small.\n- **Model**: Opus.\n  - **Model** in detail.");
	expect(await c.mayCompact()).toBe(false);
	c.write("- Use the library.\n- Use the library.\n- **✅** one library.\n- **❌** two of them.\n- **Model**: Opus 5.6.\n  - **Model** in detail.");
	expect(await c.mayCompact()).toBe(true);
	expect(c.sent).toHaveLength(1);
});

const whole = { method: "snapcompact", preserveData: { snapcompact: { truncatedChars: 0 } } };
const dropping = { method: "snapcompact", preserveData: { snapcompact: { truncatedChars: 58_000 } } };
const ADVICE = "a /handoff makes sense now";

test("a /handoff is advised when compactions start to drop old text, then at every tenth, and not after a /handoff", async () => {
	const advice = (texts: string[]) => texts.filter(text => text.includes("/handoff")).length;
	const c = await chat("- **Model**: Opus.");
	await c.compacted(whole);
	expect([advice(c.notices), advice(c.sent), c.label().includes("/handoff")]).toEqual([0, 0, false]);

	const toldAt: number[] = [];
	for (let n = 1; n <= 12; n++) {
		const before = advice(c.sent);
		await c.compacted(dropping);
		if (advice(c.sent) > before) toldAt.push(n);
		await c.compacted({ method: "soft" }); // /compact <focus>: drops nothing, so it is no reason to say it again
		expect(c.label()).toContain("/handoff");
	}
	expect(toldAt).toEqual([1, 11]);
	expect([advice(c.notices), advice(c.sent)]).toEqual([2, 2]);

	await c.compacted({ method: "handoff" });
	expect(c.label()).not.toContain("/handoff");
	await c.compacted(whole);
	expect([advice(c.notices), advice(c.sent), c.label().includes("/handoff")]).toEqual([2, 2, false]);
});

test("advice that waits for the user's next message goes with it, unless a /handoff or /clear came first", async () => {
	const waiting = async () => {
		const c = await chat("- **Model**: Opus.");
		await c.compacted(dropping, "assistant"); // at the end of a reply: no copy goes out by itself
		expect(c.sent).toHaveLength(0);
		return c;
	};
	expect(await (await waiting()).prompt()).toContain(ADVICE);

	const handedOff = await waiting();
	await handedOff.compacted({ method: "handoff" }, "assistant");
	const cleared = await waiting();
	cleared.clear();
	for (const c of [handedOff, cleared]) {
		const copy = await c.prompt();
		expect(copy).toContain("This is the project highway");
		expect(copy).not.toContain(ADVICE);
	}
});
