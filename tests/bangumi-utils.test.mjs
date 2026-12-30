import assert from "node:assert/strict";
import { test } from "node:test";
import { computePageOffsets } from "../src/utils/bangumi-utils.ts";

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

test("property: 分页 offset 严格递增、为 limit 整数倍、且落在总数内", () => {
	const random = makeRandom(2026);
	for (let i = 0; i < 500; i++) {
		const limit = 1 + Math.floor(random() * 100);
		const total = Math.floor(random() * 2000);
		const offsets = computePageOffsets(total, limit);

		for (let k = 0; k < offsets.length; k++) {
			assert.ok(offsets[k] % limit === 0, "offset 必须是 limit 的倍数");
			assert.ok(offsets[k] < total, "offset 必须小于总数");
			if (k > 0) assert.ok(offsets[k] > offsets[k - 1], "必须严格递增");
		}
		// 第一页 + 其余页覆盖全部数据
		const covered = limit + offsets.length * limit;
		assert.ok(covered >= total, "覆盖全部条目");
		assert.ok(covered - total < limit, "不多拉一整页");
	}
});

test("边界：总数不超过一页时不需要额外请求", () => {
	assert.deepEqual(computePageOffsets(0, 50), []);
	assert.deepEqual(computePageOffsets(1, 50), []);
	assert.deepEqual(computePageOffsets(50, 50), []);
	assert.deepEqual(computePageOffsets(51, 50), [50]);
	assert.deepEqual(computePageOffsets(390, 50), [50, 100, 150, 200, 250, 300, 350]);
	assert.deepEqual(computePageOffsets(212, 50), [50, 100, 150, 200]);
});

test("边界：非法 limit 不会死循环", () => {
	assert.deepEqual(computePageOffsets(100, 0), []);
	assert.deepEqual(computePageOffsets(100, -10), []);
});
