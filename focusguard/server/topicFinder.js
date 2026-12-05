/**
 * FocusGuard — AI Topic Finder & Smart Video Navigation Engine
 *
 * Evaluates a YouTube video's actual spoken transcript against a student's
 * primary study topic and requested subtopics, extracting per-topic coverage
 * depth (Detailed / Moderate / Brief / Not Found), short transcript evidence,
 * multi-occurrence timestamps, a Worth-Watching Score (0-100), and a concise
 * beginner-friendly Study Summary across Gemini and local Ollama (qwen3.5:4b).
 */

import {
  DEFAULT_OLLAMA_MODEL,
  normalizeOllamaConfig
} from './providers/ollama.js';

export const DEFAULT_TOPIC_FINDER_THRESHOLDS = {
  highlyRecommendedMinScore: 80,
  partiallyUsefulMinScore: 50
};

export const TRANSCRIPT_UNAVAILABLE_MESSAGE =
  "Transcript unavailable. We couldn't accurately analyze this video's spoken content.";

const TOPIC_DEPTH_WEIGHTS = {
  Detailed: 1.0,
  Moderate: 0.72,
  Brief: 0.35,
  'Not Found': 0
};

const TOPIC_DEPTH_RANK = {
  'Not Found': 0,
  Brief: 1,
  Moderate: 2,
  Detailed: 3
};

const MAX_REQUESTED_TOPICS = 12;
const GEMINI_TOPIC_CHUNK_CHARS = 14000;
const OLLAMA_TOPIC_CHUNK_CHARS = 3200;
const GEMINI_MAX_CHUNKS = 20;
const OLLAMA_MAX_CHUNKS = 12;

const TOPIC_FINDER_CHUNK_SCHEMA = {
  type: 'OBJECT',
  properties: {
    topic_results: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          topic: { type: 'STRING' },
          status: { type: 'STRING', enum: ['Found', 'Not Found'] },
          depth: { type: 'STRING', enum: ['Detailed', 'Moderate', 'Brief', 'Not Found'] },
          evidence: { type: 'STRING' },
          occurrences: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                start_time: { type: 'INTEGER' },
                end_time: { type: 'INTEGER' },
                explanation: { type: 'STRING' }
              },
              required: ['start_time', 'end_time', 'explanation']
            }
          }
        },
        required: ['topic', 'status', 'depth', 'evidence', 'occurrences']
      }
    },
    chunk_summary: { type: 'STRING' },
    main_concepts_in_chunk: {
      type: 'ARRAY',
      items: { type: 'STRING' }
    },
    unrelated_topics: {
      type: 'ARRAY',
      items: { type: 'STRING' }
    },
    useful_time_ratio: { type: 'NUMBER' }
  },
  required: [
    'topic_results',
    'chunk_summary',
    'main_concepts_in_chunk',
    'unrelated_topics',
    'useful_time_ratio'
  ]
};

/**
 * Formats integer seconds as MM:SS or H:MM:SS.
 * @param {number} totalSeconds
 */
export function formatTimestampLabel(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Normalizes topic finder score tier thresholds cleanly.
 * @param {unknown} raw
 */
export function normalizeTopicFinderThresholds(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const highRaw = Number(src.highlyRecommendedMinScore);
  const midRaw = Number(src.partiallyUsefulMinScore);

  const highlyRecommendedMinScore = Number.isFinite(highRaw)
    ? Math.round(Math.min(95, Math.max(60, highRaw)))
    : DEFAULT_TOPIC_FINDER_THRESHOLDS.highlyRecommendedMinScore;

  let partiallyUsefulMinScore = Number.isFinite(midRaw)
    ? Math.round(Math.min(highlyRecommendedMinScore - 10, Math.max(25, midRaw)))
    : DEFAULT_TOPIC_FINDER_THRESHOLDS.partiallyUsefulMinScore;

  if (partiallyUsefulMinScore >= highlyRecommendedMinScore) {
    partiallyUsefulMinScore = Math.max(25, highlyRecommendedMinScore - 15);
  }

  return {
    highlyRecommendedMinScore,
    partiallyUsefulMinScore
  };
}

/**
 * Parses and deduplicates requested subtopics from array or comma/newline string.
 * @param {unknown} rawSubtopics
 * @param {string} studyTopic
 */
export function normalizeRequestedSubtopics(rawSubtopics, studyTopic) {
  let items = [];
  if (Array.isArray(rawSubtopics)) {
    items = rawSubtopics;
  } else if (typeof rawSubtopics === 'string') {
    items = rawSubtopics.split(/[\n,;]+/);
  }

  const seen = new Set();
  const normalized = [];

  for (const item of items) {
    if (typeof item !== 'string') continue;
    const cleaned = item
      .replace(/^[-*•\d.)\s]+/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(cleaned);
    if (normalized.length >= MAX_REQUESTED_TOPICS) break;
  }

  if (normalized.length === 0 && studyTopic) {
    normalized.push(studyTopic);
  }
  return normalized;
}

function cleanInputText(raw, maxLen) {
  return typeof raw === 'string'
    ? raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen)
    : '';
}

/**
 * Validates incoming request payload for `/api/topic-finder`.
 * @param {unknown} body
 * @param {object} helpers
 * @param {object} options
 */
export function validateTopicFinderRequest(body, helpers, options = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { valid: false, error: 'Request body must be a JSON object.' };
  }

  const resolveProvider = helpers.resolveProviderSelection;
  const cleanText = cleanInputText;
  const normalizeSegments = helpers.normalizeTranscriptSegments;
  const parseManual = helpers.parseManualTranscriptText;

  let studyTopic = cleanText(body.studyTopic, 160);
  const rawSubtopics = normalizeRequestedSubtopics(body.requestedSubtopics, studyTopic);

  if (!studyTopic && rawSubtopics.length > 0) {
    studyTopic = rawSubtopics[0];
  }
  if (!studyTopic) {
    return {
      valid: false,
      error: 'Enter a primary study topic or at least one subtopic before analyzing.'
    };
  }

  const targetTopics = normalizeRequestedSubtopics(body.requestedSubtopics, studyTopic);
  const videoId = cleanText(body.videoId, 32);
  const title = cleanText(body.title, 300);
  const channelName = cleanText(body.channelName, 180);

  const rawDuration = Number(body.durationSeconds);
  const durationSeconds =
    Number.isFinite(rawDuration) && rawDuration > 0 ? Math.floor(rawDuration) : 0;

  let segments = normalizeSegments(body.segments, durationSeconds || null);
  let hasRealTimestamps = body.hasRealTimestamps !== false;
  let transcriptSource = cleanText(body.transcriptSource, 40) || 'youtube-captions';

  if (segments.length === 0 && typeof body.manualTranscript === 'string' && body.manualTranscript.trim()) {
    const parsedManual = parseManual(body.manualTranscript);
    segments = normalizeSegments(parsedManual.segments, durationSeconds || null);
    hasRealTimestamps = parsedManual.hasRealTimestamps;
    transcriptSource = 'manual';
  }

  const maxSegEnd = segments.length > 0 ? segments[segments.length - 1].end_time : 0;
  const effectiveDuration = Math.max(durationSeconds, maxSegEnd);
  const allowBackendExtraction = body.allowBackendExtraction !== false;
  const transcriptUnavailable = Boolean(body.transcriptUnavailable) && segments.length === 0;
  const providerCheck = resolveProvider(body, options);
  if (!providerCheck?.valid) {
    return {
      valid: false,
      error: providerCheck?.error || 'Unsupported AI provider requested.'
    };
  }

  return {
    valid: true,
    data: {
      videoId,
      studyTopic,
      targetTopics,
      title,
      channelName,
      durationSeconds: effectiveDuration,
      segments,
      hasRealTimestamps,
      transcriptSource,
      allowBackendExtraction,
      transcriptUnavailable,
      provider: providerCheck.provider,
      ollamaConfig: normalizeOllamaConfig(body.ollamaConfig, options),
      thresholds: normalizeTopicFinderThresholds(body.thresholds)
    }
  };
}

/**
 * Groups fine-grained 2-3s caption fragments into compact ~14s windows while
 * preserving exact window boundaries, sharply reducing prompt size on long lectures.
 * @param {Array<{start_time: number, end_time: number, text: string}>} segments
 */
export function groupTranscriptWindows(segments) {
  if (!Array.isArray(segments) || segments.length === 0) return [];

  const windows = [];
  let current = null;

  for (const seg of segments) {
    if (!current) {
      current = {
        start_time: seg.start_time,
        end_time: seg.end_time,
        text: seg.text
      };
      continue;
    }

    const gap = seg.start_time - current.end_time;
    const spanAfterAdd = seg.end_time - current.start_time;
    const combinedLen = current.text.length + 1 + seg.text.length;

    if (gap <= 5 && spanAfterAdd <= 16 && combinedLen <= 260) {
      current.end_time = Math.max(current.end_time, seg.end_time);
      current.text = `${current.text} ${seg.text}`;
    } else {
      windows.push(current);
      current = {
        start_time: seg.start_time,
        end_time: seg.end_time,
        text: seg.text
      };
    }
  }

  if (current) {
    windows.push(current);
  }
  return windows;
}

/**
 * Detects whether timestamps are coarse or approximate (manual paste without
 * real timestamps, sparse lines covering long videos, or large segment gaps).
 */
export function detectApproximateTimestamps(segments, durationSeconds, hasRealTimestamps, transcriptSource) {
  if (!hasRealTimestamps) return true;
  if (!Array.isArray(segments) || segments.length === 0) return false;

  if (transcriptSource === 'manual' && segments.length < 6 && durationSeconds >= 180) {
    return true;
  }

  if (segments.length >= 2) {
    const gaps = [];
    for (let i = 1; i < segments.length; i += 1) {
      gaps.push(Math.max(0, segments[i].start_time - segments[i - 1].start_time));
    }
    gaps.sort((a, b) => a - b);
    const medianGap = gaps[Math.floor(gaps.length / 2)] || 0;
    if (medianGap >= 45) return true;
  }

  return false;
}

/**
 * Builds bounded chunks of compact transcript windows covering long lectures.
 * Never exceeds chunk limits; when extreme durations exceed maxChunks, selects
 * evenly distributed chunks across the full video duration rather than dropping the tail.
 */
export function buildTopicFinderChunks(compactWindows, provider) {
  const maxChunkChars = provider === 'ollama' ? OLLAMA_TOPIC_CHUNK_CHARS : GEMINI_TOPIC_CHUNK_CHARS;
  const maxChunks = provider === 'ollama' ? OLLAMA_MAX_CHUNKS : GEMINI_MAX_CHUNKS;

  const chunks = [];
  let bucket = [];
  let bucketChars = 0;

  const flushBucket = () => {
    if (bucket.length === 0) return;
    chunks.push({
      chunkIndex: chunks.length,
      start_time: bucket[0].start_time,
      end_time: bucket[bucket.length - 1].end_time,
      segments: bucket,
      formattedText: bucket
        .map((w) => `[${formatTimestampLabel(w.start_time)}-${formatTimestampLabel(w.end_time)}] (${w.start_time}-${w.end_time}s) ${w.text}`)
        .join('\n')
    });
    bucket = [];
    bucketChars = 0;
  };

  for (const win of compactWindows) {
    const lineCost = win.text.length + 34;
    if (
      bucket.length > 0 &&
      (bucketChars + lineCost > maxChunkChars || win.end_time - bucket[0].start_time > 1800)
    ) {
      flushBucket();
    }
    bucket.push(win);
    bucketChars += lineCost;
  }
  flushBucket();

  if (chunks.length <= maxChunks) {
    return chunks;
  }

  // Uniform timeline sampling preserves beginning, middle, and late sections on multi-hour videos.
  const sampled = [];
  for (let i = 0; i < maxChunks; i += 1) {
    const idx = Math.min(chunks.length - 1, Math.floor((i * (chunks.length - 1)) / (maxChunks - 1)));
    const chunk = chunks[idx];
    sampled.push({
      ...chunk,
      chunkIndex: sampled.length
    });
  }
  return sampled;
}

/**
 * Builds focused chunk analysis prompt for Topic Finder.
 */
function buildTopicFinderChunkPrompt({
  studyTopic,
  targetTopics,
  title,
  channelName,
  chunk,
  totalChunks,
  priorSummary,
  hasRealTimestamps
}) {
  const rangeStr = hasRealTimestamps
    ? `${formatTimestampLabel(chunk.start_time)} (${chunk.start_time}s) to ${formatTimestampLabel(chunk.end_time)} (${chunk.end_time}s)`
    : `Segment ${chunk.chunkIndex + 1} of ${totalChunks} (timestamps unavailable)`;

  return [
    'You are FocusGuard AI Topic Finder.',
    'Analyze ONLY the actual spoken transcript lines below to determine which requested subtopics are truly explained in this video chunk.',
    'Do NOT classify topics as Found simply because they appear in the video title or channel name.',
    'Return ONLY valid JSON matching the requested schema.',
    '',
    `Primary Study Topic: ${studyTopic}`,
    'Requested Topics to Check:',
    ...targetTopics.map((topic, idx) => `${idx + 1}. ${topic}`),
    `Video Title (reference only — verify against transcript!): ${title || 'Unknown'}`,
    `Channel: ${channelName || 'Unknown'}`,
    `Chunk Window: Chunk ${chunk.chunkIndex + 1} of ${totalChunks} · ${rangeStr}`,
    priorSummary ? `Previous Chunk Context: ${priorSummary}` : 'Previous Chunk Context: Beginning of transcript',
    '',
    'Rules for each topic in topic_results (MUST include one entry per requested topic above):',
    '- status: "Found" only if actually explained or taught here; "Not Found" if absent or unrelated.',
    '- depth: "Detailed" (step-by-step / worked examples / thorough), "Moderate" (core idea explained but missing depth), "Brief" (passing mention only), or "Not Found".',
    '- evidence: short factual sentence grounded ONLY in this transcript chunk (empty string "" if Not Found). Never invent facts or claim absent topics are taught.',
    '- occurrences: extract exact integer second intervals [start_time, end_time] within this chunk ONLY where this topic begins and ends. Support MULTIPLE separate occurrences if discussed more than once in this chunk! Set [] if Not Found or if timestamps are unavailable.',
    '- useful_time_ratio: decimal 0.0 to 1.0 estimating how much of this chunk teaches the requested topics.',
    '',
    'Transcript Lines:',
    chunk.formattedText
  ].join('\n');
}

/**
 * Maps any model-returned topic string back to its canonical requested target topic.
 */
function matchTargetTopic(returnedTopic, targetTopics) {
  const cleaned = String(returnedTopic || '').trim().toLowerCase();
  if (!cleaned) return null;

  for (const target of targetTopics) {
    if (target.toLowerCase() === cleaned) return target;
  }
  for (const target of targetTopics) {
    const tLow = target.toLowerCase();
    if (cleaned.includes(tLow) || tLow.includes(cleaned)) return target;
  }
  return null;
}

/**
 * Validates and clamps chunk AI JSON response strictly against chunk boundaries.
 */
export function parseAndValidateTopicChunk(rawObject, chunk, targetTopics, hasRealTimestamps, totalDuration) {
  if (!rawObject || typeof rawObject !== 'object' || Array.isArray(rawObject)) {
    throw Object.assign(new Error('Topic Finder chunk output was not a JSON object.'), {
      code: 'INVALID_AI_RESPONSE'
    });
  }

  const minBound = Math.max(0, chunk.start_time - 5);
  const maxCeiling = totalDuration > 0 ? Math.min(totalDuration, chunk.end_time + 5) : chunk.end_time + 5;
  const maxBound = Math.max(minBound + 1, maxCeiling);

  const byTopic = new Map();
  for (const topic of targetTopics) {
    byTopic.set(topic, {
      topic,
      status: 'Not Found',
      depth: 'Not Found',
      evidence: '',
      occurrences: []
    });
  }

  const rawResults = Array.isArray(rawObject.topic_results) ? rawObject.topic_results : [];
  for (const item of rawResults) {
    if (!item || typeof item !== 'object') continue;
    const matched = matchTargetTopic(item.topic, targetTopics);
    if (!matched) continue;

    const rawDepth = typeof item.depth === 'string' ? item.depth.trim() : 'Not Found';
    const validDepth = Object.hasOwn(TOPIC_DEPTH_RANK, rawDepth) ? rawDepth : 'Not Found';
    const status = validDepth === 'Not Found' || item.status === 'Not Found' ? 'Not Found' : 'Found';
    const effectiveDepth = status === 'Not Found' ? 'Not Found' : validDepth;
    const evidence =
      status === 'Not Found' || typeof item.evidence !== 'string'
        ? ''
        : item.evidence.replace(/\s+/g, ' ').trim().slice(0, 220);

    const occurrences = [];
    if (hasRealTimestamps && status === 'Found' && Array.isArray(item.occurrences)) {
      for (const occ of item.occurrences) {
        if (!occ || typeof occ !== 'object') continue;
        const rawStart = Number(occ.start_time);
        const rawEnd = Number(occ.end_time);
        if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;

        const startSec = Math.max(chunk.start_time, Math.min(maxBound - 1, Math.floor(rawStart)));
        const endSec = Math.max(startSec + 1, Math.min(maxBound, Math.floor(rawEnd)));
        if (startSec < minBound - 10 || rawStart > maxBound + 120) {
          // Reject blatantly fabricated timestamps far outside this transcript chunk.
          continue;
        }
        occurrences.push({
          start_time: Math.max(0, startSec),
          end_time: Math.max(startSec + 1, endSec),
          explanation:
            typeof occ.explanation === 'string' && occ.explanation.trim()
              ? occ.explanation.replace(/\s+/g, ' ').trim().slice(0, 180)
              : evidence || `Explains ${matched}`
        });
        if (occurrences.length >= 8) break;
      }
    }

    const existing = byTopic.get(matched);
    if (TOPIC_DEPTH_RANK[effectiveDepth] > TOPIC_DEPTH_RANK[existing.depth]) {
      existing.depth = effectiveDepth;
      existing.status = status;
      existing.evidence = evidence || existing.evidence;
    } else if (status === 'Found' && !existing.evidence && evidence) {
      existing.evidence = evidence;
    }
    if (occurrences.length > 0) {
      existing.occurrences.push(...occurrences);
    }
  }

  const rawRatio = Number(rawObject.useful_time_ratio);
  const usefulTimeRatio = Number.isFinite(rawRatio)
    ? Math.max(0, Math.min(1, rawRatio))
    : 0;

  return {
    topicResults: Array.from(byTopic.values()),
    chunkSummary:
      typeof rawObject.chunk_summary === 'string' ? rawObject.chunk_summary.trim().slice(0, 260) : '',
    mainConcepts: Array.isArray(rawObject.main_concepts_in_chunk)
      ? rawObject.main_concepts_in_chunk.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 8)
      : [],
    unrelatedTopics: Array.isArray(rawObject.unrelated_topics)
      ? rawObject.unrelated_topics.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 8)
      : [],
    usefulTimeRatio,
    chunkDuration: Math.max(1, chunk.end_time - chunk.start_time)
  };
}

/**
 * Merges consecutive occurrences of the SAME topic only when separated by <= 20s,
 * preserving distinct re-appearances of a topic separated by other material.
 */
function mergeCloseOccurrences(occurrences, maxDuration) {
  if (!Array.isArray(occurrences) || occurrences.length === 0) return [];
  const sorted = [...occurrences].sort((a, b) => a.start_time - b.start_time);
  const merged = [];

  for (const item of sorted) {
    const startSec = Math.max(0, Math.floor(item.start_time));
    const endSec = maxDuration > 0 ? Math.min(maxDuration, Math.floor(item.end_time)) : Math.floor(item.end_time);
    if (endSec <= startSec) continue;

    const prev = merged[merged.length - 1];
    if (prev && startSec <= prev.end_time + 20) {
      prev.end_time = Math.max(prev.end_time, endSec);
      if (item.explanation && item.explanation.length > prev.explanation.length) {
        prev.explanation = item.explanation;
      }
    } else {
      merged.push({
        start_time: startSec,
        end_time: endSec,
        explanation: item.explanation || ''
      });
    }
  }
  return merged;
}

/**
 * Computes union seconds covered by timestamp intervals without double-counting overlaps.
 */
function computeCoveredSeconds(intervals) {
  if (!Array.isArray(intervals) || intervals.length === 0) return 0;
  const sorted = [...intervals].sort((a, b) => a.start_time - b.start_time);
  let total = 0;
  let curStart = sorted[0].start_time;
  let curEnd = sorted[0].end_time;

  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].start_time <= curEnd) {
      curEnd = Math.max(curEnd, sorted[i].end_time);
    } else {
      total += Math.max(0, curEnd - curStart);
      curStart = sorted[i].start_time;
      curEnd = sorted[i].end_time;
    }
  }
  total += Math.max(0, curEnd - curStart);
  return total;
}

/**
 * Aggregates per-chunk Topic Finder outputs into the final structured report,
 * Worth-Watching Score, tier recommendation, multi-occurrence timestamps, and Study Summary.
 */
export function aggregateTopicFinderReport(input, chunkOutcomes, totalChunks, timestampsApproximate) {
  const topicStateMap = new Map();
  for (const topic of input.targetTopics) {
    topicStateMap.set(topic, {
      topic,
      status: 'Not Found',
      depth: 'Not Found',
      evidenceParts: [],
      rawOccurrences: []
    });
  }

  const mainConceptSet = new Set();
  const unrelatedSet = new Set();
  const chunkSummaries = [];
  let weightedUsefulSum = 0;
  let totalChunkDur = 0;

  for (const chunkRes of chunkOutcomes) {
    weightedUsefulSum += chunkRes.usefulTimeRatio * chunkRes.chunkDuration;
    totalChunkDur += chunkRes.chunkDuration;
    if (chunkRes.chunkSummary) chunkSummaries.push(chunkRes.chunkSummary);
    for (const c of chunkRes.mainConcepts) mainConceptSet.add(c);
    for (const u of chunkRes.unrelatedTopics) unrelatedSet.add(u);

    for (const tr of chunkRes.topicResults) {
      const target = topicStateMap.get(tr.topic);
      if (!target) continue;
      if (TOPIC_DEPTH_RANK[tr.depth] > TOPIC_DEPTH_RANK[target.depth]) {
        target.depth = tr.depth;
        target.status = tr.status;
      }
      if (tr.evidence && !target.evidenceParts.includes(tr.evidence)) {
        target.evidenceParts.push(tr.evidence);
      }
      if (tr.occurrences.length > 0) {
        target.rawOccurrences.push(...tr.occurrences);
      }
    }
  }

  const topics = [];
  const relevantSections = [];
  const missingTopics = [];
  const coveredTopics = [];

  for (const state of topicStateMap.values()) {
    const mergedTimestamps = input.hasRealTimestamps
      ? mergeCloseOccurrences(state.rawOccurrences, input.durationSeconds)
      : [];

    // Guard against ungrounded Found claims when real timestamps exist but nothing matched on timeline.
    let finalStatus = state.status;
    let finalDepth = state.depth;
    if (input.hasRealTimestamps && finalStatus === 'Found' && mergedTimestamps.length === 0) {
      finalStatus = 'Not Found';
      finalDepth = 'Not Found';
    }

    const evidence =
      finalStatus === 'Not Found'
        ? ''
        : (state.evidenceParts[0] || `Transcript discusses ${state.topic}.`).slice(0, 220);

    topics.push({
      topic: state.topic,
      status: finalStatus,
      depth: finalDepth,
      evidence,
      timestamps: mergedTimestamps.map((ts) => ({
        start_time: ts.start_time,
        end_time: ts.end_time
      }))
    });

    if (finalStatus === 'Not Found') {
      missingTopics.push(state.topic);
    } else {
      coveredTopics.push({ topic: state.topic, depth: finalDepth });
      for (const ts of mergedTimestamps) {
        relevantSections.push({
          topic: state.topic,
          depth: finalDepth,
          start_time: ts.start_time,
          end_time: ts.end_time,
          explanation: ts.explanation || evidence
        });
      }
    }
  }

  relevantSections.sort((a, b) => a.start_time - b.start_time || a.topic.localeCompare(b.topic));

  const avgDepthWeight =
    topics.reduce((acc, t) => acc + (TOPIC_DEPTH_WEIGHTS[t.depth] ?? 0), 0) /
    Math.max(1, topics.length);
  const coveredSeconds = computeCoveredSeconds(relevantSections);
  const effectiveDur = Math.max(input.durationSeconds, totalChunkDur, 1);
  const coveredRatio = Math.min(1, coveredSeconds / effectiveDur);
  const aiUsefulRatio = totalChunkDur > 0 ? weightedUsefulSum / totalChunkDur : 0;
  const densityRatio = Math.max(coveredRatio, aiUsefulRatio * 0.85);

  let relevanceScore = 0;
  if (coveredTopics.length > 0) {
    const rawScore = avgDepthWeight * 75 + Math.min(1, densityRatio / 0.55) * 25;
    relevanceScore = Math.round(Math.max(5, Math.min(100, rawScore)));
    // If multi-topic check has missing requested topics, keep out of 80+ "thoroughly covers all topics".
    if (missingTopics.length > 0 && topics.length > 1) {
      relevanceScore = Math.min(input.thresholds.highlyRecommendedMinScore - 1, relevanceScore);
    }
  }

  let recommendation = 'Not Recommended';
  let recommendationTier = 'not_recommended';
  if (relevanceScore >= input.thresholds.highlyRecommendedMinScore) {
    recommendation = 'Highly Recommended';
    recommendationTier = 'highly_recommended';
  } else if (relevanceScore >= input.thresholds.partiallyUsefulMinScore) {
    recommendation = 'Partially Useful';
    recommendationTier = 'partially_useful';
  }

  const recommendedTimestamps = relevantSections
    .slice(0, 12)
    .map(
      (sec) =>
        `${formatTimestampLabel(sec.start_time)} – ${formatTimestampLabel(sec.end_time)} (${sec.topic})`
    );

  const mainConcepts = Array.from(mainConceptSet).slice(0, 8);
  const unrelatedTopics = Array.from(unrelatedSet)
    .filter((u) => !input.targetTopics.some((t) => t.toLowerCase() === u.toLowerCase()))
    .slice(0, 6);

  let reason = '';
  let sufficiencyVerdict = '';
  if (coveredTopics.length === 0) {
    reason =
      unrelatedTopics.length > 0
        ? `Transcript primarily discusses ${unrelatedTopics.slice(0, 2).join(', ')} rather than ${input.studyTopic}.`
        : `Spoken transcript does not meaningfully explain ${input.targetTopics.join(', ')}.`;
    sufficiencyVerdict =
      'Not sufficient — the spoken transcript does not meaningfully explain your requested topics.';
  } else if (missingTopics.length === 0 && recommendationTier === 'highly_recommended') {
    reason = `Explains ${coveredTopics.map((c) => c.topic).join(', ')} thoroughly across the transcript.`;
    sufficiencyVerdict =
      'Sufficient for your requested topics — watch the highlighted sections to focus cleanly.';
  } else if (missingTopics.length > 0) {
    reason = `Covers ${coveredTopics.map((c) => c.topic).join(', ')}, while ${missingTopics.join(', ')} ${missingTopics.length === 1 ? 'was' : 'were'} not found in the transcript.`;
    sufficiencyVerdict = `Partially sufficient — jump to the covered timestamps and use another source for: ${missingTopics.join(', ')}.`;
  } else {
    reason = `Covers ${coveredTopics.map((c) => `${c.topic} (${c.depth})`).join(', ')} in targeted portions of the video.`;
    sufficiencyVerdict =
      'Partially sufficient — jump directly to the relevant timestamps rather than watching the full video.';
  }

  const summaryParts = [];
  if (chunkSummaries.length > 0) {
    summaryParts.push(chunkSummaries.slice(0, 2).join(' '));
  } else {
    summaryParts.push(reason);
  }
  if (mainConcepts.length > 0) {
    summaryParts.push(`Main concepts discussed: ${mainConcepts.join(', ')}.`);
  }
  if (missingTopics.length > 0) {
    summaryParts.push(`Missing requested topics: ${missingTopics.join(', ')}.`);
  }
  if (recommendedTimestamps.length > 0) {
    summaryParts.push(`Recommended sections: ${recommendedTimestamps.slice(0, 4).join('; ')}.`);
  }
  summaryParts.push(sufficiencyVerdict);

  const noteParts = [
    'Score reflects spoken-transcript usefulness for the requested topics only, not visual-only slides or overall video quality.'
  ];
  if (timestampsApproximate) {
    noteParts.push('Timestamps are approximate due to coarse or un-timed caption segments.');
  }

  return {
    status: 'ANALYZED',
    study_topic: input.studyTopic,
    requested_subtopics: input.targetTopics,
    relevance_score: relevanceScore,
    recommendation,
    recommendation_tier: recommendationTier,
    reason: reason.slice(0, 260),
    topics,
    relevant_sections: relevantSections,
    missing_topics: missingTopics,
    recommended_timestamps: recommendedTimestamps,
    main_concepts: mainConcepts,
    unrelated_topics: unrelatedTopics,
    summary: summaryParts.join(' ').slice(0, 900),
    sufficiency_verdict: sufficiencyVerdict,
    timestamps_approximate: timestampsApproximate,
    has_real_timestamps: input.hasRealTimestamps,
    transcript_source: input.transcriptSource,
    chunk_count: totalChunks,
    duration_seconds: effectiveDur,
    provider: input.provider,
    thresholds: input.thresholds,
    evaluation_note: noteParts.join(' ')
  };
}

/**
 * Invokes Gemini 2.5 Flash for one structured Topic Finder chunk.
 */
async function callGeminiTopicChunk(promptText, chunkTimeoutMs, options) {
  const apiKey = (options.apiKey ?? process.env.GEMINI_API_KEY ?? '').trim();
  const model = (options.model ?? process.env.GEMINI_MODEL ?? 'gemini-2.5-flash').trim();
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  if (!apiKey || apiKey === 'YOUR_GEMINI_API_KEY_HERE') {
    return {
      ok: false,
      statusCode: 503,
      code: 'GEMINI_NOT_CONFIGURED',
      error: 'GEMINI_API_KEY is not configured on the backend server.'
    };
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), chunkTimeoutMs);

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: promptText }] }],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 1600,
          responseMimeType: 'application/json',
          responseSchema: TOPIC_FINDER_CHUNK_SCHEMA
        }
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      return {
        ok: false,
        statusCode: response.status === 429 ? 429 : 502,
        code: 'UPSTREAM_ERROR',
        error: `Gemini API returned HTTP ${response.status} during Topic Finder analysis.`
      };
    }

    const rawJson = await response.json();
    const parts = rawJson?.candidates?.[0]?.content?.parts;
    const rawText = Array.isArray(parts)
      ? parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('\n').trim()
      : '';
    if (!rawText) {
      return {
        ok: false,
        statusCode: 502,
        code: 'INVALID_AI_RESPONSE',
        error: 'Gemini returned an empty Topic Finder response.'
      };
    }

    const stripped = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const parsed = JSON.parse(stripped);
    return { ok: true, model, data: parsed };
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return {
      ok: false,
      statusCode: isTimeout ? 504 : 502,
      code: isTimeout ? 'TIMEOUT' : 'UPSTREAM_ERROR',
      error: isTimeout
        ? `Gemini Topic Finder timed out after ${chunkTimeoutMs}ms.`
        : (err?.message || 'Failed while querying Gemini Topic Finder.')
    };
  } finally {
    clearTimeout(timerId);
  }
}

function toLowercaseJsonSchema(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(toLowercaseJsonSchema);
  const out = {};
  for (const [key, val] of Object.entries(node)) {
    out[key] = key === 'type' && typeof val === 'string' ? val.toLowerCase() : toLowercaseJsonSchema(val);
  }
  return out;
}

const OLLAMA_TOPIC_FINDER_SCHEMA = toLowercaseJsonSchema(TOPIC_FINDER_CHUNK_SCHEMA);

/**
 * Invokes local Ollama /api/chat with `think: false`, structured schema fallback,
 * and one automatic JSON format retry for Qwen 3.5:4B.
 */
async function callOllamaTopicChunk(promptText, ollamaConfig, timeoutMs, options) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const endpoint = `${ollamaConfig.endpoint}/api/chat`;
  const model = ollamaConfig.model || DEFAULT_OLLAMA_MODEL;

  const attemptChat = async (prompt, formatValue) => {
    const controller = new AbortController();
    const timerId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: false,
          think: false,
          format: formatValue,
          messages: [
            {
              role: 'system',
              content:
                'You output ONLY compact JSON matching the requested schema. No markdown fences or commentary.'
            },
            { role: 'user', content: prompt }
          ],
          options: {
            temperature: ollamaConfig.temperature ?? 0.1,
            num_ctx: ollamaConfig.numCtx ?? 4096,
            num_predict: Math.max(768, ollamaConfig.numPredict ?? 768)
          }
        }),
        signal: controller.signal
      });
      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        return {
          ok: false,
          upstreamStatus: response.status,
          statusCode: response.status === 404 ? 404 : 502,
          error: `Ollama HTTP ${response.status}${bodyText ? `: ${bodyText.slice(0, 140)}` : ''}`
        };
      }
      const data = await response.json();
      const content = data?.message?.content || '';
      const stripped = content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
      const jsonMatch = stripped.match(/\{[\s\S]*\}/);
      return {
        ok: true,
        parsed: JSON.parse(jsonMatch ? jsonMatch[0] : stripped)
      };
    } catch (err) {
      const isTimeout = err?.name === 'AbortError';
      return {
        ok: false,
        statusCode: isTimeout ? 504 : 502,
        isParseError: err instanceof SyntaxError,
        error: isTimeout ? `Ollama timed out after ${timeoutMs}ms.` : (err?.message || 'Ollama request failed.')
      };
    } finally {
      clearTimeout(timerId);
    }
  };

  let res = await attemptChat(promptText, OLLAMA_TOPIC_FINDER_SCHEMA);
  if (!res.ok && (res.upstreamStatus === 400 || res.upstreamStatus === 422 || res.isParseError)) {
    res = await attemptChat(
      `${promptText}\n\nIMPORTANT: Reply with STRICT JSON object only.`,
      'json'
    );
  }
  if (!res.ok) {
    return {
      ok: false,
      statusCode: res.statusCode || 502,
      code: res.statusCode === 504 ? 'TIMEOUT' : 'OLLAMA_ERROR',
      error: res.error
    };
  }
  return { ok: true, model, data: res.parsed };
}

/**
 * Runs the complete Topic Finder pipeline (transcript acquisition via yt-dlp when
 * needed, chunked semantic verification via Gemini or Ollama, multi-occurrence
 * timestamp extraction, Worth-Watching scoring, and Study Summary synthesis).
 */
export async function executeTopicFinderAnalysis(body, helpers, options = {}) {
  const validation = validateTopicFinderRequest(body, helpers, options);
  if (!validation.valid) {
    return {
      httpStatus: 400,
      payload: {
        ok: false,
        code: 'INVALID_REQUEST',
        error: validation.error
      }
    };
  }

  const input = validation.data;

  if (input.segments.length === 0 && input.allowBackendExtraction && input.videoId && !input.transcriptUnavailable) {
    const fetcher = options.transcriptFetcher || helpers.fetchTranscriptViaYtDlp;
    const extracted = await fetcher(input.videoId, options);
    if (extracted?.status === 'AVAILABLE' && Array.isArray(extracted.segments) && extracted.segments.length > 0) {
      input.segments = helpers.normalizeTranscriptSegments(extracted.segments, input.durationSeconds || null);
      input.hasRealTimestamps = extracted.hasRealTimestamps !== false;
      input.transcriptSource = extracted.transcriptSource || 'yt-dlp';
      const maxEnd = input.segments.length > 0 ? input.segments[input.segments.length - 1].end_time : 0;
      input.durationSeconds = Math.max(input.durationSeconds || 0, maxEnd);
      input.transcriptUnavailable = input.segments.length === 0;
    } else {
      input.transcriptUnavailable = true;
    }
  }

  if (input.transcriptUnavailable || input.segments.length === 0) {
    return {
      httpStatus: 200,
      payload: {
        ok: true,
        source: 'transcript-unavailable',
        provider: input.provider,
        result: {
          status: 'TRANSCRIPT_UNAVAILABLE',
          study_topic: input.studyTopic,
          requested_subtopics: input.targetTopics,
          relevance_score: 0,
          recommendation: 'Not Recommended',
          recommendation_tier: 'unavailable',
          reason: TRANSCRIPT_UNAVAILABLE_MESSAGE,
          summary: TRANSCRIPT_UNAVAILABLE_MESSAGE,
          topics: input.targetTopics.map((topic) => ({
            topic,
            status: 'Not Found',
            depth: 'Not Found',
            evidence: '',
            timestamps: []
          })),
          relevant_sections: [],
          missing_topics: [...input.targetTopics],
          recommended_timestamps: [],
          main_concepts: [],
          unrelated_topics: [],
          sufficiency_verdict: TRANSCRIPT_UNAVAILABLE_MESSAGE,
          timestamps_approximate: false,
          has_real_timestamps: false,
          transcript_source: 'none',
          chunk_count: 0,
          duration_seconds: input.durationSeconds,
          provider: input.provider,
          thresholds: input.thresholds,
          evaluation_note:
            'Score reflects spoken-transcript usefulness for requested topics. You can paste a manual transcript below to analyze offline content.'
        }
      }
    };
  }

  const timestampsApproximate = detectApproximateTimestamps(
    input.segments,
    input.durationSeconds,
    input.hasRealTimestamps,
    input.transcriptSource
  );
  const compactWindows = groupTranscriptWindows(input.segments);
  const chunks = buildTopicFinderChunks(compactWindows, input.provider);

  const chunkTimeoutMs =
    Number(options.chunkTimeoutMs ?? options.timeoutMs) ||
    (input.provider === 'ollama' ? 45000 : 22000);
  const totalTimeoutMs =
    Number(options.totalTimeoutMs) ||
    (input.provider === 'ollama' ? 180000 : 95000);

  const startedAt = Date.now();
  const chunkOutcomes = [];
  let priorSummary = '';
  let usedModel = input.provider === 'ollama' ? input.ollamaConfig.model : 'gemini-2.5-flash';

  for (const chunk of chunks) {
    const remainingMs = totalTimeoutMs - (Date.now() - startedAt);
    if (remainingMs <= 800) {
      return {
        httpStatus: 504,
        payload: {
          ok: false,
          provider: input.provider,
          code: 'TOTAL_TIMEOUT',
          error: `Topic Finder exceeded time budget (${totalTimeoutMs}ms). Please retry.`
        }
      };
    }

    const promptText = buildTopicFinderChunkPrompt({
      studyTopic: input.studyTopic,
      targetTopics: input.targetTopics,
      title: input.title,
      channelName: input.channelName,
      chunk,
      totalChunks: chunks.length,
      priorSummary,
      hasRealTimestamps: input.hasRealTimestamps
    });

    const effectiveTimeout = Math.min(chunkTimeoutMs, remainingMs);
    const outcome =
      input.provider === 'ollama'
        ? await callOllamaTopicChunk(promptText, input.ollamaConfig, effectiveTimeout, options)
        : await callGeminiTopicChunk(promptText, effectiveTimeout, options);

    if (!outcome.ok) {
      return {
        httpStatus: outcome.statusCode || 502,
        payload: {
          ok: false,
          provider: input.provider,
          code: outcome.code || 'PROVIDER_ERROR',
          error: outcome.error || 'AI Topic Finder failed. Please retry.'
        }
      };
    }

    usedModel = outcome.model || usedModel;
    const validatedChunk = parseAndValidateTopicChunk(
      outcome.data,
      chunk,
      input.targetTopics,
      input.hasRealTimestamps,
      input.durationSeconds
    );
    chunkOutcomes.push(validatedChunk);
    priorSummary = validatedChunk.chunkSummary;
  }

  const report = aggregateTopicFinderReport(
    input,
    chunkOutcomes,
    chunks.length,
    timestampsApproximate
  );

  return {
    httpStatus: 200,
    payload: {
      ok: true,
      provider: input.provider,
      source: input.provider === 'ollama' ? 'ollama-topic-finder' : 'gemini-topic-finder',
      model: usedModel,
      result: report
    }
  };
}
