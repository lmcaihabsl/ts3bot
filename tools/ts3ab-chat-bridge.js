import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";

const root = path.resolve(import.meta.dirname, "..");
loadDotEnv(path.join(root, ".env"));

const apiBase = (process.env.TS3AB_API_BASE || "http://localhost:58913").replace(/\/+$/, "");
const apiToken = process.env.TS3AB_API_TOKEN || "";
const botId = process.env.TS3AB_BOT_ID || "0";
const botName = process.env.TS3AB_BOT_NAME || "musicbot";
const lyricLinePrefix = process.env.TS3AB_LYRIC_LINE_PREFIX ?? "♪";
const botNicknameMaxChars = parsePositiveInteger(process.env.TS3AB_BOT_NICKNAME_MAX_CHARS, 30);
const homeChannel = normalizeUnicode(process.env.TS3AB_DEFAULT_CHANNEL || "老王的私人歌伎");
const idleHomeTimeoutMs = parseDurationMs(process.env.TS3AB_IDLE_HOME_TIMEOUT || "5m", 5 * 60_000);
const descriptionPreviewMaxChars = Number(process.env.TS3AB_DESCRIPTION_MAX_CHARS || "30");
const neteaseApiBase = (process.env.TS3AB_NETEASE_API_BASE || "http://localhost:3300").replace(
  /\/+$/,
  "",
);
const neteaseLevel = process.env.TS3AB_NETEASE_LEVEL || "standard";
const neteaseCookiesPath = path.join(root, "config", "netease-cookies.txt");
const cookiesPath = path.join(root, "config", "cookies.txt");
const qqMusicCookiesPath = path.join(root, "config", "qqmusic-cookies.txt");
const neteaseCookie = loadNeteaseCookie();
const bilibiliCookie = loadBilibiliCookie();
const statePath = path.join(root, "config", "chat-bridge-state.json");
const processed = new Map();
const maxBatchTracks = 30;
const httpMaxBuffer = parsePositiveInteger(process.env.TS3AB_HTTP_MAX_BUFFER, 64 * 1024 * 1024);
const messageChunkSize = 700;
const lyricsPageLineCount = parsePositiveInteger(process.env.TS3AB_LYRICS_PAGE_LINES, 30);
const descriptionMaxChars = parsePositiveInteger(process.env.TS3AB_DESCRIPTION_FULL_MAX_CHARS, 1800);
const descriptionApiMaxEncodedChars = parsePositiveInteger(
  process.env.TS3AB_DESCRIPTION_API_MAX_ENCODED_CHARS,
  1200,
);
const displayTitleMaxWidth = parsePositiveInteger(process.env.TS3AB_DISPLAY_TITLE_MAX_WIDTH, 28);
const commandAliases = new Map([
  ["p", "play"],
  ["play", "play"],
  ["q", "qqplay"],
  ["qq", "qqplay"],
  ["pause", "pause"],
  ["resume", "resume"],
  ["next", "next"],
  ["prev", "prev"],
  ["previous", "prev"],
  ["stop", "stop"],
  ["pl", "playlist"],
  ["playlist", "playlist"],
  ["al", "album"],
  ["album", "album"],
  ["ly", "lyrics"],
  ["lrc", "lyrics"],
  ["lyrics", "lyrics"],
  ["now", "now"],
  ["here", "here"],
  ["clear", "clear"],
  ["vol", "vol"],
  ["volume", "vol"],
]);
const supportedCommands = new Set(commandAliases.keys());
const state = loadState();
const bridgeStartedAt = new Date();
let lastPlaybackActivityAt = Date.now();
let lastHomeMoveAttemptAt = 0;
let descriptionPermissionDenied = false;
let queueJobSerial = 0;
let activeCollectionJob = null;
let collectionPumpInProgress = false;
const playbackRuntime = {
  currentFile: "",
  trackStartedAt: 0,
  pausedOffsetMs: 0,
  paused: false,
  lastNickname: "",
};

console.log("TS3 chat bridge listening for playback and utility commands...");
console.log(`Default source: NetEase (${neteaseApiBase}), Bilibili via -b, QQ Music via -q`);
console.log(`Idle home channel: ${homeChannel || "(disabled)"} after ${Math.round(idleHomeTimeoutMs / 1000)}s`);

const logs = spawn("docker", ["logs", "--since", "1s", "-f", "ts3-music-bot"], {
  stdio: ["ignore", "pipe", "pipe"],
});

logs.stdout.setEncoding("utf8");
logs.stderr.setEncoding("utf8");
logs.stdout.on("data", handleChunk);
logs.stderr.on("data", (chunk) => process.stderr.write(chunk));
logs.on("exit", (code) => {
  console.error(`docker logs exited with code ${code}`);
  process.exit(code ?? 1);
});
setInterval(checkIdleReturnHome, Math.min(idleHomeTimeoutMs, 30_000));
let lastLogPollAt = Date.now() - 5_000;
setInterval(pollDockerLogs, 2_000);
setInterval(syncRollingLyric, 1_000);
setInterval(pumpLazyCollectionQueue, 3_000);

let buffer = "";

function handleChunk(chunk) {
  buffer += chunk;
  const lines = buffer.split(/\r?\n/);
  buffer = lines.pop() || "";

  for (const line of lines) {
    handleLine(line);
  }
}

function pollDockerLogs() {
  const now = Date.now();
  const sinceSeconds = Math.max(2, Math.ceil((now - lastLogPollAt) / 1000) + 1);
  let stdout = "";

  try {
    stdout = execFileSync("docker", ["logs", "--since", `${sinceSeconds}s`, "ts3-music-bot"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    stdout = typeof error.stdout === "string" ? error.stdout : error.stdout?.toString?.() || "";
    const stderr = typeof error.stderr === "string" ? error.stderr : error.stderr?.toString?.() || "";

    if (stderr.trim()) {
      process.stderr.write(stderr);
    }
  }

  lastLogPollAt = now;

  if (!stdout) {
    return;
  }

  for (const line of stdout.split(/\r?\n/)) {
    if (line) {
      handleLine(line);
    }
  }
}

function handleLine(line) {
  const match = line.match(/\|\s*INFO\|\d+\|\s*User\s+(.+?)\s+requested:\s+!(\S+)(?:\s+(.*))?$/i);

  if (!match) {
    return;
  }

  const [, user, rawCommand, rawInput = ""] = match;
  const command = normalizeCommand(rawCommand);

  if (!command) {
    return;
  }

  const input = cleanTsInput(rawInput);
  const key = `${user}|${command}|${input}`;
  const now = Date.now();

  for (const [entry, timestamp] of processed) {
    if (now - timestamp > 30_000) {
      processed.delete(entry);
    }
  }

  if (processed.has(key)) {
    return;
  }

  processed.set(key, now);

  try {
    console.log(`${user} requested ${command}: ${input}`);
    handleCommand(user, command, input);
  } catch (error) {
    console.error(`Failed to handle !${command} ${input}: ${error.stack || error.message}`);
    safeReply(user, `Failed: ${formatUserError(error)}`);
  }
}

function handleCommand(userName, command, input) {
  switch (command) {
    case "p":
    case "play":
      if (!input) {
        resumePlayback(userName);
        return;
      }

      playTrack(userName, input);
      return;
    case "qqplay":
      requireInput("qq", input);
      playTrack(userName, `-q ${input}`);
      return;
    case "pause":
      callApi(botCommand(["pause"]));
      pausePlaybackRuntime();
      safeReply(userName, "已暂停播放。");
      return;
    case "resume":
      resumePlayback(userName);
      return;
    case "next":
      if (activeCollectionJob) {
        hardClearPlaybackSurface();
        if (!pumpLazyCollectionQueue({ force: true })) {
          safeReply(userName, "歌单已经没有下一首。");
        } else {
          safeReply(userName, "已切到歌单下一首。");
        }
      } else {
        callApi(botCommand(["next"]));
        resetPlaybackRuntime();
        syncBotDescriptionFromCurrent();
        safeReply(userName, "已切到下一首。");
      }
      return;
    case "prev":
      callApi(botCommand(["previous"]));
      resetPlaybackRuntime();
      safeReply(userName, "已切到上一首。");
      return;
    case "stop":
      stopAndClear(userName);
      return;
    case "playlist":
      requireInput("playlist", input);
      playCollection(userName, "playlist", input);
      return;
    case "album":
      requireInput("album", input);
      playCollection(userName, "album", input);
      return;
    case "lyrics":
      sendCurrentLyrics(userName, input);
      return;
    case "now":
      sendCurrentInfo(userName);
      return;
    case "here":
      moveBotToUser(userName);
      return;
    case "clear":
      queueJobSerial += 1;
      activeCollectionJob = null;
      callApi(botCommand(["clear"]));
      safeReply(userName, "已清空播放列表。");
      return;
    case "vol":
      handleVolume(userName, input);
      return;
    default:
      return;
  }
}

playTrack = function (userName, input) {
  const request = parsePlayRequest(input);

  if (!request.query) {
    throw new Error("请提供歌曲名或链接。");
  }

  if (request.collectionKind && request.collectionId) {
    playCollection(userName, request.collectionKind, request.collectionId);
    return;
  }

  markPlaybackActivity();
  queueJobSerial += 1;
  activeCollectionJob = null;
  const hadCurrentTrack = Boolean(getCurrentQueueItem());
  const track = prepareTrack(request);
  callApi(botCommand(["play", track.file]));
  rememberTrack(track);
  beginPlaybackRuntime(track.file);
  syncBotDescription(track);
  safeReply(
    userName,
    `${hadCurrentTrack ? "已加入队列" : "正在播放"}：${formatTrackSummary(track)}`,
  );
};

playCollection = function (userName, kind, input) {
  const id = extractNumericId(input);

  if (!id) {
    throw new Error(`${kind} requires a numeric ID.`);
  }

  markPlaybackActivity();
  const collection = kind === "playlist" ? fetchNeteasePlaylist(id) : fetchNeteaseAlbum(id);
  const total = collection.tracks.length;
  const limitedTracks = collection.tracks.slice(0, maxBatchTracks);

  stopAndClear(null);
  const queueJobId = ++queueJobSerial;
  safeReply(
    userName,
    total > maxBatchTracks
      ? `正在载入${collection.kind}：${collection.title}（共 ${total} 首，先加入前 ${maxBatchTracks} 首）。`
      : `正在载入${collection.kind}：${collection.title}（共 ${total} 首）。`,
  );

  const firstTrackInfo = limitedTracks[0];

  if (!firstTrackInfo) {
    throw new Error(`${collection.kind} is empty.`);
  }

  const firstTrack = prepareNeteaseTrackByInfo(firstTrackInfo);
  callApi(botCommand(["play", firstTrack.file]));
  rememberTrack(firstTrack);
  beginPlaybackRuntime(firstTrack.file);
  syncBotDescription(firstTrack);

  activeCollectionJob = {
    jobId: queueJobId,
    userName,
    collection,
    tracks: limitedTracks,
    nextIndex: 1,
  };

  safeReply(userName, `正在播放${collection.kind}：${formatTrackSummary(firstTrack)}。剩余 ${limitedTracks.length - 1} 首会在每首播完后自动继续。`);
};

function resumePlayback(userName) {
  callApi(botCommand(["play"]));
  resumePlaybackRuntime();
  syncBotDescriptionFromCurrent();
  safeReply(userName, "已继续播放。");
}

function stopAndClear(userName) {
  queueJobSerial += 1;
  activeCollectionJob = null;
  hardClearPlaybackSurface();

  if (userName) {
    safeReply(userName, "已停止播放并清空队列。");
  }
}

function hardClearPlaybackSurface() {
  callApi(botCommand(["stop"]));
  callApi(botCommand(["clear"]));
  resetPlaybackRuntime();
  clearBotDescription();
}

function moveBotToUser(userName) {
  const user = resolveUser(userName);
  callApi(botCommand(["bot", "move", String(user.ChannelId), ""]));
  safeReply(userName, "已移动到你所在的频道。");
}

function handleVolume(userName, input) {
  if (!input) {
    const current = callApi(botCommand(["volume"]));
    safeReply(userName, `当前音量：${Math.round(readValue(current))}`);
    return;
  }

  const value = Number(input);

  if (!Number.isFinite(value)) {
    throw new Error("音量必须是 0 到 100 之间的数字。");
  }

  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  callApi(botCommand(["volume", String(clamped)]));
  safeReply(userName, `音量已设置为 ${clamped}。`);
}

function sendCurrentInfo(userName) {
  const current = getCurrentQueueItem();

  if (!current) {
    safeReply(userName, "当前没有正在播放的歌曲。");
    return;
  }

  const meta = state.library[current.Link] || {};
  const volume = Math.round(readValue(callApi(botCommand(["volume"]))));
  const lines = [
    `当前歌曲：${meta.title || cleanBom(current.Title) || current.Link}`,
    `来源：${meta.sourceLabel || "本地/直链"}`,
    `歌词：${meta.hasLyrics ? "有" : "无"}`,
    `音量：${volume}`,
  ];

  if (meta.artist) {
    lines.splice(1, 0, `歌手：${meta.artist}`);
  }

  safeReply(userName, lines.join("\n"));
}

function sendCurrentLyrics(userName, input = "") {
  const current = getCurrentQueueItem();

  if (!current) {
    safeReply(userName, "当前没有正在播放的歌曲。");
    return;
  }

  const meta = state.library[current.Link];

  if (!meta?.lyrics) {
    safeReply(userName, "当前歌曲没有可用歌词。");
    return;
  }

  const pages = paginateLyrics(meta.lyrics, lyricsPageLineCount);
  const requestedPage = parsePositiveInteger(input, 0);

  if (requestedPage) {
    const page = pages[Math.min(requestedPage, pages.length) - 1];
    safeReply(userName, formatLyricsPage(meta, page, Math.min(requestedPage, pages.length), pages.length));
    return;
  }

  for (const [index, page] of pages.entries()) {
    safeReply(userName, formatLyricsPage(meta, page, index + 1, pages.length));
  }
}

function getQueueInfo() {
  return callApi(botCommand(["info", "0", "10"]));
}

function getCurrentQueueItem() {
  const queue = getQueueInfo();
  const items = Array.isArray(queue?.Items) ? queue.Items : [];

  if (!items.length) {
    return null;
  }

  const index = Number.isInteger(queue?.PlaybackIndex) ? queue.PlaybackIndex : 0;
  return items[index] || items[0] || null;
}

function pumpLazyCollectionQueue(options = {}) {
  const force = Boolean(options.force);

  if (!activeCollectionJob || collectionPumpInProgress) {
    return false;
  }

  if (activeCollectionJob.jobId !== queueJobSerial) {
    activeCollectionJob = null;
    return false;
  }

  let queue = null;
  let current = null;

  if (!force) {
    try {
      queue = getQueueInfo();
      const items = Array.isArray(queue?.Items) ? queue.Items : [];
      const index = Number.isInteger(queue?.PlaybackIndex) ? queue.PlaybackIndex : 0;
      current = items[index] || items[0] || null;
    } catch (error) {
      console.error(`Lazy collection queue check failed: ${error.message}`);
      return false;
    }

    const songCount = Number.isFinite(Number(queue?.SongCount)) ? Number(queue.SongCount) : (current?.Link ? 1 : 0);

    if (songCount >= 2) {
      return false;
    }
  }

  if (activeCollectionJob.nextIndex >= activeCollectionJob.tracks.length) {
    console.log(`Finished lazy ${activeCollectionJob.collection.kind}: ${activeCollectionJob.collection.title}`);
    activeCollectionJob = null;
    return false;
  }

  collectionPumpInProgress = true;

  try {
    const job = activeCollectionJob;
    const trackInfo = job.tracks[job.nextIndex];
    const track = prepareNeteaseTrackByInfo(trackInfo);

    if (!activeCollectionJob || job.jobId !== queueJobSerial) {
      return false;
    }

    callApi(botCommand(["play", track.file]));
    rememberTrack(track);
    const startedImmediately = force || !current?.Link;

    if (startedImmediately) {
      beginPlaybackRuntime(track.file);
      syncBotDescription(track);
    }

    job.nextIndex += 1;
    console.log(
      `${startedImmediately ? "Lazy" : "Prefetched"} ${job.collection.kind} next: ${formatTrackSummary(track)} (${job.nextIndex}/${job.tracks.length})`,
    );
    return true;
  } catch (error) {
    console.error(`Lazy collection queue failed: ${error.stack || error.message}`);
    activeCollectionJob = null;
    return false;
  } finally {
    collectionPumpInProgress = false;
  }
}

function paginateLyrics(lyrics, linesPerPage) {
  const lines = formatLyricsForDisplay(lyrics).split("\n").filter(Boolean);
  const pages = [];

  for (let index = 0; index < lines.length; index += linesPerPage) {
    pages.push(lines.slice(index, index + linesPerPage).join("\n"));
  }

  return pages.length ? pages : [""];
}

function formatLyricsPage(meta, page, pageNumber, pageCount) {
  const artist = meta.artist ? ` - ${meta.artist}` : "";
  const suffix = pageCount > 1 ? ` (${pageNumber}/${pageCount})` : "";
  return `歌词 - ${meta.title || "Unknown song"}${artist}${suffix}\n${page}`;
}

function parsePlayRequest(input) {
  let source = "netease";
  let query = input.trim();

  if (/^-b(?:\s+|$)/i.test(query)) {
    source = "bilibili";
    query = query.replace(/^-b(?:\s+|$)/i, "").trim();
  } else if (/^-q(?:\s+|$)/i.test(query)) {
    source = "qqmusic";
    query = query.replace(/^-q(?:\s+|$)/i, "").trim();
  } else if (/^-n(?:\s+|$)/i.test(query)) {
    query = query.replace(/^-n(?:\s+|$)/i, "").trim();
  }

  if (isUrl(query)) {
    source = inferSourceFromUrl(query, source);
  }

  if (source === "netease") {
    const collection = detectNeteaseCollection(query);

    if (collection) {
      return {
        source,
        query,
        collectionKind: collection.kind,
        collectionId: collection.id,
      };
    }
  }

  return { source, query };
}

function prepareTrack(request) {
  switch (request.source) {
    case "bilibili":
      return prepareBilibiliTrack(request.query);
    case "qqmusic":
      return prepareQqMusicTrack(request.query);
    default:
      return prepareNeteaseTrack(request.query);
  }
}

function formatTrackSummary(track) {
  const title = normalizeUnicode(track?.title || "Unknown song");
  const artist = normalizeUnicode(track?.artist || "");
  const source = normalizeUnicode(track?.sourceLabel || "");
  const artistPart = artist ? ` - ${artist}` : "";
  const sourcePart = source ? `（${source}）` : "";
  return `${title}${artistPart}${sourcePart}`;
}

function prepareBilibiliTrack(input) {
  const target = resolveBilibiliTarget(input);
  try {
  const metadata = fetchYtDlpMetadata(target, {
    withCookies: true,
    latest: true,
  });
  const title = metadata?.title || input;
  const displayTitle = makeDisplayTitle(title, false);
  const file = downloadWithYtDlp(target, `bilibili:${target}`, {
    withCookies: true,
    latest: true,
    displayTitle,
    fileLabel: title,
    artist: extractArtist(metadata),
  });

  return buildTrackRecord({
    file,
    title,
    artist: extractArtist(metadata),
    source: "bilibili",
    sourceLabel: "B站",
    hasLyrics: false,
    lyrics: "",
    displayTitle,
  });
  } catch (error) {
    throw new Error(explainBilibiliFailure(error));
  }
}

function prepareNeteaseTrack(input) {
  if (isUrl(input)) {
    const source = inferSourceFromUrl(input, "netease");

    if (source === "bilibili") {
      return prepareBilibiliTrack(input);
    }

    if (source === "qqmusic") {
      return prepareQqMusicTrack(input);
    }

    const songId = extractNeteaseSongId(input);

    if (songId) {
      const trackInfo = fetchNeteaseSongDetail(songId);
      return prepareNeteaseTrackByInfo(trackInfo, {
        fallbackQuery: makeBilibiliFallbackQuery(trackInfo),
      });
    }

    const displayTitle = makeDisplayTitle(input, false);
    const file = downloadWithYtDlp(input, `url:${input}`, {
      displayTitle,
      fileLabel: input,
    });

    return buildTrackRecord({
      file,
      title: input,
      artist: "",
      source: "direct",
      sourceLabel: "直链",
      hasLyrics: false,
      lyrics: "",
      displayTitle,
    });
  }

  const song = searchNeteaseSong(input);
  return prepareNeteaseTrackByInfo(song, {
    fallbackQuery: makeBilibiliFallbackQuery(song, input),
  });
}

function prepareNeteaseTrackByInfo(trackInfo, options = {}) {
  const lyricBundle = fetchNeteaseLyricsBundle(trackInfo.id);
  const lyrics = lyricBundle.lyrics;
  const hasLyrics = Boolean(lyrics);
  const displayTitle = makeDisplayTitle(trackInfo.title, hasLyrics, lyrics);
  const source = resolveNeteaseSongSource(trackInfo.id);

  if (shouldFallbackFromNetease(source)) {
    const fallbackQuery = options.fallbackQuery || makeBilibiliFallbackQuery(trackInfo);

    if (fallbackQuery) {
      console.warn(
        `NetEase returned a limited source for ${trackInfo.title} (${trackInfo.id}); falling back to Bilibili search: ${fallbackQuery}`,
      );
      return prepareBilibiliTrack(fallbackQuery);
    }
  }

  const file = downloadWithYtDlp(source.url, `netease-song:${trackInfo.id}`, {
    displayTitle,
    fileLabel: trackInfo.title,
    artist: trackInfo.artist,
  });

  return buildTrackRecord({
    file,
    title: trackInfo.title,
    artist: trackInfo.artist,
    source: "netease",
    sourceLabel: "网易云",
    hasLyrics,
    lyrics,
    timedLyrics: lyricBundle.timedLyrics,
    displayTitle,
  });
}

function prepareQqMusicTrack(input) {
  if (isUrl(input)) {
    const songId = extractQqMusicSongId(input);

    if (!songId) {
      throw new Error("Could not detect a QQ Music song ID from the URL.");
    }

    return prepareQqMusicTrackById(songId);
  }

  const parsedQuery = parseSongArtistQuery(input);
  const requestedArtist = normalizeText(parsedQuery.artist);
  const allCandidates = searchQqMusicSongs(input);
  const candidates = requestedArtist
    ? allCandidates.filter((candidate) => isStrictQqCandidateMatch(parsedQuery, candidate))
    : allCandidates;
  let lastError;

  if (requestedArtist && !candidates.length) {
    throw new Error(`No exact QQ Music results matched the requested title and artist: ${input}`);
  }

  for (const candidate of candidates) {
    try {
      console.log(`QQ Music selected: ${candidate.title} - ${candidate.artist} (${candidate.id})`);
      return prepareQqMusicTrackById(candidate.id);
    } catch (error) {
      lastError = error;
      console.warn(`QQ Music candidate failed: ${candidate.title} (${error.message})`);
    }
  }

  throw lastError || new Error(`No playable QQ Music results for: ${input}`);
}

function prepareQqMusicTrackById(songId) {
  const trackInfo = fetchQqTrackDetail(songId);
  const lyricBundle = fetchQqLyricsBundle(songId);
  const lyrics = lyricBundle.lyrics;
  const hasLyrics = Boolean(lyrics);
  const displayTitle = makeDisplayTitle(trackInfo.title, hasLyrics, lyrics);
  const file = downloadWithYtDlp(`https://y.qq.com/n/ryqq/songDetail/${songId}`, `qqmusic:${songId}`, {
    latest: true,
    withQqMusicCookies: true,
    displayTitle,
    fileLabel: trackInfo.title,
    artist: trackInfo.artist,
  });

  return buildTrackRecord({
    file,
    title: trackInfo.title,
    artist: trackInfo.artist,
    source: "qqmusic",
    sourceLabel: "QQ音乐",
    hasLyrics,
    lyrics,
    timedLyrics: lyricBundle.timedLyrics,
    displayTitle,
  });
}

function fetchNeteasePlaylist(id) {
  const payload = fetchJson(withNeteaseCookie(`${neteaseApiBase}/playlist/detail?id=${encodeURIComponent(id)}`));
  const playlist = payload?.playlist;

  if (!playlist?.tracks?.length) {
    throw new Error(`Cannot find NetEase playlist ${id}`);
  }

  return {
    kind: "歌单",
    title: playlist.name || `Playlist ${id}`,
    tracks: playlist.tracks.map((track) => ({
      id: String(track.id),
      title: track.name || "Unknown song",
      artist: normalizeArtists(track.ar),
    })),
  };
}

function fetchNeteaseAlbum(id) {
  const payload = fetchJson(withNeteaseCookie(`${neteaseApiBase}/album?id=${encodeURIComponent(id)}`));
  const songs = payload?.songs || [];
  const album = payload?.album;

  if (!songs.length) {
    throw new Error(`Cannot find NetEase album ${id}`);
  }

  return {
    kind: "专辑",
    title: album?.name || `Album ${id}`,
    tracks: songs.map((track) => ({
      id: String(track.id),
      title: track.name || "Unknown song",
      artist: normalizeArtists(track.ar || track.artists),
    })),
  };
}

function searchNeteaseSong(query) {
  const payload = fetchJson(
    withNeteaseCookie(`${neteaseApiBase}/search?keywords=${encodeURIComponent(query)}&limit=10&type=1`),
  );
  const songs = payload?.result?.songs || [];

  if (!songs.length) {
    throw new Error(`No NetEase results for: ${query}`);
  }

  const best = songs
    .map((song, index) => ({ song, index, score: scoreNeteaseSong(query, song, index) }))
    .sort((left, right) => right.score - left.score)[0]?.song;

  if (!best) {
    throw new Error(`Could not pick a NetEase match for: ${query}`);
  }

  return {
    id: String(best.id),
    title: best.name || "Unknown song",
    artist: normalizeArtists(best.artists),
  };
}

function fetchNeteaseSongDetail(songId) {
  const payload = fetchJson(withNeteaseCookie(`${neteaseApiBase}/song/detail?ids=${encodeURIComponent(songId)}`));
  const song = payload?.songs?.[0];

  if (!song) {
    throw new Error(`Cannot find NetEase song ${songId}`);
  }

  return {
    id: String(song.id),
    title: song.name || "Unknown song",
    artist: normalizeArtists(song.ar || song.artists),
  };
}

function resolveNeteaseSongSource(songId) {
  const payload = fetchJson(
    withNeteaseCookie(
      `${neteaseApiBase}/song/url/v1?id=${encodeURIComponent(songId)}&level=${encodeURIComponent(neteaseLevel)}`,
    ),
  );
  const track = payload?.data?.find((entry) => entry?.url);

  if (!track?.url) {
    throw new Error(`NetEase did not return a playable URL for ${songId}`);
  }

  return track;
}

function shouldFallbackFromNetease(track) {
  if (!track?.url) {
    return true;
  }

  if (track?.freeTrialInfo?.end) {
    return true;
  }

  const durationMs = Number(track?.time || 0);
  return Number.isFinite(durationMs) && durationMs > 0 && durationMs <= 31_000;
}

function makeBilibiliFallbackQuery(trackInfo, originalInput = "") {
  const title = normalizeUnicode(trackInfo?.title || "").trim();
  const artist = normalizeUnicode(trackInfo?.artist || "").trim();
  const original = normalizeUnicode(originalInput || "").trim();
  const parts = [title, artist].filter(Boolean);

  return normalizeUnicode(parts.join(" ") || original);
}

function resolveBilibiliTarget(input) {
  if (isUrl(input)) {
    return input;
  }

  const enrichedQuery = enrichBilibiliSearchQuery(input);
  const candidate = searchBilibiliVideo(enrichedQuery) || searchBilibiliVideo(input);

  if (!candidate?.bvid) {
    return `bilisearch1:${input}`;
  }

  return `https://www.bilibili.com/video/${candidate.bvid}`;
}

function enrichBilibiliSearchQuery(input) {
  const query = normalizeUnicode(input);

  if (!query) {
    return query;
  }

  try {
    const song = searchNeteaseSong(query);
    const original = normalizeText(query);
    const candidate = normalizeText(`${song.title} ${song.artist}`);

    if (original && candidate.includes(original)) {
      return normalizeUnicode(`${song.title} ${song.artist}`);
    }
  } catch {
    return query;
  }

  return query;
}

function searchBilibiliVideo(query) {
  const normalizedQuery = normalizeUnicode(query);

  if (!normalizedQuery) {
    return null;
  }

  const payload = fetchJsonWithOptions(
    `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(normalizedQuery)}&page=1`,
    {
      headers: buildBilibiliSearchHeaders(),
    },
  );
  const results = Array.isArray(payload?.data?.result) ? payload.data.result : [];

  if (!results.length) {
    return null;
  }

  return results
    .map((entry, index) => ({
      entry,
      score: scoreBilibiliVideo(normalizedQuery, entry, index),
    }))
    .sort((left, right) => right.score - left.score)[0]?.entry || null;
}

function scoreBilibiliVideo(query, entry, index) {
  const normalizedQuery = normalizeText(query);
  const title = normalizeText(stripHtmlTags(entry?.title || ""));
  const author = normalizeText(entry?.author || "");
  const description = normalizeText(entry?.description || "");
  const haystack = `${title} ${author} ${description}`;
  let score = Math.max(0, 20 - index);

  if (title && title === normalizedQuery) {
    score += 600;
  }

  if (title && normalizedQuery && title.includes(normalizedQuery)) {
    score += 300 + normalizedQuery.length;
  }

  if (haystack.includes(normalizedQuery)) {
    score += 180 + normalizedQuery.length;
  }

  for (const token of tokenizeQuery(query)) {
    const normalizedToken = normalizeText(token);

    if (!normalizedToken) {
      continue;
    }

    if (title.includes(normalizedToken)) {
      score += 80 + normalizedToken.length;
    }

    if (author.includes(normalizedToken)) {
      score += 40 + normalizedToken.length;
    }

    if (description.includes(normalizedToken)) {
      score += 20 + normalizedToken.length;
    }
  }

  const durationSeconds = parseBilibiliDurationSeconds(entry?.duration || "");

  if (durationSeconds >= 120 && durationSeconds <= 600) {
    score += 30;
  }

  return score;
}

function parseBilibiliDurationSeconds(value) {
  const parts = String(value || "")
    .split(":")
    .map((part) => Number(part))
    .filter((part) => Number.isFinite(part) && part >= 0);

  if (!parts.length) {
    return 0;
  }

  return parts.reduce((total, part) => total * 60 + part, 0);
}

function buildBilibiliSearchHeaders() {
  const headers = {
    Referer: "https://www.bilibili.com/",
    Origin: "https://www.bilibili.com",
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
    Accept: "application/json, text/plain, */*",
  };

  if (bilibiliCookie) {
    headers.Cookie = bilibiliCookie;
  }

  return headers;
}

function explainBilibiliFailure(error) {
  const parts = [
    error?.message,
    typeof error?.stderr === "string" ? error.stderr : error?.stderr?.toString?.(),
    typeof error?.stdout === "string" ? error.stdout : error?.stdout?.toString?.(),
  ].filter(Boolean);
  const message = String(parts.join("\n") || error || "").trim();

  if (/HTTP Error 412|Precondition Failed/i.test(message)) {
    return "Bilibili search was blocked by the current network. Try a direct Bilibili video URL or keep NetEase as the default source.";
  }

  if (/\[Errno -3\]|Could not resolve|Try again/i.test(message)) {
    return "Bilibili audio download failed because the current network could not resolve Bilibili CDN hosts. NetEase will remain the default source until DNS or proxy access is available.";
  }

  return message || "Bilibili playback failed.";
}

function fetchNeteaseLyrics(songId) {
  return fetchNeteaseLyricsBundle(songId).lyrics;
}

function fetchNeteaseLyricsBundle(songId) {
  try {
    const payload = fetchJson(withNeteaseCookie(`${neteaseApiBase}/lyric?id=${encodeURIComponent(songId)}`));
    const raw = payload?.lrc?.lyric || payload?.tlyric?.lyric || "";
    return {
      lyrics: stripLrc(raw),
      timedLyrics: parseTimedLrc(raw),
    };
  } catch (error) {
    console.warn(`NetEase lyric lookup failed for ${songId}: ${error.message}`);
    return { lyrics: "", timedLyrics: [] };
  }
}

function searchQqMusicSongs(query) {
  const parsedQuery = parseSongArtistQuery(query);
  const searchTerms = [query];

  if (parsedQuery.artist && parsedQuery.title && parsedQuery.title !== query) {
    searchTerms.push(parsedQuery.title);
  }

  const songs = dedupeSongsByMid(searchTerms.flatMap((term) => fetchQqMusicSearchSongs(term)));

  if (!songs.length) {
    throw new Error(`No QQ Music results for: ${query}`);
  }

  const ranked = songs
    .map((song, index) => ({ song, index, score: scoreQqMusicSong(query, song, index) }))
    .sort((left, right) => right.score - left.score);

  console.log(
    `QQ Music candidates for "${query}": ${ranked
      .slice(0, 5)
      .map((entry) => `${entry.score}:${describeQqCandidate(entry.song)}`)
      .join(" | ")}`,
  );

  return ranked
    .map((entry) => entry.song)
    .filter((song) => song?.songmid || song?.mid)
    .filter((song) => !/(伴奏|karaoke|DJ|串烧|Remix)/i.test(song.songname || song.title || song.name || ""))
    .slice(0, 12)
    .map((song) => ({
      id: String(song.songmid || song.mid),
      title: song.songname || song.title || song.name || "Unknown song",
      artist: normalizeArtists(song.singer),
    }));
}

function describeQqCandidate(song) {
  const id = song?.songmid || song?.mid || "?";
  const title = song?.songname || song?.title || song?.name || "Unknown song";
  const artist = normalizeArtists(song?.singer);
  return `${title} - ${artist || "Unknown artist"} (${id})`;
}

function fetchQqMusicSearchSongs(query) {
  const payload = postJson(
    "https://u.y.qq.com/cgi-bin/musicu.fcg",
    {
      comm: {
        ct: 11,
        cv: "1929",
        format: "json",
        platform: "yqq",
      },
      req_1: {
        module: "music.search.SearchCgiService",
        method: "DoSearchForQQMusicDesktop",
        param: {
          search_type: 0,
          query,
          page_num: 1,
          num_per_page: 20,
        },
      },
    },
    {
      Referer: "https://y.qq.com/",
      Origin: "https://y.qq.com",
      "User-Agent": "Mozilla/5.0",
      "Content-Type": "application/json",
    },
  );
  const songs =
    payload?.req_1?.data?.body?.song?.list ||
    payload?.data?.song?.list ||
    [];

  return songs;
}

function dedupeSongsByMid(songs) {
  const seen = new Set();
  const result = [];

  for (const song of songs) {
    const id = song?.songmid || song?.mid;

    if (!id || seen.has(id)) {
      continue;
    }

    seen.add(id);
    result.push(song);
  }

  return result;
}

function isStrictQqCandidateMatch(parsedQuery, candidate) {
  const titleQuery = normalizeText(parsedQuery.title);
  const artistQuery = normalizeText(parsedQuery.artist);
  const title = normalizeText(candidate.title);
  const artist = normalizeText(candidate.artist);

  if (titleQuery && title !== titleQuery) {
    return false;
  }

  if (artistQuery && !artist.includes(artistQuery)) {
    return false;
  }

  return true;
}

function fetchQqTrackDetail(songId) {
  const payload = postJson(
    "https://u.y.qq.com/cgi-bin/musicu.fcg",
    {
      comm: { cv: 0, ct: 24, format: "json", uin: 0 },
      info: {
        module: "music.pf_song_detail_svr",
        method: "get_song_detail_yqq",
        param: { song_mid: songId, song_type: 0 },
      },
    },
    {
      Referer: "https://y.qq.com/",
      Origin: "https://y.qq.com",
      "User-Agent": "Mozilla/5.0",
      "Content-Type": "application/json",
    },
  );
  const track = payload?.info?.data?.track_info;

  if (!track) {
    throw new Error(`Cannot find QQ Music song ${songId}`);
  }

  return {
    id: String(track.mid),
    title: track.title || track.name || "Unknown song",
    artist: normalizeArtists(track.singer),
  };
}

function fetchQqLyrics(songId) {
  return fetchQqLyricsBundle(songId).lyrics;
}

function fetchQqLyricsBundle(songId) {
  const payload = postJson(
    "https://u.y.qq.com/cgi-bin/musicu.fcg",
    {
      comm: { cv: 0, ct: 24, format: "json", uin: 0 },
      req_2: {
        module: "music.musichallSong.PlayLyricInfo",
        method: "GetPlayLyricInfo",
        param: { songMID: songId },
      },
    },
    {
      Referer: "https://y.qq.com/",
      Origin: "https://y.qq.com",
      "User-Agent": "Mozilla/5.0",
      "Content-Type": "application/json",
    },
  );
  const raw = payload?.req_2?.data?.lyric;

  if (!raw) {
    return { lyrics: "", timedLyrics: [] };
  }

  const decoded = Buffer.from(raw, "base64").toString("utf8");
  return {
    lyrics: stripLrc(decoded),
    timedLyrics: parseTimedLrc(decoded),
  };
}

function fetchYtDlpMetadata(target, options = {}) {
  const executable = options.latest ? ensureLatestYtDlp() : ["yt-dlp"];
  const args = ["exec", "ts3-music-bot", ...executable];

  if (options.withQqMusicCookies) {
    ensureQqMusicCookies();
    args.push("--cookies", "/tmp/qqmusic-cookies.txt");
  }

  if (options.withCookies && fs.existsSync(cookiesPath)) {
    args.push("--cookies", "/app/data/cookies.txt");
  }

  args.push("--no-playlist", "--dump-single-json", target);

  const stdout = execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

  return JSON.parse(stdout);
}

function downloadWithYtDlp(target, cacheKey, options = {}) {
  const id = createHash("sha1").update(cacheKey).digest("hex").slice(0, 16);
  const readableStem = makeMediaFilenameStem(options.fileLabel || options.displayTitle || "track", options.artist || "", id);
  const outputTemplate = `/app/data/media/${readableStem}.%(ext)s`;

  console.log(`Resolving with yt-dlp: ${target}`);

  const executable = options.latest ? ensureLatestYtDlp() : ["yt-dlp"];
  const args = ["exec", "ts3-music-bot", ...executable];

  if (options.withQqMusicCookies) {
    ensureQqMusicCookies();
    args.push("--cookies", "/tmp/qqmusic-cookies.txt");
  }

  args.push(
    "--no-playlist",
    "--extract-audio",
    "--audio-format",
    "mp3",
    "--audio-quality",
    "5",
    "--output",
    outputTemplate,
    "--print",
    "after_move:filepath",
  );

  if (options.withCookies && fs.existsSync(cookiesPath)) {
    args.push("--cookies", "/app/data/cookies.txt");
  }

  args.push(target);

  const stdout = execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

  const resolvedPath = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);

  if (!resolvedPath) {
    throw new Error("yt-dlp did not return a downloaded file.");
  }

  return path.posix.basename(resolvedPath);
}

function tagMediaFile(file, title, artist) {
  const sourcePath = `/app/data/media/${file}`;
  const tempPath = `/app/data/media/.tag-${file}`;
  const normalizedTitle = normalizeUnicode(title);
  const normalizedArtist = normalizeUnicode(artist || botName);

  execFileSync(
    "docker",
    [
      "exec",
      "ts3-music-bot",
      "ffmpeg",
      "-y",
      "-i",
      sourcePath,
      "-map",
      "0",
      "-c",
      "copy",
      "-id3v2_version",
      "3",
      "-metadata",
      `title=${normalizedTitle}`,
      "-metadata",
      `artist=${normalizedArtist}`,
      tempPath,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  execFileSync(
    "docker",
    ["exec", "ts3-music-bot", "mv", tempPath, sourcePath],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
}

function makeMediaFilenameStem(title, artist, id) {
  const joined = [normalizeUnicode(title), normalizeUnicode(artist)].filter(Boolean).join(" - ");
  const base = sanitizeMediaFilename(joined || "track");
  return `${base}-${id}`;
}

function sanitizeMediaFilename(value) {
  const text = normalizeUnicode(value || "track")
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "");

  return text || "track";
}

function buildTrackRecord(track) {
  const title = normalizeUnicode(track.title || "Unknown song");
  const artist = normalizeUnicode(track.artist || "");
  const lyrics = normalizeMultilineText(track.lyrics || "");
  const hasLyrics = Boolean(track.hasLyrics);
  const timedLyrics = Array.isArray(track.timedLyrics) ? track.timedLyrics : [];

  return {
    ...track,
    title,
    artist,
    lyrics,
    hasLyrics,
    timedLyrics,
    displayTitle: normalizeUnicode(
      track.displayTitle || makeDisplayTitle(title || "Unknown song", hasLyrics),
    ),
  };
}

function rememberTrack(track) {
  state.library[track.file] = {
    title: track.title,
    artist: track.artist,
    source: track.source,
    sourceLabel: track.sourceLabel,
    hasLyrics: track.hasLyrics,
    lyrics: track.lyrics,
    timedLyrics: track.timedLyrics,
    displayTitle: track.displayTitle,
  };
  saveState();
}

function syncBotDescriptionFromCurrent() {
  const current = getCurrentQueueItem();

  if (!current) {
    clearBotDescription();
    return;
  }

  const meta = state.library[current.Link];

  if (!meta) {
    clearBotDescription();
    return;
  }

  syncBotDescription(meta);
}

function syncBotDescription(track) {
  setBotName(makeBotNickname(track));
}

function clearBotDescription() {
  setBotName(botName);
}

function safeSetBotDescription(value) {
  try {
    setBotDescription(value);
  } catch (error) {
    console.warn(`Bot description update skipped: ${error.message}`);
  }
}

function setBotDescription(value) {
  if (descriptionPermissionDenied) {
    return;
  }

  try {
    const normalizedValue = normalizeMultilineText(value);
    callApi(botCommand(["bot", "description", "set", fitDescriptionForApi(normalizedValue || " ")]));
  } catch (error) {
    if (/b_client_modify_own_description|Missing teamspeak permissions/i.test(error.message)) {
      descriptionPermissionDenied = true;
      console.warn("Bot cannot modify its own description. Grant b_client_modify_own_description to enable lyric previews.");
      return;
    }

    if (/414|URI Too Long|Request-URI Too Long/i.test(error.message)) {
      console.warn("Bot description update skipped because the Web API URL was too long.");
      return;
    }

    throw error;
  }
}

function setBotName(value) {
  const normalizedValue = normalizeUnicode(value || botName) || botName;
  callApi(botCommand(["bot", "name", truncateByChars(normalizedValue, botNicknameMaxChars)]));
}

function makeDescriptionPreview(track) {
  const lines = formatLyricsForDisplay(track?.lyrics || "")
    .split("\n")
    .map((line) => normalizeUnicode(line))
    .filter(Boolean);

  const primary = lines[0] || normalizeUnicode(track?.title || "");

  if (!primary) {
    return "";
  }

  return truncateByChars(primary, descriptionPreviewMaxChars);
}

function makeFullLyricsDescription(track) {
  const title = normalizeUnicode(track?.title || "");
  const artist = normalizeUnicode(track?.artist || "");
  const source = normalizeUnicode(track?.sourceLabel || "");
  const lyrics = formatLyricsForDisplay(track?.lyrics || "");
  const headerParts = [title, artist, source].filter(Boolean);
  const header = headerParts.length ? headerParts.join(" - ") : botName;
  const content = lyrics ? `${header}\n\n${lyrics}` : header;

  return truncateWithNotice(content, descriptionMaxChars);
}

function fitDescriptionForApi(value) {
  const text = normalizeMultilineText(value);

  if (encodeURIComponent(text).length <= descriptionApiMaxEncodedChars) {
    return text;
  }

  const notice = "\n\n... (!lyrics)";
  const chars = Array.from(text);
  let low = 0;
  let high = chars.length;
  let best = " ";

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = `${chars.slice(0, mid).join("").trimEnd()}${notice}`;

    if (encodeURIComponent(candidate).length <= descriptionApiMaxEncodedChars) {
      best = candidate || " ";
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return best;
}

function formatLyricsForDisplay(lyrics) {
  return normalizeMultilineText(lyrics)
    .split("\n")
    .map((line) => formatLyricLineForDisplay(line))
    .filter(Boolean)
    .join("\n");
}

function formatLyricLineForDisplay(line) {
  const text = normalizeUnicode(cleanBom(line || "")).trim();

  if (!text) {
    return "";
  }

  if (!lyricLinePrefix || text.startsWith(lyricLinePrefix)) {
    return text;
  }

  return `${lyricLinePrefix}${text}`;
}

function makeBotNickname(track) {
  const preview = getTimedLyricPreview(track, getPlaybackPositionMs()) || normalizeUnicode(track?.displayTitle || "");

  if (!preview) {
    return botName;
  }

  return truncateByChars(preview, botNicknameMaxChars);
}

function markPlaybackActivity() {
  lastPlaybackActivityAt = Date.now();
  lastHomeMoveAttemptAt = 0;
}

function beginPlaybackRuntime(file, offsetMs = 0) {
  playbackRuntime.currentFile = file || "";
  playbackRuntime.trackStartedAt = Date.now() - Math.max(0, offsetMs);
  playbackRuntime.pausedOffsetMs = Math.max(0, offsetMs);
  playbackRuntime.paused = false;
  playbackRuntime.lastNickname = "";
}

function pausePlaybackRuntime() {
  if (!playbackRuntime.currentFile || playbackRuntime.paused) {
    return;
  }

  playbackRuntime.pausedOffsetMs = getPlaybackPositionMs();
  playbackRuntime.paused = true;
}

function resumePlaybackRuntime() {
  if (!playbackRuntime.currentFile) {
    return;
  }

  playbackRuntime.trackStartedAt = Date.now() - playbackRuntime.pausedOffsetMs;
  playbackRuntime.paused = false;
}

function resetPlaybackRuntime() {
  playbackRuntime.currentFile = "";
  playbackRuntime.trackStartedAt = 0;
  playbackRuntime.pausedOffsetMs = 0;
  playbackRuntime.paused = false;
  playbackRuntime.lastNickname = "";
}

function getPlaybackPositionMs() {
  if (!playbackRuntime.currentFile) {
    return 0;
  }

  if (playbackRuntime.paused) {
    return playbackRuntime.pausedOffsetMs;
  }

  return Math.max(0, Date.now() - playbackRuntime.trackStartedAt);
}

function syncRollingLyric() {
  let current;

  try {
    current = getCurrentQueueItem();
  } catch {
    return;
  }

  if (!current?.Link) {
    if (pumpLazyCollectionQueue()) {
      return;
    }

    if (playbackRuntime.currentFile) {
      resetPlaybackRuntime();
      setBotName(botName);
    }
    return;
  }

  const meta = state.library[current.Link];

  if (!meta) {
    return;
  }

  if (playbackRuntime.currentFile !== current.Link) {
    beginPlaybackRuntime(current.Link);
  }

  const nickname = makeBotNickname(meta);

  if (!nickname || nickname === playbackRuntime.lastNickname) {
    return;
  }

  setBotName(nickname);
  playbackRuntime.lastNickname = nickname;
}

function getTimedLyricPreview(track, elapsedMs) {
  const lines = Array.isArray(track?.timedLyrics) ? track.timedLyrics : [];

  if (!lines.length) {
    return "";
  }

  let currentLine = "";

  for (const line of lines) {
    if (elapsedMs < line.timeMs) {
      break;
    }

    currentLine = line.text;
  }

  return truncateByChars(formatLyricLineForDisplay(currentLine), botNicknameMaxChars);
}

function checkIdleReturnHome() {
  if (!homeChannel) {
    return;
  }

  let current;
  let botInfo;

  try {
    current = getCurrentQueueItem();
    botInfo = getBotClientInfo();
  } catch (error) {
    console.error(`Idle home check skipped: ${error.message}`);
    return;
  }

  const now = Date.now();

  if (now - lastPlaybackActivityAt < idleHomeTimeoutMs) {
    return;
  }

  if (current) {
    return;
  }

  if (isHomeChannel(botInfo?.Channel)) {
    return;
  }

  if (now - lastHomeMoveAttemptAt < 60_000) {
    return;
  }

  lastHomeMoveAttemptAt = now;

  try {
    moveBotHome();
  } catch (error) {
    console.error(`Failed to move bot home: ${error.message}`);
  }
}

function moveBotHome() {
  if (!homeChannel) {
    throw new Error("未配置待机频道。");
  }

  const botInfo = getBotClientInfo();

  if (isHomeChannel(botInfo?.Channel)) {
    return;
  }

  callApi(botCommand(["bot", "disconnect"]));
  callApi(["bot", "connect", "template", "default"]);
  console.log(`Bot returned to home channel via template reconnect: ${homeChannel}`);
}

function getBotClientInfo() {
  return callApi(botCommand(["bot", "info", "client"]));
}

function isHomeChannel(channelId) {
  if (channelId === undefined || channelId === null || channelId === "") {
    return false;
  }

  const serverTree = callApi(botCommand(["server", "tree"]));
  const channels = serverTree?.Channels || {};
  const channel = channels[String(channelId)] || channels[channelId];
  const channelName = normalizeUnicode(channel?.Name || "");

  return Boolean(channelName) && channelName === homeChannel;
}

function resolveUser(userName) {
  const info = callApi(botCommand(["getuser", "all", "byname", userName]));

  if (!info?.ClientId) {
    throw new Error(`找不到用户：${userName}`);
  }

  return info;
}

safeReply = function (userName, message) {
  if (!userName || !message) {
    return;
  }

  try {
    replyToUser(userName, message);
  } catch (error) {
    console.error(`Reply to ${userName} failed: ${error.message}`);
  }
};

function replyToUser(userName, message) {
  const user = resolveUser(userName);
  const normalizedMessage = normalizeMultilineText(message);

  for (const chunk of splitMessage(normalizedMessage, messageChunkSize)) {
    callApi(botCommand(["pm", "user", String(user.ClientId), chunk]));
  }
}

function splitMessage(message, limit) {
  const lines = String(message).split(/\r?\n/);
  const chunks = [];
  let current = "";

  for (const line of lines) {
    if (!current) {
      current = line;
      continue;
    }

    if (`${current}\n${line}`.length <= limit) {
      current += `\n${line}`;
    } else {
      chunks.push(current);
      current = line;
    }
  }

  if (current) {
    chunks.push(current);
  }

  return chunks.flatMap((chunk) => splitLongChunk(chunk, limit));
}

function splitLongChunk(chunk, limit) {
  if (chunk.length <= limit) {
    return [chunk];
  }

  const result = [];
  let index = 0;

  while (index < chunk.length) {
    result.push(chunk.slice(index, index + limit));
    index += limit;
  }

  return result;
}

function makeDisplayTitle(title, hasLyrics, lyrics = "") {
  const lyricLine = normalizeMultilineText(lyrics).split("\n").find(Boolean) || "";
  const content = hasLyrics ? formatLyricLineForDisplay(lyricLine) || title : title;
  return truncateDisplayText(
    normalizeUnicode(cleanBom(content || title || "Unknown song")),
    displayTitleMaxWidth,
  );
}

function truncateDisplayText(value, maxWidth) {
  const text = normalizeUnicode(value);

  if (measureDisplayWidth(text) <= maxWidth) {
    return text;
  }

  const ellipsis = "...";
  const ellipsisWidth = measureDisplayWidth(ellipsis);
  let currentWidth = 0;
  let output = "";

  for (const char of Array.from(text)) {
    const charWidth = measureDisplayWidth(char);

    if (currentWidth + charWidth + ellipsisWidth > maxWidth) {
      break;
    }

    output += char;
    currentWidth += charWidth;
  }

  return `${output}${ellipsis}`;
}

function truncateByChars(value, maxChars) {
  const chars = Array.from(normalizeUnicode(value));

  if (chars.length <= maxChars) {
    return chars.join("");
  }

  return `${chars.slice(0, Math.max(0, maxChars - 3)).join("")}...`;
}

function truncateWithNotice(value, maxChars) {
  const text = normalizeMultilineText(value);
  const chars = Array.from(text);

  if (chars.length <= maxChars) {
    return text;
  }

  const notice = "\n\n（歌词太长，完整内容请用 !lyrics 查看）";
  const available = Math.max(0, maxChars - Array.from(notice).length);
  return `${chars.slice(0, available).join("").trimEnd()}${notice}`;
}

function measureDisplayWidth(value) {
  let width = 0;

  for (const char of Array.from(String(value || ""))) {
    width += isWideChar(char) ? 2 : 1;
  }

  return width;
}

function isWideChar(char) {
  return /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6]/u.test(
    char,
  );
}

function stripLrc(raw) {
  if (!raw) {
    return "";
  }

  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/\[[^\]]*]/g, "").trim())
    .filter(Boolean)
    .filter((line) => !isLyricCreditLine(line))
    .join("\n")
    .trim();
}

function parseTimedLrc(raw) {
  if (!raw) {
    return [];
  }

  const entries = [];

  for (const sourceLine of String(raw).split(/\r?\n/)) {
    const text = normalizeUnicode(sourceLine.replace(/\[[^\]]*]/g, "").trim());

    if (!text || isLyricCreditLine(text)) {
      continue;
    }

    const matches = [...sourceLine.matchAll(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g)];

    for (const match of matches) {
      const minutes = Number(match[1] || 0);
      const seconds = Number(match[2] || 0);
      const fraction = (match[3] || "").padEnd(3, "0").slice(0, 3);
      const millis = Number(fraction || 0);
      entries.push({
        timeMs: minutes * 60_000 + seconds * 1000 + millis,
        text,
      });
    }
  }

  return entries.sort((left, right) => left.timeMs - right.timeMs);
}

function isLyricCreditLine(line) {
  const text = normalizeUnicode(line);
  return /^(?:作词|词|填词|作曲|曲|编曲|制作人|监制|和声|录音|混音|母带|OP|SP|出品|lyrics?|lyricist|composer|arranger|producer)\s*[:：\s]/i.test(text);
}

function cleanTsInput(input) {
  return normalizeUnicode(
    input
    .replace(/\[URL\](.*?)\[\/URL\]/gi, "$1")
    .replace(/^["']+|["']+$/g, "")
    .trim(),
  );
}

function extractNumericId(input) {
  const match = String(input).match(/(\d+)/);
  return match?.[1] || "";
}

function extractNeteaseSongId(input) {
  const match = String(input).match(/(?:[?&#]id=|\/song\/)(\d+)/i);
  return match?.[1] || "";
}

function extractNeteasePlaylistId(input) {
  const match = String(input).match(/(?:playlist(?:\/|.*?[?&#]id=)|#\/playlist\?id=)(\d+)/i);
  return match?.[1] || "";
}

function extractNeteaseAlbumId(input) {
  const match = String(input).match(/(?:album(?:\/|.*?[?&#]id=)|#\/album\?id=)(\d+)/i);
  return match?.[1] || "";
}

function detectNeteaseCollection(input) {
  const playlistId = extractNeteasePlaylistId(input);

  if (playlistId) {
    return { kind: "playlist", id: playlistId };
  }

  const albumId = extractNeteaseAlbumId(input);

  if (albumId) {
    return { kind: "album", id: albumId };
  }

  return null;
}

function extractQqMusicSongId(input) {
  const match = String(input).match(/(?:songDetail\/|song\/)([0-9A-Za-z]+)/i);
  return match?.[1] || "";
}

function inferSourceFromUrl(input, fallback) {
  try {
    const url = new URL(input);
    const host = url.hostname.toLowerCase();

    if (host.endsWith("bilibili.com") || host === "b23.tv") {
      return "bilibili";
    }

    if (host.endsWith("y.qq.com") || host.endsWith("qq.com")) {
      return "qqmusic";
    }

    if (
      host.endsWith("music.163.com") ||
      host.endsWith("163cn.tv") ||
      host.endsWith("126.net")
    ) {
      return "netease";
    }
  } catch {
    return fallback;
  }

  return fallback;
}

function scoreNeteaseSong(query, song, index) {
  const normalizedQuery = normalizeText(query);
  const name = song.name || "";
  const artists = normalizeArtists(song.artists);
  const aliases = Array.isArray(song.alias) ? song.alias.join(" ") : "";
  const album = song.album?.name || "";
  const haystack = normalizeText(`${name} ${artists} ${aliases} ${album}`);
  const nameOnly = normalizeText(name);
  let score = Math.max(0, 10 - index);

  if (nameOnly && normalizedQuery === nameOnly) {
    score += 500;
  }

  if (nameOnly && normalizedQuery.includes(nameOnly)) {
    score += 200 + nameOnly.length;
  }

  if (normalizedQuery && haystack.includes(normalizedQuery)) {
    score += 150 + normalizedQuery.length;
  }

  for (const token of tokenizeQuery(query)) {
    if (haystack.includes(token)) {
      score += 12;
    }
  }

  return score;
}

function scoreQqMusicSong(query, song, index) {
  const parsedQuery = parseSongArtistQuery(query);
  const normalizedQuery = normalizeText(query);
  const normalizedTitleQuery = normalizeText(parsedQuery.title);
  const normalizedArtistQuery = normalizeText(parsedQuery.artist);
  const name = song.songname || song.title || song.name || "";
  const artists = normalizeArtists(song.singer);
  const album = song.albumname || song.album?.title || song.album?.name || "";
  const lyric = song.lyric || "";
  const haystack = normalizeText(`${name} ${artists} ${album} ${lyric}`);
  const nameOnly = normalizeText(name);
  const artistOnly = normalizeText(artists);
  let score = Math.max(0, 10 - index);

  if (normalizedArtistQuery) {
    if (nameOnly !== normalizedTitleQuery || !artistOnly.includes(normalizedArtistQuery)) {
      return -100_000 + Math.max(0, 10 - index);
    }

    score += 10_000;
  }

  if (nameOnly && normalizedQuery === nameOnly) {
    score += 500;
  }

  if (nameOnly && normalizedTitleQuery && normalizedTitleQuery === nameOnly) {
    score += 700;
  }

  if (nameOnly && normalizedQuery.includes(nameOnly)) {
    score += 200 + nameOnly.length;
  }

  if (nameOnly && normalizedTitleQuery && nameOnly.includes(normalizedTitleQuery)) {
    score += 180 + normalizedTitleQuery.length;
  }

  if (normalizedQuery && haystack.includes(normalizedQuery)) {
    score += 150 + normalizedQuery.length;
  }

  if (normalizedArtistQuery) {
    if (artistOnly === normalizedArtistQuery) {
      score += 2_000;
    } else if (artistOnly.includes(normalizedArtistQuery)) {
      score += 1_500 + normalizedArtistQuery.length;
    } else {
      score -= 10_000;
    }
  }

  if (!normalizedQuery.includes("伴奏") && /(伴奏|karaoke|instrumental)/i.test(name)) {
    score -= 500;
  }

  if (!normalizedQuery.includes("现场") && /(现场|live|演唱会)/i.test(name)) {
    score -= 300;
  }

  for (const token of tokenizeQuery(query)) {
    if (haystack.includes(token)) {
      score += 12;
    }
  }

  return score;
}

function normalizeArtists(artists) {
  return (artists || [])
    .map((artist) => artist?.name)
    .filter(Boolean)
    .join(", ");
}

function extractArtist(metadata) {
  if (!metadata) {
    return "";
  }

  if (Array.isArray(metadata.artists)) {
    return metadata.artists.join(", ");
  }

  if (Array.isArray(metadata.creator)) {
    return metadata.creator.join(", ");
  }

  if (metadata.uploader) {
    return metadata.uploader;
  }

  if (metadata.channel) {
    return metadata.channel;
  }

  return "";
}

function normalizeText(value) {
  return String(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function parseBridgeLogTimestamp(line) {
  const match = String(line).match(/^(\d{2}):(\d{2}):(\d{2})\.(\d+)\|/);

  if (!match) {
    return null;
  }

  const candidate = new Date(bridgeStartedAt);
  candidate.setHours(Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4].slice(0, 3)));

  if (candidate.getTime() - bridgeStartedAt.getTime() > 60_000) {
    candidate.setDate(candidate.getDate() - 1);
  }

  return candidate;
}

function parseDurationMs(value, fallback) {
  const input = String(value || "").trim().toLowerCase();

  if (!input) {
    return fallback;
  }

  const match = input.match(/^(\d+)(ms|s|m|h)?$/);

  if (!match) {
    return fallback;
  }

  const amount = Number(match[1]);
  const unit = match[2] || "ms";

  switch (unit) {
    case "h":
      return amount * 60 * 60_000;
    case "m":
      return amount * 60_000;
    case "s":
      return amount * 1000;
    default:
      return amount;
  }
}

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(String(value || ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseSongArtistQuery(query) {
  const parts = String(query || "")
    .split(/\s+/)
    .map((part) => normalizeUnicode(part))
    .filter(Boolean);

  if (parts.length !== 2) {
    return {
      title: normalizeUnicode(query),
      artist: "",
    };
  }

  return {
    title: parts[0],
    artist: parts[1],
  };
}

function tokenizeQuery(value) {
  return String(value)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2);
}

function isUrl(input) {
  try {
    new URL(input);
    return true;
  } catch {
    return false;
  }
}

function cleanBom(value) {
  return String(value || "").replace(/^\uFEFF/, "");
}

function normalizeUnicode(value) {
  return cleanBom(String(value || ""))
    .normalize("NFC")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function stripHtmlTags(value) {
  return normalizeUnicode(String(value || "").replace(/<[^>]+>/g, " "));
}

function normalizeMultilineText(value) {
  return cleanBom(String(value || ""))
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => normalizeUnicode(line))
    .filter((line, index, lines) => line.length > 0 || (index > 0 && index < lines.length - 1))
    .join("\n")
    .trim();
}

function readValue(payload) {
  if (payload && typeof payload === "object" && "Value" in payload) {
    return payload.Value;
  }

  return payload;
}

function normalizeCommand(command) {
  return commandAliases.get(String(command || "").trim().toLowerCase()) || "";
}

function requireInput(command, input) {
  if (!input) {
    switch (command) {
      case "playlist":
        throw new Error("!playlist 需要一个歌单 ID。");
      case "album":
        throw new Error("!album 需要一个专辑 ID。");
      default:
        throw new Error(`!${command} 需要参数。`);
    }
  }
}

function botCommand(parts) {
  return ["bot", "use", botId, "(", ...parts];
}

function callApi(parts) {
  const url = `${apiBase}/api/${parts.map(encodeURIComponent).join("/")}`;
  const headers = {};
  const latestApiToken = getLatestEnvValue("TS3AB_API_TOKEN");

  if (latestApiToken) {
    headers.Authorization = `Basic ${Buffer.from(latestApiToken, "utf8").toString("base64")}`;
  }

  return requestJsonSync(url, { headers }, { allowText: true, authErrorMessage: "TS3AudioBot API 鉴权失败：当前 .env 里的 TS3AB_API_TOKEN 已失效，请用最新的 !api token 更新。" });
}

function fetchJson(url) {
  return fetchJsonWithOptions(url);
}

function withNeteaseCookie(url) {
  if (!neteaseCookie) {
    return url;
  }

  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}cookie=${encodeURIComponent(neteaseCookie)}`;
}

function fetchJsonWithOptions(url, options = {}) {
  return requestJsonSync(url, options, { maxBuffer: httpMaxBuffer });
}

function requestJsonSync(url, options = {}, runtimeOptions = {}) {
  const payload = {
    url,
    method: options.method || "GET",
    headers: options.headers || {},
    body:
      options.body === undefined
        ? undefined
        : typeof options.body === "string"
          ? options.body
          : JSON.stringify(options.body),
  };
  const helper = `
const fs = require("node:fs");
const input = JSON.parse(fs.readFileSync(0, "utf8"));
const run = async () => {
  const response = await fetch(input.url, {
    method: input.method,
    headers: input.headers,
    body: input.body,
  });
  const text = await response.text();
  process.stdout.write(JSON.stringify({
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    contentType: response.headers.get("content-type") || "",
    body: text,
  }));
};
run().catch((error) => {
  const details = error.cause
    ? error.cause.stack || error.cause.message || JSON.stringify(error.cause)
    : "";
  console.error([error.stack || error.message, details].filter(Boolean).join("\\nCaused by: "));
  process.exit(1);
});
`.trim();

  const stdout = execFileSync(
    process.execPath,
    ["-e", helper],
    {
      encoding: "utf8",
      input: JSON.stringify(payload),
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: runtimeOptions.maxBuffer || httpMaxBuffer,
    },
  );
  const response = JSON.parse(stdout || "{}");

  if (!response.ok) {
    if (response.status === 401 && runtimeOptions.authErrorMessage) {
      throw new Error(runtimeOptions.authErrorMessage);
    }

    const message = response.body || `${response.status} ${response.statusText}`.trim();
    throw new Error(`Request failed for ${url}: ${message}`);
  }

  if (!response.body) {
    return runtimeOptions.allowText ? null : {};
  }

  try {
    return JSON.parse(response.body);
  } catch (error) {
    if (runtimeOptions.allowText) {
      return response.body;
    }

    throw new Error(`Invalid JSON response from ${url}: ${error.message}`);
  }
}

function postJson(url, body, headers = {}) {
  return fetchJsonWithOptions(url, {
    method: "POST",
    headers,
    body,
  });
}

function ensureLatestYtDlp() {
  execFileSync(
    "docker",
    [
      "exec",
      "ts3-music-bot",
      "sh",
      "-lc",
      "test -s /app/data/yt-dlp-latest || (wget -qO /app/data/yt-dlp-latest https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp && chmod +x /app/data/yt-dlp-latest)",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  return ["python3", "/app/data/yt-dlp-latest"];
}

function ensureQqMusicCookies() {
  if (!fs.existsSync(qqMusicCookiesPath)) {
    throw new Error(`QQ Music cookies file not found: ${qqMusicCookiesPath}`);
  }

  execFileSync(
    "docker",
    [
      "exec",
      "ts3-music-bot",
      "sh",
      "-lc",
      "cp /app/data/qqmusic-cookies.txt /tmp/qqmusic-cookies.txt && chmod 600 /tmp/qqmusic-cookies.txt",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
}

function loadNeteaseCookie() {
  if (process.env.TS3AB_NETEASE_COOKIE) {
    return normalizeUnicode(process.env.TS3AB_NETEASE_COOKIE.trim());
  }

  if (!fs.existsSync(neteaseCookiesPath)) {
    return "";
  }

  const raw = fs.readFileSync(neteaseCookiesPath, "utf8");
  const pairs = [];
  const seen = new Set();

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const parts = line.split("\t");

    if (parts.length < 7) {
      continue;
    }

    const domain = parts[0] || "";
    const name = parts[5] || "";
    const value = parts.slice(6).join("\t");

    if (!/music\.163\.com$/i.test(domain.replace(/^\./, ""))) {
      continue;
    }

    if (!name || seen.has(name)) {
      continue;
    }

    seen.add(name);
    pairs.push(`${name}=${value}`);
  }

  return pairs.join("; ");
}

function loadBilibiliCookie() {
  if (!fs.existsSync(cookiesPath)) {
    return "";
  }

  const raw = fs.readFileSync(cookiesPath, "utf8");
  const pairs = [];
  const seen = new Set();

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const parts = line.split("\t");

    if (parts.length < 7) {
      continue;
    }

    const domain = (parts[0] || "").replace(/^\./, "");
    const name = parts[5] || "";
    const value = parts.slice(6).join("\t");

    if (!/bilibili\.com$/i.test(domain)) {
      continue;
    }

    if (!name || seen.has(name)) {
      continue;
    }

    seen.add(name);
    pairs.push(`${name}=${value}`);
  }

  return pairs.join("; ");
}

function loadState() {
  try {
    const raw = fs.readFileSync(statePath, "utf8");
    const parsed = JSON.parse(raw);
    return {
      library: parsed?.library && typeof parsed.library === "object" ? parsed.library : {},
    };
  } catch {
    return { library: {} };
  }
}

function saveState() {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
}

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const index = trimmed.indexOf("=");

    if (index === -1) {
      continue;
    }

    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();

    if (key) {
      process.env[key] = unquote(value);
    }
  }
}

function getLatestEnvValue(key) {
  const fileValues = readDotEnv(path.join(root, ".env"));

  if (Object.prototype.hasOwnProperty.call(fileValues, key)) {
    return fileValues[key];
  }

  return process.env[key] || "";
}

function readDotEnv(filePath) {
  const values = {};

  if (!fs.existsSync(filePath)) {
    return values;
  }

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const index = trimmed.indexOf("=");

    if (index === -1) {
      continue;
    }

    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();

    if (key) {
      values[key] = unquote(value);
    }
  }

  return values;
}

function unquote(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }

  return value;
}

formatTrackSummary = function (track) {
  const title = normalizeUnicode(track?.title || "Unknown song");
  const artist = normalizeUnicode(track?.artist || "");
  const artistPart = artist ? ` - ${artist}` : "";
  return `${title}${artistPart}`;
};

playTrack = function (userName, input) {
  const request = parsePlayRequest(input);

  if (!request.query) {
    throw new Error("Please provide a song name or URL.");
  }

  if (request.collectionKind && request.collectionId) {
    playCollection(userName, request.collectionKind, request.collectionId);
    return;
  }

  markPlaybackActivity();
  queueJobSerial += 1;
  activeCollectionJob = null;
  const hadCurrentTrack = Boolean(playbackRuntime.currentFile);
  const track = prepareTrack(request);
  callApi(botCommand(["play", track.file]));
  rememberTrack(track);
  beginPlaybackRuntime(track.file);
  syncBotDescription(track);
  safeReply(userName, `${hadCurrentTrack ? "已加入队列" : "正在播放"}: ${formatTrackSummary(track)}`);
};

playCollection = function (userName, kind, input) {
  const id = extractNumericId(input);

  if (!id) {
    throw new Error(`${kind} requires a numeric ID.`);
  }

  markPlaybackActivity();
  const collection = kind === "playlist" ? fetchNeteasePlaylist(id) : fetchNeteaseAlbum(id);
  const total = collection.tracks.length;
  const limitedTracks = collection.tracks.slice(0, maxBatchTracks);

  stopAndClear(null);
  const queueJobId = ++queueJobSerial;
  safeReply(
    userName,
    total > maxBatchTracks
      ? `正在载入${collection.kind}: ${collection.title}（共 ${total} 首，先加入前 ${maxBatchTracks} 首）`
      : `正在载入${collection.kind}: ${collection.title}（共 ${total} 首）`,
  );

  const firstTrackInfo = limitedTracks[0];

  if (!firstTrackInfo) {
    throw new Error(`${collection.kind} is empty.`);
  }

  const firstTrack = prepareNeteaseTrackByInfo(firstTrackInfo);
  callApi(botCommand(["play", firstTrack.file]));
  rememberTrack(firstTrack);
  beginPlaybackRuntime(firstTrack.file);
  syncBotDescription(firstTrack);

  activeCollectionJob = {
    jobId: queueJobId,
    userName,
    collection,
    tracks: limitedTracks,
    nextIndex: 1,
  };

  safeReply(
    userName,
    `正在播放: ${formatTrackSummary(firstTrack)}，剩余 ${Math.max(0, limitedTracks.length - 1)} 首。`,
  );
};

function formatUserError(error) {
  const raw = normalizeUnicode(error?.message || String(error || "Unknown error"));

  if (!raw) {
    return "Unknown error.";
  }

  return raw
    .replace(/^Request failed for\s+\S+:\s*/i, "")
    .replace(/^Error:\s*/i, "")
    .trim();
}

function playTrack(userName, input) {
  const request = parsePlayRequest(input);

  if (!request.query) {
    throw new Error("Please provide a song name or URL.");
  }

  if (request.collectionKind && request.collectionId) {
    playCollection(userName, request.collectionKind, request.collectionId);
    return;
  }

  markPlaybackActivity();
  queueJobSerial += 1;
  activeCollectionJob = null;
  const hadCurrentTrack = Boolean(getCurrentQueueItem());
  const track = prepareTrack(request);
  callApi(botCommand(["play", track.file]));
  rememberTrack(track);
  beginPlaybackRuntime(track.file);
  syncBotDescription(track);
  safeReply(userName, `${hadCurrentTrack ? "已加入队列" : "正在播放"}: ${formatTrackSummary(track)}`);
}

function playCollection(userName, kind, input) {
  const id = extractNumericId(input);

  if (!id) {
    throw new Error(`${kind} requires a numeric ID.`);
  }

  markPlaybackActivity();
  const collection = kind === "playlist" ? fetchNeteasePlaylist(id) : fetchNeteaseAlbum(id);
  const total = collection.tracks.length;
  const limitedTracks = collection.tracks.slice(0, maxBatchTracks);

  stopAndClear(null);
  const queueJobId = ++queueJobSerial;
  safeReply(
    userName,
    total > maxBatchTracks
      ? `正在载入${collection.kind}: ${collection.title}（共 ${total} 首，先加入前 ${maxBatchTracks} 首）`
      : `正在载入${collection.kind}: ${collection.title}（共 ${total} 首）`,
  );

  const firstTrackInfo = limitedTracks[0];

  if (!firstTrackInfo) {
    throw new Error(`${collection.kind} is empty.`);
  }

  const firstTrack = prepareNeteaseTrackByInfo(firstTrackInfo);
  callApi(botCommand(["play", firstTrack.file]));
  rememberTrack(firstTrack);
  beginPlaybackRuntime(firstTrack.file);
  syncBotDescription(firstTrack);

  activeCollectionJob = {
    jobId: queueJobId,
    userName,
    collection,
    tracks: limitedTracks,
    nextIndex: 1,
  };

  safeReply(
    userName,
    `正在播放: ${formatTrackSummary(firstTrack)}，剩余 ${Math.max(0, limitedTracks.length - 1)} 首。`,
  );
}

function safeReply(userName, message) {
  if (!userName || !message) {
    return;
  }

  try {
    replyToUser(userName, message);
  } catch (error) {
    console.error(`Reply to ${userName} failed: ${error.message}`);
  }
}

const initialTitleDisplayMs = 5000;
const lyricSegmentDurationMs = 2200;

makeBotNickname = function (track) {
  const elapsedMs = getPlaybackPositionMs();
  const title = normalizeUnicode(track?.title || track?.displayTitle || "");

  if (title && elapsedMs < initialTitleDisplayMs) {
    return truncateByChars(`正在播放: ${title}`, botNicknameMaxChars);
  }

  const preview = getTimedLyricPreview(track, elapsedMs);

  if (preview) {
    return truncateByChars(preview, botNicknameMaxChars);
  }

  if (!title) {
    return botName;
  }

  return truncateByChars(`正在播放: ${title}`, botNicknameMaxChars);
};

getTimedLyricPreview = function (track, elapsedMs) {
  const lines = Array.isArray(track?.timedLyrics) ? track.timedLyrics : [];

  if (!lines.length) {
    return "";
  }

  let currentIndex = -1;

  for (let index = 0; index < lines.length; index += 1) {
    if (elapsedMs < lines[index].timeMs) {
      break;
    }

    currentIndex = index;
  }

  if (currentIndex < 0) {
    return "";
  }

  const currentLine = normalizeUnicode(lines[currentIndex]?.text || "");

  if (!currentLine) {
    return "";
  }

  const nextTimeMs = lines[currentIndex + 1]?.timeMs ?? (elapsedMs + lyricSegmentDurationMs);
  const lineElapsedMs = Math.max(0, elapsedMs - lines[currentIndex].timeMs);
  const lineDurationMs = Math.max(lyricSegmentDurationMs, nextTimeMs - lines[currentIndex].timeMs);
  const segments = splitLyricForNickname(currentLine, botNicknameMaxChars);

  if (!segments.length) {
    return "";
  }

  const segmentIndex = Math.min(
    segments.length - 1,
    Math.floor((lineElapsedMs / lineDurationMs) * segments.length),
  );

  return formatLyricLineForDisplay(segments[segmentIndex]);
};

function splitLyricForNickname(line, maxChars) {
  const normalized = normalizeUnicode(line);

  if (!normalized) {
    return [];
  }

  if (Array.from(normalized).length <= maxChars) {
    return [normalized];
  }

  const phraseParts = normalized
    .split(/(?<=[，。！？；：,.!?;])/u)
    .map((part) => normalizeUnicode(part))
    .filter(Boolean);

  const merged = [];
  let current = "";

  for (const part of phraseParts) {
    const candidate = current ? `${current}${part}` : part;

    if (Array.from(candidate).length <= maxChars) {
      current = candidate;
      continue;
    }

    if (current) {
      merged.push(current);
      current = "";
    }

    if (Array.from(part).length <= maxChars) {
      current = part;
    } else {
      merged.push(...splitByChars(part, maxChars));
    }
  }

  if (current) {
    merged.push(current);
  }

  return merged.length ? merged : splitByChars(normalized, maxChars);
}

function splitByChars(text, maxChars) {
  const chars = Array.from(normalizeUnicode(text));
  const parts = [];

  for (let index = 0; index < chars.length; index += maxChars) {
    parts.push(chars.slice(index, index + maxChars).join(""));
  }

  return parts.filter(Boolean);
}

playTrack = function (userName, input) {
  const request = parsePlayRequest(input);

  if (!request.query) {
    throw new Error("Please provide a song name or URL.");
  }

  if (request.collectionKind && request.collectionId) {
    playCollection(userName, request.collectionKind, request.collectionId);
    return;
  }

  markPlaybackActivity();
  queueJobSerial += 1;
  activeCollectionJob = null;
  const hadCurrentTrack = Boolean(playbackRuntime.currentFile);
  const track = prepareTrack(request);
  callApi(botCommand(["play", track.file]));
  rememberTrack(track);
  beginPlaybackRuntime(track.file);
  syncBotDescription(track);
  safeReply(
    userName,
    `${hadCurrentTrack ? "\u5df2\u52a0\u5165\u961f\u5217" : "\u6b63\u5728\u64ad\u653e"}: ${formatTrackSummary(track)}`,
  );
};

playCollection = function (userName, kind, input) {
  const id = extractNumericId(input);

  if (!id) {
    throw new Error(`${kind} requires a numeric ID.`);
  }

  markPlaybackActivity();
  const collection = kind === "playlist" ? fetchNeteasePlaylist(id) : fetchNeteaseAlbum(id);
  const total = collection.tracks.length;
  const limitedTracks = collection.tracks.slice(0, maxBatchTracks);

  stopAndClear(null);
  const queueJobId = ++queueJobSerial;
  safeReply(
    userName,
    total > maxBatchTracks
      ? `\u6b63\u5728\u8f7d\u5165${collection.kind}: ${collection.title}\uff08\u5171 ${total} \u9996\uff0c\u5148\u52a0\u5165\u524d ${maxBatchTracks} \u9996\uff09`
      : `\u6b63\u5728\u8f7d\u5165${collection.kind}: ${collection.title}\uff08\u5171 ${total} \u9996\uff09`,
  );

  const firstTrackInfo = limitedTracks[0];

  if (!firstTrackInfo) {
    throw new Error(`${collection.kind} is empty.`);
  }

  const firstTrack = prepareNeteaseTrackByInfo(firstTrackInfo);
  callApi(botCommand(["play", firstTrack.file]));
  rememberTrack(firstTrack);
  beginPlaybackRuntime(firstTrack.file);
  syncBotDescription(firstTrack);

  activeCollectionJob = {
    jobId: queueJobId,
    userName,
    collection,
    tracks: limitedTracks,
    nextIndex: 1,
  };

  safeReply(
    userName,
    `\u6b63\u5728\u64ad\u653e: ${formatTrackSummary(firstTrack)}\uff0c\u5269\u4f59 ${Math.max(0, limitedTracks.length - 1)} \u9996\u3002`,
  );
};

const preferNeteaseDirectStream = true;

prepareNeteaseTrackByInfo = function (trackInfo, options = {}) {
  const lyricBundle = fetchNeteaseLyricsBundle(trackInfo.id);
  const lyrics = lyricBundle.lyrics;
  const hasLyrics = Boolean(lyrics);
  const displayTitle = makeDisplayTitle(trackInfo.title, hasLyrics, lyrics);
  const source = resolveNeteaseSongSource(trackInfo.id);

  if (!source?.url) {
    throw new Error(`NetEase did not return a playable URL for ${trackInfo.id}`);
  }

  if (shouldFallbackFromNetease(source)) {
    const fallbackQuery = options.fallbackQuery || makeBilibiliFallbackQuery(trackInfo);

    if (fallbackQuery) {
      console.warn(
        `NetEase returned a limited source for ${trackInfo.title} (${trackInfo.id}); falling back to Bilibili search: ${fallbackQuery}`,
      );
      return prepareBilibiliTrack(fallbackQuery);
    }
  }

  if (preferNeteaseDirectStream) {
    return buildTrackRecord({
      file: source.url,
      title: trackInfo.title,
      artist: trackInfo.artist,
      source: "netease",
      sourceLabel: "网易云",
      hasLyrics,
      lyrics,
      timedLyrics: lyricBundle.timedLyrics,
      displayTitle,
    });
  }

  const file = downloadWithYtDlp(source.url, `netease-song:${trackInfo.id}`, {
    displayTitle,
    fileLabel: trackInfo.title,
    artist: trackInfo.artist,
  });

  return buildTrackRecord({
    file,
    title: trackInfo.title,
    artist: trackInfo.artist,
    source: "netease",
    sourceLabel: "网易云",
    hasLyrics,
    lyrics,
    timedLyrics: lyricBundle.timedLyrics,
    displayTitle,
  });
};

prepareQqMusicTrackById = function (songId) {
  const trackInfo = fetchQqTrackDetail(songId);
  const lyricBundle = fetchQqLyricsBundle(songId);
  const lyrics = lyricBundle.lyrics;
  const hasLyrics = Boolean(lyrics);
  const displayTitle = makeDisplayTitle(trackInfo.title, hasLyrics, lyrics);

  try {
    const file = downloadWithYtDlp(`https://y.qq.com/n/ryqq/songDetail/${songId}`, `qqmusic:${songId}`, {
      latest: true,
      withQqMusicCookies: true,
      displayTitle,
      fileLabel: trackInfo.title,
      artist: trackInfo.artist,
    });

    return buildTrackRecord({
      file,
      title: trackInfo.title,
      artist: trackInfo.artist,
      source: "qqmusic",
      sourceLabel: "QQ音乐",
      hasLyrics,
      lyrics,
      timedLyrics: lyricBundle.timedLyrics,
      displayTitle,
    });
  } catch (error) {
    const fallbackQuery = normalizeUnicode(`${trackInfo.title} ${trackInfo.artist}`.trim());
    console.warn(`QQ Music download failed for ${trackInfo.title}; falling back to NetEase: ${error.message}`);
    return prepareNeteaseTrack(fallbackQuery || trackInfo.title);
  }
};
