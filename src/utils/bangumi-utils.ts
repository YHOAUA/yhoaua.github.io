import fs from "node:fs/promises";
import https from "node:https";
import path from "node:path";
import type {
	MediaCollectionItem,
	SubjectType,
	UserSubjectCollection,
	UserSubjectCollectionResponse,
} from "@/types/bangumi";

type BangumiFetchOptions = {
	username: string;
	subjectType: SubjectType;
	apiUrl?: string;
	limit?: number;
	delay?: number;
	maxTotal?: number;
	isDev?: boolean;
	/** 忽略快照/缓存，强制重新抓取 */
	force?: boolean;
};

const BANGUMI_SUBJECT_BASE_URL = "https://bgm.tv/subject/";

/** 单个请求的超时时间（api.bgm.tv 高峰时单次响应可达 50s+） */
const REQUEST_TIMEOUT_MS = Number(process.env.BANGUMI_TIMEOUT_MS ?? 120_000);
/** 并发拉取页数（bgm.tv 对高并发不友好，保持克制） */
const MAX_CONCURRENCY = Number(process.env.BANGUMI_CONCURRENCY ?? 3);
/** 数据快照有效期（分钟），设为 0 表示每次构建都重新抓取 */
const CACHE_TTL_MINUTES = Number(process.env.BANGUMI_CACHE_TTL_MINUTES ?? 1440);

type BangumiSnapshot = {
	updatedAt: string;
	username: string;
	subjectType: SubjectType;
	items: MediaCollectionItem[];
};

/** 数据快照落在 src/data 下，随仓库提交，构建/离线时可直接复用 */
function snapshotFilePath(username: string, subjectType: SubjectType): string {
	return path.join(
		process.cwd(),
		"src",
		"data",
		"bangumi",
		`${username}-${subjectType}.json`,
	);
}

async function readSnapshot(
	username: string,
	subjectType: SubjectType,
): Promise<BangumiSnapshot | null> {
	try {
		const raw = await fs.readFile(
			snapshotFilePath(username, subjectType),
			"utf-8",
		);
		const parsed = JSON.parse(raw) as BangumiSnapshot;
		if (!Array.isArray(parsed.items)) return null;
		return parsed;
	} catch {
		return null;
	}
}

async function writeSnapshot(
	username: string,
	subjectType: SubjectType,
	items: MediaCollectionItem[],
): Promise<void> {
	try {
		const file = snapshotFilePath(username, subjectType);
		await fs.mkdir(path.dirname(file), { recursive: true });
		const payload: BangumiSnapshot = {
			updatedAt: new Date().toISOString(),
			username,
			subjectType,
			items,
		};
		await fs.writeFile(file, JSON.stringify(payload));
	} catch (error) {
		console.warn("[Bangumi] 写入数据快照失败:", error);
	}
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 用 DoH 解析真实 IP（部分网络环境下系统 DNS 会污染 api.bgm.tv） */
async function resolveViaDoH(hostname: string): Promise<string[]> {
	try {
		const response = await fetch(
			`https://dns.google/resolve?name=${encodeURIComponent(hostname)}&type=A`,
			{
				headers: { accept: "application/dns-json" },
				signal: AbortSignal.timeout(10_000),
			},
		);
		if (!response.ok) return [];
		const data = (await response.json()) as {
			Answer?: Array<{ type: number; data: string }>;
		};
		return (data.Answer ?? [])
			.filter((a) => a.type === 1)
			.map((a) => a.data);
	} catch {
		return [];
	}
}

/** 直连指定 IP 发起 HTTPS 请求（保留 SNI 与证书校验） */
function httpsGetJson(
	url: string,
	ip: string,
): Promise<UserSubjectCollectionResponse> {
	return new Promise((resolve, reject) => {
		const target = new URL(url);
		const request = https.request(
			{
				host: target.hostname,
				port: 443,
				path: `${target.pathname}${target.search}`,
				method: "GET",
				servername: target.hostname,
				headers: {
					"User-Agent": "YuuOuRou Blog",
					Accept: "application/json",
				},
				timeout: REQUEST_TIMEOUT_MS,
				lookup: (_hostname, options, callback) => {
					// Node 20+ 的 autoSelectFamily 会以 all: true 调用 lookup
					if (options?.all) {
						callback(null, [{ address: ip, family: 4 }]);
					} else {
						callback(null, ip, 4);
					}
				},
			},
			(response) => {
				let body = "";
				response.setEncoding("utf8");
				response.on("data", (chunk) => {
					body += chunk;
				});
				response.on("end", () => {
					if (response.statusCode !== 200) {
						reject(new Error(`HTTP ${response.statusCode}`));
						return;
					}
					try {
						resolve(JSON.parse(body) as UserSubjectCollectionResponse);
					} catch (error) {
						reject(error);
					}
				});
			},
		);

		request.on("timeout", () => request.destroy(new Error("请求超时")));
		request.on("error", reject);
		request.end();
	});
}

async function fetchPage(
	url: string,
	attempt = 0,
): Promise<UserSubjectCollectionResponse> {
	try {
		const response = await fetch(url, {
			headers: {
				"User-Agent": "YuuOuRou Blog",
				Accept: "application/json",
			},
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});

		if (!response.ok) {
			throw new Error(`HTTP ${response.status}`);
		}

		return (await response.json()) as UserSubjectCollectionResponse;
	} catch (error) {
		// 首次失败时尝试用 DoH 拿到的真实 IP 逐个重试
		if (attempt === 0) {
			const ips = await resolveViaDoH(new URL(url).hostname);
			for (const ip of ips) {
				try {
					console.warn(
						`[Bangumi] 常规请求失败，改用 DoH 解析的 IP (${ip}) 重试: ${url}`,
					);
					return await httpsGetJson(url, ip);
				} catch (dohError) {
					console.warn(
						`[Bangumi] DoH IP ${ip} 重试失败: ${(dohError as Error).message}`,
					);
				}
			}
		}

		if (attempt < 2) {
			const backoff = 1000 * (attempt + 1);
			console.warn(
				`[Bangumi] 请求失败(${(error as Error).message})，${backoff}ms 后重试: ${url}`,
			);
			await sleep(backoff);
			return fetchPage(url, attempt + 1);
		}
		throw error;
	}
}

/** 以固定并发数执行任务，保持结果顺序 */
async function mapWithConcurrency<T, R>(
	items: T[],
	concurrency: number,
	worker: (item: T) => Promise<R>,
): Promise<R[]> {
	const results = new Array<R>(items.length);
	let cursor = 0;

	const runners = Array.from(
		{ length: Math.min(concurrency, items.length) },
		async () => {
			while (cursor < items.length) {
				const index = cursor++;
				results[index] = await worker(items[index]);
			}
		},
	);

	await Promise.all(runners);
	return results;
}

/**
 * 计算需要并发拉取的页起始 offset（第一页 offset=0 由调用方单独拉取）。
 * 性质：严格递增、均为 limit 的整数倍、最后一个 offset 仍小于 effectiveTotal。
 */
export function computePageOffsets(
	effectiveTotal: number,
	limit: number,
): number[] {
	const offsets: number[] = [];
	if (limit <= 0 || effectiveTotal <= limit) return offsets;
	for (let offset = limit; offset < effectiveTotal; offset += limit) {
		offsets.push(offset);
	}
	return offsets;
}

async function fetchAllPages({
	username,
	subjectType,
	apiUrl,
	limit,
	delay,
	maxTotal,
	isDev,
}: Required<Omit<BangumiFetchOptions, "force">>): Promise<
	MediaCollectionItem[]
> {
	const buildUrl = (offset: number) =>
		`${apiUrl}/v0/users/${username}/collections?subject_type=${subjectType}&limit=${limit}&offset=${offset}`;

	console.log(
		`[Bangumi] ${isDev ? "🔧 开发模式" : "🌐 生产模式"} - 开始获取用户 ${username} 的 subjectType ${subjectType} 数据...`,
	);

	const firstPage = await fetchPage(buildUrl(0));
	const firstBatch = (firstPage.data || []).map(normalizeBangumiCollection);

	// 开发模式或首页数据不完整时，只取一页
	if (isDev || firstBatch.length < limit) {
		return firstBatch;
	}

	const total = typeof firstPage.total === "number" ? firstPage.total : 0;
	const effectiveTotal =
		maxTotal > 0 ? Math.min(total, maxTotal) : total || firstBatch.length;

	const offsets = computePageOffsets(effectiveTotal, limit);

	if (offsets.length === 0) return firstBatch;

	console.log(
		`[Bangumi] 共 ${effectiveTotal} 条，剩余 ${offsets.length} 页并行拉取（并发 ${MAX_CONCURRENCY}）`,
	);

	const pages = await mapWithConcurrency(offsets, MAX_CONCURRENCY, (offset) =>
		fetchPage(buildUrl(offset)),
	);

	let allData = firstBatch;
	for (const page of pages) {
		allData = allData.concat(
			(page.data || []).map(normalizeBangumiCollection),
		);
		if (delay > 0) {
			await sleep(delay);
		}
	}

	console.log(`[Bangumi] 总共获取到 ${allData.length} 条数据`);
	return allData;
}

export async function fetchBangumiCollections({
	username,
	subjectType,
	apiUrl = "https://api.bgm.tv",
	limit = 50,
	delay = 50,
	maxTotal = 1000,
	isDev = false,
	force = false,
}: BangumiFetchOptions): Promise<MediaCollectionItem[]> {
	const options: Required<Omit<BangumiFetchOptions, "force">> = {
		username,
		subjectType,
		apiUrl,
		limit,
		delay,
		maxTotal,
		isDev,
	};

	const snapshot = await readSnapshot(username, subjectType);

	// 构建永远不因为网络卡住：有快照就直接用，刷新交给 pnpm bangumi:refresh
	if (snapshot && !force) {
		const ageMinutes = (Date.now() - Date.parse(snapshot.updatedAt)) / 1000 / 60;
		const stale =
			!Number.isFinite(ageMinutes) || ageMinutes > CACHE_TTL_MINUTES;
		console.log(
			`[Bangumi] 使用数据快照 (subjectType ${subjectType}，${Math.round(ageMinutes)} 分钟前，共 ${snapshot.items.length} 条)${stale ? "，已过期，可运行 pnpm bangumi:refresh 更新" : ""}`,
		);
		return snapshot.items;
	}

	try {
		const items = await fetchAllPages(options);
		await writeSnapshot(username, subjectType, items);
		return items;
	} catch (error) {
		console.error("[Bangumi] 获取数据时出错:", error);
		if (snapshot) {
			console.warn(
				`[Bangumi] 抓取失败，回退到旧快照 (subjectType ${subjectType}，共 ${snapshot.items.length} 条)`,
			);
			return snapshot.items;
		}
		return [];
	}
}

function normalizeBangumiCollection(
	item: UserSubjectCollection,
): MediaCollectionItem {
	return {
		id: `bangumi-${item.subject_id}`,
		source: "bangumi",
		...item,
		subject: {
			...item.subject,
			url: `${BANGUMI_SUBJECT_BASE_URL}${item.subject.id}`,
		},
	};
}
