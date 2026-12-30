/**
 * LRC 歌词解析（纯函数，无副作用，便于属性测试）
 */

export type LyricLine = {
	/** 该行开始时间（秒） */
	time: number;
	/** 行文本（行内译文格式下保留原始整行，面板显示用） */
	text: string;
	/** 译文（行内括号译文或同时间戳的下一行） */
	translation?: string;
	/** 该行本身是译文行（双语双行格式的后一行） */
	isTranslation?: boolean;
};

const TIME_TAG_RE = /\[(\d{2}):(\d{2})\.(\d{2,3})\]/g;

/** 制作信息行（作词/作曲/编曲…），常共用 [00:00.00]，不参与译文配对 */
const CREDIT_LINE_RE =
	/^(作词|作曲|编曲|词|曲|混音|母带|制作|制作人|监制|演唱|原唱|和声|lyrics?|compos|arrang|produc|mix|master)/i;

function isCreditLine(text: string): boolean {
	return CREDIT_LINE_RE.test(text.trim());
}

/**
 * 行内译文：原文后跟一个含中文的括号，如
 * 「夜風に誘われるように (像被夜风召唤般)」
 * 只把括号里的中文当作译文，普通括号（如 (Yeah)）不处理。
 */
export function extractInlineTranslation(text: string): string {
	const m = text.match(/^(.*?)\s*[\(（]([^()（）]+)[\)）]\s*$/);
	if (!m) return "";
	const original = m[1].trim();
	const translation = m[2].trim();
	if (!original || !translation) return "";
	// 括号里是中文，且括号外是外文（假名/拉丁字母）才当作译文
	if (!/[\u4e00-\u9fff]/.test(translation)) return "";
	if (!/[a-zA-Z\u3040-\u30ff]/.test(original)) return "";
	return translation;
}

export function parseLRC(lrc: string): LyricLine[] {
	if (!lrc) return [];
	const lines = lrc.split("\n");
	const result: LyricLine[] = [];

	for (const line of lines) {
		const matches = Array.from(line.matchAll(TIME_TAG_RE));
		if (matches.length === 0) continue;
		const text = line.replace(TIME_TAG_RE, "").trim();
		if (!text) continue;

		const inlineTranslation = extractInlineTranslation(text);
		for (const match of matches) {
			const m = parseInt(match[1], 10);
			const s = parseInt(match[2], 10);
			const ms = parseInt(match[3], 10);
			const time = m * 60 + s + ms / (match[3].length === 3 ? 1000 : 100);
			const entry: LyricLine = { time, text };
			if (inlineTranslation) entry.translation = inlineTranslation;
			result.push(entry);
		}
	}

	result.sort((a, b) => a.time - b.time);

	// 双语歌词：同一时间戳连续两行，后一行视为前一行（原文）的译文。
	// 反例：作词/作曲等制作信息常常共用 [00:00.00]，不能被当成译文配对。
	for (let i = 1; i < result.length; i++) {
		if (
			Math.abs(result[i].time - result[i - 1].time) < 0.01 &&
			!result[i - 1].isTranslation &&
			!result[i - 1].translation &&
			!isCreditLine(result[i - 1].text) &&
			!isCreditLine(result[i].text)
		) {
			result[i - 1].translation = result[i].text;
			result[i].isTranslation = true;
		}
	}

	return result;
}

/**
 * 当前该显示的歌词文本（标签页标题用）：优先译文，其次原文。
 * index 越界或未在播放时返回空串。
 */
export function pickLyricText(
	lines: LyricLine[],
	index: number,
	isPlaying: boolean,
): string {
	if (!isPlaying || index < 0 || index >= lines.length) return "";
	const line = lines[index];
	if (!line) return "";
	if (line.translation) return line.translation;
	return line.text || "";
}
