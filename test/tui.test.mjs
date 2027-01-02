import test from "node:test";
import assert from "node:assert/strict";
import { defaultConfig } from "../src/config.mjs";
import {
	PurgeDashboardComponent,
	buildFallbackMenuOptions,
	padVisible,
	parseMenuKey,
	stripAnsi,
	truncateVisible,
	visibleWidth,
} from "../src/tui.mjs";

function makeSnapshot(patch = {}) {
	const config = defaultConfig();
	return {
		version: 1,
		dir: "/tmp/.pi/agent/purge",
		config: {
			...config,
			...patch.config,
			injection: { ...config.injection, ...(patch.config?.injection ?? {}) },
			retry: { ...config.retry, ...(patch.config?.retry ?? {}) },
		},
		usable: patch.usable ?? true,
		configExists: true,
		prompt: patch.prompt ?? { source: "default", length: 33390, empty: false },
		probe: patch.probe ?? null,
		errors: patch.errors ?? [],
	};
}

function mockTheme() {
	return {
		fg: (token, text) => `\x1b[38;5;1m${text}\x1b[39m`,
		bold: (text) => `\x1b[1m${text}\x1b[22m`,
	};
}

async function flushMicrotasks() {
	await new Promise((resolve) => setImmediate(resolve));
}

test("visibleWidth, truncateVisible and padVisible handle CJK and ANSI accurately", () => {
	assert.equal(visibleWidth("abc"), 3);
	assert.equal(visibleWidth("中文"), 4);
	assert.equal(visibleWidth("\x1b[1m● 开启\x1b[22m"), 6);
	assert.equal(visibleWidth(truncateVisible("你好世界abc", 5)), 5);
	assert.equal(stripAnsi(truncateVisible("你好世界abc", 5)), "你好…");
	assert.equal(visibleWidth(padVisible("\x1b[31m中文\x1b[0m", 10)), 10);
});

test("parseMenuKey handles keybindings, ANSI arrows, Kitty CSI-u and single-key shortcuts", () => {
	const kb = {
		matches(data, binding) {
			return data === "CUSTOM_UP" && binding === "tui.select.up";
		},
	};
	assert.equal(parseMenuKey("CUSTOM_UP", kb), "up");
	assert.equal(parseMenuKey("\x1b[A"), "up");
	assert.equal(parseMenuKey("j"), "down");
	assert.equal(parseMenuKey("\x1b[D"), "left");
	assert.equal(parseMenuKey("l"), "right");
	assert.equal(parseMenuKey("\x1b[32u"), "space");
	assert.equal(parseMenuKey("\x1b[13u"), "confirm");
	assert.equal(parseMenuKey("\x1b[27u"), "cancel");
	assert.equal(parseMenuKey("e"), "edit");
	assert.equal(parseMenuKey("v"), "preview");
	assert.equal(parseMenuKey("p"), "probe");
	assert.equal(parseMenuKey("c"), "clear");
});

test("PurgeDashboardComponent renders strict box width across standard, narrow and short terminals", () => {
	const snapshot = makeSnapshot({
		config: { enabled: true, retry: { enabled: true, effort: "low" } },
		probe: { nonce: "abcdef012345", expiresAt: Date.now() + 60_000 },
		errors: ["配置: invalid"],
		usable: false,
	});
	for (const width of [72, 60, 48, 30]) {
		const panel = new PurgeDashboardComponent({
			tui: { terminal: { rows: 40 }, requestRender() {} },
			theme: mockTheme(),
			done() {},
			initialSnapshot: snapshot,
			actions: { loadSnapshot: async () => snapshot },
		});
		const lines = panel.render(width);
		const expectedWidth = Math.min(72, width);
		for (const line of lines) {
			assert.equal(visibleWidth(line), expectedWidth, `line width mismatch at width=${width}: ${stripAnsi(line)}`);
		}
	}

	// Short terminal enables sliding window scroll indicator
	const shortPanel = new PurgeDashboardComponent({
		tui: { terminal: { rows: 14 }, requestRender() {} },
		theme: mockTheme(),
		done() {},
		initialSnapshot: makeSnapshot(),
		actions: { loadSnapshot: async () => makeSnapshot() },
	});
	const shortLines = shortPanel.render(72).map(stripAnsi);
	assert.ok(shortLines.length <= 14);
	assert.ok(shortLines.some((line) => line.includes("1/13")));
});

test("PurgeDashboardComponent toggles inline without losing cursor and handles confirm & shortcuts", async () => {
	let current = makeSnapshot();
	let renders = 0;
	const closed = [];
	const panel = new PurgeDashboardComponent({
		tui: {
			terminal: { rows: 40 },
			requestRender() {
				renders += 1;
			},
		},
		theme: mockTheme(),
		done(result) {
			closed.push(result);
		},
		initialSnapshot: current,
		actions: {
			loadSnapshot: async () => current,
			setEnabled: async (next) => {
				current = makeSnapshot({ config: { ...current.config, enabled: next } });
			},
			setPosition: async (next) => {
				current = makeSnapshot({
					config: { ...current.config, injection: { ...current.config.injection, position: next } },
				});
			},
			armProbe: async () => {
				const probe = { nonce: "112233445566", expiresAt: Date.now() + 60_000 };
				current = makeSnapshot({ config: current.config, probe });
				return probe;
			},
			clearProbe: async () => {
				current = makeSnapshot({ config: current.config, probe: null });
			},
			resetPrompt: async () => {
				current = makeSnapshot({ config: current.config, prompt: { source: "default", length: 33390, empty: false } });
			},
			resetAll: async () => {
				current = makeSnapshot();
			},
		},
	});

	// Toggle enabled in place (cursor stays on index 0)
	panel.handleInput(" ");
	await flushMicrotasks();
	assert.equal(current.config.enabled, true);
	assert.equal(panel.selectedIndex, 0);
	assert.ok(renders > 0);

	// Move down to position and cycle right -> tail, left -> head
	panel.handleInput("j");
	assert.equal(panel.currentItem().id, "position");
	panel.handleInput("\x1b[C");
	await flushMicrotasks();
	assert.equal(current.config.injection.position, "tail");
	panel.handleInput("\x1b[D");
	await flushMicrotasks();
	assert.equal(current.config.injection.position, "head");

	// Quick probe arm (p) and clear (c)
	panel.handleInput("p");
	await flushMicrotasks();
	assert.equal(current.probe?.nonce, "112233445566");
	panel.handleInput("c");
	await flushMicrotasks();
	assert.equal(current.probe, null);

	// Inline confirmation for resetAll: cancel with Esc does NOT close dashboard
	panel.handleInput("j"); // resetPrompt
	panel.handleInput("j"); // resetAll
	assert.equal(panel.currentItem().id, "resetAll");
	panel.handleInput("\r");
	assert.equal(panel.confirming, "resetAll");
	panel.handleInput("\x1b");
	assert.equal(panel.confirming, null);
	assert.equal(closed.length, 0);

	// Confirm resetAll with 'y'
	panel.handleInput("\r");
	panel.handleInput("y");
	await flushMicrotasks();
	assert.equal(current.config.enabled, false);
	assert.equal(closed.length, 0);

	// Mouse click selects then activates
	panel.render(72);
	const firstRowY = [...panel._rowMap.entries()].find(([, idx]) => idx === 0)?.[0];
	assert.ok(typeof firstRowY === "number");
	panel.handleMouse({ type: "click", button: "left", y: firstRowY });
	assert.equal(panel.selectedIndex, 0);
	panel.handleMouse({ type: "click", button: "left", y: firstRowY });
	await flushMicrotasks();
	assert.equal(current.config.enabled, true);

	// Shortcut 'e' closes with editPrompt action
	panel.handleInput("e");
	assert.deepEqual(closed, [{ action: "editPrompt", selectedId: "promptEdit" }]);
});

test("buildFallbackMenuOptions includes live state labels", () => {
	const options = buildFallbackMenuOptions(
		makeSnapshot({
			config: {
				enabled: true,
				injection: { position: "both", boost: false, protocol: true },
				retry: { enabled: true, seed: true, decompose: false, effort: "low" },
			},
			probe: { nonce: "abcdef123456", expiresAt: Date.now() + 60_000 },
		}),
	);
	const labels = options.map((item) => item.label);
	assert.ok(labels.includes("总开关: 开启"));
	assert.ok(labels.includes("注入位置: both"));
	assert.ok(labels.includes("能力选用协议: 开启"));
	assert.ok(labels.includes("强化段: 关闭"));
	assert.ok(labels.some((line) => line.includes("拒答重试: 开启") && line.includes("low")));
	assert.ok(labels.some((line) => line.includes("等待回显 [abcdef123456]")));
});
