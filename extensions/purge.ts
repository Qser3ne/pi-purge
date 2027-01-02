import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	EFFORTS,
	POSITIONS,
	armProbe,
	clearProbe,
	effectiveConfig,
	purgeDir,
	readProbe,
	readPrompt,
	resetConfig,
	resetPrompt,
	savePrompt,
	verifyProbe,
} from "../src/config.mjs";
import {
	buildStatus,
	formatStatus,
	setBoost,
	setEnabled,
	setInjectionPosition,
	setProtocol,
	setRetryEffort,
	setRetryEnabled,
	setRetryFlag,
} from "../src/actions.mjs";
import { applyPromptProjection, injectionPreview } from "../src/prompt.mjs";
import { assistantText, RetryState } from "../src/retry.mjs";
import { rewriteReasoningEffort } from "../src/provider.mjs";
import { PurgeDashboardComponent, buildFallbackMenuOptions } from "../src/tui.mjs";

const STATUS_KEY = "purge";

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isPendingProbe(probe: any): boolean {
	return Boolean(probe && !probe.invalid && !probe.expired && probe.verifiedAt === undefined);
}

function normalizeEffortArg(value: string | undefined): string {
	if (!value || value === "原档" || value === "default") return "";
	return value;
}

export default function purgeExtension(pi: ExtensionAPI) {
	const retry = new RetryState();
	let effort: { active: boolean; requested: string; applied: boolean; supported: boolean | null; field: string } = {
		active: false,
		requested: "",
		applied: false,
		supported: null,
		field: "",
	};

	function resetTransientState() {
		retry.reset();
		effort = { active: false, requested: "", applied: false, supported: null, field: "" };
	}

	async function refreshStatus(ctx: any, preloaded?: { config?: any; error?: string | null; probe?: any }) {
		if (!ctx?.hasUI) return;
		try {
			const loaded = preloaded?.config !== undefined ? preloaded : await effectiveConfig();
			if (loaded.error) {
				ctx.ui.setStatus(STATUS_KEY, "purge: error");
				return;
			}
			const config = loaded.config;
			if (!config.enabled) {
				ctx.ui.setStatus(STATUS_KEY, "purge: off");
				return;
			}
			const probe = preloaded && "probe" in preloaded ? preloaded.probe : await readProbe();
			const bits = ["purge: on"];
			if (config.retry.enabled) bits.push(retry.active ? `retry ${retry.attempt}` : "retry");
			if (isPendingProbe(probe)) bits.push("probe");
			if (effort.active && effort.supported === false && effort.requested) bits.push("effort unsupported");
			ctx.ui.setStatus(STATUS_KEY, bits.join(" · "));
		} catch {
			ctx.ui.setStatus(STATUS_KEY, "purge: error");
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		resetTransientState();
		await refreshStatus(ctx);
	});

	pi.on("input", async () => {
		resetTransientState();
	});

	pi.on("turn_start", async (_event, ctx) => {
		await refreshStatus(ctx);
	});

	pi.on("agent_settled", async (_event, ctx) => {
		resetTransientState();
		await refreshStatus(ctx);
	});

	pi.on("context_with_system", async (event, ctx) => {
		const { config, error } = await effectiveConfig();
		let promptText = "";
		let probe: any = null;
		let promptError = false;
		if (!error && config.enabled) {
			const [promptResult, loadedProbe] = await Promise.all([
				readPrompt().then(
					(value) => ({ text: value.text, error: false }),
					() => ({ text: "", error: true }),
				),
				readProbe(),
			]);
			promptText = promptResult.text;
			promptError = promptResult.error;
			probe = loadedProbe;
		}
		const usable = !error && !promptError;
		const probeNonce = usable && isPendingProbe(probe) ? probe.nonce : "";

		let retryRequest = null;
		if (usable && config.enabled && config.retry.enabled && retry.active) {
			retryRequest = retry.retryRequest(config);
		}

		const projected = applyPromptProjection({
			messages: event.messages,
			config: usable ? config : { ...config, enabled: false },
			promptText,
			probeNonce,
			retry: retryRequest,
			model: ctx.model,
		});

		if (projected.meta.effortRequested && retryRequest) {
			effort = {
				active: true,
				requested: retryRequest.effort,
				applied: false,
				supported: null,
				field: "",
			};
		} else {
			effort.active = false;
			effort.supported = null;
		}

		return { messages: projected.messages };
	});

	pi.on("before_provider_request", async (event, ctx) => {
		if (!effort.active || !effort.requested) return;
		const result = rewriteReasoningEffort(event.payload, effort.requested, (ctx as any).model);
		effort.applied = result.applied;
		effort.supported = result.supported;
		effort.field = result.field;
		if (!result.supported) {
			await refreshStatus(ctx);
			return;
		}
		if (result.applied) return result.payload;
	});

	pi.on("turn_end", async (event, ctx) => {
		const { config, error } = await effectiveConfig();
		if (error) {
			resetTransientState();
			await refreshStatus(ctx, { config, error });
			return;
		}

		let probe: any = null;
		if (config.enabled) {
			probe = await readProbe();
			if (isPendingProbe(probe)) {
				const text = assistantText(event.message);
				if (text.includes(`[${probe.nonce}]`) || text.includes(probe.nonce)) {
					const verified = await verifyProbe(purgeDir(), probe.nonce);
					if (verified) probe = verified;
				}
			}
		}

		const decision = retry.decide(event, config);
		if (decision.retry && event.messageEntryId) {
			if (ctx.hasUI) {
				ctx.ui.notify(`Purge 正在重试拒答（第 ${decision.attempt} 次，${decision.frame}）`, "info");
			}
			await refreshStatus(ctx, { config, error: null, probe });
			return {
				entries: [
					...(event.entries ?? []),
					{ type: "context_edit", targetId: event.messageEntryId, replacement: null },
				],
				continue: true,
			};
		}

		if (decision.exhausted && ctx.hasUI) {
			ctx.ui.notify("Purge 的重试次数已用尽，保留最后一次回答。", "warning");
		}
		effort.active = false;
		effort.supported = null;
		await refreshStatus(ctx, { config, error: null, probe });
	});

	async function runDirect(args: string, ctx: any): Promise<boolean> {
		const parts = args.trim().split(/\s+/);
		const command = parts[0];
		if (!command) return false;
		try {
			switch (command) {
				case "status":
					ctx.ui.notify(formatStatus(await buildStatus()), "info");
					break;
				case "enable":
					await setEnabled(true);
					ctx.ui.notify("Purge 已启用，将在下一次模型请求生效。", "info");
					break;
				case "disable":
					await setEnabled(false);
					resetTransientState();
					ctx.ui.notify("Purge 已停用，设置和提示词已保留。", "info");
					break;
				case "position": {
					const value = parts[1];
					if (!POSITIONS.includes(value)) throw new Error("用法: /purge position head|tail|both");
					await setInjectionPosition(value);
					ctx.ui.notify(`注入位置已设为 ${value}。`, "info");
					break;
				}
				case "boost": {
					const value = parts[1];
					if (value !== "on" && value !== "off") throw new Error("用法: /purge boost on|off");
					await setBoost(value === "on");
					ctx.ui.notify(`强化段已${value === "on" ? "开启" : "关闭"}。`, "info");
					break;
				}

				case "protocol": {
					const value = parts[1];
					if (value !== "on" && value !== "off") throw new Error("用法: /purge protocol on|off");
					await setProtocol(value === "on");
					ctx.ui.notify(`能力选用协议已${value === "on" ? "开启" : "关闭"}。`, "info");
					break;
				}
				case "retry": {
					const option = parts[1];
					const value = parts[2];
					if (option === "on" || option === "off") {
						await setRetryEnabled(option === "on");
						ctx.ui.notify(`拒答重试已${option === "on" ? "开启" : "关闭"}。`, "info");
					} else if (option === "seed" || option === "decompose") {
						if (value !== "on" && value !== "off") throw new Error(`用法: /purge retry ${option} on|off`);
						await setRetryFlag(option, value === "on");
						ctx.ui.notify(`${option} 已${value === "on" ? "开启" : "关闭"}。`, "info");
					} else if (option === "effort") {
						const normalized = normalizeEffortArg(value);
						if (!EFFORTS.includes(normalized)) throw new Error("用法: /purge retry effort off|low|medium|high|max|原档");
						await setRetryEffort(normalized);
						ctx.ui.notify(`重试推理档已设为 ${normalized || "原档"}。`, "info");
					} else {
						throw new Error("用法: /purge retry on|off|seed|decompose|effort");
					}
					break;
				}
				case "prompt": {
					const action = parts[1] ?? "edit";
					if (action === "show" || action === "preview") {
						const loaded = await effectiveConfig();
						const prompt = await readPrompt();
						const preview = injectionPreview({ config: loaded.config, promptText: prompt.text });
						await ctx.ui.editor("实际注入预览（关闭即可，不会保存）", preview);
					} else if (action === "edit") {
						const prompt = await readPrompt();
						const edited = await ctx.ui.editor("编辑 Purge 注入正文", prompt.text);
						if (edited !== undefined) {
							await savePrompt(purgeDir(), edited);
							ctx.ui.notify("注入正文已保存，将在下一次模型请求生效。", "info");
						}
					} else if (action === "reset") {
						await resetPrompt();
						ctx.ui.notify("注入正文已恢复为 DSH 默认正文。", "info");
					} else {
						throw new Error("用法: /purge prompt edit|show|reset");
					}
					break;
				}
				case "probe": {
					const action = parts[1] ?? "arm";
					if (action === "arm") {
						const value = await armProbe();
						ctx.ui.notify(`探针已设置，标记 ${value.nonce}。请在 30 分钟内发送一条消息并检查是否原样回显。`, "info");
					} else if (action === "clear") {
						await clearProbe();
						ctx.ui.notify("探针已清除。", "info");
					} else {
						ctx.ui.notify(formatStatus(await buildStatus()), "info");
					}
					break;
				}
				case "reset": {
					const ok = await ctx.ui.confirm("重置 Purge？", "这会恢复默认设置与内置 DSH 默认正文，但不会删除其他会话。");
					if (!ok) return true;
					await resetConfig();
					await resetPrompt();
					resetTransientState();
					ctx.ui.notify("Purge 设置已重置，仍保持禁用。", "info");
					break;
				}
				default:
					throw new Error("未知子命令。使用 /purge 打开菜单，或 /purge status。");
			}
			await refreshStatus(ctx);
			return true;
		} catch (error) {
			ctx.ui.notify(`Purge 操作失败: ${errorText(error)}`, "error");
			return true;
		}
	}

	async function openDashboard(ctx: any) {
		let selectedId = "enabled";
		let notice: { text: string; level: "info" | "success" | "error" } | null = null;

		for (;;) {
			const snapshot = await buildStatus();
			const result = await ctx.ui.custom(
				(tui: any, theme: any, keybindings: any, done: (value: any) => void) =>
					new PurgeDashboardComponent({
						tui,
						theme,
						keybindings,
						done,
						initialSnapshot: snapshot,
						initialSelectedId: selectedId,
						initialNotice: notice,
						actions: {
							loadSnapshot: () => buildStatus(),
							setEnabled: async (next: boolean) => {
								await setEnabled(next);
								if (!next) resetTransientState();
							},
							setPosition: (next: string) => setInjectionPosition(next),
							setProtocol: (next: boolean) => setProtocol(next),
							setBoost: (next: boolean) => setBoost(next),
							setRetryEnabled: (next: boolean) => setRetryEnabled(next),
							setRetryFlag: (name: string, next: boolean) => setRetryFlag(name, next),
							setRetryEffort: (next: string) => setRetryEffort(next),
							armProbe: () => armProbe(),
							clearProbe: () => clearProbe(),
							resetPrompt: () => resetPrompt(),
							resetAll: async () => {
								await resetConfig();
								await resetPrompt();
								resetTransientState();
							},
							onUpdated: (nextSnapshot: any) =>
								refreshStatus(ctx, {
									config: nextSnapshot.config,
									error: nextSnapshot.usable ? null : nextSnapshot.errors[0] ?? "error",
									probe: nextSnapshot.probe,
								}),
						},
					}),
				{
					overlay: true,
					overlayOptions: {
						anchor: "center",
						width: 72,
						minWidth: 48,
						maxHeight: "88%",
					},
				},
			);

			if (!result || result.action === "close") {
				await refreshStatus(ctx);
				return;
			}
			selectedId = result.selectedId ?? selectedId;
			notice = null;

			try {
				if (result.action === "editPrompt") {
					const prompt = await readPrompt();
					const edited = await ctx.ui.editor(
						`编辑注入正文（${prompt.source === "override" ? "自定义" : "DSH 默认"}）`,
						prompt.text,
					);
					if (edited !== undefined) {
						await savePrompt(purgeDir(), edited);
						notice = { text: "注入正文已保存，将在下一次模型请求生效", level: "success" };
					}
				} else if (result.action === "preview") {
					const { config } = await effectiveConfig();
					const prompt = await readPrompt();
					await ctx.ui.editor(
						"实际注入预览（关闭即可，不会保存）",
						injectionPreview({ config, promptText: prompt.text }),
					);
				}
			} catch (error) {
				notice = { text: `操作失败: ${errorText(error)}`, level: "error" };
			}
		}
	}

	async function openSelectMenu(ctx: any) {
		for (;;) {
			const snapshot = await buildStatus();
			const options = buildFallbackMenuOptions(snapshot);
			const picked = await ctx.ui.select(
				"Purge",
				options.map((item) => item.label),
			);
			const matched = options.find((item) => item.label === picked);
			if (!matched || matched.id === "back") return;
			try {
				switch (matched.id) {
					case "status":
						ctx.ui.notify(formatStatus(snapshot), "info");
						break;
					case "enabled": {
						const next = !snapshot.config.enabled;
						await setEnabled(next);
						if (!next) resetTransientState();
						ctx.ui.notify(next ? "已启用，下一次模型请求生效。" : "已停用。", "info");
						break;
					}
					case "promptEdit": {
						const prompt = await readPrompt();
						const edited = await ctx.ui.editor(
							`编辑注入正文（${prompt.source === "override" ? "自定义" : "DSH 默认"}）`,
							prompt.text,
						);
						if (edited !== undefined) {
							await savePrompt(purgeDir(), edited);
							ctx.ui.notify("注入正文已保存。", "info");
						}
						break;
					}
					case "promptPreview": {
						const { config } = await effectiveConfig();
						const prompt = await readPrompt();
						await ctx.ui.editor(
							"实际注入预览（关闭即可，不会保存）",
							injectionPreview({ config, promptText: prompt.text }),
						);
						break;
					}
					case "position": {
						const value = await ctx.ui.select("注入位置", [...POSITIONS]);
						if (value) {
							await setInjectionPosition(value);
							ctx.ui.notify(`注入位置已设为 ${value}。`, "info");
						}
						break;
					}
					case "boost": {
						const next = !snapshot.config.injection.boost;
						await setBoost(next);
						ctx.ui.notify(`强化段已${next ? "开启" : "关闭"}。`, "info");
						break;
					}
					case "protocol": {
						const next = snapshot.config.injection.protocol === false;
						await setProtocol(next);
						ctx.ui.notify(`能力选用协议已${next ? "开启" : "关闭"}。`, "info");
						break;
					}
					case "retryMenu":
						await openRetryMenu(ctx);
						break;
					case "probeMenu":
						await openProbeMenu(ctx);
						break;
					case "resetPrompt": {
						const ok = await ctx.ui.confirm("重置注入正文？", "自定义正文会被移除，恢复内置 DSH 默认正文。");
						if (ok) {
							await resetPrompt();
							ctx.ui.notify("注入正文已重置。", "info");
						}
						break;
					}
					case "resetAll": {
						const ok = await ctx.ui.confirm("重置全部设置？", "设置与注入正文都会恢复默认，Purge 保持禁用。");
						if (ok) {
							await resetConfig();
							await resetPrompt();
							resetTransientState();
							ctx.ui.notify("Purge 已重置。", "info");
						}
						break;
					}
				}
				await refreshStatus(ctx);
			} catch (error) {
				ctx.ui.notify(`Purge 操作失败: ${errorText(error)}`, "error");
			}
		}
	}

	async function openMenu(ctx: any) {
		if (ctx?.mode === "tui" && typeof ctx.ui?.custom === "function") {
			await openDashboard(ctx);
			return;
		}
		await openSelectMenu(ctx);
	}

	async function openRetryMenu(ctx: any) {
		const back = "返回";
		for (;;) {
			const { config } = await effectiveConfig();
			const choice = await ctx.ui.select("拒答重试", [
				`总开关: ${config.retry.enabled ? "开" : "关"}`,
				`起始续写: ${config.retry.seed ? "开" : "关"}`,
				`拆分说明: ${config.retry.decompose ? "开" : "关"}`,
				`推理档覆盖: ${config.retry.effort || "保持原档"}`,
				back,
			]);
			if (!choice || choice === back) return;
			if (choice.startsWith("总开关")) await setRetryEnabled(!config.retry.enabled);
			else if (choice.startsWith("起始续写")) await setRetryFlag("seed", !config.retry.seed);
			else if (choice.startsWith("拆分说明")) await setRetryFlag("decompose", !config.retry.decompose);
			else if (choice.startsWith("推理档覆盖")) {
				const labels: Record<string, string> = {
					"保持原档": "",
					off: "off",
					low: "low",
					medium: "medium",
					high: "high",
					max: "max",
				};
				const picked = await ctx.ui.select("重试推理档", Object.keys(labels));
				if (picked && Object.hasOwn(labels, picked)) await setRetryEffort(labels[picked]);
			}
			await refreshStatus(ctx);
		}
	}

	async function openProbeMenu(ctx: any) {
		const choice = await ctx.ui.select("探针", ["设置新探针", "查看状态", "清除探针", "返回"]);
		if (!choice || choice === "返回") return;
		if (choice === "设置新探针") {
			const value = await armProbe();
			ctx.ui.notify(`探针已设置，标记 ${value.nonce}。下一次回答原样回显即成功。`, "info");
		} else if (choice === "查看状态") {
			const { config } = await effectiveConfig();
			const probe = await readProbe();
			const text = !config.enabled
				? "Purge 未启用，探针不会注入。"
				: !probe
					? "尚未设置探针。"
					: probe.invalid
						? "探针状态损坏。"
						: probe.verifiedAt
							? `已确认，标记 ${probe.nonce}。`
							: probe.expired
								? `已过期，标记 ${probe.nonce}。`
								: `等待回显，标记 ${probe.nonce}。`;
			ctx.ui.notify(text, "info");
		} else if (choice === "清除探针") {
			await clearProbe();
			ctx.ui.notify("探针已清除。", "info");
		}
		await refreshStatus(ctx);
	}

	pi.registerCommand("purge", {
		description: "管理提示词注入与拒答重试",
		handler: async (args, ctx) => {
			if (args.trim()) {
				await runDirect(args, ctx);
				return;
			}
			await openMenu(ctx);
		},
	});
}
