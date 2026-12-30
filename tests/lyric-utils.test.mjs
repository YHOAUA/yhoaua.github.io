import assert from "node:assert/strict";
import { test } from "node:test";
import {
	extractInlineTranslation,
	pickLyricText,
	parseLRC,
} from "../src/utils/lyric-utils.ts";

// ── 可复现的伪随机（mulberry32），保证属性测试失败时能重放 ──────────────
function makeRandom(seed) {
	let a = seed >>> 0;
	return function random() {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function randomString(random, maxLen = 20) {
	const pool =
		"abcdefgxyzABCDEFG 0123456789[]:.-()（）中文歌词日本語カタカナ🎵\n\t,;!?";
	const len = Math.floor(random() * maxLen);
	let out = "";
	for (let i = 0; i < len; i++) {
		out += pool[Math.floor(random() * pool.length)];
	}
	return out;
}

function fmtTime(seconds) {
	const m = Math.floor(seconds / 60);
	const s = Math.floor(seconds % 60);
	const ms = Math.round((seconds - Math.floor(seconds)) * 1000);
	return `[${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(ms).padStart(3, "0")}]`;
}

test("property: parseLRC never throws on arbitrary input", () => {
	const random = makeRandom(1234);
	for (let i = 0; i < 500; i++) {
		const input = randomString(random, 200);
		assert.doesNotThrow(() => parseLRC(input));
	}
	assert.deepEqual(parseLRC(""), []);
	assert.deepEqual(parseLRC("[00:01.00]"), []); // 只有时间没有文本 → 丢弃
});

test("property: output lines are time-sorted and non-empty", () => {
	const random = makeRandom(42);
	for (let i = 0; i < 200; i++) {
		const lines = [];
		const n = Math.floor(random() * 30);
		for (let j = 0; j < n; j++) {
			const t = Math.floor(random() * 600) + random();
			lines.push(`${fmtTime(t)}line-${j}`);
		}
		const parsed = parseLRC(lines.join("\n"));
		for (let k = 0; k < parsed.length; k++) {
			assert.ok(parsed[k].text.length > 0, "text should be non-empty");
			if (k > 0) assert.ok(parsed[k].time >= parsed[k - 1].time, "times sorted");
		}
	}
});

test("property: round-trip preserves every line (unique timestamps)", () => {
	const random = makeRandom(7);
	for (let i = 0; i < 100; i++) {
		const n = 1 + Math.floor(random() * 20);
		const expected = [];
		let t = 0;
		for (let j = 0; j < n; j++) {
			t += 0.5 + random() * 5;
			expected.push({ time: Math.floor(t * 1000) / 1000, text: `歌词 ${j}` });
		}
		const lrc = expected.map((e) => `${fmtTime(e.time)}${e.text}`).join("\n");
		const parsed = parseLRC(lrc);
		assert.equal(parsed.length, expected.length);
		for (let k = 0; k < expected.length; k++) {
			assert.equal(parsed[k].text, expected[k].text);
			assert.ok(Math.abs(parsed[k].time - expected[k].time) < 0.002);
		}
	}
});

test("bug #1: 行内括号译文被识别，普通括号不误判", () => {
	assert.equal(
		extractInlineTranslation(
			"夜風に誘われるように (像被夜风召唤般独自醒来)",
		),
		"像被夜风召唤般独自醒来",
	);
	assert.equal(extractInlineTranslation("Hello world (Yeah)"), "");
	assert.equal(extractInlineTranslation("副歌（中文译文）"), ""); // 括号外不是外文
	assert.equal(extractInlineTranslation("没有括号的中文歌词"), "");

	const parsed = parseLRC(
		"[00:20.99]夜風に誘われるように (像被夜风召唤般独自醒来)\n[00:41.21]揺れるカーテン",
	);
	assert.equal(parsed[0].translation, "像被夜风召唤般独自醒来");
	assert.equal(parsed[0].text, "夜風に誘われるように (像被夜风召唤般独自醒来)"); // 面板仍显示整行
	assert.equal(parsed[1].translation, undefined);
});

test("bug #2: 双行同时间戳 → 后一行标记为译文", () => {
	const parsed = parseLRC(
		"[00:10.00]夜風に誘われるように\n[00:10.00]像被夜风召唤般独自醒来\n[00:20.00]下一句",
	);
	assert.equal(parsed.length, 3);
	assert.equal(parsed[0].translation, "像被夜风召唤般独自醒来");
	assert.equal(parsed[1].isTranslation, true);
	assert.equal(parsed[2].translation, undefined);
});

test("property: pickLyricText 永远优先译文，暂停或越界返回空串", () => {
	const lines = parseLRC(
		"[00:10.00]原文A\n[00:10.00]译文A\n[00:20.00]原文B (译文B)\n[00:30.00]纯原文",
	);
	assert.equal(pickLyricText(lines, 0, true), "译文A");
	assert.equal(pickLyricText(lines, 1, true), "译文A");
	assert.equal(pickLyricText(lines, 2, true), "译文B");
	assert.equal(pickLyricText(lines, 3, true), "纯原文");
	assert.equal(pickLyricText(lines, -1, true), "");
	assert.equal(pickLyricText(lines, 99, true), "");
	assert.equal(pickLyricText(lines, 0, false), "");
	assert.equal(pickLyricText([], 0, true), "");
});

test("property: 随机歌词 + 随机索引下 pickLyricText 不抛错且结果非空（有歌词时）", () => {
	const random = makeRandom(99);
	for (let i = 0; i < 200; i++) {
		const lrc = Array.from({ length: 5 }, (_, j) =>
			`${fmtTime(j * 10)}外文 line ${j} (中文译文 ${j})`,
		).join("\n");
		const lines = parseLRC(lrc);
		const idx = Math.floor(random() * lines.length);
		const out = pickLyricText(lines, idx, true);
		assert.ok(typeof out === "string" && out.length > 0);
		assert.ok(/中文译文/.test(out), "应取译文");
	}
});

test("反例修复：作词/作曲共用 [00:00.00] 时不被误配成译文", () => {
	const parsed = parseLRC(
		"[00:00.00] 作词 : 榊原香保里\n[00:00.00] 作曲 : 染谷大陽\n[00:20.99]夜風に誘われるように (像被夜风召唤般)",
	);
	assert.equal(parsed[0].translation, undefined);
	assert.equal(parsed[1].translation, undefined);
	assert.equal(parsed[1].isTranslation, undefined);
	assert.equal(parsed[2].translation, "像被夜风召唤般");
});
