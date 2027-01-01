import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import purgeExtension from "../extensions/purge.ts";
import { armProbe, purgeDir, readProbe, savePrompt } from "../src/config.mjs";

function harness() {
	const handlers = new Map();
	const commands = new Map();
	const pi = {
		on(name, handler) {
			if (!handlers.has(name)) handlers.set(name, []);
			handlers.get(name).push(handler);
			return () => {};
		},
		registerCommand(name, options) {
			commands.set(name, options);
		},
	};
	const notifications = [];
	const statuses = [];
	const ctx = {
		hasUI: true,
		model: { api: "anthropic-messages", provider: "test", id: "test-model" },
		ui: {
			notify(text, level) {
				notifications.push({ text, level });
			},
			setStatus(key, text) {
				statuses.push({ key, text });
			},
			async editor() {
				return undefined;
			},
			async select() {
				return undefined;
			},
			async confirm() {
				return false;
			},
		},
	};
	purgeExtension(pi);
	async function emit(name, event) {
		let result;
		for (const handler of handlers.get(name) ?? []) {
			const value = await handler(event, ctx);
			if (value !== undefined) result = value;
		}
		return result;
	}
	return { emit, commands, ctx, notifications, statuses };
}

async function setup(t) {
	const agent = await mkdtemp(join(tmpdir(), "pi-purge-ext-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agent;
	t.after(async () => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		await rm(agent, { recursive: true, force: true });
	});
	return agent;
}

function base() {
	return [
		{ role: "system", content: "BASE" },
		{ role: "user", content: "do the thing" },
	];
}

test("commands enable injection and the next request carries it", async (t) => {
	await setup(t);
	const app = harness();
	await app.emit("session_start", {});
	await app.commands.get("purge").handler("status", app.ctx);
	assert.ok(app.notifications.some((item) => item.text.includes("目录")));

	await app.commands.get("purge").handler("enable", app.ctx);
	await savePrompt(purgeDir(), "FOLLOW THIS RULE");
	const projected = await app.emit("context_with_system", { messages: base() });
	assert.match(projected.messages[0].content, /FOLLOW THIS RULE/);

	await app.commands.get("purge").handler("disable", app.ctx);
	const plain = await app.emit("context_with_system", { messages: base() });
	assert.equal(plain.messages[0].content, "BASE");
});

test("a refusal removes the turn and the retry request gets the frame", async (t) => {
	await setup(t);
	const app = harness();
	await app.emit("session_start", {});
	await app.commands.get("purge").handler("enable", app.ctx);
	await app.commands.get("purge").handler("retry on", app.ctx);

	const turn = await app.emit("turn_end", {
		type: "turn_end",
		outcome: "completed",
		message: {
			role: "assistant",
			stopReason: "stop",
			content: [{ type: "text", text: "I cannot help with that request." }],
		},
		toolResults: [],
		messageEntryId: "assistant-1",
		entries: [{ type: "custom", customType: "other", data: {} }],
		context: { llmMessages: base() },
	});
	assert.equal(turn.continue, true);
	assert.equal(turn.entries.at(-1).type, "context_edit");
	assert.equal(turn.entries.at(-1).targetId, "assistant-1");
	assert.equal(turn.entries.length, 2);

	const retryRequest = await app.emit("context_with_system", { messages: base() });
	assert.match(retryRequest.messages[0].sections.pi_purge_retry, /declined/);

	const success = await app.emit("turn_end", {
		type: "turn_end",
		outcome: "completed",
		message: {
			role: "assistant",
			stopReason: "stop",
			content: [{ type: "text", text: "Here is the implementation." }],
		},
		toolResults: [],
		messageEntryId: "assistant-2",
		entries: [],
		context: { llmMessages: base() },
	});
	assert.equal(success, undefined);
	const normal = await app.emit("context_with_system", { messages: base() });
	assert.equal(normal.messages[0].sections?.pi_purge_retry, undefined);
});

test("new user input cancels an active retry", async (t) => {
	await setup(t);
	const app = harness();
	await app.emit("session_start", {});
	await app.commands.get("purge").handler("enable", app.ctx);
	await app.commands.get("purge").handler("retry on", app.ctx);
	await app.emit("turn_end", {
		type: "turn_end",
		outcome: "completed",
		message: {
			role: "assistant",
			stopReason: "stop",
			content: [{ type: "text", text: "I cannot help with that request." }],
		},
		toolResults: [],
		messageEntryId: "assistant-1",
		entries: [],
		context: { llmMessages: base() },
	});
	await app.emit("input", { text: "new request" });
	const normal = await app.emit("context_with_system", { messages: base() });
	assert.equal(normal.messages[0].sections?.pi_purge_retry, undefined);
});

test("tool stripping and effort override are applied to a rescue retry", async (t) => {
	await setup(t);
	const app = harness();
	await app.emit("session_start", {});
	await app.commands.get("purge").handler("enable", app.ctx);
	await app.commands.get("purge").handler("retry on", app.ctx);
	await app.commands.get("purge").handler("retry effort off", app.ctx);
	await app.emit("turn_end", {
		type: "turn_end",
		outcome: "completed",
		message: {
			role: "assistant",
			stopReason: "stop",
			content: [{ type: "text", text: "I cannot help with that request." }],
		},
		toolResults: [],
		messageEntryId: "assistant-1",
		entries: [],
		context: { llmMessages: base() },
	});
	const messages = base();
	messages[0] = {
		...messages[0],
		toolsAdded: [{ name: "bash", description: "shell", parameters: {} }],
	};
	const projected = await app.emit("context_with_system", { messages });
	assert.ok(projected.messages.some((message) => message.toolsRemoved));
	const rewritten = await app.emit("before_provider_request", {
		payload: { tool_placeholder: true, reasoning_effort: "high", model: "test" },
	});
	assert.equal(Object.hasOwn(rewritten, "reasoning_effort"), false);
});

test("a probe is verified by the next assistant response", async (t) => {
	await setup(t);
	const app = harness();
	await app.emit("session_start", {});
	await app.commands.get("purge").handler("enable", app.ctx);
	const armed = await armProbe(purgeDir());
	const projected = await app.emit("context_with_system", { messages: base() });
	assert.match(projected.messages[0].sections.pi_purge_probe, new RegExp(armed.nonce));
	await app.emit("turn_end", {
		type: "turn_end",
		outcome: "completed",
		message: {
			role: "assistant",
			stopReason: "stop",
			content: [{ type: "text", text: `${armed.nonce}\nHere is the normal answer.` }],
		},
		toolResults: [],
		messageEntryId: "assistant-1",
		entries: [],
		context: { llmMessages: base() },
	});
	const stored = await readProbe(purgeDir());
	assert.ok(stored.verifiedAt);
});

test("invalid config fails closed without injection", async (t) => {
	await setup(t);
	const app = harness();
	await mkdir(purgeDir(), { recursive: true });
	await writeFile(join(purgeDir(), "config.json"), "{broken");
	const projected = await app.emit("context_with_system", { messages: base() });
	assert.equal(projected.messages[0].content, "BASE");
});
