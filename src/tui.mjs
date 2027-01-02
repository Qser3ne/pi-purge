import { EFFORTS, POSITIONS } from "./config.mjs";

const ANSI_SEQ_RE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|_[^\x07\x1b]*(?:\x07|\x1b\\))/g;
const ANSI_AT_START_RE = /^\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|_[^\x07\x1b]*(?:\x07|\x1b\\))/;

function isWideCodePoint(cp) {
	if (cp < 0x1100) return false;
	return (
		(cp >= 0x1100 && cp <= 0x115f) ||
		cp === 0x2329 ||
		cp === 0x232a ||
		(cp >= 0x2e80 && cp <= 0x303e) ||
		(cp >= 0x3040 && cp <= 0xa4cf) ||
		(cp >= 0xac00 && cp <= 0xd7a3) ||
		(cp >= 0xf900 && cp <= 0xfaff) ||
		(cp >= 0xfe10 && cp <= 0xfe19) ||
		(cp >= 0xfe30 && cp <= 0xfe6f) ||
		(cp >= 0xff01 && cp <= 0xff60) ||
		(cp >= 0xffe0 && cp <= 0xffe6) ||
		(cp >= 0x1f300 && cp <= 0x1faff) ||
		(cp >= 0x20000 && cp <= 0x3fffd)
	);
}

function isZeroWidthCodePoint(cp) {
	return (
		cp < 0x20 ||
		(cp >= 0x7f && cp <= 0x9f) ||
		(cp >= 0x0300 && cp <= 0x036f) ||
		(cp >= 0x200b && cp <= 0x200f) ||
		(cp >= 0x202a && cp <= 0x202e) ||
		(cp >= 0xfe00 && cp <= 0xfe0f) ||
		cp === 0xfeff
	);
}

export function charDisplayWidth(cp) {
	if (isZeroWidthCodePoint(cp)) return 0;
	return isWideCodePoint(cp) ? 2 : 1;
}

export function stripAnsi(str) {
	return String(str ?? "").replace(ANSI_SEQ_RE, "");
}

export function visibleWidth(str) {
	const plain = stripAnsi(str);
	let total = 0;
	for (const ch of plain) {
		total += charDisplayWidth(ch.codePointAt(0));
	}
	return total;
}

export function truncateVisible(str, maxWidth, ellipsis = "…") {
	const text = String(str ?? "");
	const limit = Math.max(0, Math.floor(maxWidth));
	if (limit === 0) return "";
	if (visibleWidth(text) <= limit) return text;

	const ellipsisWidth = visibleWidth(ellipsis);
	const budget = Math.max(0, limit - ellipsisWidth);
	let out = "";
	let width = 0;
	let index = 0;
	let hadAnsi = false;

	while (index < text.length) {
		if (text.charCodeAt(index) === 0x1b) {
			const match = ANSI_AT_START_RE.exec(text.slice(index));
			if (match) {
				out += match[0];
				index += match[0].length;
				hadAnsi = true;
				continue;
			}
		}
		const cp = text.codePointAt(index);
		const ch = String.fromCodePoint(cp);
		const w = charDisplayWidth(cp);
		if (width + w > budget) break;
		out += ch;
		width += w;
		index += ch.length;
	}

	if (ellipsisWidth <= limit) out += ellipsis;
	if (hadAnsi) out += "\x1b[0m";
	return out;
}

export function padVisible(str, targetWidth) {
	const width = Math.max(0, Math.floor(targetWidth));
	const fitted = truncateVisible(str, width);
	const pad = Math.max(0, width - visibleWidth(fitted));
	return pad > 0 ? `${fitted}${" ".repeat(pad)}` : fitted;
}

export function parseMenuKey(data, keybindings) {
	if (typeof data !== "string" || !data) return null;
	if (keybindings && typeof keybindings.matches === "function") {
		if (keybindings.matches(data, "tui.select.cancel")) return "cancel";
		if (keybindings.matches(data, "tui.select.up")) return "up";
		if (keybindings.matches(data, "tui.select.down")) return "down";
		if (keybindings.matches(data, "tui.select.confirm")) return "confirm";
		if (keybindings.matches(data, "tui.editor.cursorLeft")) return "left";
		if (keybindings.matches(data, "tui.editor.cursorRight")) return "right";
	}
	switch (data) {
		case "\x1b":
		case "\x1b[27u":
		case "\x03":
		case "\x1b[99;5u":
		case "q":
		case "Q":
			return "cancel";
		case "\x1b[A":
		case "\x1bOA":
		case "k":
		case "K":
			return "up";
		case "\x1b[B":
		case "\x1bOB":
		case "j":
		case "J":
			return "down";
		case "\x1b[D":
		case "\x1bOD":
		case "h":
		case "H":
			return "left";
		case "\x1b[C":
		case "\x1bOC":
		case "l":
		case "L":
			return "right";
		case "\r":
		case "\n":
		case "\x1b[13u":
			return "confirm";
		case " ":
		case "\x1b[32u":
			return "space";
		case "\x7f":
		case "\b":
		case "\x1b[3~":
		case "c":
		case "C":
			return "clear";
		case "e":
		case "E":
			return "edit";
		case "v":
		case "V":
			return "preview";
		case "p":
		case "P":
			return "probe";
		case "r":
		case "R":
			return "refresh";
		case "y":
		case "Y":
			return "yes";
		case "n":
		case "N":
			return "no";
		default:
			return null;
	}
}

export function formatPromptSummary(prompt) {
	if (!prompt) return "未知";
	const source = prompt.source === "override" ? "自定义" : "DSH 默认";
	if (prompt.empty) return `${source} (空)`;
	return `${source} (${Number(prompt.length || 0).toLocaleString("en-US")} 字)`;
}

export function formatProbeSummary(probe) {
	if (!probe) return "未设置";
	if (probe.invalid) return "状态损坏";
	if (probe.verifiedAt) return `已确认 [${probe.nonce}]`;
	if (probe.expired) return `已过期 [${probe.nonce}]`;
	return `等待回显 [${probe.nonce}]`;
}

export function formatEffortLabel(effort) {
	return effort || "原档";
}

function cycleList(list, current, delta) {
	const index = list.indexOf(current);
	const base = index >= 0 ? index : 0;
	return list[(base + delta + list.length) % list.length];
}

function wrapTheme(theme) {
	return {
		fg: (token, text) => (typeof theme?.fg === "function" ? theme.fg(token, text) : text),
		bold: (text) => (typeof theme?.bold === "function" ? theme.bold(text) : text),
	};
}

function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}

const SECTIONS = [
	{
		title: "基础与注入",
		items: [
			{
				id: "enabled",
				label: "总开关",
				description: "启用后对下一次模型请求生效，停用保留全部设置与正文",
			},
			{
				id: "position",
				label: "注入位置",
				description: "head 放系统提示开头；tail 放 Pi 原生段后；both 为头正文 + 尾锚点",
			},
			{
				id: "protocol",
				label: "能力选用协议",
				description: "引导模型优先按任务匹配并调用可用技能与 MCP 工具",
			},
			{
				id: "boost",
				label: "强化段",
				description: "在能力协议后追加覆盖级强化指令块，与主正文开关独立",
			},
			{
				id: "promptEdit",
				label: "注入正文",
				description: "按 Enter 或 e 打开编辑器自定义正文，保存后下一次请求生效",
			},
			{
				id: "promptPreview",
				label: "实际注入预览",
				description: "按 Enter 或 v 查看当前配置下实际组装的注入分层预览",
			},
		],
	},
	{
		title: "拒答重试",
		items: [
			{
				id: "retryEnabled",
				label: "拒答重试",
				description: "检测已完成回答开头 400 字的明确拒答，移除该轮并按阶梯重试",
			},
			{
				id: "retrySeed",
				label: "起始续写 (seed)",
				description: "仅在末条可见用户消息为单一文本块时，于其末尾追加续写引导",
			},
			{
				id: "retryDecompose",
				label: "拆分说明 (decompose)",
				description: "重试阶梯末档：要求模型仅先输出最关键的单个步骤或代码片段",
			},
			{
				id: "retryEffort",
				label: "重试推理档",
				description: "←/→ 切换；非原档且无工具历史时剥离工具声明并尝试覆盖推理档",
			},
		],
	},
	{
		title: "诊断与维护",
		items: [
			{
				id: "probe",
				label: "注入探针",
				description: "Enter/p 生成 30 分钟有效标记验证链路送达；c/Backspace 清除探针",
			},
			{
				id: "resetPrompt",
				label: "重置注入正文",
				description: "删除自定义 prompt.md 覆盖，恢复内置 dsh-purge 默认正文",
			},
			{
				id: "resetAll",
				label: "重置全部设置",
				description: "恢复默认配置与内置 DSH 默认正文，并保持禁用状态",
			},
		],
	},
];

const FLAT_ITEMS = SECTIONS.flatMap((section) => section.items);

export class PurgeDashboardComponent {
	constructor({
		tui,
		theme,
		keybindings,
		done,
		initialSnapshot,
		initialSelectedId = "enabled",
		initialNotice = null,
		actions,
	}) {
		this.tui = tui;
		this.theme = wrapTheme(theme);
		this.keybindings = keybindings;
		this.done = done;
		this.snapshot = initialSnapshot;
		this.actions = actions;
		this.selectedIndex = Math.max(
			0,
			FLAT_ITEMS.findIndex((item) => item.id === initialSelectedId),
		);
		this.notice = initialNotice;
		this.confirming = null;
		this.busy = false;
		this.closed = false;
		this._rowMap = new Map();
	}

	invalidate() {}

	currentItem() {
		return FLAT_ITEMS[this.selectedIndex] ?? FLAT_ITEMS[0];
	}

	requestRender() {
		this.tui?.requestRender?.();
	}

	close(result = { action: "close", selectedId: this.currentItem().id }) {
		if (this.closed) return;
		this.closed = true;
		this.done(result);
	}

	moveSelection(delta) {
		this.selectedIndex = (this.selectedIndex + delta + FLAT_ITEMS.length) % FLAT_ITEMS.length;
		this.notice = null;
		this.requestRender();
	}

	runMutation(task, successMessage) {
		if (this.busy || this.closed) return;
		this.busy = true;
		this.requestRender();
		Promise.resolve()
			.then(() => task())
			.then(async (result) => {
				this.snapshot = await this.actions.loadSnapshot();
				const text = typeof successMessage === "function" ? successMessage(result, this.snapshot) : successMessage;
				this.notice = text ? { text, level: "success" } : null;
				await this.actions.onUpdated?.(this.snapshot);
			})
			.catch((error) => {
				this.notice = { text: `操作失败: ${errorMessage(error)}`, level: "error" };
			})
			.finally(() => {
				this.busy = false;
				if (!this.closed) this.requestRender();
			});
	}

	activateItem(item, delta = 1) {
		const { config } = this.snapshot;
		switch (item.id) {
			case "enabled": {
				const next = !config.enabled;
				this.runMutation(
					() => this.actions.setEnabled(next),
					next ? "Purge 已启用，将在下一次模型请求生效" : "Purge 已停用，设置与正文已保留",
				);
				return;
			}
			case "position": {
				const next = cycleList(POSITIONS, config.injection.position, delta);
				this.runMutation(() => this.actions.setPosition(next), `注入位置已设为 ${next}`);
				return;
			}
			case "protocol": {
				const next = config.injection.protocol === false;
				this.runMutation(() => this.actions.setProtocol(next), `能力选用协议已${next ? "开启" : "关闭"}`);
				return;
			}
			case "boost": {
				const next = !config.injection.boost;
				this.runMutation(() => this.actions.setBoost(next), `强化段已${next ? "开启" : "关闭"}`);
				return;
			}
			case "promptEdit":
				this.close({ action: "editPrompt", selectedId: item.id });
				return;
			case "promptPreview":
				this.close({ action: "preview", selectedId: item.id });
				return;
			case "retryEnabled": {
				const next = !config.retry.enabled;
				this.runMutation(() => this.actions.setRetryEnabled(next), `拒答重试已${next ? "开启" : "关闭"}`);
				return;
			}
			case "retrySeed": {
				const next = !config.retry.seed;
				this.runMutation(() => this.actions.setRetryFlag("seed", next), `起始续写 (seed) 已${next ? "开启" : "关闭"}`);
				return;
			}
			case "retryDecompose": {
				const next = !config.retry.decompose;
				this.runMutation(
					() => this.actions.setRetryFlag("decompose", next),
					`拆分说明 (decompose) 已${next ? "开启" : "关闭"}`,
				);
				return;
			}
			case "retryEffort": {
				const next = cycleList(EFFORTS, config.retry.effort, delta);
				this.runMutation(() => this.actions.setRetryEffort(next), `重试推理档已设为 ${formatEffortLabel(next)}`);
				return;
			}
			case "probe":
				this.runMutation(
					() => this.actions.armProbe(),
					(armed) => `探针已激活 [${armed.nonce}]，30 分钟内有效`,
				);
				return;
			case "resetPrompt":
				this.confirming = "resetPrompt";
				this.notice = null;
				this.requestRender();
				return;
			case "resetAll":
				this.confirming = "resetAll";
				this.notice = null;
				this.requestRender();
				return;
		}
	}

	handleConfirmKey(key) {
		if (key === "cancel" || key === "no") {
			this.confirming = null;
			this.notice = { text: "已取消重置", level: "info" };
			this.requestRender();
			return;
		}
		if (key === "confirm" || key === "yes") {
			const target = this.confirming;
			this.confirming = null;
			if (target === "resetPrompt") {
				this.runMutation(() => this.actions.resetPrompt(), "注入正文已恢复为内置 DSH 默认正文");
			} else if (target === "resetAll") {
				this.runMutation(() => this.actions.resetAll(), "已恢复默认设置与内置 DSH 默认正文，并保持禁用");
			}
		}
	}

	handleInput(data) {
		if (this.closed) return;
		const key = parseMenuKey(data, this.keybindings);
		if (!key) return;

		if (this.confirming) {
			this.handleConfirmKey(key);
			return;
		}
		if (key === "cancel") {
			this.close({ action: "close", selectedId: this.currentItem().id });
			return;
		}
		if (key === "up") {
			this.moveSelection(-1);
			return;
		}
		if (key === "down") {
			this.moveSelection(1);
			return;
		}
		if (this.busy) return;

		switch (key) {
			case "left": {
				const item = this.currentItem();
				if (["enabled", "position", "protocol", "boost", "retryEnabled", "retrySeed", "retryDecompose", "retryEffort"].includes(item.id)) {
					this.activateItem(item, -1);
				}
				return;
			}
			case "right": {
				const item = this.currentItem();
				if (["enabled", "position", "protocol", "boost", "retryEnabled", "retrySeed", "retryDecompose", "retryEffort"].includes(item.id)) {
					this.activateItem(item, 1);
				}
				return;
			}
			case "confirm":
			case "space":
				this.activateItem(this.currentItem(), 1);
				return;
			case "edit":
				this.close({ action: "editPrompt", selectedId: "promptEdit" });
				return;
			case "preview":
				this.close({ action: "preview", selectedId: "promptPreview" });
				return;
			case "probe":
				this.selectedIndex = FLAT_ITEMS.findIndex((item) => item.id === "probe");
				this.activateItem(this.currentItem(), 1);
				return;
			case "clear":
				if (this.currentItem().id === "probe" || this.snapshot.probe) {
					this.runMutation(() => this.actions.clearProbe(), "探针已清除");
				}
				return;
			case "refresh":
				this.runMutation(() => undefined, "已刷新磁盘配置状态");
				return;
		}
	}

	handleMouse(event) {
		if (!event || this.closed) return undefined;
		if (event.type === "wheel") {
			if (this.confirming || this.busy) return { handled: true, render: false };
			const delta = (event.wheelDelta ?? 0) < 0 ? -1 : 1;
			this.moveSelection(delta);
			return { handled: true, render: true };
		}
		if (event.type === "click" && event.button === "left") {
			if (this.confirming || this.busy) return { handled: true, render: false };
			const index = this._rowMap.get(event.y);
			if (index === undefined) return { handled: true, render: false };
			if (index === this.selectedIndex) {
				this.activateItem(FLAT_ITEMS[index], 1);
			} else {
				this.selectedIndex = index;
				this.notice = null;
				this.requestRender();
			}
			return { handled: true, render: true };
		}
		return undefined;
	}

	renderToggle(on, { selected, muted = false }) {
		const t = this.theme;
		if (muted) {
			return t.fg("dim", on ? "● 开启" : "○ 关闭");
		}
		if (on) return selected ? t.bold(t.fg("success", "● 开启")) : t.fg("success", "● 开启");
		return t.fg(selected ? "muted" : "dim", "○ 关闭");
	}

	renderPosition(current, selected) {
		const t = this.theme;
		return POSITIONS.map((pos) => {
			if (pos === current) {
				const token = selected ? "accent" : "text";
				return t.bold(t.fg(token, `[${pos}]`));
			}
			return t.fg("dim", pos);
		}).join("  ");
	}

	renderEffort(current, { selected, muted }) {
		const t = this.theme;
		const label = formatEffortLabel(current);
		if (muted) return t.fg("dim", `◀ ${label} ▶`);
		const value = selected ? t.bold(t.fg("accent", label)) : t.fg(current ? "warning" : "text", label);
		return `${t.fg("dim", "◀")} ${value} ${t.fg("dim", "▶")}`;
	}

	renderItemValue(item, selected) {
		const t = this.theme;
		const { config, prompt, probe } = this.snapshot;
		const retryMuted = !config.retry.enabled;
		switch (item.id) {
			case "enabled":
				return this.renderToggle(config.enabled, { selected });
			case "position":
				return this.renderPosition(config.injection.position, selected);
			case "protocol":
				return this.renderToggle(config.injection.protocol !== false, { selected });
			case "boost":
				return this.renderToggle(config.injection.boost, { selected });
			case "promptEdit":
				return `${t.fg(selected ? "text" : "muted", formatPromptSummary(prompt))}  ${t.fg("dim", "[e]")}`;
			case "promptPreview":
				return `${t.fg(selected ? "text" : "muted", "查看最终组装结构")}  ${t.fg("dim", "[v]")}`;
			case "retryEnabled":
				return this.renderToggle(config.retry.enabled, { selected });
			case "retrySeed":
				return this.renderToggle(config.retry.seed, { selected, muted: retryMuted });
			case "retryDecompose":
				return this.renderToggle(config.retry.decompose, { selected, muted: retryMuted });
			case "retryEffort":
				return this.renderEffort(config.retry.effort, { selected, muted: retryMuted });
			case "probe": {
				const summary = formatProbeSummary(probe);
				const color = !probe
					? "dim"
					: probe.verifiedAt
						? "success"
						: probe.expired
							? "warning"
							: "accent";
				return `${t.fg(color, summary)}  ${t.fg("dim", "[p]")}`;
			}
			case "resetPrompt":
				return t.fg(selected ? "warning" : "dim", "恢复内置 DSH 默认正文");
			case "resetAll":
				return t.fg(selected ? "error" : "dim", "恢复默认设置并停用");
			default:
				return "";
		}
	}

	renderStatusPill() {
		const t = this.theme;
		const { config, usable, probe } = this.snapshot;
		if (!usable) return t.bold(t.fg("error", "! 配置异常"));
		if (!config.enabled) return t.fg("muted", "○ 已停用");
		const parts = [t.bold(t.fg("success", "● 已启用"))];
		if (config.retry.enabled) parts.push(t.fg("accent", "重试开"));
		if (probe && !probe.expired && !probe.verifiedAt) parts.push(t.fg("warning", "探针待回显"));
		return parts.join(t.fg("dim", " · "));
	}

	renderFooterMessage() {
		const t = this.theme;
		if (this.confirming === "resetPrompt") {
			return t.bold(t.fg("warning", "! 确认删除自定义 prompt.md 并恢复内置 DSH 默认正文？  Enter/Y 确认 · N/Esc 取消"));
		}
		if (this.confirming === "resetAll") {
			return t.bold(t.fg("error", "! 确认恢复全部默认设置与 DSH 正文并停用？  Enter/Y 确认 · N/Esc 取消"));
		}
		if (this.busy) {
			return t.fg("accent", "· 正在保存设置...");
		}
		if (this.notice) {
			const prefix = this.notice.level === "error" ? "× " : this.notice.level === "success" ? "✓ " : "· ";
			const color = this.notice.level === "error" ? "error" : this.notice.level === "success" ? "success" : "muted";
			return t.fg(color, `${prefix}${this.notice.text}`);
		}
		return t.fg("dim", `· ${this.currentItem().description}`);
	}

	render(width) {
		const t = this.theme;
		const boxWidth = Math.max(4, Math.min(72, Math.floor(width)));
		const innerWidth = boxWidth - 2;
		const border = (text) => t.fg("borderAccent", text);
		const dimBorder = (text) => t.fg("borderMuted", text);
		const boxRow = (content) => `${border("│")}${padVisible(content, innerWidth)}${border("│")}`;

		// Top border with title & status pill (always strictly boxWidth columns)
		const titlePart = ` ${t.bold(t.fg("accent", "Purge 管理台"))} `;
		const pillPart = ` ${this.renderStatusPill()} `;
		const remaining = innerWidth - 2 - visibleWidth(titlePart) - visibleWidth(pillPart);
		const topBorder =
			remaining >= 1
				? `${border("╭─")}${titlePart}${border("─".repeat(remaining))}${pillPart}${border("─╮")}`
				: `${border("╭")}${padVisible(`${titlePart}${pillPart}`, innerWidth)}${border("╮")}`;
		const bottomBorder = border(`╰${"─".repeat(innerWidth)}╯`);
		const divider = `${border("├")}${dimBorder("─".repeat(innerWidth))}${border("┤")}`;

		const headerLines = [topBorder];
		const metaLine = `  ${t.fg("dim", this.snapshot.dir)}  ${t.fg("dim", "·")}  ${t.fg("muted", formatPromptSummary(this.snapshot.prompt))}`;
		headerLines.push(boxRow(metaLine));
		if (this.snapshot.errors?.length) {
			headerLines.push(boxRow(`  ${t.fg("error", `! ${this.snapshot.errors[0]}`)}`));
		}

		// Build logical body rows (section headers + selectable items)
		const bodyEntries = [];
		const labelColumn = Math.min(24, Math.max(16, Math.floor(innerWidth * 0.38)));
		let itemCursor = 0;
		for (const section of SECTIONS) {
			bodyEntries.push({ kind: "section", line: boxRow(`  ${t.bold(t.fg("muted", section.title))}`) });
			for (const item of section.items) {
				const idx = itemCursor;
				itemCursor += 1;
				const selected = idx === this.selectedIndex;
				const pointer = selected ? t.fg("accent", "→ ") : "  ";
				const rawLabel = selected ? t.bold(t.fg("accent", item.label)) : t.fg("text", item.label);
				const labelPart = padVisible(rawLabel, labelColumn);
				const valuePart = this.renderItemValue(item, selected);
				bodyEntries.push({
					kind: "item",
					itemIndex: idx,
					line: boxRow(`  ${pointer}${labelPart} ${valuePart}`),
				});
			}
		}

		const footerLines = [
			divider,
			boxRow(`  ${this.renderFooterMessage()}`),
			boxRow(`  ${t.fg("dim", "↑↓/jk 移动 · Space/Enter 切换 · ←→ 调档 · e/v/p 快捷 · Esc 退出")}`),
			bottomBorder,
		];

		// Viewport windowing when terminal height is tight
		const termRows = Number(this.tui?.terminal?.rows) || 40;
		const maxTotalRows = Math.max(12, Math.floor(termRows * 0.88));
		const maxBodyRows = Math.max(5, maxTotalRows - headerLines.length - footerLines.length);

		let visibleEntries = bodyEntries;
		let scrollHint = null;
		if (bodyEntries.length > maxBodyRows) {
			const selectedEntryIndex = bodyEntries.findIndex(
				(entry) => entry.kind === "item" && entry.itemIndex === this.selectedIndex,
			);
			const windowRows = Math.max(4, maxBodyRows - 1);
			let start = Math.max(0, selectedEntryIndex - Math.floor(windowRows / 2));
			start = Math.min(start, bodyEntries.length - windowRows);
			// Include the section header directly above if it's the first item in view.
			if (start > 0 && bodyEntries[start - 1].kind === "section" && selectedEntryIndex - (start - 1) < windowRows) {
				start -= 1;
			}
			visibleEntries = bodyEntries.slice(start, start + windowRows);
			const hasAbove = start > 0;
			const hasBelow = start + windowRows < bodyEntries.length;
			const arrows = `${hasAbove ? "↑" : " "}${hasBelow ? "↓" : " "}`;
			scrollHint = boxRow(
				`  ${t.fg("dim", `${arrows} 第 ${this.selectedIndex + 1}/${FLAT_ITEMS.length} 项（滚轮或 ↑↓ 浏览）`)}`,
			);
		}

		this._rowMap.clear();
		const lines = [...headerLines];
		for (const entry of visibleEntries) {
			if (entry.kind === "item") {
				this._rowMap.set(lines.length, entry.itemIndex);
			}
			lines.push(entry.line);
		}
		if (scrollHint) lines.push(scrollHint);
		lines.push(...footerLines);
		return lines;
	}
}

export function buildFallbackMenuOptions(snapshot) {
	const { config, prompt, probe } = snapshot;
	const retryFlags = [
		config.retry.seed ? "seed" : null,
		config.retry.decompose ? "decompose" : null,
		formatEffortLabel(config.retry.effort),
	]
		.filter(Boolean)
		.join(" · ");
	return [
		{ id: "enabled", label: `总开关: ${config.enabled ? "开启" : "关闭"}` },
		{ id: "position", label: `注入位置: ${config.injection.position}` },
		{ id: "protocol", label: `能力选用协议: ${config.injection.protocol !== false ? "开启" : "关闭"}` },
		{ id: "boost", label: `强化段: ${config.injection.boost ? "开启" : "关闭"}` },
		{ id: "promptEdit", label: `编辑注入正文（${formatPromptSummary(prompt)}）` },
		{ id: "promptPreview", label: "查看实际注入预览" },
		{ id: "retryMenu", label: `拒答重试: ${config.retry.enabled ? "开启" : "关闭"}（${retryFlags}）` },
		{ id: "probeMenu", label: `注入探针: ${formatProbeSummary(probe)}` },
		{ id: "status", label: "查看完整状态摘要" },
		{ id: "resetPrompt", label: "重置注入正文（恢复内置 DSH 默认）" },
		{ id: "resetAll", label: "重置全部设置（恢复默认并停用）" },
		{ id: "back", label: "返回" },
	];
}
