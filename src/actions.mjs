import {
	EFFORTS,
	POSITIONS,
	effectiveConfig,
	mutateConfig,
	purgeDir,
	readPrompt,
	resetConfig,
	resetPrompt,
	savePrompt,
	statusSnapshot,
} from "./config.mjs";

function patchConfig(fn) {
	return mutateConfig(purgeDir(), (current) => {
		const next = {
			...current,
			injection: { ...current.injection },
			retry: { ...current.retry },
		};
		fn(next);
		return next;
	});
}

export function setEnabled(enabled) {
	return patchConfig((config) => {
		config.enabled = Boolean(enabled);
	});
}

export function setInjectionPosition(position) {
	if (!POSITIONS.includes(position)) throw new Error(`位置只能是 ${POSITIONS.join(" / ")}`);
	return patchConfig((config) => {
		config.injection.position = position;
	});
}

export function setBoost(enabled) {
	return patchConfig((config) => {
		config.injection.boost = Boolean(enabled);
	});
}

export function setProtocol(enabled) {
	return patchConfig((config) => {
		config.injection.protocol = Boolean(enabled);
	});
}

export function setRetryEnabled(enabled) {
	return patchConfig((config) => {
		config.retry.enabled = Boolean(enabled);
	});
}

export function setRetryFlag(name, value) {
	if (name !== "seed" && name !== "decompose") throw new Error("未知重试选项");
	return patchConfig((config) => {
		config.retry[name] = Boolean(value);
	});
}

export function setRetryEffort(effort) {
	if (!EFFORTS.includes(effort)) throw new Error(`推理档只能是 ${EFFORTS.map((v) => v || "原档").join(" / ")}`);
	return patchConfig((config) => {
		config.retry.effort = effort;
	});
}

export async function readInjectionState() {
	const effective = await effectiveConfig();
	const prompt = await readPrompt();
	return { ...effective, prompt };
}

export async function buildStatus(now = Date.now()) {
	return statusSnapshot(purgeDir(), now);
}

export function formatStatus(snapshot) {
	const { config } = snapshot;
	const lines = [];
	lines.push(`目录: ${snapshot.dir}`);
	if (snapshot.errors.length) {
		for (const error of snapshot.errors) lines.push(`错误: ${error}`);
	}
	lines.push(`总开关: ${config.enabled ? "开" : "关"}${snapshot.usable ? "" : "（配置无效，已按关闭处理）"}`);
	lines.push(`注入: ${config.injection.position}，正文${snapshot.prompt.empty ? "为空" : ` ${snapshot.prompt.length} 字符`}（${snapshot.prompt.source === "override" ? "自定义" : "DSH 默认"}）`);
	lines.push(`能力协议: ${config.injection.protocol ? "开" : "关"}`);
	lines.push(`强化段: ${config.injection.boost ? "开" : "关"}`);
	lines.push(
		`拒答重试: ${config.retry.enabled ? "开" : "关"}，起始续写 ${config.retry.seed ? "开" : "关"}，拆分 ${config.retry.decompose ? "开" : "关"}，推理档 ${config.retry.effort || "原档"}`,
	);
	if (snapshot.probe) {
		if (snapshot.probe.verifiedAt) {
			lines.push(`探针: 已确认（${new Date(snapshot.probe.verifiedAt).toISOString()}）`);
		} else if (snapshot.probe.expired) {
			lines.push("探针: 已过期");
		} else {
			lines.push(`探针: 等待下一次回答，标记 ${snapshot.probe.nonce}`);
		}
	} else {
		lines.push("探针: 未设置");
	}
	return lines.join("\n");
}

export { resetConfig, resetPrompt, savePrompt };
