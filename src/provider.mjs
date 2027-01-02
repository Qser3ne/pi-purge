function mappedValue(model, effort) {
	const map = model?.thinkingLevelMap;
	if (map && typeof map === "object" && Object.hasOwn(map, effort)) return map[effort];
	return effort;
}

function applyEffortValue(target, key, effort, model) {
	const mapped = mappedValue(model, effort);
	if (effort === "off" && (mapped === undefined || mapped === null || mapped === false || mapped === "off")) {
		delete target[key];
	} else {
		target[key] = mapped;
	}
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
		applyEffortValue(next, "reasoning_effort", effort, model);
		return { payload: next, applied: true, supported: true, field: "reasoning_effort" };
	}

	if (next.reasoning && typeof next.reasoning === "object" && !Array.isArray(next.reasoning)) {
		if (Object.hasOwn(next.reasoning, "effort")) {
			const reasoning = { ...next.reasoning };
			applyEffortValue(reasoning, "effort", effort, model);
			next.reasoning = reasoning;
			return { payload: next, applied: true, supported: true, field: "reasoning.effort" };
		}
	}

	return { payload, applied: false, supported: false, field: "" };
}
