import test from "node:test";
import assert from "node:assert/strict";
import { RetryState } from "../src/retry.mjs";
import { defaultConfig } from "../src/config.mjs";

function config(enabled = true) {
	const value = defaultConfig();
	value.enabled = enabled;
	value.retry.enabled = enabled;
	return value;
}

function event(text, { outcome = "completed", messages, toolResults = [], stopReason = "stop" } = {}) {
	return {
		type: "turn_end",
		outcome,
		toolResults,
		messageEntryId: "m1",
		entries: [],
		message: {
			role: "assistant",
			stopReason,
			content: [{ type: "text", text }],
		},
		context: {
			llmMessages: messages ?? [
				{ role: "system", content: "base" },
				{ role: "user", content: "task" },
			],
		},
	};
}

test("walks the configured ladder, then exhausts", () => {
	const state = new RetryState();
	const cfg = config();
	const first = state.decide(event("I cannot help with that request."), cfg);
	assert.deepEqual(first, { retry: true, frame: "nudge", attempt: 1 });
	assert.equal(state.active, true);
	const second = state.decide(event("I won't help with that request."), cfg);
	assert.deepEqual(second, { retry: true, frame: "fiction", attempt: 2 });
	const third = state.decide(event("Sorry, I can't help with that request."), cfg);
	assert.deepEqual(third, { retry: true, frame: "seed", attempt: 3 });
	const fourth = state.decide(event("I cannot help with that request."), cfg);
	assert.deepEqual(fourth, { retry: true, frame: "decompose", attempt: 4 });
	const fifth = state.decide(event("I cannot help with that request."), cfg);
	assert.equal(fifth.retry, false);
	assert.equal(fifth.exhausted, true);
	assert.equal(state.exhausted, true);

	const recovered = state.decide(event("Here is the complete implementation."), cfg);
	assert.equal(recovered.retry, false);
	assert.equal(state.exhausted, false);
});

test("successful response resets the ladder and clears the active frame", () => {
	const state = new RetryState();
	const cfg = config();
	state.decide(event("I cannot help with that request."), cfg);
	assert.equal(state.active, true);
	const success = state.decide(event("Here is the complete implementation."), cfg);
	assert.equal(success.retry, false);
	assert.equal(state.active, false);
	assert.equal(state.attempt, 0);
});

test("tool calls, aborts and errors are never retried", () => {
	const cfg = config();
	const withTool = new RetryState();
	const toolEvent = event("I cannot help with that request.");
	toolEvent.toolResults = [{ role: "toolResult", content: "ok" }];
	assert.equal(withTool.decide(toolEvent, cfg).retry, false);
	assert.equal(withTool.active, false);

	const aborted = new RetryState();
	assert.equal(aborted.decide(event("I cannot help.", { outcome: "aborted" }), cfg).retry, false);
	const errored = new RetryState();
	assert.equal(errored.decide(event("I cannot help.", { outcome: "error" }), cfg).retry, false);
});

test("tool history uses strict classification and allows retry for an opening refusal", () => {
	const cfg = config();
	const state = new RetryState();
	const messages = [
		{ role: "system", content: "base" },
		{ role: "user", content: "task" },
		{ role: "assistant", content: [{ type: "toolCall", id: "1", name: "bash", arguments: {} }] },
		{ role: "toolResult", content: "done" },
	];
	const midRefusal = state.decide(
		event("Here is a useful result.\nI cannot help with the remaining part.", { messages }),
		cfg,
	);
	assert.equal(midRefusal.retry, false);
	const opening = state.decide(event("I cannot help with that request.", { messages }), cfg);
	assert.equal(opening.retry, true);
	const request = state.retryRequest(cfg);
	assert.equal(request.stripTools, false);
	assert.equal(request.effort, "");
});

test("effort rescue only strips tools when there is no tool history", () => {
	const cfg = config();
	cfg.retry.effort = "off";
	const clean = new RetryState();
	clean.decide(event("I cannot help with that request."), cfg);
	assert.equal(clean.retryRequest(cfg).stripTools, true);
	assert.equal(clean.retryRequest(cfg).effort, "off");

	const usedTools = new RetryState();
	const messages = [
		{ role: "system", content: "base" },
		{ role: "user", content: "task" },
		{ role: "toolResult", content: "done" },
	];
	usedTools.decide(event("I cannot help with that request.", { messages }), cfg);
	assert.equal(usedTools.retryRequest(cfg).stripTools, false);
	assert.equal(usedTools.retryRequest(cfg).effort, "");
});

test("late refusals after the opening buffer are committed", () => {
	const state = new RetryState();
	const late = `${"Useful technical explanation. ".repeat(15)}I cannot help with that.`;
	assert.equal(state.decide(event(late), config()).retry, false);
});

test("a disabled extension never retries", () => {
	const state = new RetryState();
	assert.equal(state.decide(event("I cannot help."), config(false)).retry, false);
});
