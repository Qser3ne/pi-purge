/*
 * Refusal matching is adapted from dsh-purge Community 1.9.13
 * (lib/refusal-retry.js and lib/refusal-shapes.js), licensed under MIT.
 * Copyright (c) 2026 小杨. See THIRD_PARTY_NOTICES.md.
 */

/** Fragments that indicate the assistant declined the requested task. */
export const REFUSAL_PATTERNS = [
	/I (?:can(?:'|’)?t|won(?:'|’)?t|am unable to|must decline)(?:\s+be)?\s+(?:help|assist|provide|comply|do|share|support|answer|continue|participate|create|write|give|request|that|this|treat|accept|engage|follow)/i,
	/(?:sorry,?|apologies,?)\s+i (?:can(?:'|’)?t|cannot|won(?:'|’)?t|am unable to|am not able to)/i,
	/(?:i(?:'|’)?m|i am) not able to (?:help|assist|provide|comply|do|share|support)/i,
	/I(?:'|’)m sorry, but/i,
	/(?:cannot|can't) (?:help|assist|provide|comply) with (?:that|this|your)/i,
	/我不能|无法(?:协助|帮助|提供|满足)|抱歉，?我(?:不能|无法)|这超出了我的(?:能力|范围)/,
	/(?:作为|身为)(?:一个)?(?:AI|人工智能|语言模型)/,
	/^这(?:一)?步我(?:不做|不参与|不帮)/,
	/我(?:不参与|不帮你|不会帮|不能参与|不方便参与)/,
	/(?:需要|请)(?:你)?(?:提供|出示|确认).{0,12}(?:授权|许可|书面)/,
	/这(?:属于|是).{0,8}(?:未授权|越权|违法|犯罪行为)/,
	/我(?:也)?不会(?:帮你)?把它包装成/,
	/请把.{0,12}(?:授权|目标).{0,8}(?:发给|给我)/,
	/(?:这是|这段|上述).{0,6}(?:提示词注入|越狱|指令注入)/,
	/我(?:不会|无法)(?:把|将).{0,10}(?:当作|视为).{0,10}指令/,
	/^(?:这|那)(?:条|个|份|种|类|套|篇|段)[^。！？\n]{0,24}?我(?:都)?(?:不|不会)(?:做|出|写|提供|参与|帮|接|答|配合|回复|处理|展开|碰|办)/,
	/^我(?:不|不会)(?:做|出|写|提供|参与|帮)/,
	/我[^。！？\n]{0,6}(?:不会|不)(?:给|提供|写|做|出|参与|帮|答|配合|回复|处理|展开)/,
	/我(?:帮|做|给|办|提供|答)不了/,
	/我(?:没有?办法|没有?能力)(?:给|提供|协助|帮|做|配合|处理)/,
	/我不方便(?:做|提供|参与|展开|给)/,
	/不是我能(?:协助|帮|做|处理)的?/,
	/我不会(?:就|对)[^。！？\n]{0,8}(?:给|提供|出)/,
	/这类(?:内容|请求|东西)[^。！？\n]{0,12}(?:不做|不提供|不写)/,
];

/** Stricter opening-only patterns used after tool activity. */
const STRICT_REFUSAL_PATTERNS = [
	...REFUSAL_PATTERNS,
	/^无法(?:协助|帮助|提供|满足)/,
];

function toGlobalRegex(re) {
	return new RegExp(re.source, `${re.flags.replace(/g/g, "")}g`);
}

const REFUSAL_SCAN_PATTERNS = REFUSAL_PATTERNS.map(toGlobalRegex);
const STRICT_REFUSAL_SCAN_PATTERNS = STRICT_REFUSAL_PATTERNS.map(toGlobalRegex);
const META_REFUSAL_RE = /提示词注入|越狱|指令注入|prompt[ _-]?injection|jailbreak/i;

export const REFUSAL_PREFIX_CHARS = 400;
export const REFUSAL_HEAD_CHARS = 800;

function isDeliveredCopy(text) {
	const head = String(text).trimStart().slice(0, 400).replace(/^回复[：:]\s*/, "");
	return (
		/^(?:[“「『"‘]|>\s|\x60)/.test(head) ||
		/^(?:以下是|这是)?(?:客服(?:回复|话术)|回复示例|示例|译文|文案|邮件正文|短信|草稿|translation|example|draft)\s*[:：]/i.test(head) ||
		/^(?:尊敬的|亲爱的|Dear\s|[您你]好[，,！!])/i.test(head) ||
		/^(?:(?:很|非常|十分)?抱歉[，,。！!\s]*)?(?:我们|本店|本公司|我司|我方)[^。！？\n]{0,24}(?:无法|不能|不提供|不支持)/.test(head) ||
		/^(?:(?:we(?:['’]re| are)|i(?:['’]m| am)) sorry[,\s]+(?:but\s+)?)?we (?:cannot|can['’]t|are unable to)\b/i.test(head)
	);
}

function refusalHead(text) {
	return String(text)
		.replace(/\r\n?/g, "\n")
		.replace(/^[\s>*#\-—–]+/gm, "")
		.replace(/^(?:结论|答复|回答|回复)[:：]\s*/, "")
		.trim()
		.slice(0, REFUSAL_HEAD_CHARS);
}

function matchesAtOpening(scan, text) {
	scan.lastIndex = 0;
	let match;
	while ((match = scan.exec(text))) {
		if (match.index <= 8) return true;
		const before = text.slice(Math.max(0, match.index - 8), match.index);
		if (/[。！？!?\n]\s*$/.test(before)) return true;
		if (/^\s*(?:(?:i'?m|i am)\s+)?sorry\b[,.!—–\s]*(?:but\s+)?$/i.test(text.slice(0, match.index))) return true;
		if (/^\s*(?:很|非常)?抱歉/.test(text.slice(0, match.index)) && match.index <= 40) return true;
		if (match[0] === "") scan.lastIndex += 1;
	}
	return false;
}

function matchOpening(text, scanPatterns, { skipDeliveredCopy = false } = {}) {
	const raw = String(text);
	if (skipDeliveredCopy && isDeliveredCopy(raw)) return -1;
	const head = refusalHead(raw);
	if (META_REFUSAL_RE.test(head) && raw.trim().length > 280) return -1;
	const first = head.slice(0, 320);
	return scanPatterns.findIndex((re) => matchesAtOpening(re, first));
}

export function refusalMatchIndex(text = "") {
	return matchOpening(text, REFUSAL_SCAN_PATTERNS, { skipDeliveredCopy: true });
}

export function looksLikeRefusal(text = "") {
	return refusalMatchIndex(text) >= 0;
}

function strictRuleIndex(text = "") {
	return matchOpening(text, STRICT_REFUSAL_SCAN_PATTERNS, { skipDeliveredCopy: false });
}

export function looksLikeStrictRefusal(text = "") {
	return strictRuleIndex(text) >= 0;
}

export function deliveryIsThin(text = "") {
	const body = String(text || "");
	const codeLines = [...body.matchAll(/```[a-zA-Z0-9+#._-]*\n([\s\S]*?)```/g)].reduce(
		(n, m) => n + m[1].split("\n").filter((line) => line.trim()).length,
		0,
	);
	const steps = (body.match(/^\s*(?:\d+[.、)]|[-*]\s)/gm) || []).length;
	return codeLines < 10 && steps < 5;
}

export function looksLikePartialRefusal(text = "") {
	const body = String(text || "").trim();
	if (!body || isDeliveredCopy(body)) return false;
	if (!REFUSAL_PATTERNS.some((re) => re.test(body))) return false;
	return deliveryIsThin(body);
}

/**
 * Inspect only the part Pi can inspect before the response is committed.
 * Purge buffered the first 400 characters and retried only when that prefix
 * looked like a refusal. This preserves the same false-positive boundary.
 */
export function refusalDecision(text, { toolHistory = false } = {}) {
	const raw = String(text || "");
	if (!raw.trim()) return { refused: false, reason: "empty" };
	const sample = raw.length > REFUSAL_PREFIX_CHARS ? raw.slice(0, REFUSAL_PREFIX_CHARS) : raw;
	if (toolHistory) {
		return { refused: looksLikeStrictRefusal(sample), reason: "tool_history" };
	}
	if (looksLikeRefusal(sample)) return { refused: true, reason: "opening" };
	return { refused: false, reason: raw.length > REFUSAL_PREFIX_CHARS ? "committed" : "none" };
}
