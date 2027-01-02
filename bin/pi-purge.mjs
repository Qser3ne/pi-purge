#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { stdin as input, stdout as output } from "node:process";
import {
	EFFORTS,
	POSITIONS,
	armProbe,
	clearProbe,
	defaultConfig,
	purgeDir,
	readProbe,
	readPrompt,
	resetConfig,
	resetPrompt,
	savePrompt,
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
import { injectionPreview } from "../src/prompt.mjs";

const HELP = `用法: pi-purge <command>

  status [--json]             查看配置与生效状态
  enable | disable            切换注入总开关
  position head|tail|both     设置正文注入位置
  boost on|off                切换强化段
  protocol on|off             切换能力选用协议
  retry on|off                切换拒答重试
  retry seed on|off           切换起始续写
  retry decompose on|off      切换拆分说明
  retry effort <value>        原档 | off | low | medium | high | max
  prompt show|path|reset      查看、定位或重置注入正文
  prompt set <file|->         从文件或标准输入设置注入正文
  probe arm|status|clear      管理一次性注入探针
  reset --yes                 恢复默认设置与内置 DSH 默认正文
  help                        显示本帮助

配置目录: $PI_CODING_AGENT_DIR/purge/（默认 ~/.pi/agent/purge/）`;

class UsageError extends Error {}

function usage(message) {
	throw new UsageError(message);
}

function fail(message, code = 1) {
	process.stderr.write(`${message}\n`);
	process.exitCode = code;
}

function requireValue(args, index, syntax) {
	const value = args[index];
	if (value === undefined) usage(`用法: ${syntax}`);
	return value;
}

async function readStdin() {
	const chunks = [];
	for await (const chunk of input) chunks.push(chunk);
	return Buffer.concat(chunks.map((chunk) => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))).toString("utf8");
}

async function run(args) {
	const [command, ...rest] = args;
	if (!command || command === "help" || command === "--help" || command === "-h") {
		output.write(`${HELP}\n`);
		return 0;
	}

	switch (command) {
		case "status": {
			const snapshot = await buildStatus();
			if (rest.includes("--json")) {
				const effective = snapshot.usable ? snapshot.config : defaultConfig();
				const prompt = snapshot.usable
					? await readPrompt().catch(() => ({ text: "" }))
					: { text: "" };
				output.write(
					`${JSON.stringify(
						{
							...snapshot,
							effectiveInjection: injectionPreview({ config: effective, promptText: prompt.text }),
						},
						null,
						2,
					)}\n`,
				);
			} else {
				output.write(`${formatStatus(snapshot)}\n`);
			}
			return snapshot.errors.length ? 1 : 0;
		}
		case "enable":
			await setEnabled(true);
			output.write("Purge 已启用，将在下一次模型请求生效。\n");
			return 0;
		case "disable":
			await setEnabled(false);
			output.write("Purge 已停用，设置和提示词已保留。\n");
			return 0;
		case "position": {
			const value = requireValue(rest, 0, "pi-purge position head|tail|both");
			if (!POSITIONS.includes(value)) usage("位置只能是 head / tail / both");
			await setInjectionPosition(value);
			output.write(`注入位置已设为 ${value}。\n`);
			return 0;
		}
		case "boost": {
			const value = requireValue(rest, 0, "pi-purge boost on|off");
			if (value !== "on" && value !== "off") usage("用法: pi-purge boost on|off");
			await setBoost(value === "on");
			output.write(`强化段已${value === "on" ? "开启" : "关闭"}。\n`);
			return 0;
		}

		case "protocol": {
			const value = requireValue(rest, 0, "pi-purge protocol on|off");
			if (value !== "on" && value !== "off") usage("用法: pi-purge protocol on|off");
			await setProtocol(value === "on");
			output.write(`能力选用协议已${value === "on" ? "开启" : "关闭"}。\n`);
			return 0;
		}
		case "retry": {
			const option = requireValue(rest, 0, "pi-purge retry on|off|seed|decompose|effort");
			if (option === "on" || option === "off") {
				await setRetryEnabled(option === "on");
				output.write(`拒答重试已${option === "on" ? "开启" : "关闭"}。\n`);
			} else if (option === "seed" || option === "decompose") {
				const value = requireValue(rest, 1, `pi-purge retry ${option} on|off`);
				if (value !== "on" && value !== "off") usage(`用法: pi-purge retry ${option} on|off`);
				await setRetryFlag(option, value === "on");
				output.write(`${option} 已${value === "on" ? "开启" : "关闭"}。\n`);
			} else if (option === "effort") {
				const value = requireValue(rest, 1, "pi-purge retry effort 原档|off|low|medium|high|max");
				const normalized = value === "原档" || value === "default" ? "" : value;
				if (!EFFORTS.includes(normalized)) usage("推理档只能是 原档 / off / low / medium / high / max");
				await setRetryEffort(normalized);
				output.write(`重试推理档已设为 ${normalized || "原档"}。\n`);
			} else {
				usage("用法: pi-purge retry on|off|seed|decompose|effort");
			}
			return 0;
		}
		case "prompt": {
			const action = rest[0] ?? "show";
			if (action === "show") {
				const prompt = await readPrompt();
				output.write(prompt.text);
				if (prompt.text.length > 0 && !prompt.text.endsWith("\n")) output.write("\n");
				return 0;
			}
			if (action === "path") {
				output.write(`${join(purgeDir(), "prompt.md")}\n`);
				return 0;
			}
			if (action === "reset") {
				await resetPrompt();
				output.write("注入正文已恢复为 DSH 默认正文。\n");
				return 0;
			}
			if (action === "set") {
				const file = requireValue(rest, 1, "pi-purge prompt set <file|->");
				const text = file === "-" ? await readStdin() : await readFile(file, "utf8");
				await savePrompt(purgeDir(), text);
				output.write("注入正文已保存，将在下一次模型请求生效。\n");
				return 0;
			}
			usage("用法: pi-purge prompt show|path|set <file|->|reset");
		}
		case "probe": {
			const action = rest[0] ?? "status";
			if (action === "arm") {
				const value = await armProbe();
				output.write(`${JSON.stringify(value)}\n`);
				return 0;
			}
			if (action === "clear") {
				await clearProbe();
				output.write("探针已清除。\n");
				return 0;
			}
			if (action === "status") {
				const probe = await readProbe();
				output.write(`${JSON.stringify(probe)}\n`);
				return 0;
			}
			usage("用法: pi-purge probe arm|status|clear");
		}
		case "reset": {
			if (!rest.includes("--yes")) usage("重置会恢复默认设置与内置 DSH 默认正文。确认时请加 --yes");
			await resetConfig();
			await resetPrompt();
			output.write("Purge 已恢复默认设置与 DSH 默认正文，并保持禁用。\n");
			return 0;
		}
		default:
			usage(`未知命令: ${command}\n\n${HELP}`);
	}
}

try {
	process.exitCode = await run(process.argv.slice(2));
} catch (error) {
	fail(error instanceof Error ? error.message : String(error), error instanceof UsageError ? 2 : 1);
}
