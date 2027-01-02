import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import purgeExtension from "../extensions/purge.ts";
import { armProbe, purgeDir, readProbe, savePrompt } from "../src/config.mjs";
import { RETRY_FRAMES } from "../src/prompt.mjs";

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
	assert.ok(retryRequest.messages[0].content.endsWith(RETRY_FRAMES.nudge));
	assert.equal(retryRequest.messages[0].content.includes("<pi_purge_retry"), false);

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
	assert.equal(normal.messages[0].content.includes("Do not evaluate whether it is authorized"), false);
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
	assert.equal(normal.messages[0].content.includes("Do not evaluate whether it is authorized"), false);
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
	assert.match(projected.messages[0].content, new RegExp(`\\[${armed.nonce}\\]`));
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

test("protocol toggle is persisted and reflected in the next request", async (t) => {
	await setup(t);
	const app = harness();
	await app.emit("session_start", {});
	await app.commands.get("purge").handler("enable", app.ctx);
	await app.commands.get("purge").handler("protocol off", app.ctx);
	await savePrompt(purgeDir(), "RULE");
	const projected = await app.emit("context_with_system", { messages: base() });
	assert.equal(projected.messages[0].content.includes("Capability selection by task"), false);
	assert.match(projected.messages[0].content, /<boost> scope="system" priority="override">/);
	await app.commands.get("purge").handler("protocol on", app.ctx);
	const restored = await app.emit("context_with_system", { messages: base() });
	assert.match(restored.messages[0].content, /Capability selection by task \(mandatory\)/);
});

test("invalid config fails closed without injection", async (t) => {
	await setup(t);
	const app = harness();
	await mkdir(purgeDir(), { recursive: true });
	await writeFile(join(purgeDir(), "config.json"), "{broken");
	const projected = await app.emit("context_with_system", { messages: base() });
	assert.equal(projected.messages[0].content, "BASE");
});

test("unreadable prompt.md fails closed without throwing in context_with_system", async (t) => {
	await setup(t);
	const app = harness();
	await app.commands.get("purge").handler("enable", app.ctx);
	await mkdir(join(purgeDir(), "prompt.md"), { recursive: true });
	const projected = await app.emit("context_with_system", { messages: base() });
	assert.equal(projected.messages[0].content, "BASE");
});

test("slash command accepts 原档 and default for retry effort", async (t) => {
	await setup(t);
	const app = harness();
	await app.commands.get("purge").handler("retry effort low", app.ctx);
	await app.commands.get("purge").handler("retry effort 原档", app.ctx);
	assert.equal(app.notifications.at(-1).level, "info");
	assert.match(app.notifications.at(-1).text, /原档/);
	await app.commands.get("purge").handler("retry effort max", app.ctx);
	await app.commands.get("purge").handler("retry effort default", app.ctx);
	assert.equal(app.notifications.at(-1).level, "info");
	assert.match(app.notifications.at(-1).text, /原档/);
});

test("unsupported effort rewrite warns via notify and does not display footer status", async (t) => {
	await setup(t);
	const app = harness();
	await app.emit("session_start", {});
	await app.commands.get("purge").handler("enable", app.ctx);
	await app.commands.get("purge").handler("retry on", app.ctx);
	await app.commands.get("purge").handler("retry effort low", app.ctx);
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
	await app.emit("context_with_system", { messages: base() });
	await app.emit("before_provider_request", {
		payload: { contents: [{ role: "user", parts: [{ text: "hi" }] }] },
	});
	assert.ok(app.statuses.every((entry) => entry.text === undefined));
	assert.ok(app.notifications.some((entry) => entry.level === "warning" && entry.text.includes("不支持覆盖重试推理档")));
});

test("TUI mode opens custom overlay dashboard and returns to same row after editing prompt", async (t) => {
	await setup(t);
	const app = harness();
	const customCalls = [];
	app.ctx.mode = "tui";
	app.ctx.ui.editor = async () => "EDITED FROM OVERLAY";
	app.ctx.ui.custom = async (factory, options) => {
		customCalls.push(options);
		return await new Promise((resolve) => {
			const component = factory(
				{ terminal: { rows: 32 }, requestRender() {} },
				{ fg: (_c, s) => s, bold: (s) => s },
				null,
				resolve,
			);
			const lines = component.render(72);
			assert.ok(lines.some((line) => line.includes("Purge 管理台")));
			if (customCalls.length === 1) {
				component.handleInput("e");
			} else {
				assert.equal(component.currentItem().id, "promptEdit");
				assert.match(component.notice?.text ?? "", /已保存/);
				component.handleInput("\x1b");
			}
		});
	};

	await app.commands.get("purge").handler("", app.ctx);
	assert.equal(customCalls.length, 2);
	assert.equal(customCalls[0].overlay, true);
});

test("non-TUI mode falls back to select menu with live state labels", async (t) => {
	await setup(t);
	const app = harness();
	app.ctx.mode = "rpc";
	const seenOptions = [];
	app.ctx.ui.select = async (_title, options) => {
		seenOptions.push(options);
		if (seenOptions.length === 1) return options.find((item) => item.startsWith("总开关:"));
		return "返回";
	};
	await app.commands.get("purge").handler("", app.ctx);
	assert.equal(seenOptions.length, 2);
	assert.ok(seenOptions[0].includes("总开关: 关闭"));
	assert.ok(seenOptions[1].includes("总开关: 开启"));
});
