# 隐式不变量清单

这份文档记录项目里**没有写在代码里、但一旦破坏就会出 bug** 的隐式约定。
每条都标注了：约束、由谁保证、怎么验证、以及是否找到过反例。

> 验证方式：`pnpm test`（`node --test tests/*.test.mjs`，含随机属性测试）。

---

## 1. 歌词解析（`src/utils/lyric-utils.ts`）

| # | 不变量 | 保证位置 | 验证 |
|---|--------|----------|------|
| L1 | `parseLRC` 对任意字符串都不抛异常，空输入返回 `[]` | `parseLRC` 全防御式写法 | `tests/lyric-utils.test.mjs` 随机 500 例 |
| L2 | 输出按 `time` 升序，且每行 `text` 非空 | 解析后 `sort` + 过滤空文本 | 属性测试 200 例 |
| L3 | 唯一时间戳的行 round-trip 不丢行、不改文本、时间误差 < 2ms | 时间标签解析 `ms/(len===3?1000:100)` | 属性测试 100 例 |
| L4 | 行内译文只在「括号内是中文且括号外是假名/拉丁字母」时成立，`(Yeah)` 之类不误判 | `extractInlineTranslation` | 单元测试 |
| L5 | 双行同时间戳时，后一行被标记 `isTranslation`，前一行挂 `translation` | `parseLRC` 配对循环 | 单元测试 |
| L6 | `pickLyricText` 永远优先译文；暂停或越界返回 `""` | `pickLyricText` | 属性测试 200 例 |

### 找到过的反例（已修）

**L5 的反例**：网易云 LRC 里 `作词 : X` 和 `作曲 : Y` 经常共用 `[00:00.00]`。
按「同时间戳 ⇒ 原文+译文」的朴素规则，`作曲` 会被当成 `作词` 的译文，
标签页标题就会显示成「作曲 : 染谷大陽」。

修复：`isCreditLine()` 排除制作信息行（作词/作曲/编曲/混音/lyrics/compose/…），
并加了回归测试。

### 未解决的反例（已知局限）

- 日文歌词里用括号写语气词（如 `(笑)`、`(Yeah)`）且括号内含汉字时，仍可能被当作译文。
  当前规则只能挡住纯拉丁的括号。
- 一行带多个时间标签（`[00:01.00][00:05.00]text`）会展开成多行，这是有意的，
  但若展开后的时间正好与下一行相同，配对逻辑可能把它们连在一起（极罕见）。

---

## 2. 番组分页（`src/utils/bangumi-utils.ts`）

| # | 不变量 | 保证位置 | 验证 |
|---|--------|----------|------|
| B1 | `computePageOffsets(total, limit)` 返回的 offset 严格递增、均为 `limit` 整数倍、且 `< total` | 函数本身 | 属性测试 500 例 |
| B2 | 第一页 + 其余页正好覆盖全部条目，且不多拉一整页 | 同上 | 同上 |
| B3 | `limit <= 0` 时返回空数组，不会死循环 | 同上 | 单元测试 |
| B4 | 本地构建**不发起任何网络请求**（快照过期也不抓，只打提示） | `fetchBangumiCollections` 早退分支 | 构建日志：`使用数据快照 (… 已过期，可运行 pnpm bangumi:refresh 更新)` |
| B4b | 数据自动刷新：CI 每次部署前 `pnpm bangumi:refresh`，并每天 12:00（北京时间）定时跑一次，刷新后把快照提交回仓库 | `.github/workflows/deploy.yml` | Actions 运行记录 |
| B5 | 快照内 `id` 唯一、`subject.id/name/url` 非空、`subject_type` 与分类一致 | 抓取时 `normalizeBangumiCollection` | `tests/bangumi-snapshot.test.mjs`（当前 390 + 212 条） |

---

## 3. 画廊图片（`scripts/optimize-gallery.mjs` / `scripts/prune-dist-gallery.mjs`）

| # | 不变量 | 保证位置 | 验证 |
|---|--------|----------|------|
| G1 | 每张原图要么同时有全尺寸 WebP 和 `-400` 缩略图，要么两者都没有 | `optimize-gallery.mjs` 成对生成 | `tests/gallery-pairs.test.mjs`（缺失 `gallery-optimized` 时跳过；当前 125 张：125 对、0 半对） |
| G2 | `scanAlbumPhotos` 只有在两者都存在时才切到 WebP，否则回退原图 | `gallery-utils.ts` | 代码路径 |
| G3 | `prune-dist-gallery.mjs` 只删除 `dist/gallery/` 内部、且「全尺寸 + 缩略图都在」的原图 | 路径校验 `isInside` + 双文件存在性检查 | 脚本自带双重校验 |
| G4 | `prune` 永不触碰 `public/` | 只对 `dist/` 拼接路径 | 同上 |

### 已知反例风险

- 如果手动往 `public/gallery/<相册>/` 里删了一张原图但没删 `gallery-optimized/` 的产物，
  G1 会被破坏（页面仍能显示，但构建产物里会多出孤儿 WebP）。目前没有自动清理。

---

## 4. 播放器与标题（`src/scripts/music-manager.ts`）

| # | 不变量 | 保证位置 | 验证 |
|---|--------|----------|------|
| M1 | `state.currentLrcIndex` 始终在 `[-1, lyrics.length - 1]`；换歌时 `loadLyrics` 重置为 `-1` | `loadLyrics` / `timeupdate` | 无头浏览器实测 |
| M2 | 播放器单例：`window.__fireflyMusic` 已存在时不再初始化 | `initMusicManager` 开头守卫 | 代码 |
| M3 | 页面标题被歌词覆盖后，暂停 / 无歌词 / 切页都必须还原成页面标题 | `updateLyricTitle` + swup `page:view` 钩子 | 无头浏览器实测（切页后标题仍为歌词，暂停后还原） |
| M4 | 新页面加载后按歌曲 URL 恢复上次进度；URL 不在歌单里则回退（随机或第一首） | `init()` 恢复分支 | 无头浏览器实测：`t=12.2s` 续上 |
| M5 | 恢复进度时不会把存档覆盖成 0:00（`pendingRestore` 未完成前不写入） | `loadTrack` 里的 `if (!pendingRestore)` | 代码 |
| M6 | 存档超过 24h 视为过期，歌单缓存 30 分钟 | `readSavedPlayback` / `PLAYLIST_CACHE_TTL` | 代码 |

### 反例（已确认存在但影响可接受）

- 若用户在恢复进度前（metadata 还没加载完）就手动切歌，`pendingRestore` 会被新歌的
  `loadedmetadata` 消费掉，导致新歌跳到旧进度。概率极低，暂未处理。

---

## 5. 构建流程

| # | 不变量 | 说明 |
|---|--------|------|
| C1 | `pnpm build` 全程不依赖网络 | 图标、画廊、番组快照、pagefind 都是本地输入 |
| C2 | `prune-dist-gallery` 在 `astro build` 之后、`pagefind` 之前执行 | `package.json` build 链顺序 |
| C3 | `public/gallery-optimized/` 是构建产物，不入库 | `.gitignore` |

---

## 如何复跑这些检查

```bash
pnpm test          # 属性测试 + 单元测试 + 快照/画廊不变量（14 个用例）
npx astro check    # 类型检查
npx tsc --noEmit   # 类型检查
pnpm build         # 完整构建（约 8 秒）
```
