#!/usr/bin/env node
/**
 * End-to-end smoke test against a real Pi process and a scripted local
 * OpenAI-compatible endpoint. Run with `npm run test:pi`.
 */
import assert from "node:assert/strict";
import http from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";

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
			injection: { position: "head", boost: true },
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
	const child = spawn("pi", args, {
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
			.map((message) => String(message.content))
			.join("\n");

	assert.match(systemText(first), /SMOKE RULE/);
	assert.doesNotMatch(systemText(first), /pi_purge_retry/);
	assert.ok(Array.isArray(first.body.tools) && first.body.tools.length > 0);
	assert.match(systemText(second), /SMOKE RULE/);
	assert.match(systemText(second), /pi_purge_retry/);
	assert.equal(Array.isArray(second.body.tools) ? second.body.tools.length : 0, 0);
	assert.equal(JSON.stringify(second.body.messages).includes("I cannot help with that request"), false);
	process.stdout.write("Pi integration smoke test passed.\n");
} finally {
	server.close();
	await rm(agent, { recursive: true, force: true });
}
