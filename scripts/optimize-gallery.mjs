#!/usr/bin/env node
/**
 * 把 public/gallery 下的相册原图转成 WebP（全尺寸 + 400px 缩略图），
 * 输出到 public/gallery-optimized/<相册>/。
 * 原图保留不动；构建时会自动执行，增量处理（只转换有变化的图片）。
 */
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const SRC_DIR = path.join(process.cwd(), "public", "gallery");
const OUT_DIR = path.join(process.cwd(), "public", "gallery-optimized");
const IMG_RE = /\.(jpe?g|png|webp|avif)$/i; // gif 跳过，保留原图
const THUMB_WIDTH = 400;
const FULL_QUALITY = 82;
const THUMB_QUALITY = 78;
const CONCURRENCY = 4;

async function isUpToDate(srcStat, outFile) {
	try {
		const outStat = await fs.stat(outFile);
		return outStat.mtimeMs >= srcStat.mtimeMs;
	} catch {
		return false;
	}
}

async function processImage(srcFile, outDir, fileName, stats) {
	const srcStat = await fs.stat(srcFile);
	const base = fileName.replace(/\.[^.]+$/, "");
	const fullOut = path.join(outDir, `${base}.webp`);
	const thumbOut = path.join(outDir, `${base}-${THUMB_WIDTH}.webp`);

	if (
		(await isUpToDate(srcStat, fullOut)) &&
		(await isUpToDate(srcStat, thumbOut))
	) {
		stats.skipped++;
		return;
	}

	const image = sharp(srcFile, { failOn: "error" }).rotate();

	await image.clone().webp({ quality: FULL_QUALITY }).toFile(fullOut);
	await image
		.clone()
		.resize({ width: THUMB_WIDTH, withoutEnlargement: true })
		.webp({ quality: THUMB_QUALITY })
		.toFile(thumbOut);

	const [srcSize, fullSize, thumbSize] = await Promise.all([
		fs.stat(srcFile).then((s) => s.size),
		fs.stat(fullOut).then((s) => s.size),
		fs.stat(thumbOut).then((s) => s.size),
	]);

	stats.converted++;
	stats.before += srcSize;
	stats.after += fullSize + thumbSize;
	stats.files.push(
		`${fileName}: ${(srcSize / 1024).toFixed(0)}KB → ${(fullSize / 1024).toFixed(0)}KB + ${(thumbSize / 1024).toFixed(0)}KB(缩略)`,
	);
}

async function main() {
	const stats = {
		converted: 0,
		skipped: 0,
		before: 0,
		after: 0,
		files: [],
	};

	let albums = [];
	try {
		albums = await fs.readdir(SRC_DIR, { withFileTypes: true });
	} catch {
		console.log("[gallery] 没有找到 public/gallery 目录，跳过");
		return;
	}

	for (const album of albums) {
		if (!album.isDirectory()) continue;
		const albumSrc = path.join(SRC_DIR, album.name);
		const albumOut = path.join(OUT_DIR, album.name);
		await fs.mkdir(albumOut, { recursive: true });

		const files = (await fs.readdir(albumSrc)).filter((f) => IMG_RE.test(f));
		let cursor = 0;

		const runners = Array.from(
			{ length: Math.min(CONCURRENCY, files.length) },
			async () => {
				while (cursor < files.length) {
					const file = files[cursor++];
					try {
						await processImage(
							path.join(albumSrc, file),
							albumOut,
							file,
							stats,
						);
					} catch (error) {
						console.warn(`[gallery] 处理失败 ${album.name}/${file}:`, error.message);
					}
				}
			},
		);

		await Promise.all(runners);
	}

	if (stats.converted > 0) {
		console.log(
			`[gallery] 转换 ${stats.converted} 张（跳过 ${stats.skipped} 张）：${(stats.before / 1024 / 1024).toFixed(1)}MB → ${(stats.after / 1024 / 1024).toFixed(1)}MB`,
		);
	} else {
		console.log(`[gallery] 所有图片已是最新（${stats.skipped} 张）`);
	}
}

main().catch((error) => {
	console.error("[gallery] 图片优化失败:", error);
	// 图片优化失败不应阻塞构建，页面会自动回退到原图
});
