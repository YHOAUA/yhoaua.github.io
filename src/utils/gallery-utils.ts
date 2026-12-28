import fs from "node:fs";
import path from "node:path";
import type { GalleryAlbum } from "@/types/config";
import { url } from "@/utils/url-utils";

export type GalleryPhoto = {
	/** 全尺寸图片地址（灯箱 / 封面用） */
	src: string;
	/** 列表缩略图地址（瀑布流用） */
	thumb: string;
};

const THUMB_WIDTH = 400;

function withBase(assetPath: string): string {
	if (!assetPath) return "";
	if (/^(https?:)?\/\//i.test(assetPath) || /^(data|blob):/i.test(assetPath)) {
		return assetPath;
	}
	const normalizedPath = assetPath.startsWith("/")
		? assetPath
		: `/${assetPath}`;
	const base = import.meta.env.BASE_URL || "/";
	if (base !== "/" && normalizedPath.startsWith(base)) {
		return normalizedPath;
	}
	return url(normalizedPath);
}

/**
 * 扫描相册目录中的所有图片文件。
 * 若构建脚本已生成 WebP 版本（public/gallery-optimized），优先使用它，
 * 否则回退到 public/gallery 下的原图。
 */
export function scanAlbumPhotos(albumId: string): GalleryPhoto[] {
	const dir = path.join(process.cwd(), "public", "gallery", albumId);
	if (!fs.existsSync(dir)) return [];
	const outDir = path.join(
		process.cwd(),
		"public",
		"gallery-optimized",
		albumId,
	);
	const files = fs
		.readdirSync(dir)
		.filter((f) => /\.(jpe?g|png|webp|avif|gif)$/i.test(f))
		.sort();
	// 将 cover.* 排到第一位
	const coverIdx = files.findIndex((f) => /^cover\./i.test(f));
	if (coverIdx > 0) {
		const [coverFile] = files.splice(coverIdx, 1);
		files.unshift(coverFile);
	}

	return files.map((f) => {
		const base = f.replace(/\.[^.]+$/, "");
		const fullOpt = path.join(outDir, `${base}.webp`);
		const thumbOpt = path.join(outDir, `${base}-${THUMB_WIDTH}.webp`);

		if (fs.existsSync(fullOpt) && fs.existsSync(thumbOpt)) {
			return {
				src: withBase(`/gallery-optimized/${albumId}/${base}.webp`),
				thumb: withBase(
					`/gallery-optimized/${albumId}/${base}-${THUMB_WIDTH}.webp`,
				),
			};
		}

		const original = withBase(`/gallery/${albumId}/${f}`);
		return { src: original, thumb: original };
	});
}

/**
 * 找出封面照片：优先 cover.* 文件，否则第一张图片
 */
function resolveCoverPhoto(photos: GalleryPhoto[]): GalleryPhoto | undefined {
	return photos.find((p) => /\/cover\./i.test(p.src)) || photos[0];
}

/**
 * 获取相册封面图
 * 优先级：手动指定 > cover.* 文件 > 第一张图片
 */
export function getAlbumCover(
	album: GalleryAlbum,
	photos: GalleryPhoto[],
): string {
	if (album.cover) return withBase(album.cover);
	return resolveCoverPhoto(photos)?.src || "";
}

/**
 * 获取相册封面缩略图（列表卡片用，400px WebP）
 * 优先级与 getAlbumCover 一致：手动指定 > cover.* 文件 > 第一张图片；
 * 手动指定的封面没有对应缩略图，此时回退到全尺寸封面。
 */
export function getAlbumCoverThumb(
	album: GalleryAlbum,
	photos: GalleryPhoto[],
): string {
	if (album.cover) return withBase(album.cover);
	const coverPhoto = resolveCoverPhoto(photos);
	return coverPhoto?.thumb || coverPhoto?.src || "";
}
