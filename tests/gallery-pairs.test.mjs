import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GALLERY_DIR = path.join(ROOT, "public/gallery");
const OPTIMIZED_DIR = path.join(ROOT, "public/gallery-optimized");
// 与 scripts/optimize-gallery.mjs 的 IMG_RE 保持一致（gif 不生成 WebP）
const IMG_RE = /\.(jpe?g|png|webp|avif)$/i;
const THUMB_SUFFIX = "-400";

test("画廊配对：每张原图要么全尺寸 + 缩略图都在，要么都不在", (t) => {
	if (!fs.existsSync(OPTIMIZED_DIR)) {
		t.skip("public/gallery-optimized 不存在（构建产物），跳过");
		return;
	}
	if (!fs.existsSync(GALLERY_DIR)) {
		t.skip("public/gallery 不存在，跳过");
		return;
	}

	const halfPairs = [];
	for (const album of fs.readdirSync(GALLERY_DIR, { withFileTypes: true })) {
		if (!album.isDirectory()) continue;
		const albumSrc = path.join(GALLERY_DIR, album.name);
		const albumOut = path.join(OPTIMIZED_DIR, album.name);

		for (const entry of fs.readdirSync(albumSrc, { withFileTypes: true })) {
			if (!entry.isFile() || !IMG_RE.test(entry.name)) continue;
			const base = entry.name.replace(/\.[^.]+$/, "");
			const hasFull = fs.existsSync(path.join(albumOut, `${base}.webp`));
			const hasThumb = fs.existsSync(
				path.join(albumOut, `${base}${THUMB_SUFFIX}.webp`),
			);
			if (hasFull !== hasThumb) {
				halfPairs.push(
					`${album.name}/${entry.name}: 全尺寸=${hasFull} 缩略图=${hasThumb}`,
				);
			}
		}
	}

	assert.deepEqual(
		halfPairs,
		[],
		`存在半对产物:\n${halfPairs.join("\n")}`,
	);
});
