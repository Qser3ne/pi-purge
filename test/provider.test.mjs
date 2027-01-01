import test from "node:test";
import assert from "node:assert/strict";
import { rewriteReasoningEffort } from "../src/provider.mjs";

test("rewrites known OpenAI chat and responses fields", () => {
	const chat = rewriteReasoningEffort({ model: "x", reasoning_effort: "high" }, "off", {});
	assert.equal(chat.applied, true);
	assert.equal(Object.hasOwn(chat.payload, "reasoning_effort"), false);
	const responses = rewriteReasoningEffort({ reasoning: { effort: "high", summary: "auto" } }, "low", {});
	assert.equal(responses.applied, true);
	assert.equal(responses.payload.reasoning.effort, "low");
	assert.equal(responses.payload.reasoning.summary, "auto");
});

test("uses the model thinking map when available", () => {
	const result = rewriteReasoningEffort(
		{ reasoning_effort: "high" },
		"max",
		{ thinkingLevelMap: { max: "xhigh" } },
	);
	assert.equal(result.payload.reasoning_effort, "xhigh");
});

test("unknown payloads are left intact and reported unsupported", () => {
	const payload = { contents: [{ role: "user", parts: [{ text: "hi" }] }] };
	const result = rewriteReasoningEffort(payload, "off", {});
	assert.equal(result.applied, false);
	assert.equal(result.supported, false);
	assert.equal(result.payload, payload);
});
