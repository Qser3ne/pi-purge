import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
	armProbe,
	clearProbe,
	defaultConfig,
	effectiveConfig,
	loadConfig,
	mutateConfig,
	purgeDir,
	readPrompt,
	readProbe,
	resetConfig,
	resetPrompt,
	savePrompt,
	statusSnapshot,
	validateConfig,
	verifyProbe,
} from "../src/config.mjs";

async function tempDir(t) {
	const dir = await mkdtemp(join(tmpdir(), "pi-purge-test-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	return purgeDir(dir);
}

test("default configuration fails closed", async (t) => {
	const dir = await tempDir(t);
	const loaded = await loadConfig(dir);
	assert.equal(loaded.error, null);
	assert.equal(loaded.exists, false);
	assert.equal(loaded.config.enabled, false);
	assert.equal(loaded.config.retry.enabled, false);
	assert.equal(loaded.config.injection.position, "head");
});

test("validation rejects malformed and unknown-version files", () => {
	assert.throws(() => validateConfig(null));
	assert.throws(() => validateConfig({ ...defaultConfig(), version: 2 }));
	assert.throws(() => validateConfig({ ...defaultConfig(), injection: { position: "side", boost: true } }));
	assert.throws(() => validateConfig({ ...defaultConfig(), retry: { ...defaultConfig().retry, effort: "extreme" } }));
});

test("corrupt files are reported and treated as disabled", async (t) => {
	const dir = await tempDir(t);
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "config.json"), "{not json");
	const loaded = await effectiveConfig(dir);
	assert.equal(loaded.usable, false);
	assert.ok(loaded.error);
	assert.equal(loaded.config.enabled, false);
	await assert.rejects(() => mutateConfig(dir, () => {}), /JSON|Unexpected|配置/);
	const status = await statusSnapshot(dir);
	assert.equal(status.usable, false);
	assert.equal(status.config.enabled, false);
});

test("config mutations persist and reset", async (t) => {
	const dir = await tempDir(t);
	const next = await mutateConfig(dir, (config) => {
		config.enabled = true;
		config.retry.enabled = true;
		config.retry.effort = "low";
		return config;
	});
	assert.equal(next.enabled, true);
	assert.equal(next.retry.effort, "low");
	const loaded = await loadConfig(dir);
	assert.equal(loaded.config.retry.enabled, true);
	assert.equal(loaded.exists, true);
	const reset = await resetConfig(dir);
	assert.equal(reset.enabled, false);
	assert.equal(reset.retry.effort, "");
});

test("concurrent mutations do not lose updates", async (t) => {
	const dir = await tempDir(t);
	await Promise.all(
		Array.from({ length: 12 }, () =>
			mutateConfig(dir, (config) => {
				config.retry.seed = !config.retry.seed;
				return config;
			}),
		),
	);
	const loaded = await loadConfig(dir);
	assert.equal(loaded.config.retry.seed, true);
});

test("prompt overrides preserve empty text and reset to the default", async (t) => {
	const dir = await tempDir(t);
	assert.deepEqual(await readPrompt(dir), { text: "", source: "default" });
	await savePrompt(dir, "line1\r\nline2");
	assert.deepEqual(await readPrompt(dir), { text: "line1\nline2", source: "override" });
	await savePrompt(dir, "");
	const empty = await readPrompt(dir);
	assert.equal(empty.source, "override");
	assert.equal(empty.text, "");
	await resetPrompt(dir);
	assert.deepEqual(await readPrompt(dir), { text: "", source: "default" });
});

test("probe lifecycle arms, injects until expiry, and records verification", async (t) => {
	const dir = await tempDir(t);
	const now = 1_000_000;
	const armed = await armProbe(dir, now);
	assert.match(armed.nonce, /^[0-9a-f]{12}$/);
	const active = await readProbe(dir, now + 1);
	assert.equal(active.nonce, armed.nonce);
	assert.equal(active.expired, undefined);
	const expired = await readProbe(dir, armed.expiresAt + 1);
	assert.equal(expired.expired, true);
	const verified = await verifyProbe(dir, armed.nonce, now + 2);
	assert.equal(verified.nonce, armed.nonce);
	assert.ok(verified.verifiedAt);
	const again = await readProbe(dir, now + 3);
	assert.ok(again.verifiedAt);
	assert.equal(await verifyProbe(dir, "000000000000", now + 4), null);
	await clearProbe(dir);
	assert.equal(await readProbe(dir, now + 5), null);
});

test("status snapshot never exposes prompt body", async (t) => {
	const dir = await tempDir(t);
	await savePrompt(dir, "private prompt body");
	const snapshot = await statusSnapshot(dir);
	assert.equal(snapshot.prompt.length, "private prompt body".length);
	assert.equal(JSON.stringify(snapshot).includes("private prompt body"), false);
});
