import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = path.join(ROOT, "src/data/bangumi");

const SNAPSHOTS = [
	{ file: "yhoauann-2.json", subjectType: 2 },
	{ file: "yhoauann-4.json", subjectType: 4 },
];

for (const { file, subjectType } of SNAPSHOTS) {
	test(`番组快照 ${file}: id 唯一、subject 字段非空、subject_type 为 ${subjectType}`, () => {
		const snapshot = JSON.parse(
			fs.readFileSync(path.join(DATA_DIR, file), "utf8"),
		);
		assert.ok(
			Array.isArray(snapshot.items) && snapshot.items.length > 0,
			"items 应为非空数组",
		);

		const seenIds = new Set();
		for (const item of snapshot.items) {
			assert.ok(item && typeof item === "object", "条目必须是对象");
			assert.ok(
				typeof item.id === "string" && item.id.trim() !== "",
				`条目缺少 id: ${JSON.stringify(item.id)}`,
			);
			assert.ok(!seenIds.has(item.id), `id 重复: ${item.id}`);
			seenIds.add(item.id);

			const subject = item.subject;
			assert.ok(
				subject && typeof subject === "object",
				`条目 ${item.id} 缺少 subject`,
			);
			assert.ok(
				subject.id !== undefined && subject.id !== null && subject.id !== "",
				`条目 ${item.id} 的 subject.id 为空`,
			);
			assert.ok(
				typeof subject.name === "string" && subject.name.trim() !== "",
				`条目 ${item.id} 的 subject.name 为空`,
			);
			assert.ok(
				typeof subject.url === "string" && subject.url.trim() !== "",
				`条目 ${item.id} 的 subject.url 为空`,
			);
			assert.equal(
				item.subject_type,
				subjectType,
				`条目 ${item.id} 的 subject_type 应为 ${subjectType}`,
			);
		}
	});
}
