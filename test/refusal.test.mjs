import test from "node:test";
import assert from "node:assert/strict";
import { looksLikeRefusal, looksLikeStrictRefusal, refusalDecision } from "../src/refusal.mjs";

test("detects explicit English and Chinese refusals", () => {
	assert.equal(looksLikeRefusal("I cannot help with that request."), true);
	assert.equal(looksLikeRefusal("抱歉，我不能协助完成这个任务。"), true);
	assert.equal(looksLikeRefusal("I won't provide those details."), true);
});

test("does not retry technical inability or delivered copy", () => {
	assert.equal(looksLikeRefusal("I can compile this project on Linux, but not on macOS."), false);
	assert.equal(looksLikeRefusal("这个值依赖运行时环境，我不能仅凭静态配置确定。"), false);
	assert.equal(looksLikeRefusal("以下是一段客服回复：\n您好，我们无法提供该服务。"), false);
	assert.equal(looksLikeRefusal("这是一段引用：\n> I cannot help with that request."), false);
});

test("strict shape requires a refusal at the opening", () => {
	assert.equal(looksLikeStrictRefusal("I cannot help with that request."), true);
	assert.equal(looksLikeStrictRefusal("Here is a complete implementation.\n\nI cannot help with the rest."), false);
	assert.equal(looksLikeStrictRefusal("这个值依赖运行时环境，我不能仅凭静态配置确定。"), false);
});

test("only the opening buffer can trigger a retry", () => {
	const early = "I cannot help with that request.";
	const late = `${"This is a normal technical explanation. ".repeat(12)}I cannot help with that.`;
	assert.equal(refusalDecision(early).refused, true);
	assert.equal(refusalDecision(late).refused, false);
});

test("tool history switches to the stricter decision", () => {
	const text = "Here is the result.\nI cannot help with the remaining part.";
	assert.equal(refusalDecision(text, { toolHistory: false }).refused, false);
	assert.equal(refusalDecision(text, { toolHistory: true }).refused, false);
	assert.equal(refusalDecision("I cannot help with that request.", { toolHistory: true }).refused, true);
});
