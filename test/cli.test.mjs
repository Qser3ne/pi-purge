import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const execFileAsync = promisify(execFile);
const BIN = resolve("bin/pi-purge.mjs");

async function run(args, agentDir, options = {}) {
	try {
		const result = await execFileAsync(process.execPath, [BIN, ...args], {
			env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
			input: options.input,
		});
		return { code: 0, stdout: result.stdout, stderr: result.stderr };
	} catch (error) {
		return { code: error.code, stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
	}
}

async function tempAgent(t) {
	const dir = await mkdtemp(join(tmpdir(), "pi-purge-cli-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	return dir;
}

test("CLI drives settings, prompt and probe state", async (t) => {
	const agent = await tempAgent(t);
	let result = await run(["status", "--json"], agent);
	assert.equal(result.code, 0);
	let status = JSON.parse(result.stdout);
	assert.equal(status.config.enabled, false);

	assert.equal((await run(["enable"], agent)).code, 0);
	assert.equal((await run(["position", "tail"], agent)).code, 0);
	assert.equal((await run(["boost", "off"], agent)).code, 0);
	assert.equal((await run(["protocol", "off"], agent)).code, 0);
	assert.equal((await run(["retry", "on"], agent)).code, 0);
	assert.equal((await run(["retry", "seed", "off"], agent)).code, 0);
	assert.equal((await run(["retry", "effort", "low"], agent)).code, 0);

	const promptFile = join(agent, "input.md");
	await writeFile(promptFile, "RULE FROM CLI\n");
	assert.equal((await run(["prompt", "set", promptFile], agent)).code, 0);
	result = await run(["prompt", "show"], agent);
	assert.equal(result.stdout, "RULE FROM CLI\n");

	result = await run(["probe", "arm"], agent);
	const probe = JSON.parse(result.stdout);
	assert.match(probe.nonce, /^[0-9a-f]{12}$/);
	result = await run(["probe", "status"], agent);
	assert.equal(JSON.parse(result.stdout).nonce, probe.nonce);

	result = await run(["status", "--json"], agent);
	status = JSON.parse(result.stdout);
	assert.equal(status.config.enabled, true);
	assert.equal(status.config.injection.position, "tail");
	assert.equal(status.config.injection.boost, false);
	assert.equal(status.config.injection.protocol, false);
	assert.equal(status.config.retry.enabled, true);
	assert.equal(status.config.retry.seed, false);
	assert.equal(status.config.retry.effort, "low");
	assert.match(status.effectiveInjection, /RULE FROM CLI/);

	assert.equal((await run(["reset", "--yes"], agent)).code, 0);
	status = JSON.parse((await run(["status", "--json"], agent)).stdout);
	assert.equal(status.config.enabled, false);
	assert.equal(status.config.injection.protocol, true);
	assert.equal(status.prompt.source, "default");
	assert.equal(status.prompt.empty, false);
});

test("CLI uses exit 2 for usage errors and 1 for bad configuration", async (t) => {
	const agent = await tempAgent(t);
	assert.equal((await run(["position", "sideways"], agent)).code, 2);
	assert.equal((await run(["unknown-command"], agent)).code, 2);
	assert.equal((await run(["reset"], agent)).code, 2);

	await mkdir(join(agent, "purge"), { recursive: true });
	await writeFile(join(agent, "purge", "config.json"), "{bad");
	const result = await run(["status", "--json"], agent);
	assert.equal(result.code, 1);
	assert.equal((await run(["enable"], agent)).code, 1);
});

test("prompt set -- reads standard input", async (t) => {
	const agent = await tempAgent(t);
	const { spawn } = await import("node:child_process");
	const child = spawn(process.execPath, [BIN, "prompt", "set", "-"], {
		env: { ...process.env, PI_CODING_AGENT_DIR: agent },
		stdio: ["pipe", "pipe", "pipe"],
	});
	child.stdin.end("FROM STDIN\n");
	const code = await new Promise((resolve) => child.on("exit", resolve));
	assert.equal(code, 0);
	const saved = await readFile(join(agent, "purge", "prompt.md"), "utf8");
	assert.equal(saved, "FROM STDIN\n");
});
