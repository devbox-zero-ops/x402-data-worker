import { decodeHtmlEntities } from "./html-extract.mjs";

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const LANG_RE = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})?$/;

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ANDROID_INNERTUBE_UA = "com.google.android.youtube/20.10.38 (Linux; U; Android 14)";
const ANDROID_INNERTUBE_VERSION = "20.10.38";

export function parseYouTubeVideoId(rawInput) {
  if (typeof rawInput !== "string") return null;
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  if (VIDEO_ID_RE.test(trimmed)) {
    return trimmed;
  }

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    if (/^(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\//i.test(candidate)) {
      candidate = `https://${candidate}`;
    } else {
      return null;
    }
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "youtu.be") {
    const seg = parsed.pathname.split("/").filter(Boolean)[0] || "";
    return VIDEO_ID_RE.test(seg) ? seg : null;
  }

  if (
    host === "youtube.com" ||
    host === "m.youtube.com" ||
    host === "music.youtube.com" ||
    host === "youtube-nocookie.com"
  ) {
    const vParam = parsed.searchParams.get("v");
    if (vParam && VIDEO_ID_RE.test(vParam)) {
      return vParam;
    }
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parts.length >= 2 && ["shorts", "embed", "live", "v"].includes(parts[0])) {
      return VIDEO_ID_RE.test(parts[1]) ? parts[1] : null;
    }
  }

  return null;
}

/**
 * Safely extracts a balanced JSON object literal assigned to `ytInitialPlayerResponse`
 * from an HTML document, properly ignoring braces inside quoted strings and escaped quotes.
 */
export function extractBalancedJsonObject(html, marker = "ytInitialPlayerResponse") {
  if (typeof html !== "string" || !html) return null;

  const patterns = [
    new RegExp(`\\b${marker}\\s*=\\s*\\{`, "g"),
    new RegExp(`window\\s*\\[\\s*["']${marker}["']\\s*\\]\\s*=\\s*\\{`, "g"),
  ];

  for (const re of patterns) {
    let match;
    while ((match = re.exec(html)) !== null) {
      const startIdx = match.index + match[0].length - 1; // points at '{'
      let depth = 0;
      let inString = false;
      let escaped = false;

      for (let i = startIdx; i < html.length; i += 1) {
        const ch = html[i];
        if (inString) {
          if (escaped) {
            escaped = false;
          } else if (ch === "\\") {
            escaped = true;
          } else if (ch === '"') {
            inString = false;
          }
          continue;
        }

        if (ch === '"') {
          inString = true;
        } else if (ch === "{") {
          depth += 1;
        } else if (ch === "}") {
          depth -= 1;
          if (depth === 0) {
            const slice = html.slice(startIdx, i + 1);
            try {
              return JSON.parse(slice);
            } catch {
              break;
            }
          }
        }
      }
    }
  }

  return null;
}

function getTrackDisplayName(track) {
  if (typeof track?.name?.simpleText === "string") return track.name.simpleText;
  if (Array.isArray(track?.name?.runs)) {
    return track.name.runs.map((r) => r?.text || "").join("").trim() || null;
  }
  return null;
}

function selectCaptionTrack(tracks, requestedLang) {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  const req = String(requestedLang || "en").trim().toLowerCase();

  const sortPreferManual = (list) =>
    [...list].sort((a, b) => {
      const aAuto = a.kind === "asr" ? 1 : 0;
      const bAuto = b.kind === "asr" ? 1 : 0;
      return aAuto - bAuto;
    });

  // 1. Exact language match (prefer human-authored over ASR)
  const exact = tracks.filter((t) => String(t.languageCode || "").toLowerCase() === req);
  if (exact.length > 0) return sortPreferManual(exact)[0];

  // 2. Prefix match (e.g. "en" -> "en-US" or "zh-Hans" -> "zh")
  const baseReq = req.split("-")[0];
  const prefix = tracks.filter((t) => {
    const code = String(t.languageCode || "").toLowerCase();
    return code === baseReq || code.startsWith(`${baseReq}-`) || req.startsWith(`${code}-`);
  });
  if (prefix.length > 0) return sortPreferManual(prefix)[0];

  // 3. English fallback
  const english = tracks.filter((t) => {
    const code = String(t.languageCode || "").toLowerCase();
    return code === "en" || code.startsWith("en-");
  });
  if (english.length > 0) return sortPreferManual(english)[0];

  // 4. First available track (prefer manual)
  return sortPreferManual(tracks)[0];
}

function getXmlAttr(attrs, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const m = attrs.match(re);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

function cleanCaptionText(raw) {
  if (!raw) return "";
  // Decode once, strip inner tags (such as <s> or <font>), decode again for double-encoded entities (&amp;#39;)
  const stripped = String(raw).replace(/<[^>]+>/g, " ");
  const decoded = decodeHtmlEntities(decodeHtmlEntities(stripped));
  return decoded
    .replace(/\u00A0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseCaptionXml(xml) {
  if (typeof xml !== "string" || !xml.trim()) return [];
  const segments = [];

  // Format A: Classic <text start="1.23" dur="4.56">...</text>
  const textRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  let match;
  while ((match = textRe.exec(xml)) !== null) {
    const attrs = match[1] || "";
    const text = cleanCaptionText(match[2]);
    if (!text) continue;
    const startRaw = Number(getXmlAttr(attrs, "start"));
    const durRaw = Number(getXmlAttr(attrs, "dur"));
    segments.push({
      start: Number.isFinite(startRaw) ? Number(startRaw.toFixed(3)) : 0,
      duration: Number.isFinite(durRaw) ? Number(durRaw.toFixed(3)) : 0,
      text,
    });
  }

  if (segments.length > 0) {
    return segments;
  }

  // Format B: TimedText srv3 <p t="1230" d="4560"><s>Hello</s></p>
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  while ((match = pRe.exec(xml)) !== null) {
    const attrs = match[1] || "";
    const text = cleanCaptionText(match[2]);
    if (!text) continue;
    const tRaw = Number(getXmlAttr(attrs, "t"));
    const dRaw = Number(getXmlAttr(attrs, "d"));
    segments.push({
      start: Number.isFinite(tRaw) ? Number((tRaw / 1000).toFixed(3)) : 0,
      duration: Number.isFinite(dRaw) ? Number((dRaw / 1000).toFixed(3)) : 0,
      text,
    });
  }

  return segments;
}

async function fetchTextTimed(url, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("YouTube fetch timeout")), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: {
        "user-agent": BROWSER_USER_AGENT,
        "accept-language": "en-US,en;q=0.9",
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        cookie: "CONSENT=YES+1",
      },
      signal: controller.signal,
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchInnertubeCaptionTracks(videoId, apiKey, fetchImpl, timeoutMs) {
  if (!apiKey) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("YouTube Innertube timeout")), timeoutMs);
  try {
    const res = await fetchImpl(
      `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": ANDROID_INNERTUBE_UA,
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: "ANDROID",
              clientVersion: ANDROID_INNERTUBE_VERSION,
              hl: "en",
              gl: "US",
            },
          },
          videoId,
        }),
        signal: controller.signal,
      }
    );
    if (!res.ok) return [];
    const data = await res.json();
    const tracks = data?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    return Array.isArray(tracks)
      ? tracks.filter((t) => t && typeof t.baseUrl === "string" && t.baseUrl.trim())
      : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCaptionSegmentsFromTrack(track, fetchImpl, timeoutMs) {
  if (!track?.baseUrl) return { segments: [], note: null };
  const capRes = await fetchTextTimed(track.baseUrl, fetchImpl, timeoutMs);
  if (capRes.ok && capRes.text && capRes.text.trim()) {
    const parsed = parseCaptionXml(capRes.text);
    if (parsed.length > 0) {
      return { segments: parsed, note: null };
    }
    return { segments: [], note: "Caption track returned unrecognized XML." };
  }
  return {
    segments: [],
    note: `Caption track fetch returned HTTP ${capRes.status} or empty body.`,
  };
}

export async function fetchYouTubeTranscript({
  url = null,
  videoId = null,
  lang = "en",
  fetchImpl = fetch,
  timeoutMs = 10000,
} = {}) {
  const rawTarget = (typeof videoId === "string" && videoId.trim()) ? videoId : url;
  if (typeof rawTarget !== "string" || !rawTarget.trim()) {
    const err = new Error("Missing required 'url' or 'video_id' query parameter.");
    err.status = 400;
    err.code = "missing_video";
    throw err;
  }

  const parsedId = parseYouTubeVideoId(rawTarget);
  if (!parsedId) {
    const err = new Error(
      "Invalid YouTube 'url' or 'video_id'. Provide a valid YouTube URL or 11-character video ID."
    );
    err.status = 400;
    err.code = "invalid_video_id";
    throw err;
  }

  const requestedLang = typeof lang === "string" && lang.trim() ? lang.trim() : "en";
  if (!LANG_RE.test(requestedLang)) {
    const err = new Error("Invalid 'lang' query parameter. Expected a language code like 'en', 'es', or 'zh-Hans'.");
    err.status = 400;
    err.code = "invalid_lang";
    throw err;
  }

  const started = Date.now();
  const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(parsedId)}&hl=en`;

  let watchRes;
  try {
    watchRes = await fetchTextTimed(watchUrl, fetchImpl, timeoutMs);
  } catch (err) {
    const isAbort = err?.name === "AbortError" || /timeout/i.test(String(err?.message || ""));
    const wrapped = new Error(
      isAbort ? `YouTube watch page timed out after ${timeoutMs}ms.` : `YouTube fetch failed: ${err?.message || err}`
    );
    wrapped.status = isAbort ? 504 : 502;
    wrapped.code = isAbort ? "upstream_timeout" : "youtube_fetch_failed";
    throw wrapped;
  }

  if (watchRes.status === 404) {
    const err = new Error(`YouTube video '${parsedId}' was not found.`);
    err.status = 404;
    err.code = "video_not_found";
    throw err;
  }

  if (!watchRes.ok) {
    const err = new Error(`YouTube watch page returned HTTP ${watchRes.status}.`);
    err.status = 502;
    err.code = "youtube_upstream_error";
    throw err;
  }

  const playerResponse = extractBalancedJsonObject(watchRes.text, "ytInitialPlayerResponse");
  if (!playerResponse || typeof playerResponse !== "object") {
    const err = new Error("Could not parse ytInitialPlayerResponse from YouTube page.");
    err.status = 502;
    err.code = "youtube_parse_failed";
    throw err;
  }

  const playabilityStatus = playerResponse.playabilityStatus || {};
  const videoDetails = playerResponse.videoDetails || null;
  const playStatus = String(playabilityStatus.status || "").toUpperCase();
  const reason = playabilityStatus.reason || playabilityStatus.messages?.[0] || "";

  if (!videoDetails || !videoDetails.videoId || playStatus === "ERROR") {
    const err = new Error(
      reason
        ? `YouTube video '${parsedId}' is unavailable: ${reason}`
        : `YouTube video '${parsedId}' is unavailable or does not exist.`
    );
    err.status = 404;
    err.code = "video_not_found";
    throw err;
  }

  const rawTracks =
    playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  const captionTracks = Array.isArray(rawTracks)
    ? rawTracks.filter((t) => t && typeof t.baseUrl === "string" && t.baseUrl.trim())
    : [];

  const formattedTracks = captionTracks.map((t) => ({
    language_code: t.languageCode || "",
    name: getTrackDisplayName(t),
    kind: t.kind || "manual",
    is_auto_generated: t.kind === "asr",
    is_translatable: Boolean(t.isTranslatable),
  }));

  const availableLanguages = [
    ...new Set(formattedTracks.map((t) => t.language_code).filter(Boolean)),
  ];

  const selectedTrack = selectCaptionTrack(captionTracks, requestedLang);

  let segments = [];
  let transcriptText = null;
  let transcriptAvailable = false;
  let selectedLanguage = null;
  let isAutoGenerated = null;
  let captionFetchNote = null;

  if (selectedTrack) {
    selectedLanguage = selectedTrack.languageCode || null;
    isAutoGenerated = selectedTrack.kind === "asr";
    try {
      const attempt1 = await fetchCaptionSegmentsFromTrack(selectedTrack, fetchImpl, timeoutMs);
      segments = attempt1.segments;
      captionFetchNote = attempt1.note;
    } catch (err) {
      captionFetchNote = `Caption track fetch failed: ${err?.message || err}`;
    }

    // YouTube web caption baseUrls occasionally return empty 200 bodies; fall back cleanly to Innertube ANDROID tracks
    if (segments.length === 0) {
      const apiKeyMatch = watchRes.text.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
      if (apiKeyMatch?.[1]) {
        const androidTracks = await fetchInnertubeCaptionTracks(
          parsedId,
          apiKeyMatch[1],
          fetchImpl,
          timeoutMs
        );
        const androidTrack = selectCaptionTrack(androidTracks, requestedLang);
        if (androidTrack) {
          try {
            const attempt2 = await fetchCaptionSegmentsFromTrack(androidTrack, fetchImpl, timeoutMs);
            if (attempt2.segments.length > 0) {
              segments = attempt2.segments;
              selectedLanguage = androidTrack.languageCode || selectedLanguage;
              isAutoGenerated = androidTrack.kind === "asr";
              captionFetchNote = null;
            }
          } catch {
            // Keep initial captionFetchNote if Android fallback also fails
          }
        }
      }
    }

    if (segments.length > 0) {
      transcriptText = segments.map((s) => s.text).join(" ").replace(/\s+/g, " ").trim();
      transcriptAvailable = true;
    }
  }

  const lengthSeconds = Number(videoDetails.lengthSeconds);
  const viewCount = Number(videoDetails.viewCount);
  const wordCount = transcriptText ? transcriptText.split(/\s+/).filter(Boolean).length : 0;

  return {
    video_id: videoDetails.videoId,
    url: `https://www.youtube.com/watch?v=${videoDetails.videoId}`,
    title: typeof videoDetails.title === "string" ? videoDetails.title : null,
    author: typeof videoDetails.author === "string" ? videoDetails.author : null,
    channel_id: typeof videoDetails.channelId === "string" ? videoDetails.channelId : null,
    length_seconds: Number.isFinite(lengthSeconds) ? lengthSeconds : null,
    view_count: Number.isFinite(viewCount) ? viewCount : null,
    short_description: typeof videoDetails.shortDescription === "string" ? videoDetails.shortDescription : "",
    keywords: Array.isArray(videoDetails.keywords) ? videoDetails.keywords : [],
    transcript_available: transcriptAvailable,
    requested_language: requestedLang,
    selected_language: selectedLanguage,
    is_auto_generated: isAutoGenerated,
    available_languages: availableLanguages,
    caption_tracks: formattedTracks,
    transcript_text: transcriptText,
    segments,
    word_count: wordCount,
    ...(captionFetchNote ? { caption_fetch_note: captionFetchNote } : {}),
    timestamp: new Date().toISOString(),
    elapsed_ms: Date.now() - started,
  };
}
