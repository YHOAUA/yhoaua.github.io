#!/usr/bin/env node
/**
 * 构建后清理：删除 dist/gallery 中已被 WebP 取代的画廊原图。
 * astro build 会把 public/ 整个复制进 dist/，但页面已统一改用
 * dist/gallery-optimized 下的 WebP，dist/gallery 里的原图不再被任何页面引用，
 * 只是白白撑大部署产物，这里把「已有对应 webp」的原图删掉。
 * 只删除 dist/gallery 内部的文件，绝不触碰 public/ 与 dist 以外的路径；
 * 任何异常都只打日志，不中断构建。
 */
import fs from "node:fs/promises";
import path from "node:path";

const DIST_DIR = path.join(process.cwd(), "dist");
const SRC_DIR = path.join(DIST_DIR, "gallery");
const OPT_DIR = path.join(DIST_DIR, "gallery-optimized");
const IMG_RE = /\.(jpe?g|png|webp|avif|gif)$/i;

/** 判断 target 是否确实位于 root 目录内部（防止路径穿越误删目录外的文件） */
function isInside(root, target) {
	const rel = path.relative(root, target);
	return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function exists(target) {
	try {
		await fs.stat(target);
		return true;
	} catch {
		return false;
	}
}

async function main() {
	// 目录不存在（没有相册 / 没有生成 WebP）时安静跳过
	if (!(await exists(SRC_DIR)) || !(await exists(OPT_DIR))) {
		return;
	}

	const albums = await fs.readdir(SRC_DIR, { withFileTypes: true });
	let removed = 0;
	let freed = 0;
	let kept = 0;

	for (const album of albums) {
		if (!album.isDirectory()) continue;
		const albumDir = path.join(SRC_DIR, album.name);
		const albumOpt = path.join(OPT_DIR, album.name);

		const files = (await fs.readdir(albumDir)).filter((f) => IMG_RE.test(f));
		for (const file of files) {
			const filePath = path.join(albumDir, file);
			// 双重保险：只允许删除 dist/gallery 内部的文件
			if (!isInside(SRC_DIR, filePath)) continue;

			const base = file.replace(/\.[^.]+$/, "");
			const webpFile = path.join(albumOpt, `${base}.webp`);
			const thumbFile = path.join(albumOpt, `${base}-400.webp`);

			// gallery-utils 需要全尺寸 + 缩略图同时存在才会切换到 WebP，
			// 缺任何一个都说明页面仍会回退到原图，这里必须保留
			if (!(await exists(webpFile)) || !(await exists(thumbFile))) {
				kept++;
				continue;
			}

			try {
				const stat = await fs.stat(filePath);
				await fs.unlink(filePath);
				removed++;
				freed += stat.size;
			} catch (error) {
				console.warn(
					`[gallery] 清理失败 ${album.name}/${file}:`,
					error.message,
				);
			}
		}
	}

	if (removed > 0) {
		console.log(
			`[gallery] 已从 dist 清理 ${removed} 张原图，释放 ${(freed / 1024 / 1024).toFixed(1)}MB`,
		);
	} else {
		console.log(`[gallery] dist/gallery 无需清理（保留 ${kept} 张原图）`);
	}
}

main().catch((error) => {
	console.error("[gallery] dist 清理失败:", error);
	// 清理失败不应阻塞构建，最坏情况只是产物里多带一份原图
});
