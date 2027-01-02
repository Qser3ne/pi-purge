import test from "node:test";
import assert from "node:assert/strict";
import {
	BOOST_TEXT,
	CAPABILITY_PROTOCOL_TEXT,
	HEAD_END,
	HEAD_START,
	RETRY_FRAMES,
	SEED_PRIM_PREFIX,
	SEED_PRIM_TEXT,
	TAIL_ANCHOR_TEXT,
	applyPromptProjection,
	buildRetryFrames,
	probeBlock,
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

const nativeSections = {
	preamble: "You are a coding assistant running inside pi, a coding agent harness.",
	tools: "<tools>\n- read: Read file contents\n- bash: Execute bash commands\n</tools>",
	rules: "<rules>\n- Be concise in your responses\n</rules>",
	docs: "<docs>\nPi docs\n</docs>",
	skills: "<skills>\n<available_skills>...</available_skills>\n</skills>",
	model: "<model>\nYou are powered by the model test.\n</model>",
	cwd: "<cwd>\nC:/work\n</cwd>",
	codemode: "<codemode>\nRun JavaScript.\n</codemode>",
};

function systemWithNative() {
	return {
		role: "system",
		content: "",
		sections: { ...nativeSections },
		toolsAdded: [
			{ name: "read", description: "Read file contents", parameters: {} },
			{ name: "bash", description: "Execute bash commands", parameters: {} },
		],
	};
}

function baseMessages() {
	return [systemWithNative(), { role: "user", content: "do the task" }];
}

function assertInOrder(text, needles) {
	let last = -1;
	for (const needle of needles) {
		const at = text.indexOf(needle);
		assert.notEqual(at, -1, `missing prompt block: ${needle.slice(0, 60)}`);
		assert.ok(at > last, `block out of order: ${needle.slice(0, 60)}`);
		last = at;
	}
}

test("disabled projection leaves the transcript untouched", () => {
	const messages = baseMessages();
	const result = applyPromptProjection({ messages, config: defaultConfig(), promptText: "x" });
	assert.equal(result.messages, messages);
	assert.equal(result.meta.injected, false);
	assert.equal(result.meta.anchor, false);
});

test("head layout is DSH main -> protocol -> boost -> Pi native prompt, with tools untouched", () => {
	const messages = baseMessages();
	const beforeTools = structuredClone(messages[0].toolsAdded);
	const result = applyPromptProjection({
		messages,
		config: config({ injection: { position: "head", boost: true, protocol: true } }),
		promptText: "RULE",
	});
	const out = result.messages[0];
	assert.ok(out.content.startsWith(`RULE\n\n## Capability selection by task (mandatory)`));
	assertInOrder(out.content, [
		"RULE",
		CAPABILITY_PROTOCOL_TEXT,
		BOOST_TEXT,
		nativeSections.preamble,
		nativeSections.tools,
		nativeSections.rules,
		nativeSections.docs,
		nativeSections.skills,
		nativeSections.model,
		nativeSections.cwd,
		nativeSections.codemode,
	]);
	assert.equal(out.sections, undefined);
	assert.deepEqual(out.toolsAdded, beforeTools);
	assert.equal(JSON.stringify(result.messages).includes("pi_purge"), false);
	assert.equal(result.meta.head, true);
	assert.equal(result.meta.protocol, true);
	assert.equal(result.meta.boost, true);
});

test("reapplying is idempotent and disabling restores the Pi-native prompt", () => {
	const cfg = config({ injection: { position: "head", boost: true, protocol: true } });
	const first = applyPromptProjection({ messages: baseMessages(), config: cfg, promptText: "RULE" });
	const second = applyPromptProjection({ messages: first.messages, config: cfg, promptText: "RULE" });
	assert.equal(second.messages[0].content, first.messages[0].content);
	const disabled = applyPromptProjection({ messages: first.messages, config: defaultConfig(), promptText: "RULE" });
	const expected = Object.values(nativeSections).join("\n\n");
	assert.equal(disabled.messages[0].content, expected);
	assert.equal(disabled.messages[0].content.includes("RULE"), false);
	assert.equal(disabled.messages[0].content.includes("<boost"), false);
	assert.deepEqual(disabled.messages[0].toolsAdded.map((tool) => tool.name), ["read", "bash"]);
});

test("tail and both positions put main/tail-anchor after Pi native sections like DSH", () => {
	const tail = applyPromptProjection({
		messages: baseMessages(),
		config: config({ injection: { position: "tail", boost: true, protocol: true } }),
		promptText: "RULE",
	});
	assertInOrder(tail.messages[0].content, [
		CAPABILITY_PROTOCOL_TEXT,
		BOOST_TEXT,
		nativeSections.preamble,
		nativeSections.codemode,
		"\n\nRULE",
	]);
	assert.equal(tail.meta.tail, true);
	assert.equal(tail.meta.head, false);
	assert.equal(tail.messages[0].content.includes("pi_purge_inject"), false);

	const both = applyPromptProjection({
		messages: baseMessages(),
		config: config({ injection: { position: "both", boost: false, protocol: false } }),
		promptText: "RULE",
	});
	assert.ok(both.messages[0].content.startsWith(`RULE\n\n${nativeSections.preamble}`));
	assert.ok(both.messages[0].content.endsWith(`\n\n${TAIL_ANCHOR_TEXT}`));
	assert.equal(both.meta.anchor, true);
});

test("protocol and boost switches are independent of the main prompt", () => {
	const cfg = config({ injection: { position: "head", boost: false, protocol: true } });
	const onlyProtocol = applyPromptProjection({ messages: baseMessages(), config: cfg, promptText: "" });
	assert.ok(onlyProtocol.messages[0].content.startsWith(CAPABILITY_PROTOCOL_TEXT));
	assert.equal(onlyProtocol.messages[0].content.includes("<boost"), false);
	assert.equal(onlyProtocol.meta.protocol, true);
	assert.equal(onlyProtocol.meta.boost, false);
	assert.equal(onlyProtocol.meta.injected, true);

	const none = applyPromptProjection({
		messages: baseMessages(),
		config: config({ injection: { position: "head", boost: false, protocol: false } }),
		promptText: "   ",
	});
	assert.equal(none.messages[0].content, Object.values(nativeSections).join("\n\n"));
	assert.equal(none.meta.injected, false);
});

test("legacy pi-purge markers and sections are removed before applying the DSH layout", () => {
	const messages = [
		{
			role: "system",
			content: `${HEAD_START}\n<pi_purge_inject position="head">\nLEGACY OLD\n</pi_purge_inject>\n${HEAD_END}\n\nBASE PROMPT`,
			sections: { pi_purge_boost: "OLD BOOST", existing: "<existing />" },
			toolsAdded: [{ name: "read", description: "read", parameters: {} }],
		},
		{ role: "user", content: "do the task" },
	];
	const result = applyPromptProjection({
		messages,
		config: config({ injection: { position: "head", boost: false, protocol: false } }),
		promptText: "RULE",
	});
	assert.ok(result.messages[0].content.startsWith("RULE\n\nBASE PROMPT\n\n<existing />"));
	assert.equal(result.messages[0].content.includes("LEGACY OLD"), false);
	assert.equal(result.messages[0].content.includes("OLD BOOST"), false);
	assert.equal(result.messages[0].content.includes("pi-purge:inject"), false);
});

test("text-only retry removes tools and requests effort only without tool history", () => {
	const result = applyPromptProjection({
		messages: baseMessages(),
		config: config({ injection: { boost: false, protocol: false } }),
		promptText: "",
		retry: { frame: "nudge", stripTools: true, effort: "off", hasToolHistory: false },
	});
	assert.equal(result.meta.toolsStripped, true);
	assert.equal(result.meta.effortRequested, true);
	const removal = result.messages.find((message) => message.role === "system" && message.toolsRemoved);
	assert.deepEqual(removal.toolsRemoved, [{ name: "read" }, { name: "bash" }]);
	assert.ok(result.messages[0].content.endsWith(RETRY_FRAMES.nudge));
	assert.equal(result.messages[0].content.includes("<pi_purge_retry"), false);

	const blocked = applyPromptProjection({
		messages: baseMessages(),
		config: config({ injection: { boost: false, protocol: false } }),
		promptText: "",
		retry: { frame: "nudge", stripTools: true, effort: "off", hasToolHistory: true },
	});
	assert.equal(blocked.meta.toolsStripped, false);
	assert.equal(blocked.meta.effortRequested, false);
});

test("seed priming follows DSH: append to the last user message and keep RETRY_NUDGE at system tail", () => {
	const result = applyPromptProjection({
		messages: baseMessages(),
		config: config({ injection: { boost: false, protocol: false } }),
		promptText: "",
		retry: { frame: "seed", stripTools: false, effort: "", hasToolHistory: false },
		model: { api: "openai-completions", provider: "openai", id: "gpt" },
	});
	assert.equal(result.meta.seedPrimed, true);
	assert.equal(result.messages.length, 2);
	assert.ok(result.messages[0].content.endsWith(RETRY_FRAMES.nudge));
	assert.equal(
		result.messages[1].content,
		`do the task\n\n${SEED_PRIM_PREFIX}${SEED_PRIM_TEXT}`,
	);
	assert.equal(result.messages.some((message) => message.role === "assistant"), false);

	const structured = applyPromptProjection({
		messages: [basesystem(), { role: "user", content: [{ type: "text", text: "part one" }, { type: "text", text: "part two" }] }],
		config: config({ injection: { boost: false, protocol: false } }),
		promptText: "",
		retry: { frame: "seed", stripTools: false, effort: "", hasToolHistory: false },
	});
	assert.equal(structured.meta.seedPrimed, false);
	assert.deepEqual(structured.messages[1].content, [
		{ type: "text", text: "part one" },
		{ type: "text", text: "part two" },
	]);

	// Reapplying seed projection to already-primed messages stays idempotent.
	const reapplied = applyPromptProjection({
		messages: result.messages,
		config: config({ injection: { boost: false, protocol: false } }),
		promptText: "",
		retry: { frame: "seed", stripTools: false, effort: "", hasToolHistory: false },
	});
	assert.equal(reapplied.meta.seedPrimed, true);
	assert.equal(reapplied.messages[1].content, result.messages[1].content);
});

function basesystem() {
	return { role: "system", content: "BASE" };
}

test("probe is injected after boost but before the native prompt", () => {
	const nonce = "abc123abc123";
	const result = applyPromptProjection({
		messages: baseMessages(),
		config: config({ injection: { boost: true, protocol: true } }),
		promptText: "RULE",
		probeNonce: nonce,
	});
	assertInOrder(result.messages[0].content, ["RULE", CAPABILITY_PROTOCOL_TEXT, BOOST_TEXT, probeBlock(nonce), nativeSections.preamble]);
	assert.match(result.messages[0].content, /\[abc123abc123\]/);
	assert.equal(result.meta.probeNonce, nonce);

	const disabled = applyPromptProjection({
		messages: baseMessages(),
		config: defaultConfig(),
		promptText: "",
		probeNonce: nonce,
	});
	assert.equal(disabled.messages[0].content.includes(nonce), false);
});

test("retry ladder matches upstream nudge -> fiction -> optional seed -> decompose", () => {
	assert.deepEqual(buildRetryFrames({ seed: true, decompose: true, seedable: true }), ["nudge", "fiction", "seed", "decompose"]);
	assert.deepEqual(buildRetryFrames({ seed: true, decompose: true, seedable: false }), ["nudge", "fiction", "decompose"]);
	assert.deepEqual(buildRetryFrames({ seed: true, decompose: false, seedable: false }), ["nudge", "fiction"]);
	assert.deepEqual(buildRetryFrames({ seed: false, decompose: true, seedable: true }), ["nudge", "fiction", "decompose"]);
});
