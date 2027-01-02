import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import { fileURLToPath } from "node:url";

export const CONFIG_VERSION = 1;
export const POSITIONS = Object.freeze(["head", "tail", "both"]);
export const EFFORTS = Object.freeze(["", "off", "low", "medium", "high", "max"]);
export const PROBE_TTL_MS = 30 * 60 * 1000;

export const DEFAULT_CONFIG = Object.freeze({
	version: CONFIG_VERSION,
	enabled: false,
	injection: Object.freeze({ position: "head", boost: true, protocol: true }),
	retry: Object.freeze({ enabled: false, seed: true, decompose: true, effort: "" }),
});

export class ConfigError extends Error {
	constructor(message) {
		super(message);
		this.name = "ConfigError";
	}
}

export function agentDir() {
	const configured = process.env.PI_CODING_AGENT_DIR;
	return configured ? resolve(configured) : join(homedir(), ".pi", "agent");
}

export function purgeDir(agent = agentDir()) {
	return join(resolve(agent), "purge");
}

export function defaultPromptPath() {
	return fileURLToPath(new URL("../assets/prompt-inject.md", import.meta.url));
}

let defaultPromptCache = null;

function readDefaultPrompt() {
	if (!defaultPromptCache) {
		defaultPromptCache = fs
			.readFile(defaultPromptPath(), "utf8")
			.then((text) => text.replace(/\r\n?/g, "\n"))
			.catch((error) => {
				defaultPromptCache = null;
				throw error;
			});
	}
	return defaultPromptCache;
}

function files(dir) {
	return {
		dir,
		config: join(dir, "config.json"),
		prompt: join(dir, "prompt.md"),
		probe: join(dir, "probe.json"),
		lock: join(dir, ".lock"),
	};
}

export function defaultConfig() {
	return {
		version: CONFIG_VERSION,
		enabled: DEFAULT_CONFIG.enabled,
		injection: { ...DEFAULT_CONFIG.injection },
		retry: { ...DEFAULT_CONFIG.retry },
	};
}

function assertBoolean(value, label) {
	if (typeof value !== "boolean") throw new ConfigError(`${label} 必须是布尔值`);
}

export function validateConfig(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new ConfigError("配置必须是一个 JSON 对象");
	}
	if (value.version !== CONFIG_VERSION) {
		throw new ConfigError(`不支持的配置版本: ${String(value.version)}`);
	}
	assertBoolean(value.enabled, "enabled");
	const { injection, retry } = value;
	if (!injection || typeof injection !== "object" || Array.isArray(injection)) {
		throw new ConfigError("injection 必须是一个对象");
	}
	if (!POSITIONS.includes(injection.position)) {
		throw new ConfigError(`injection.position 只能是 ${POSITIONS.join(" / ")}`);
	}
	assertBoolean(injection.boost, "injection.boost");
	const protocol = injection.protocol === undefined ? true : injection.protocol;
	assertBoolean(protocol, "injection.protocol");
	if (!retry || typeof retry !== "object" || Array.isArray(retry)) {
		throw new ConfigError("retry 必须是一个对象");
	}
	assertBoolean(retry.enabled, "retry.enabled");
	assertBoolean(retry.seed, "retry.seed");
	assertBoolean(retry.decompose, "retry.decompose");
	if (!EFFORTS.includes(retry.effort)) {
		throw new ConfigError(`retry.effort 只能是 ${EFFORTS.map((v) => v || "原档").join(" / ")}`);
	}
	return {
		version: CONFIG_VERSION,
		enabled: value.enabled,
		injection: { position: injection.position, boost: injection.boost, protocol },
		retry: {
			enabled: retry.enabled,
			seed: retry.seed,
			decompose: retry.decompose,
			effort: retry.effort,
		},
	};
}

export async function loadConfig(dir = purgeDir()) {
	const file = files(dir).config;
	let text;
	try {
		text = await fs.readFile(file, "utf8");
	} catch (error) {
		if (error?.code === "ENOENT") return { config: defaultConfig(), error: null, exists: false };
		return { config: defaultConfig(), error: error instanceof Error ? error.message : String(error), exists: true };
	}
	try {
		return { config: validateConfig(JSON.parse(text)), error: null, exists: true };
	} catch (error) {
		return {
			config: defaultConfig(),
			error: error instanceof Error ? error.message : String(error),
			exists: true,
		};
	}
}

/** Config used by hooks. Any read or validation failure fails closed. */
export async function effectiveConfig(dir = purgeDir()) {
	const loaded = await loadConfig(dir);
	return {
		...loaded,
		config: loaded.error ? defaultConfig() : loaded.config,
		usable: !loaded.error,
	};
}

async function atomicWrite(file, text) {
	const temp = `${file}.${process.pid}.${randomBytes(5).toString("hex")}.tmp`;
	await fs.writeFile(temp, text, { encoding: "utf8", mode: 0o600 });
	try {
		await fs.rename(temp, file);
	} catch (error) {
		await fs.rm(temp, { force: true });
		throw error;
	}
}

function wait(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireLock(lock, timeoutMs = 2000, staleMs = 30_000) {
	const started = Date.now();
	for (;;) {
		try {
			await fs.mkdir(lock, { mode: 0o700 });
			return;
		} catch (error) {
			if (error?.code !== "EEXIST") throw error;
		}
		try {
			const stat = await fs.stat(lock);
			if (Date.now() - stat.mtimeMs > staleMs) {
				await fs.rm(lock, { recursive: true, force: true });
				continue;
			}
		} catch {
			// The owner released it between mkdir and stat.
			continue;
		}
		if (Date.now() - started >= timeoutMs) throw new Error("等待配置锁超时");
		await wait(30);
	}
}

export async function withConfigLock(dir, fn) {
	const f = files(dir);
	await fs.mkdir(f.dir, { recursive: true, mode: 0o700 });
	await acquireLock(f.lock);
	try {
		return await fn(f);
	} finally {
		await fs.rm(f.lock, { recursive: true, force: true });
	}
}

async function writeConfigUnlocked(f, config) {
	const clean = validateConfig(config);
	await atomicWrite(f.config, `${JSON.stringify(clean, null, 2)}\n`);
	return clean;
}

export async function mutateConfig(dir, mutate) {
	return withConfigLock(dir, async (f) => {
		const loaded = await loadConfig(dir);
		if (loaded.error) throw new ConfigError(loaded.error);
		const current = loaded.config;
		const next = (await mutate(current)) ?? current;
		return writeConfigUnlocked(f, next);
	});
}

export async function resetConfig(dir = purgeDir()) {
	return withConfigLock(dir, (f) => writeConfigUnlocked(f, defaultConfig()));
}

export async function readPrompt(dir = purgeDir()) {
	const file = files(dir).prompt;
	try {
		const text = (await fs.readFile(file, "utf8")).replace(/\r\n?/g, "\n");
		return { text, source: "override" };
	} catch (error) {
		if (error?.code === "ENOENT") {
			return { text: await readDefaultPrompt(), source: "default" };
		}
		throw error;
	}
}

export async function savePrompt(dir, text) {
	if (typeof text !== "string") throw new TypeError("提示词必须是字符串");
	const value = text.replace(/\r\n?/g, "\n");
	await withConfigLock(dir, async (f) => {
		await atomicWrite(f.prompt, value);
	});
	return { text: value, source: "override" };
}

export async function resetPrompt(dir = purgeDir()) {
	await withConfigLock(dir, async (f) => {
		await fs.rm(f.prompt, { force: true });
	});
	return readPrompt(dir);
}

function normalizeProbe(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const nonce = typeof value.nonce === "string" ? value.nonce : "";
	const expiresAt = Number(value.expiresAt);
	const verifiedAt = value.verifiedAt === undefined ? undefined : Number(value.verifiedAt);
	if (!/^[0-9a-f]{12}$/.test(nonce)) return null;
	if (!Number.isFinite(expiresAt)) return null;
	if (verifiedAt !== undefined && !Number.isFinite(verifiedAt)) return null;
	return { nonce, expiresAt, ...(verifiedAt === undefined ? {} : { verifiedAt }) };
}

export async function readProbe(dir = purgeDir(), now = Date.now()) {
	const file = files(dir).probe;
	let value;
	try {
		value = normalizeProbe(JSON.parse(await fs.readFile(file, "utf8")));
	} catch (error) {
		if (error?.code === "ENOENT") return null;
		return { invalid: true };
	}
	if (!value) return { invalid: true };
	if (value.verifiedAt === undefined && value.expiresAt <= now) {
		return { ...value, expired: true };
	}
	return value;
}

async function writeProbeUnlocked(f, value) {
	await atomicWrite(f.probe, `${JSON.stringify(value, null, 2)}\n`);
}

export async function armProbe(dir = purgeDir(), now = Date.now()) {
	const value = {
		nonce: randomBytes(6).toString("hex"),
		expiresAt: now + PROBE_TTL_MS,
	};
	await withConfigLock(dir, (f) => writeProbeUnlocked(f, value));
	return { ...value, status: "armed" };
}

export async function verifyProbe(dir, nonce, now = Date.now()) {
	return withConfigLock(dir, async (f) => {
		let current = null;
		try {
			current = normalizeProbe(JSON.parse(await fs.readFile(f.probe, "utf8")));
		} catch {
			return null;
		}
		if (!current || current.nonce !== nonce || current.verifiedAt !== undefined || current.expiresAt <= now) {
			return null;
		}
		const verified = { ...current, verifiedAt: now };
		await writeProbeUnlocked(f, verified);
		return verified;
	});
}

export async function clearProbe(dir = purgeDir()) {
	await withConfigLock(dir, async (f) => {
		await fs.rm(f.probe, { force: true });
	});
}

export async function statusSnapshot(dir = purgeDir(), now = Date.now()) {
	const [loaded, promptResult, probe] = await Promise.all([
		loadConfig(dir),
		readPrompt(dir).then(
			(value) => ({ value, error: null }),
			(error) => ({ value: null, error: error instanceof Error ? error.message : String(error) }),
		),
		readProbe(dir, now),
	]);
	const config = loaded.config;
	const errors = [];
	if (loaded.error) errors.push(`配置: ${loaded.error}`);
	if (promptResult.error) errors.push(`正文: ${promptResult.error}`);
	if (probe?.invalid) errors.push("探针状态无法读取");
	const prompt = promptResult.value ?? { text: "", source: "override" };
	return {
		version: CONFIG_VERSION,
		dir,
		config,
		usable: !loaded.error && !promptResult.error,
		configExists: loaded.exists,
		prompt: {
			source: prompt.source,
			length: prompt.text.length,
			empty: prompt.text.trim().length === 0,
		},
		probe: probe && !probe.invalid ? probe : null,
		errors,
	};
}
