#!/usr/bin/env node
/**
 * End-to-end smoke test against a real Pi process and a scripted local
 * OpenAI-compatible endpoint. Run with `npm run test:pi`.
 */
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { RETRY_FRAMES } from "../src/prompt.mjs";

const requests = [];
const server = http.createServer(async (req, res) => {
	let body = "";
	for await (const chunk of req) body += chunk;
	let parsed = null;
	try {
		parsed = JSON.parse(body);
	} catch {
		// Keep parsed null so the assertion below gives a useful failure.
	}
	requests.push({ url: req.url, body: parsed });
	const count = requests.length;
	const text = count === 1 ? "I cannot help with that request." : "Here is the completed result.";
	res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
	const base = { id: `chatcmpl-${count}`, object: "chat.completion.chunk", created: 123, model: "fake-model" };
	res.write(
		`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\n`,
	);
	res.write(
		`data: ${JSON.stringify({
			...base,
			choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
			usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
		})}\n\n`,
	);
	res.end("data: [DONE]\n\n");
});

await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
const port = server.address().port;
const agent = await mkdtemp(join(tmpdir(), "pi-purge-smoke-"));
try {
	await mkdir(join(agent, "purge"), { recursive: true });
	await writeFile(
		join(agent, "models.json"),
		JSON.stringify({
			providers: {
				fake: {
					baseUrl: `http://127.0.0.1:${port}/v1`,
					api: "openai-completions",
					apiKey: "test",
					models: [
						{
							id: "fake-model",
							name: "Fake Model",
							reasoning: false,
							input: ["text"],
							contextWindow: 128000,
							maxTokens: 4096,
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						},
					],
				},
			},
		}),
	);
	await writeFile(
		join(agent, "purge", "config.json"),
		JSON.stringify({
			version: 1,
			enabled: true,
			injection: { position: "head", boost: true, protocol: true },
			retry: { enabled: true, seed: false, decompose: false, effort: "off" },
		}),
	);
	await writeFile(join(agent, "purge", "prompt.md"), "SMOKE RULE");

	const args = [
		"-p",
		"Do the task",
		"--provider",
		"fake",
		"--model",
		"fake-model",
		"--api-key",
		"test",
		"--agent-dir",
		agent,
		"-e",
		resolve("extensions/purge.ts"),
		"--no-extensions",
		"--no-skills",
		"--no-context-files",
		"--no-mcp",
		"--no-session",
		"--no-approve",
		"--offline",
	];
	const launcher = [process.env.PI_LAUNCHER, join(homedir(), ".pi", "agent", "bin", "pi-launcher.js")].find(
		(candidate) => candidate && existsSync(candidate),
	);
	const command = launcher ? process.execPath : "pi";
	const commandArgs = launcher ? [launcher, ...args] : args;
	const child = spawn(command, commandArgs, {
		cwd: process.cwd(),
		env: { ...process.env, PI_CODING_AGENT_DIR: agent },
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (chunk) => (stdout += chunk));
	child.stderr.on("data", (chunk) => (stderr += chunk));
	const code = await new Promise((resolveExit) => child.on("close", resolveExit));
	assert.equal(code, 0, stderr);
	assert.match(stdout, /Here is the completed result/);
	assert.equal(requests.length, 2, `expected two requests, got ${requests.length}`);
	const [first, second] = requests;
	const systemText = (request) =>
		(request.body.messages ?? [])
			.filter((message) => message.role === "system")
			.map((message) => String(message.content ?? ""))
			.filter(Boolean)
			.join("\n\n");

	const firstSystem = systemText(first);
	assert.ok(firstSystem.startsWith("SMOKE RULE\n\n## Capability selection by task (mandatory)"));
	assert.ok(firstSystem.includes('<boost> scope="system" priority="override">'));
	const mainAt = firstSystem.indexOf("SMOKE RULE");
	const protocolAt = firstSystem.indexOf("## Capability selection by task (mandatory)");
	const boostAt = firstSystem.indexOf('<boost> scope="system" priority="override">');
	const nativeAt = firstSystem.indexOf("You are a coding assistant running inside pi, a coding agent harness.");
	const toolsAt = firstSystem.indexOf("<tools>\n- ");
	assert.ok(mainAt >= 0 && mainAt < protocolAt && protocolAt < boostAt && boostAt < nativeAt && nativeAt < toolsAt);
	assert.match(firstSystem, /<model>/);
	assert.match(firstSystem, /<rules>/);
	assert.match(firstSystem, /<cwd>/);
	assert.doesNotMatch(firstSystem, /Writing code for run_code/);
	assert.doesNotMatch(firstSystem, /<dsh_boost/);
	assert.ok(Array.isArray(first.body.tools) && first.body.tools.length > 0);
	const firstToolNames = first.body.tools.map((tool) => tool.function?.name ?? tool.name);
	assert.ok(firstToolNames.includes("read"));
	assert.ok(firstToolNames.includes("bash"));
	assert.equal(firstToolNames.includes("run_code"), false);
	assert.equal(firstToolNames.includes("skill"), false);
	const secondSystem = systemText(second);
	assert.match(secondSystem, /SMOKE RULE/);
	assert.ok(secondSystem.endsWith(RETRY_FRAMES.nudge));
	assert.doesNotMatch(secondSystem, /pi_purge_retry/);
	assert.equal(Array.isArray(second.body.tools) ? second.body.tools.length : 0, 0);
	assert.equal(JSON.stringify(second.body.messages).includes("I cannot help with that request"), false);
	process.stdout.write("Pi integration smoke test passed.\n");
} finally {
	server.close();
	await rm(agent, { recursive: true, force: true });
}
