#!/usr/bin/env node
/**
 * 手动刷新 Bangumi 数据快照（src/data/bangumi/*.json）。
 * 用法：pnpm bangumi:refresh [--force]
 */
import fs from "node:fs";
import path from "node:path";
import { fetchBangumiCollections } from "../src/utils/bangumi-utils.ts";

const CATEGORY_SUBJECT_TYPES = {
	anime: 2,
	game: 4,
	real: 6,
};

function readBangumiConfig() {
	const configPath = path.join(process.cwd(), "src", "config", "siteConfig.ts");
	const source = fs.readFileSync(configPath, "utf-8");
	const userId = source.match(/userId:\s*["']([^"']+)["']/)?.[1];
	const orderMatch = source.match(/categoryOrder:\s*\[([^\]]*)\]/);
	const categories = (orderMatch?.[1] ?? "")
		.split(",")
		.map((s) => s.trim().replace(/["']/g, ""))
		.filter(Boolean);

	return { userId, categories };
}

const { userId, categories } = readBangumiConfig();

if (!userId) {
	console.error("未能在 src/config/siteConfig.ts 中找到 bangumi.userId");
	process.exit(1);
}

const targets = categories.filter((c) => c in CATEGORY_SUBJECT_TYPES);

if (targets.length === 0) {
	console.error("没有可抓取的分类（支持: anime / game / real）");
	process.exit(1);
}

console.log(`[Bangumi] 用户: ${userId}，分类: ${targets.join(", ")}`);

let failed = false;

for (const category of targets) {
	const subjectType = CATEGORY_SUBJECT_TYPES[category];
	const started = Date.now();
	const items = await fetchBangumiCollections({
		username: userId,
		subjectType,
		force: true,
		maxTotal: 1000,
	});
	console.log(
		`[Bangumi] ${category} 完成: ${items.length} 条，用时 ${((Date.now() - started) / 1000).toFixed(1)}s`,
	);
	if (items.length === 0) failed = true;
}

if (failed) {
	console.warn("[Bangumi] ⚠️ 有分类返回空数据，请检查网络后重试");
	process.exitCode = 1;
}
