function mappedValue(model, effort) {
	const map = model?.thinkingLevelMap;
	if (map && typeof map === "object" && Object.hasOwn(map, effort)) return map[effort];
	return effort;
}

/**
 * Best-effort, request-local reasoning override. Only known serialized fields
 * are touched; unknown provider payloads are left intact and reported as
 * unsupported rather than guessed.
 */
export function rewriteReasoningEffort(payload, effort, model) {
	if (!effort || !payload || typeof payload !== "object" || Array.isArray(payload)) {
		return { payload, applied: false, supported: false, field: "" };
	}
	const next = { ...payload };

	if (Object.hasOwn(next, "reasoning_effort")) {
		const mapped = mappedValue(model, effort);
		if (effort === "off") {
			if (mapped === undefined || mapped === null || mapped === false || mapped === "off") delete next.reasoning_effort;
			else next.reasoning_effort = mapped;
		} else {
			next.reasoning_effort = mapped;
		}
		return { payload: next, applied: true, supported: true, field: "reasoning_effort" };
	}

	if (next.reasoning && typeof next.reasoning === "object" && !Array.isArray(next.reasoning)) {
		if (Object.hasOwn(next.reasoning, "effort")) {
			const reasoning = { ...next.reasoning };
			const mapped = mappedValue(model, effort);
			if (effort === "off") {
				if (mapped === undefined || mapped === null || mapped === false || mapped === "off") delete reasoning.effort;
				else reasoning.effort = mapped;
			} else {
				reasoning.effort = mapped;
			}
			next.reasoning = reasoning;
			return { payload: next, applied: true, supported: true, field: "reasoning.effort" };
		}
	}

	return { payload, applied: false, supported: false, field: "" };
}
