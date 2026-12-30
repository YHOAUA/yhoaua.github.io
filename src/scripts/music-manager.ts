import { parseLRC, pickLyricText, type LyricLine } from "@/utils/lyric-utils";

type Track = {
	name: string;
	artist: string;
	url: string;
	pic?: string;
	lrc?: string;
};

type PlayerState = {
	playlist: Track[];
	currentIndex: number;
	isPlaying: boolean;
	playMode: number;
	volume: number;
	isMuted: boolean;
	lyrics: LyricLine[];
	currentLrcIndex: number;
	initialized: boolean;
	initializing: boolean;
	error: string | null;
	shuffleQueue: number[];
	shuffleIndex: number;
};

/**
 * 全局音乐播放器管理器（从 MusicManager.astro 的内联脚本迁移而来）。
 * 单例：页面只初始化一次，跨 swup 导航保持播放。
 */
export function initMusicManager(config: any): void {
    // Singleton guard – only create once
    if ((window as any).__fireflyMusic) return;

    // ── Helpers ──────────────────────────────────────────────
    function formatTime(seconds: number): string {
        if (!seconds || isNaN(seconds)) return '0:00';
        var min = Math.floor(seconds / 60);
        var sec = Math.floor(seconds % 60);
        return min + ':' + (sec < 10 ? '0' : '') + sec;
    }

    // ── Audio element (persistent, attached to body) ────────
    var audio = document.createElement('audio');
    audio.crossOrigin = 'anonymous';
    audio.style.display = 'none';
    document.body.appendChild(audio);

    // ── State ────────────────────────────────────────────────
    var state: PlayerState = {
        playlist: [],
        currentIndex: 0,
        isPlaying: false,
        playMode: 0, // 0: list, 1: one, 2: random
        volume: (function () {
            var savedVolume = localStorage.getItem('music-player-volume');
            return savedVolume !== null ? parseFloat(savedVolume) : (config.volume || 0.7);
        })(),
        isMuted: false,
        lyrics: [],
        currentLrcIndex: -1,
        initialized: false,
        initializing: false,
        error: null,
        // 随机播放队列
        shuffleQueue: [],
        shuffleIndex: 0
    };

    // Map config playMode string to number
    if (config.playMode === 'random') state.playMode = 2;
    else if (config.playMode === 'one') state.playMode = 1;
    else state.playMode = 0;

    // ── 跨页面加载的状态持久化（新标签页 / 刷新后不重置播放器） ──
    var STORAGE_KEY_PLAYBACK = 'firefly-music-playback';
    var STORAGE_KEY_PLAYLIST = 'firefly-music-playlist';
    var PLAYLIST_CACHE_TTL = 30 * 60 * 1000; // 歌单缓存 30 分钟
    var PLAYBACK_STATE_TTL = 24 * 60 * 60 * 1000; // 播放进度 24 小时内有效
    var lastSaveAt = 0;
    // 待恢复的进度：{ time, playing }
    var pendingRestore: { time: number; playing: boolean } | null = null;

    function readStorage(key) {
        try {
            var raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : null;
        } catch (e) {
            return null;
        }
    }

    function writeStorage(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch (e) {
            // 无痕模式 / 存储已满时忽略
        }
    }

    function savePlaybackState(force) {
        var track = state.playlist[state.currentIndex];
        if (!track) return;
        var now = Date.now();
        if (!force && now - lastSaveAt < 1000) return;
        lastSaveAt = now;
        writeStorage(STORAGE_KEY_PLAYBACK, {
            trackUrl: track.url,
            time: audio.currentTime || 0,
            playing: !!state.isPlaying,
            updatedAt: now
        });
    }

    function readSavedPlayback() {
        var saved = readStorage(STORAGE_KEY_PLAYBACK);
        if (!saved || !saved.trackUrl) return null;
        if (Date.now() - (saved.updatedAt || 0) > PLAYBACK_STATE_TTL) return null;
        return saved;
    }

    // ── Shuffle helpers ──────────────────────────────────────
    function generateShuffleQueue(excludeCurrentIndex: number): number[] {
        // 创建不包含当前歌曲的索引数组
        var indices: number[] = [];
        for (var i = 0; i < state.playlist.length; i++) {
            if (i !== excludeCurrentIndex) {
                indices.push(i);
            }
        }

        // Fisher-Yates 洗牌算法
        for (var i = indices.length - 1; i > 0; i--) {
            var j = Math.floor(Math.random() * (i + 1));
            var temp = indices[i];
            indices[i] = indices[j];
            indices[j] = temp;
        }

        return indices;
    }

    function getNextShuffleIndex() {
        // 如果队列为空或已播放完，重新生成队列
        if (state.shuffleQueue.length === 0 || state.shuffleIndex >= state.shuffleQueue.length) {
            state.shuffleQueue = generateShuffleQueue(state.currentIndex);
            state.shuffleIndex = 0;
        }

        var nextIndex = state.shuffleQueue[state.shuffleIndex];
        state.shuffleIndex++;
        return nextIndex;
    }

    function getPrevShuffleIndex() {
        // 如果在队列开头，回到上一个队列的末尾
        if (state.shuffleIndex <= 0) {
            state.shuffleQueue = generateShuffleQueue(state.currentIndex);
            state.shuffleIndex = state.shuffleQueue.length;
        }

        state.shuffleIndex--;
        return state.shuffleQueue[state.shuffleIndex];
    }

    // ── Event helpers ────────────────────────────────────────
    function emit(name, detail) {
        window.dispatchEvent(new CustomEvent(name, { detail: detail || {} }));
    }

    // ── 浏览器标签页标题跟随歌词 ─────────────────────────────
    var titleState = {
        base: document.title, // 页面原本的标题（无歌词覆盖时）
        applied: false        // 当前标题是否被歌词覆盖
    };
    var swupTitleHooked = false;

    /** 当前正在播放的歌词文本（优先译文），没有则返回空串 */
    function currentLyricText() {
        return pickLyricText(state.lyrics, state.currentLrcIndex, state.isPlaying);
    }

    function updateLyricTitle() {
        if (!config.titleLyrics) return;

        var text = currentLyricText();

        if (text) {
            if (!titleState.applied) titleState.base = document.title;
            document.title = text;
            titleState.applied = true;
        } else if (titleState.applied) {
            // 暂停 / 无歌词 / 歌词未开始 → 还原页面标题
            document.title = titleState.base;
            titleState.applied = false;
        }
    }

    // 切换页面时 swup 会更新 document.title，这里同步基准标题
    function syncBaseTitle() {
        var text = currentLyricText();

        // 重复触发 / 标题没被换掉时无需处理
        if (titleState.applied && text && document.title === text) return;

        titleState.base = document.title;
        if (text) {
            document.title = text;
            titleState.applied = true;
        } else {
            titleState.applied = false;
        }
    }

    function bindSwupTitleHook() {
        if (swupTitleHooked) return;
        if (!window.swup || !window.swup.hooks) return;
        window.swup.hooks.on('page:view', syncBaseTitle);
        swupTitleHooked = true;
    }

    function hookSwupTitle() {
        bindSwupTitleHook();
        // swup 初始化完成后再绑定
        document.addEventListener('swup:enable', bindSwupTitleHook);
        // 兜底：不依赖 swup 实例的自定义事件
        document.addEventListener('swup:page:view', syncBaseTitle);
    }

    // ── Meting fetch ─────────────────────────────────────────
    var PLAYLIST_FETCH_TIMEOUT = 6000; // 单个 Meting API 超时（毫秒）

    async function fetchMetingFromApi(baseApi: string) {
        var m = config.meting;
        var fetchUrl = baseApi
            .replace(':server', m.server)
            .replace(':type', m.type)
            .replace(':id', m.id)
            .replace(':auth', m.auth || '')
            .replace(':r', String(Math.random()));
        if (m.auth && fetchUrl.indexOf('auth=') === -1) {
            fetchUrl += '&auth=' + m.auth;
        }

        var controller = new AbortController();
        var timer = setTimeout(function () { controller.abort(); }, PLAYLIST_FETCH_TIMEOUT);
        try {
            var res = await fetch(fetchUrl, { signal: controller.signal });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            var data = await res.json();
            if (!Array.isArray(data) || data.length === 0) {
                throw new Error('Empty playlist');
            }
            return data.map(function (item) {
                return {
                    name: item.title || item.name || 'Unknown',
                    artist: item.author || item.artist || 'Unknown',
                    url: item.url,
                    pic: item.pic || item.cover || '',
                    lrc: item.lrc
                };
            });
        } catch (e) {
            console.warn('Meting API failed for ' + baseApi, e);
            throw e;
        } finally {
            clearTimeout(timer);
        }
    }

    async function fetchMetingData() {
        if (!config.meting) return;
        var m = config.meting;

        // 先用本地缓存的歌单，避免每次打开新页面都重新请求 Meting API
        var cached = readStorage(STORAGE_KEY_PLAYLIST);
        if (cached && Array.isArray(cached.items) && cached.items.length > 0
            && Date.now() - (cached.fetchedAt || 0) < PLAYLIST_CACHE_TTL) {
            state.playlist = cached.items;
            return;
        }

        var apis = [m.api].concat(m.fallbackApis || []).filter(Boolean);
        if (apis.length === 0) throw new Error('No Meting APIs configured');

        // 并发请求所有 API，取最先成功的结果；单个 API 卡住不会拖慢整体
        try {
            state.playlist = await Promise.any(apis.map(fetchMetingFromApi));
        } catch (e) {
            throw new Error('All Meting APIs failed');
        }
        writeStorage(STORAGE_KEY_PLAYLIST, {
            fetchedAt: Date.now(),
            items: state.playlist
        });
    }

    // ── Lyrics ───────────────────────────────────────────────
    function loadLyrics(track) {
        state.lyrics = [];
        state.currentLrcIndex = -1;

        if (!track.lrc) {
            emit('fm:lyrics', { lyrics: [], status: 'none' });
            return;
        }

        var isLrcUrl = /^(https?:)?\/\//.test(track.lrc)
            || track.lrc.startsWith('/')
            || /\.(lrc|txt)(\?|#|$)/i.test(track.lrc);

        if (isLrcUrl) {
            emit('fm:lyrics', { lyrics: [], status: 'loading' });
            fetch(track.lrc)
                .then(function (r) { return r.text(); })
                .then(function (text) {
                    state.lyrics = parseLRC(text);
                    emit('fm:lyrics', { lyrics: state.lyrics, status: 'loaded' });
                })
                .catch(function () {
                    state.lyrics = [];
                    emit('fm:lyrics', { lyrics: [], status: 'failed' });
                });
        } else {
            state.lyrics = parseLRC(track.lrc);
            emit('fm:lyrics', { lyrics: state.lyrics, status: state.lyrics.length > 0 ? 'loaded' : 'none' });
        }
    }

    // ── Track loading ────────────────────────────────────────
    function loadTrack(index, autoPlay) {
        if (index < 0 || index >= state.playlist.length) return;
        state.currentIndex = index;
        var track = state.playlist[index];

        audio.src = track.url;

        loadLyrics(track);

        emit('fm:track', { index: index, track: track, autoPlay: !!autoPlay });

        if (autoPlay) {
            audio.play().then(function () {
                state.isPlaying = true;
                emit('fm:play-state', { isPlaying: true });
                updateLyricTitle();
                savePlaybackState(true);
            }).catch(function (e) {
                console.warn('Autoplay blocked:', e);
            });
        } else {
            state.isPlaying = false;
            emit('fm:play-state', { isPlaying: false });
            updateLyricTitle();
            // 正在恢复进度时不要把存档覆盖成 0:00
            if (!pendingRestore) savePlaybackState(true);
        }
    }

    // ── Playback controls ────────────────────────────────────
    function togglePlay() {
        if (audio.paused) {
            audio.play().then(function () {
                state.isPlaying = true;
                emit('fm:play-state', { isPlaying: true });
                updateLyricTitle();
                savePlaybackState(true);
            });
        } else {
            audio.pause();
            state.isPlaying = false;
            emit('fm:play-state', { isPlaying: false });
            updateLyricTitle();
            savePlaybackState(true);
        }
    }

    function playNext(auto) {
        if (state.playMode === 1 && auto) {
            audio.currentTime = 0;
            audio.play();
            return;
        }
        var nextIndex;
        if (state.playMode === 2) {
            // 使用洗牌队列获取下一首
            nextIndex = getNextShuffleIndex();
        } else {
            nextIndex = (state.currentIndex + 1) % state.playlist.length;
        }
        loadTrack(nextIndex, true);
    }

    function playPrev() {
        var prevIndex;
        if (state.playMode === 2) {
            // 使用洗牌队列获取上一首
            prevIndex = getPrevShuffleIndex();
        } else {
            prevIndex = (state.currentIndex - 1 + state.playlist.length) % state.playlist.length;
        }
        loadTrack(prevIndex, true);
    }

    function setPlayMode(mode) {
        state.playMode = mode;
        // 切换到随机模式时，重置洗牌队列
        if (mode === 2) {
            state.shuffleQueue = [];
            state.shuffleIndex = 0;
        }
        emit('fm:mode', { playMode: mode });
    }

    function cyclePlayMode() {
        setPlayMode((state.playMode + 1) % 3);
    }

    function setVolume(val) {
        val = Math.max(0, Math.min(1, val));
        state.volume = val;
        state.isMuted = false;
        audio.volume = val;
        audio.muted = false;
        localStorage.setItem('music-player-volume', val.toString());
        emit('fm:volume', { volume: val, isMuted: false });
    }

    function toggleMute() {
        state.isMuted = !state.isMuted;
        audio.muted = state.isMuted;
        emit('fm:volume', { volume: state.volume, isMuted: state.isMuted });
    }

    function seek(percent) {
        if (!audio.duration) return;
        audio.currentTime = Math.max(0, Math.min(1, percent)) * audio.duration;
        savePlaybackState(true);
    }

    function seekToTime(time) {
        if (!audio.duration) return;
        audio.currentTime = Math.max(0, Math.min(time, audio.duration));
        savePlaybackState(true);
    }

    function playTrackByIndex(index) {
        if (index === state.currentIndex && !audio.paused) {
            togglePlay();
        } else {
            loadTrack(index, true);
        }
    }

    // ── Audio events → broadcast ─────────────────────────────
    audio.addEventListener('timeupdate', function () {
        if (isNaN(audio.duration)) return;
        var ct = audio.currentTime;
        var dur = audio.duration;
        var pct = (ct / dur) * 100;

        emit('fm:time', {
            currentTime: ct,
            duration: dur,
            progress: pct,
            currentTimeStr: formatTime(ct),
            durationStr: formatTime(dur)
        });

        // Lyrics sync
        if (state.lyrics.length > 0) {
            var idx = -1;
            for (var i = 0; i < state.lyrics.length; i++) {
                if (ct >= state.lyrics[i].time) idx = i;
                else break;
            }
            if (idx !== state.currentLrcIndex) {
                state.currentLrcIndex = idx;
                emit('fm:lrc-index', { index: idx });
                updateLyricTitle();
            }
        }

        // 每秒记录一次播放进度，供下次打开页面恢复
        savePlaybackState(false);
    });

    // 元数据加载完成后恢复上次的播放进度
    audio.addEventListener('loadedmetadata', function () {
        if (!pendingRestore) return;
        var restore = pendingRestore;
        pendingRestore = null;

        var maxTime = isFinite(audio.duration) ? Math.max(0, audio.duration - 1) : 0;
        if (restore.time > 0 && maxTime > 0) {
            audio.currentTime = Math.min(restore.time, maxTime);
        }
        if (restore.playing) {
            // 浏览器可能会拦截无交互自动播放，被拦截时保持暂停即可
            audio.play().then(function () {
                state.isPlaying = true;
                emit('fm:play-state', { isPlaying: true });
                updateLyricTitle();
            }).catch(function () {
                state.isPlaying = false;
                emit('fm:play-state', { isPlaying: false });
            });
        }
    });

    audio.addEventListener('ended', function () {
        playNext(true);
    });

    audio.addEventListener('error', function () {
        state.error = 'Audio playback error';
        emit('fm:error', { message: state.error });
    });

    // 关闭 / 刷新页面前再存一次进度
    window.addEventListener('pagehide', function () {
        savePlaybackState(true);
    });

    // ── Init (idempotent) ────────────────────────────────────
    async function init() {
        if (state.initialized || state.initializing) return;
        state.initializing = true;

        try {
            if (config.mode === 'meting' && config.meting) {
                await fetchMetingData();
            } else if (config.mode === 'local') {
                state.playlist = config.localPlaylist || [];
            }

            if (state.playlist.length > 0) {
                // Apply volume
                audio.volume = state.volume;

                // 优先恢复上次的歌曲与进度（新标签页 / 刷新后不重置）
                var startIndex = 0;
                var restored = false;
                var saved = readSavedPlayback();
                if (saved) {
                    for (var s = 0; s < state.playlist.length; s++) {
                        if (state.playlist[s].url === saved.trackUrl) {
                            startIndex = s;
                            restored = true;
                            pendingRestore = {
                                time: saved.time || 0,
                                playing: !!saved.playing
                            };
                            break;
                        }
                    }
                }
                if (!restored && state.playMode === 2) {
                    startIndex = Math.floor(Math.random() * state.playlist.length);
                }

                state.initialized = true;

                emit('fm:init', {
                    playlist: state.playlist,
                    playMode: state.playMode,
                    volume: state.volume,
                    isMuted: state.isMuted
                });

                loadTrack(startIndex, false);
            } else {
                state.initialized = true;
                emit('fm:init', {
                    playlist: [],
                    playMode: state.playMode,
                    volume: state.volume,
                    isMuted: state.isMuted
                });
                emit('fm:error', { message: config.i18n.noSongs });
            }
        } catch (e) {
            console.error('Music Manager init error:', e);
            state.initialized = true;
            emit('fm:init', {
                playlist: [],
                playMode: state.playMode,
                volume: state.volume,
                isMuted: state.isMuted
            });
            emit('fm:error', { message: config.i18n.error });
        } finally {
            state.initializing = false;
        }
    }

    // ── Public API ───────────────────────────────────────────
    (window as any).__fireflyMusic = {
        init: init,
        getState: function () {
            var track = state.playlist[state.currentIndex] || null;
            return {
                playlist: state.playlist,
                currentIndex: state.currentIndex,
                track: track,
                isPlaying: state.isPlaying,
                playMode: state.playMode,
                volume: state.volume,
                isMuted: state.isMuted,
                currentTime: audio.currentTime,
                duration: audio.duration || 0,
                progress: audio.duration ? (audio.currentTime / audio.duration) * 100 : 0,
                currentTimeStr: formatTime(audio.currentTime),
                durationStr: formatTime(audio.duration),
                lyrics: state.lyrics,
                currentLrcIndex: state.currentLrcIndex,
                initialized: state.initialized,
                error: state.error,
                config: config
            };
        },
        togglePlay: togglePlay,
        playNext: function () { playNext(false); },
        playPrev: playPrev,
        cyclePlayMode: cyclePlayMode,
        setVolume: setVolume,
        toggleMute: toggleMute,
        seek: seek,
        seekToTime: seekToTime,
        playTrackByIndex: playTrackByIndex,
        loadTrack: loadTrack
    };

    hookSwupTitle();
}
