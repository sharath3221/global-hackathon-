/**
 * FocusGuard Server Transcript Extractor — yt-dlp Integration
 *
 * Runs yt-dlp safely via child_process.execFile (no shell interpolation, strict
 * videoId validation, --skip-download) to retrieve public/available YouTube
 * subtitles (JSON3 / WebVTT / TimedText XML) with preserved timestamps cleanly.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const DEFAULT_YTDLP_TIMEOUT_MS = 16000;
const TRANSCRIPT_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_TRANSCRIPT_CACHE_ENTRIES = 50;

const transcriptMemoryCache = new Map();
const inFlightExtractions = new Map();

/**
 * Resolves the yt-dlp executable path (respecting YTDLP_PATH env or Homebrew paths on macOS).
 * @param {{ ytDlpPath?: string }} [options]
 */
export function resolveYtDlpBinary(options = {}) {
  const explicit = (options.ytDlpPath ?? process.env.YTDLP_PATH ?? '').trim();
  if (explicit) return explicit;

  const commonMacPaths = ['/opt/homebrew/bin/yt-dlp', '/usr/local/bin/yt-dlp', '/usr/bin/yt-dlp'];
  for (const candidate of commonMacPaths) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return 'yt-dlp';
}

/**
 * Checks whether the yt-dlp binary is available and runnable.
 */
export async function checkYtDlpHealth(options = {}) {
  const execImpl = options.execFileImpl || execFileAsync;
  const binPath = resolveYtDlpBinary(options);

  try {
    const { stdout } = await execImpl(binPath, ['--version'], {
      timeout: 3000,
      maxBuffer: 128 * 1024
    });
    const version = String(stdout || '').trim();
    return {
      ok: Boolean(version),
      available: Boolean(version),
      binary: binPath,
      version: version || 'unknown',
      error: '',
      instructions: ''
    };
  } catch (err) {
    const missing = err?.code === 'ENOENT';
    return {
      ok: false,
      available: false,
      binary: binPath,
      version: null,
      error: missing
        ? 'yt-dlp binary is not installed or not found on PATH.'
        : `yt-dlp check failed: ${err?.message || 'unknown error'}`,
      instructions: 'Install yt-dlp (e.g. "brew install yt-dlp" on macOS) and restart the backend server.'
    };
  }
}

export function decodeCaptionEntities(raw) {
  return String(raw || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses YouTube JSON3 subtitle payload into timestamped segments.
 */
export function parseJson3Subtitles(jsonData) {
  if (!jsonData || !Array.isArray(jsonData.events)) return [];
  const rawSegments = [];

  for (const evt of jsonData.events) {
    if (!evt || !Array.isArray(evt.segs)) continue;
    const text = decodeCaptionEntities(evt.segs.map((s) => s?.utf8 || '').join(' '));
    if (!text) continue;

    const startMs = Number(evt.tStartMs);
    if (!Number.isFinite(startMs) || startMs < 0) continue;
    const durMs = Number(evt.dDurationMs);
    const startSec = Math.floor(startMs / 1000);
    const endSec = Number.isFinite(durMs) && durMs > 0
      ? Math.max(startSec + 1, Math.ceil((startMs + durMs) / 1000))
      : startSec + 4;

    rawSegments.push({ start_time: startSec, end_time: endSec, text });
  }

  return deduplicateRollingCaptions(rawSegments);
}

/**
 * Parses WebVTT subtitles into timestamped segments, collapsing rolling YouTube auto-caption duplicates.
 */
export function parseWebVttSubtitles(vttText) {
  const parseVttTime = (token) => {
    const clean = String(token || '').trim().split('.')[0];
    const parts = clean.split(':').map((n) => Number(n));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return null;
  };

  const lines = String(vttText || '').split(/\r?\n/);
  const rawSegments = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line.includes('-->')) continue;
    const [rawStart, rawEndPart] = line.split('-->');
    const startSec = parseVttTime(rawStart);
    const endSec = parseVttTime((rawEndPart || '').trim().split(/\s+/)[0]);
    if (startSec === null) continue;

    const captionLines = [];
    let j = i + 1;
    while (j < lines.length && lines[j].trim() !== '') {
      captionLines.push(lines[j].trim());
      j += 1;
    }
    i = j;

    const text = decodeCaptionEntities(captionLines.join(' '));
    if (!text) continue;

    rawSegments.push({
      start_time: startSec,
      end_time: endSec !== null && endSec > startSec ? endSec : startSec + 4,
      text
    });
  }

  return deduplicateRollingCaptions(rawSegments);
}

/**
 * Parses SRV3 / TimedText XML subtitles into timestamped segments.
 */
export function parseXmlSubtitles(xmlText) {
  const rawSegments = [];
  const tagRegex = /<(?:text|p)\b([^>]*)>([\s\S]*?)<\/(?:text|p)>/gi;
  let match;

  while ((match = tagRegex.exec(String(xmlText || ''))) !== null) {
    const attrs = match[1] || '';
    const inner = decodeCaptionEntities(match[2] || '');
    if (!inner) continue;

    const tMatch = attrs.match(/\bt="(\d+(?:\.\d+)?)"/);
    const dMatch = attrs.match(/\bd="(\d+(?:\.\d+)?)"/);
    const startMatch = attrs.match(/\bstart="(\d+(?:\.\d+)?)"/);
    const durMatch = attrs.match(/\bdur="(\d+(?:\.\d+)?)"/);

    let startSec = null;
    let endSec = null;

    if (tMatch) {
      const tMs = Number(tMatch[1]);
      const dMs = dMatch ? Number(dMatch[1]) : 4000;
      if (Number.isFinite(tMs) && tMs >= 0) {
        startSec = Math.floor(tMs / 1000);
        endSec = Number.isFinite(dMs) && dMs > 0
          ? Math.max(startSec + 1, Math.ceil((tMs + dMs) / 1000))
          : startSec + 4;
      }
    } else if (startMatch) {
      const s = Number(startMatch[1]);
      const d = durMatch ? Number(durMatch[1]) : 4;
      if (Number.isFinite(s) && s >= 0) {
        startSec = Math.floor(s);
        endSec = Number.isFinite(d) && d > 0
          ? Math.max(startSec + 1, Math.ceil(s + d))
          : startSec + 4;
      }
    }

    if (startSec !== null) {
      rawSegments.push({ start_time: startSec, end_time: endSec, text: inner });
    }
  }

  return deduplicateRollingCaptions(rawSegments);
}

/**
 * Removes rolling duplicate lines common in YouTube auto-generated VTT cues and groups tiny pauses.
 */
function deduplicateRollingCaptions(segments) {
  const deduped = [];

  for (const seg of segments) {
    const prev = deduped[deduped.length - 1];
    if (prev && seg.text === prev.text && seg.start_time <= prev.end_time + 2) {
      prev.end_time = Math.max(prev.end_time, seg.end_time);
      continue;
    }

    // YouTube auto-VTT repeats the previous sentence inside the next line + 1 new phrase.
    let nextText = seg.text;
    if (prev && nextText.startsWith(prev.text) && nextText.length > prev.text.length + 2) {
      const suffix = nextText.slice(prev.text.length).trim();
      if (suffix) {
        nextText = suffix;
      }
    }

    deduped.push({
      start_time: seg.start_time,
      end_time: Math.max(seg.start_time + 1, seg.end_time),
      text: nextText
    });
  }

  return deduped;
}

function chooseBestSubtitleFile(fileNames, videoId) {
  const subFiles = fileNames.filter(
    (name) =>
      name.startsWith(`${videoId}.`) &&
      /\.(json3|vtt|srv3|xml|ttml)$/i.test(name) &&
      !name.includes('live_chat')
  );

  if (subFiles.length === 0) return null;

  const scoreFile = (name) => {
    let score = 0;
    const lower = name.toLowerCase();
    if (lower.includes('.en.') || lower.includes('.en-')) score += 20;
    if (lower.endsWith('.json3')) score += 10;
    else if (lower.endsWith('.vtt')) score += 6;
    else if (lower.endsWith('.srv3') || lower.endsWith('.xml')) score += 4;
    return score;
  };

  subFiles.sort((a, b) => scoreFile(b) - scoreFile(a));
  return subFiles[0];
}

function extractLanguageFromFilename(fileName, videoId) {
  const rest = fileName.slice(videoId.length + 1);
  const parts = rest.split('.');
  return parts.length >= 2 ? parts[0] : '';
}

function pruneCacheIfNeeded() {
  if (transcriptMemoryCache.size <= MAX_TRANSCRIPT_CACHE_ENTRIES) return;
  const oldestKey = transcriptMemoryCache.keys().next().value;
  if (oldestKey) transcriptMemoryCache.delete(oldestKey);
}

/**
 * Fetches timestamped subtitles for an active YouTube videoId using yt-dlp cleanly.
 * Never downloads video/audio (--skip-download), prevents command injection via strict ID check,
 * caches results by videoId, and deduplicates concurrent extractions.
 */
export async function fetchTranscriptViaYtDlp(rawVideoId, options = {}) {
  const videoId = typeof rawVideoId === 'string' ? rawVideoId.trim() : '';
  if (!YOUTUBE_ID_REGEX.test(videoId)) {
    return {
      status: 'TRANSCRIPT_UNAVAILABLE',
      available: true,
      transcriptSource: 'yt-dlp',
      language: '',
      hasRealTimestamps: false,
      cached: false,
      segments: [],
      error: 'Invalid or non-standard YouTube video ID.'
    };
  }

  const cachedEntry = transcriptMemoryCache.get(videoId);
  if (cachedEntry && Date.now() - cachedEntry.cachedAt <= TRANSCRIPT_CACHE_TTL_MS) {
    return {
      ...cachedEntry.data,
      cached: true
    };
  }

  if (inFlightExtractions.has(videoId)) {
    return await inFlightExtractions.get(videoId);
  }

  const task = (async () => {
    const execImpl = options.execFileImpl || execFileAsync;
    const binPath = resolveYtDlpBinary(options);
    const timeoutMs = Number(options.ytDlpTimeoutMs ?? process.env.YTDLP_TIMEOUT_MS) || DEFAULT_YTDLP_TIMEOUT_MS;
    const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

    let tmpDir = '';
    try {
      tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'focusguard-ytdlp-'));
      const outTemplate = path.join(tmpDir, '%(id)s.%(ext)s');

      const baseArgs = [
        '--skip-download',
        '--no-playlist',
        '--no-warnings',
        '--quiet',
        '--write-subs',
        '--write-auto-subs',
        '--sub-format', 'json3/vtt/srv3',
        '-o', outTemplate
      ];

      // Pass 1: Fetch English subtitles/auto-captions quickly
      try {
        await execImpl(
          binPath,
          [...baseArgs, '--sub-langs', 'en.*,en,-live_chat', watchUrl],
          { timeout: timeoutMs, maxBuffer: 6 * 1024 * 1024 }
        );
      } catch (runErr) {
        if (runErr?.code === 'ENOENT') {
          return {
            status: 'EXTRACTOR_UNAVAILABLE',
            available: false,
            transcriptSource: 'yt-dlp',
            language: '',
            hasRealTimestamps: false,
            cached: false,
            segments: [],
            error: 'yt-dlp is not installed on the server. Install with "brew install yt-dlp" and restart.'
          };
        }
        // Ignore partial exit codes when subtitles exist despite one warning, inspect tmpDir below.
      }

      let files = await fs.promises.readdir(tmpDir);
      let chosenFile = chooseBestSubtitleFile(files, videoId);

      // Pass 2: If no English subtitles exist, inspect available tracks cleanly via --dump-single-json
      if (!chosenFile) {
        try {
          const { stdout } = await execImpl(
            binPath,
            ['--skip-download', '--no-playlist', '--no-warnings', '--dump-single-json', watchUrl],
            { timeout: Math.min(timeoutMs, 10000), maxBuffer: 8 * 1024 * 1024 }
          );
          const meta = JSON.parse(String(stdout || '{}'));
          const candidateLangs = [
            ...Object.keys(meta?.subtitles || {}),
            ...Object.keys(meta?.automatic_captions || {})
          ].filter((lang) => lang && lang !== 'live_chat');

          if (candidateLangs.length > 0) {
            const preferredLang =
              candidateLangs.find((l) => l.startsWith('en')) ||
              candidateLangs.find((l) => l === meta?.language) ||
              candidateLangs[0];

            if (preferredLang) {
              await execImpl(
                binPath,
                [...baseArgs, '--sub-langs', preferredLang, watchUrl],
                { timeout: Math.min(timeoutMs, 10000), maxBuffer: 6 * 1024 * 1024 }
              );
              files = await fs.promises.readdir(tmpDir);
              chosenFile = chooseBestSubtitleFile(files, videoId);
            }
          }
        } catch (_fallbackErr) {
          // Video may have no captions at all or be private/age-gated -> return TRANSCRIPT_UNAVAILABLE cleanly.
        }
      }

      if (!chosenFile) {
        return {
          status: 'TRANSCRIPT_UNAVAILABLE',
          available: true,
          transcriptSource: 'yt-dlp',
          language: '',
          hasRealTimestamps: false,
          cached: false,
          segments: []
        };
      }

      const rawText = await fs.promises.readFile(path.join(tmpDir, chosenFile), 'utf8');
      const lower = chosenFile.toLowerCase();
      let segments = [];

      if (lower.endsWith('.json3')) {
        try {
          segments = parseJson3Subtitles(JSON.parse(rawText));
        } catch (_err) {
          segments = [];
        }
      } else if (lower.endsWith('.vtt')) {
        segments = parseWebVttSubtitles(rawText);
      } else {
        segments = parseXmlSubtitles(rawText);
      }

      const totalChars = segments.reduce((sum, seg) => sum + seg.text.length, 0);
      if (segments.length === 0 || totalChars < 15) {
        return {
          status: 'TRANSCRIPT_UNAVAILABLE',
          available: true,
          transcriptSource: 'yt-dlp',
          language: extractLanguageFromFilename(chosenFile, videoId),
          hasRealTimestamps: false,
          cached: false,
          segments: []
        };
      }

      const result = {
        status: 'AVAILABLE',
        available: true,
        transcriptSource: 'yt-dlp',
        language: extractLanguageFromFilename(chosenFile, videoId),
        hasRealTimestamps: true,
        cached: false,
        segments
      };

      transcriptMemoryCache.set(videoId, { cachedAt: Date.now(), data: result });
      pruneCacheIfNeeded();
      return result;
    } catch (err) {
      return {
        status: 'TRANSCRIPT_UNAVAILABLE',
        available: true,
        transcriptSource: 'yt-dlp',
        language: '',
        hasRealTimestamps: false,
        cached: false,
        segments: [],
        error: err?.message || 'yt-dlp extraction failed.'
      };
    } finally {
      if (tmpDir) {
        try {
          await fs.promises.rm(tmpDir, { recursive: true, force: true });
        } catch (_cleanErr) {
          // Best-effort cleanup of temp directory.
        }
      }
      inFlightExtractions.delete(videoId);
    }
  })();

  inFlightExtractions.set(videoId, task);
  return await task;
}
