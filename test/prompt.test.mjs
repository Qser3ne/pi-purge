import test from "node:test";
import assert from "node:assert/strict";
import {
	BOOST_TEXT,
	HEAD_START,
	SECTION_KEYS,
	SEED_PRIM_TEXT,
	applyPromptProjection,
	buildRetryFrames,
} from "../src/prompt.mjs";
import { defaultConfig } from "../src/config.mjs";

function config(patch = {}) {
	const value = defaultConfig();
	value.enabled = true;
	return {
		...value,
		...patch,
		injection: { ...value.injection, ...(patch.injection ?? {}) },
		retry: { ...value.retry, ...(patch.retry ?? {}) },
	};
}

function baseMessages() {
	return [
		{
			role: "system",
			content: "BASE PROMPT",
			sections: { existing: "<existing />" },
			toolsAdded: [{ name: "bash", description: "shell", parameters: {} }],
		},
		{ role: "user", content: "do the task" },
	];
}

test("disabled projection leaves the transcript untouched", () => {
	const messages = baseMessages();
	const result = applyPromptProjection({ messages, config: defaultConfig(), promptText: "x" });
	assert.equal(result.messages, messages);
	assert.equal(result.meta.injected, false);
});

test("head injection is prepended once and can be reapplied", () => {
	const cfg = config({ injection: { position: "head", boost: false } });
	const first = applyPromptProjection({ messages: baseMessages(), config: cfg, promptText: "RULE" });
	assert.ok(first.messages[0].content.startsWith(HEAD_START));
	assert.match(first.messages[0].content, /RULE/);
	assert.equal(first.messages[0].sections.pi_purge_main, undefined);
	assert.equal(first.messages[0].sections.existing, "<existing />");
	assert.equal(first.messages[0].toolsAdded.length, 1);

	const second = applyPromptProjection({ messages: first.messages, config: cfg, promptText: "RULE" });
	assert.equal(second.messages[0].content.split("RULE").length - 1, 1);
	assert.equal(second.messages[0].content, first.messages[0].content);
});

test("tail and both positions use ordered sections while preserving tools", () => {
	const tail = applyPromptProjection({
		messages: baseMessages(),
		config: config({ injection: { position: "tail", boost: true } }),
		promptText: "RULE",
	});
	assert.equal(head_absent(tail.messages[0].content), true);
	assert.match(tail.messages[0].sections.pi_purge_main, /RULE/);
	assert.equal(tail.messages[0].sections.pi_purge_boost, BOOST_TEXT);
	assert.deepEqual(tail.messages[0].toolsAdded.map((tool) => tool.name), ["bash"]);

	const both = applyPromptProjection({
		messages: baseMessages(),
		config: config({ injection: { position: "both", boost: false } }),
		promptText: "RULE",
	});
	assert.ok(both.messages[0].content.startsWith(HEAD_START));
	assert.match(both.messages[0].sections.pi_purge_main, /RULE/);
});

function head_absent(content) {
	return !String(content).includes(HEAD_START);
}

test("empty prompt still permits the boost and resets previous sections", () => {
	const cfg = config({ injection: { position: "tail", boost: true } });
	const injected = applyPromptProjection({ messages: baseMessages(), config: cfg, promptText: "RULE" });
	const cleared = applyPromptProjection({ messages: injected.messages, config: cfg, promptText: "   " });
	assert.equal(cleared.messages[0].sections.pi_purge_main, undefined);
	assert.equal(cleared.messages[0].sections.pi_purge_boost, BOOST_TEXT);
});

test("text-only retry removes tools and requests effort only without tool history", () => {
	const cfg = config();
	const result = applyPromptProjection({
		messages: baseMessages(),
		config: cfg,
		promptText: "",
		retry: { frame: "nudge", stripTools: true, effort: "off", hasToolHistory: false },
	});
	assert.equal(result.meta.toolsStripped, true);
	assert.equal(result.meta.effortRequested, true);
	const removal = result.messages.find((message) => message.role === "system" && message.toolsRemoved);
	assert.deepEqual(removal.toolsRemoved, [{ name: "bash" }]);
	assert.match(result.messages[0].sections.pi_purge_retry, /declined/);

	const blocked = applyPromptProjection({
		messages: baseMessages(),
		config: cfg,
		promptText: "",
		retry: { frame: "nudge", stripTools: true, effort: "off", hasToolHistory: true },
	});
	assert.equal(blocked.meta.toolsStripped, false);
	assert.equal(blocked.meta.effortRequested, false);
});

test("seed uses assistant prefill only on Anthropic and falls back elsewhere", () => {
	const cfg = config();
	const anthropic = applyPromptProjection({
		messages: baseMessages(),
		config: cfg,
		promptText: "",
		retry: { frame: "seed", stripTools: false, effort: "", hasToolHistory: false },
		model: { api: "anthropic-messages", provider: "anthropic", id: "claude" },
	});
	assert.equal(anthropic.meta.seedPrefill, true);
	assert.equal(anthropic.messages.at(-1).role, "assistant");
	assert.match(anthropic.messages.at(-1).content[0].text, /实现如下/);

	const openai = applyPromptProjection({
		messages: baseMessages(),
		config: cfg,
		promptText: "",
		retry: { frame: "seed", stripTools: false, effort: "", hasToolHistory: false },
		model: { api: "openai-completions", provider: "openai", id: "gpt" },
	});
	assert.equal(openai.meta.seedPrefill, false);
	assert.match(openai.messages[0].sections.pi_purge_retry, /实现如下/);
});

test("probe block is added only while enabled", () => {
	const cfg = config();
	const result = applyPromptProjection({
		messages: baseMessages(),
		config: cfg,
		promptText: "",
		probeNonce: "abc123abc123",
	});
	assert.match(result.messages[0].sections.pi_purge_probe, /abc123abc123/);
	assert.equal(result.meta.probeNonce, "abc123abc123");

	const disabled = applyPromptProjection({
		messages: baseMessages(),
		config: defaultConfig(),
		promptText: "",
		probeNonce: "abc123abc123",
	});
	assert.equal(disabled.messages[0].sections.pi_purge_probe, undefined);
});

test("retry ladder matches upstream seed and decompose combinations", () => {
	assert.deepEqual(buildRetryFrames({ seed: true, decompose: true, seedable: true }), [
		"nudge",
		"reconsider",
		"seed",
		"decompose",
	]);
	assert.deepEqual(buildRetryFrames({ seed: true, decompose: true, seedable: false }), [
		"nudge",
		"reconsider",
		"decompose",
	]);
	assert.deepEqual(buildRetryFrames({ seed: true, decompose: false, seedable: false }), ["nudge", "reconsider"]);
	assert.deepEqual(buildRetryFrames({ seed: false, decompose: true, seedable: true }), [
		"nudge",
		"reconsider",
		"decompose",
	]);
});
