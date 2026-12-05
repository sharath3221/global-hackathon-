/**
 * FocusGuard Background Service Worker (Manifest V3)
 *
 * Manages persistent Study Mode state and local session statistics in
 * chrome.storage.local, schedules timer completion via chrome.alarms using
 * persistent timestamps (supporting Pause & Resume), runs context-aware local
 * rules before delegating uncertain videos to the FocusGuard Express/Gemini
 * backend, and coordinates state with the popup and YouTube content scripts.
 */

const STORAGE_KEY = 'focusGuardState';
const STATS_STORAGE_KEY = 'focusGuardStats';
const CACHE_STORAGE_KEY = 'focusGuardAiCache';
const TRANSCRIPT_CACHE_KEY = 'focusGuardTranscriptCache';
const LATEST_ANALYSIS_KEY = 'focusGuardLatestAnalysis';
const SESSION_ALARM_NAME = 'focusguard-session-end';
const BACKEND_CLASSIFY_URL = 'http://127.0.0.1:3001/api/classify';
const BACKEND_TRANSCRIPT_URL = 'http://127.0.0.1:3001/api/transcript';
const BACKEND_ANALYZE_TRANSCRIPT_URL = 'http://127.0.0.1:3001/api/analyze-transcript';
const BACKEND_PROVIDER_STATUS_URL = 'http://127.0.0.1:3001/api/providers/status';
const BACKEND_PROVIDER_TEST_URL = 'http://127.0.0.1:3001/api/providers/test';
const BACKEND_TIMEOUT_MS = 9500;
const OLLAMA_CLASSIFY_TIMEOUT_MS = 28000;
const TRANSCRIPT_BACKEND_TIMEOUT_MS = 30000;
const OLLAMA_TRANSCRIPT_TIMEOUT_MS = 95000;
const AI_CACHE_TTL_MS = 15 * 60 * 1000;
const TRANSCRIPT_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_AI_CACHE_ENTRIES = 50;
const MAX_TRANSCRIPT_CACHE_ENTRIES = 25;
const VALID_DURATIONS = new Set([25, 45, 60]);
const VALID_AI_PROVIDERS = new Set(['gemini', 'ollama']);
const MAX_TOPIC_LENGTH = 120;
const MAX_CUSTOM_CHANNELS = 20;
const DEFAULT_TRANSCRIPT_THRESHOLDS = Object.freeze({
  allowMinScore: 70,
  blockMaxScore: 25,
  minConfidence: 0.6
});
const DEFAULT_OLLAMA_CONFIG = Object.freeze({
  endpoint: 'http://localhost:11434',
  model: 'qwen3.5:4b',
  temperature: 0.1,
  numCtx: 4096,
  numPredict: 512
});
const YOUTUBE_URL_PATTERNS = [
  'https://www.youtube.com/*',
  'https://m.youtube.com/*'
];

const DEFAULT_STATE = Object.freeze({
  studyModeEnabled: false,
  studyTopic: '',
  durationMinutes: 25,
  sessionStatus: 'idle', // 'idle' | 'active' | 'paused' | 'completed'
  sessionStartedAt: null,
  sessionEndsAt: null,
  pausedRemainingMs: null,
  elapsedActiveMs: 0,
  lastResumedAt: null,
  customTrustedChannels: [],
  transcriptThresholds: DEFAULT_TRANSCRIPT_THRESHOLDS,
  aiProvider: 'gemini',
  ollamaConfig: DEFAULT_OLLAMA_CONFIG,
  requestedSubtopics: [],
  topicFinderThresholds: {
    highlyRecommendedMinScore: 80,
    partiallyUsefulMinScore: 50
  },
  lastActiveVideo: null
});

const DEFAULT_STATS = Object.freeze({
  videosChecked: 0,
  relevantAllowed: 0,
  distractingBlocked: 0,
  manuallyAllowed: 0,
  focusDurationMs: 0
});

const TOPIC_STOP_WORDS = new Set([
  'a', 'an', 'and', 'as', 'at', 'basics', 'beginner', 'beginners', 'by',
  'course', 'for', 'from', 'guide', 'how', 'in', 'into', 'intro',
  'introduction', 'learn', 'learning', 'lecture', 'lectures', 'of', 'on',
  'or', 'part', 'study', 'studying', 'the', 'to', 'tutorial', 'tutorials',
  'with'
]);

const DEFAULT_TRUSTED_CHANNELS = [
  'khan academy',
  'nptel',
  'freecodecamp',
  'mit opencourseware',
  'stanford online',
  'cs50',
  '3blue1brown',
  'abdul bari',
  'statquest',
  'crashcourse',
  'ted-ed',
  'numberphile',
  'computerphile'
];

const EDUCATIONAL_KEYWORDS = [
  'lecture', 'tutorial', 'course', 'explained', 'fundamentals', 'lesson',
  'walkthrough', 'exam prep', 'problem solving', 'algorithm', 'theorem',
  'proof', 'documentation', 'study with me', 'bootcamp', 'workshop',
  'crash course', 'full course', 'university', 'programming', 'coding',
  'mathematics', 'science', 'engineering'
];

// Multi-word patterns that strongly indicate non-study entertainment on their own.
const HIGH_CONFIDENCE_DISTRACTION_PHRASES = [
  'try not to laugh',
  '24 hour prank',
  'prank gone wrong',
  'funny pranks',
  'prank challenge',
  'day in my life',
  'twitch highlights',
  'stream highlights',
  'official music video',
  'diss track',
  'funny moments',
  'fails compilation',
  'mukbang',
  'asmr eating',
  'roblox gameplay',
  'minecraft gameplay',
  'gaming entertainment',
  'random vlog',
  'daily vlog',
  'mr beast'
];

// Contextual signals that require corroboration and zero educational/topic match
// before blocking locally so educational videos are not falsely blocked.
const CONTEXTUAL_DISTRACTION_SIGNALS = [
  'prank', 'pranks', 'meme', 'memes', 'shitpost', 'gameplay', 'playthrough',
  "let's play", 'speedrun', 'vlog', 'vlogs', 'unboxing', 'haul', 'roast',
  'gossip', 'drama', 'standup comedy', 'comedy sketch', 'reacts to',
  'compilation', 'funny', 'challenge', 'entertainment'
];

/**
 * Normalizes custom trusted channel names.
 * @param {unknown} rawChannels
 */
function normalizeTrustedChannels(rawChannels) {
  if (!Array.isArray(rawChannels)) return [];
  const seen = new Set();
  const normalized = [];

  for (const item of rawChannels) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim().slice(0, 80);
    const key = cleaned.toLowerCase();
    if (!cleaned || seen.has(key)) continue;
    seen.add(key);
    normalized.push(cleaned);
    if (normalized.length >= MAX_CUSTOM_CHANNELS) break;
  }

  return normalized;
}

/**
 * Normalizes configurable transcript relevance thresholds within safe boundaries.
 * @param {unknown} rawThresholds
 */
function normalizeTranscriptThresholds(rawThresholds) {
  const src = rawThresholds && typeof rawThresholds === 'object' && !Array.isArray(rawThresholds)
    ? rawThresholds
    : {};

  const rawAllow = Number(src.allowMinScore);
  const rawBlock = Number(src.blockMaxScore);
  const rawConf = Number(src.minConfidence);

  const allowMinScore = Number.isFinite(rawAllow)
    ? Math.round(Math.min(95, Math.max(40, rawAllow)))
    : DEFAULT_TRANSCRIPT_THRESHOLDS.allowMinScore;

  let blockMaxScore = Number.isFinite(rawBlock)
    ? Math.round(Math.min(70, Math.max(0, rawBlock)))
    : DEFAULT_TRANSCRIPT_THRESHOLDS.blockMaxScore;

  if (blockMaxScore >= allowMinScore) {
    blockMaxScore = Math.max(0, allowMinScore - 10);
  }

  const minConfidence = Number.isFinite(rawConf)
    ? Math.round(Math.min(0.95, Math.max(0.2, rawConf)) * 100) / 100
    : DEFAULT_TRANSCRIPT_THRESHOLDS.minConfidence;

  return {
    allowMinScore,
    blockMaxScore,
    minConfidence
  };
}

function normalizeOllamaConfig(rawConfig) {
  const src = rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig)
    ? rawConfig
    : {};

  let endpoint = DEFAULT_OLLAMA_CONFIG.endpoint;
  if (typeof src.endpoint === 'string' && src.endpoint.trim()) {
    try {
      const parsed = new URL(src.endpoint.trim());
      if (parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname.toLowerCase())) {
        endpoint = parsed.origin;
      }
    } catch (_err) {
      endpoint = DEFAULT_OLLAMA_CONFIG.endpoint;
    }
  }

  const model = typeof src.model === 'string' && src.model.trim()
    ? src.model.trim().slice(0, 80)
    : DEFAULT_OLLAMA_CONFIG.model;

  const rawTemp = Number(src.temperature);
  const temperature = Number.isFinite(rawTemp)
    ? Math.round(Math.min(0.7, Math.max(0, rawTemp)) * 100) / 100
    : DEFAULT_OLLAMA_CONFIG.temperature;

  const rawCtx = Number(src.numCtx);
  const numCtx = Number.isFinite(rawCtx)
    ? Math.round(Math.min(32768, Math.max(2048, rawCtx)))
    : DEFAULT_OLLAMA_CONFIG.numCtx;

  const rawPredict = Number(src.numPredict);
  const numPredict = Number.isFinite(rawPredict)
    ? Math.round(Math.min(2048, Math.max(128, rawPredict)))
    : DEFAULT_OLLAMA_CONFIG.numPredict;

  return { endpoint, model, temperature, numCtx, numPredict };
}

const BACKEND_TOPIC_FINDER_URL = 'http://127.0.0.1:3001/api/topic-finder';
const TOPIC_FINDER_CACHE_KEY = 'focusGuardTopicFinderCache';
const LATEST_TOPIC_FINDER_KEY = 'focusGuardLatestTopicFinder';
const TOPIC_FINDER_MAX_SUBTOPICS = 12;

/**
 * Normalizes a student's requested subtopics into a clean deduplicated list.
 * @param {unknown} rawSubtopics
 */
function normalizeRequestedSubtopics(rawSubtopics) {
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
    if (normalized.length >= TOPIC_FINDER_MAX_SUBTOPICS) break;
  }
  return normalized;
}

/**
 * Normalizes configurable Worth-Watching score tier thresholds.
 * @param {unknown} rawThresholds
 */
function normalizeTopicFinderThresholds(rawThresholds) {
  const src = rawThresholds && typeof rawThresholds === 'object' ? rawThresholds : {};
  const rawHigh = Number(src.highlyRecommendedMinScore);
  const rawMid = Number(src.partiallyUsefulMinScore);
  const highlyRecommendedMinScore = Number.isFinite(rawHigh)
    ? Math.round(Math.min(95, Math.max(60, rawHigh)))
    : 80;
  let partiallyUsefulMinScore = Number.isFinite(rawMid)
    ? Math.round(Math.min(highlyRecommendedMinScore - 10, Math.max(25, rawMid)))
    : 50;
  if (partiallyUsefulMinScore >= highlyRecommendedMinScore) {
    partiallyUsefulMinScore = Math.max(25, highlyRecommendedMinScore - 15);
  }
  return { highlyRecommendedMinScore, partiallyUsefulMinScore };
}

/**
 * Normalizes any persisted state object against DEFAULT_STATE.
 * @param {Partial<typeof DEFAULT_STATE>} raw
 */
function normalizeState(raw) {
  const candidate = raw && typeof raw === 'object' ? raw : {};
  const duration = Number(candidate.durationMinutes);
  const validStatus = ['idle', 'active', 'paused', 'completed'].includes(candidate.sessionStatus)
    ? candidate.sessionStatus
    : 'idle';
  const rawProvider = typeof candidate.aiProvider === 'string' ? candidate.aiProvider.trim().toLowerCase() : 'gemini';

  return {
    studyModeEnabled: Boolean(candidate.studyModeEnabled),
    studyTopic: typeof candidate.studyTopic === 'string'
      ? candidate.studyTopic.slice(0, MAX_TOPIC_LENGTH)
      : '',
    durationMinutes: VALID_DURATIONS.has(duration) ? duration : DEFAULT_STATE.durationMinutes,
    sessionStatus: validStatus,
    sessionStartedAt: typeof candidate.sessionStartedAt === 'number' ? candidate.sessionStartedAt : null,
    sessionEndsAt: typeof candidate.sessionEndsAt === 'number' ? candidate.sessionEndsAt : null,
    pausedRemainingMs: typeof candidate.pausedRemainingMs === 'number' ? Math.max(0, candidate.pausedRemainingMs) : null,
    elapsedActiveMs: typeof candidate.elapsedActiveMs === 'number' ? Math.max(0, candidate.elapsedActiveMs) : 0,
    lastResumedAt: typeof candidate.lastResumedAt === 'number' ? candidate.lastResumedAt : null,
    customTrustedChannels: normalizeTrustedChannels(candidate.customTrustedChannels),
    transcriptThresholds: normalizeTranscriptThresholds(candidate.transcriptThresholds),
    aiProvider: VALID_AI_PROVIDERS.has(rawProvider) ? rawProvider : 'gemini',
    ollamaConfig: normalizeOllamaConfig(candidate.ollamaConfig),
    requestedSubtopics: normalizeRequestedSubtopics(candidate.requestedSubtopics),
    topicFinderThresholds: normalizeTopicFinderThresholds(candidate.topicFinderThresholds),
    lastActiveVideo: candidate.lastActiveVideo && typeof candidate.lastActiveVideo === 'object'
      ? candidate.lastActiveVideo
      : null
  };
}

/**
 * Normalizes persisted session statistics against DEFAULT_STATS.
 * @param {Partial<typeof DEFAULT_STATS>} raw
 */
function normalizeStats(raw) {
  const candidate = raw && typeof raw === 'object' ? raw : {};
  const toNonNegInt = (val) => {
    const n = Number(val);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  };

  return {
    videosChecked: toNonNegInt(candidate.videosChecked),
    relevantAllowed: toNonNegInt(candidate.relevantAllowed),
    distractingBlocked: toNonNegInt(candidate.distractingBlocked),
    manuallyAllowed: toNonNegInt(candidate.manuallyAllowed),
    focusDurationMs: toNonNegInt(candidate.focusDurationMs)
  };
}

let stateMutationTail = Promise.resolve();

/**
 * Serializes read-modify-write storage operations so concurrent events never
 * overwrite each other with stale state or stats.
 * @template T
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 */
function enqueueStateMutation(task) {
  const previous = stateMutationTail;
  const next = (async () => {
    try {
      await previous;
    } catch (_err) {
      // Keep queue flowing even if an earlier task rejected.
    }
    return await task();
  })();
  stateMutationTail = next;
  return next;
}

async function readStats() {
  const stored = await chrome.storage.local.get(STATS_STORAGE_KEY);
  return normalizeStats(stored[STATS_STORAGE_KEY]);
}

async function persistStats(nextStats) {
  const normalized = normalizeStats(nextStats);
  await chrome.storage.local.set({ [STATS_STORAGE_KEY]: normalized });
  return normalized;
}

/**
 * Reads persisted state and reconciles an expired timer if the service worker
 * or browser woke up after sessionEndsAt.
 */
async function readReconciledState() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  let state = normalizeState(stored[STORAGE_KEY]);

  if (state.studyModeEnabled && state.sessionStatus === 'active' && state.sessionEndsAt && Date.now() >= state.sessionEndsAt) {
    state = await completeExpiredSession(state);
  }

  return state;
}

/**
 * Persists state to chrome.storage.local and refreshes the action badge.
 * @param {ReturnType<typeof normalizeState>} nextState
 */
async function persistState(nextState) {
  const normalized = normalizeState(nextState);
  await chrome.storage.local.set({ [STORAGE_KEY]: normalized });
  await updateActionBadge(normalized);
  return normalized;
}

/**
 * Updates the toolbar extension badge so learners can see Study Mode status at a glance.
 * @param {ReturnType<typeof normalizeState>} state
 */
async function updateActionBadge(state) {
  try {
    if (state.studyModeEnabled && state.sessionStatus === 'active') {
      await chrome.action.setBadgeText({ text: 'ON' });
      await chrome.action.setBadgeBackgroundColor({ color: '#6D5DF6' });
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({ color: '#FFFFFF' });
      }
    } else if (state.sessionStatus === 'paused') {
      await chrome.action.setBadgeText({ text: 'II' });
      await chrome.action.setBadgeBackgroundColor({ color: '#4E566B' });
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({ color: '#FFFFFF' });
      }
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch (err) {
    console.warn('[FocusGuard] Failed to update action badge:', err);
  }
}

/**
 * Sends updated Study Mode state to all open YouTube tabs.
 * @param {ReturnType<typeof normalizeState>} state
 */
async function broadcastStateToYouTubeTabs(state) {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: YOUTUBE_URL_PATTERNS });
  } catch (err) {
    console.warn('[FocusGuard] Unable to query YouTube tabs:', err);
    return;
  }

  await Promise.all(
    tabs.map(async (tab) => {
      if (typeof tab.id !== 'number') return;
      try {
        await chrome.tabs.sendMessage(tab.id, {
          type: 'STUDY_STATE_UPDATED',
          state
        });
      } catch (_firstErr) {
        try {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['content.js']
          });
          await chrome.tabs.sendMessage(tab.id, {
            type: 'STUDY_STATE_UPDATED',
            state
          });
        } catch (_retryErr) {
          // Tab may be discarded, navigating, or restricted; ignore safely.
        }
      }
    })
  );
}

/**
 * Adds elapsed focus milliseconds from the current active segment into stats cleanly.
 * @param {ReturnType<typeof normalizeState>} state
 * @param {number} endTimeMs
 */
async function commitActiveFocusSegment(state, endTimeMs) {
  if (state.sessionStatus !== 'active' || !state.lastResumedAt) {
    return 0;
  }
  const boundedEnd = state.sessionEndsAt ? Math.min(endTimeMs, state.sessionEndsAt) : endTimeMs;
  const segmentMs = Math.max(0, boundedEnd - state.lastResumedAt);
  if (segmentMs > 0) {
    const stats = await readStats();
    await persistStats({
      ...stats,
      focusDurationMs: stats.focusDurationMs + segmentMs
    });
  }
  return segmentMs;
}

/**
 * Starts a fresh Study Mode focus session using persistent timestamps and chrome.alarms.
 * @param {{ studyTopic?: string, durationMinutes?: number }} payload
 */
async function startFocusSession(payload = {}) {
  const current = await readReconciledState();
  const topicInput = typeof payload.studyTopic === 'string'
    ? payload.studyTopic.trim().slice(0, MAX_TOPIC_LENGTH)
    : current.studyTopic.trim();

  if (!topicInput) {
    return {
      ok: false,
      error: 'Please enter a study topic before starting Study Mode.'
    };
  }

  const requestedDuration = Number(payload.durationMinutes ?? current.durationMinutes);
  const durationMinutes = VALID_DURATIONS.has(requestedDuration)
    ? requestedDuration
    : current.durationMinutes;

  const startedAt = Date.now();
  const endsAt = startedAt + durationMinutes * 60 * 1000;

  await chrome.alarms.clear(SESSION_ALARM_NAME);
  await chrome.alarms.create(SESSION_ALARM_NAME, { when: endsAt });

  const nextState = await persistState({
    ...current,
    studyModeEnabled: true,
    studyTopic: topicInput,
    durationMinutes,
    sessionStatus: 'active',
    sessionStartedAt: startedAt,
    sessionEndsAt: endsAt,
    pausedRemainingMs: null,
    elapsedActiveMs: 0,
    lastResumedAt: startedAt
  });

  const stats = await readStats();
  await broadcastStateToYouTubeTabs(nextState);
  return { ok: true, state: nextState, stats };
}

/**
 * Pauses an active focus session, persisting remaining ms so Resume stays accurate
 * even if the MV3 service worker terminates while paused.
 */
async function pauseFocusSession() {
  const current = await readReconciledState();
  if (current.sessionStatus !== 'active' || !current.sessionEndsAt) {
    const stats = await readStats();
    return { ok: true, state: current, stats };
  }

  const now = Date.now();
  const remainingMs = Math.max(0, current.sessionEndsAt - now);
  if (remainingMs <= 0) {
    const completed = await completeExpiredSession(current);
    const stats = await readStats();
    return { ok: true, state: completed, stats };
  }

  await chrome.alarms.clear(SESSION_ALARM_NAME);
  const segmentMs = await commitActiveFocusSegment(current, now);

  const nextState = await persistState({
    ...current,
    studyModeEnabled: false,
    sessionStatus: 'paused',
    sessionEndsAt: null,
    pausedRemainingMs: remainingMs,
    elapsedActiveMs: current.elapsedActiveMs + segmentMs,
    lastResumedAt: null
  });

  const stats = await readStats();
  await broadcastStateToYouTubeTabs(nextState);
  return { ok: true, state: nextState, stats };
}

/**
 * Resumes a paused focus session using the stored pausedRemainingMs timestamp delta.
 */
async function resumeFocusSession() {
  const current = await readReconciledState();
  if (current.sessionStatus !== 'paused' || !current.pausedRemainingMs || current.pausedRemainingMs <= 0) {
    const stats = await readStats();
    return { ok: true, state: current, stats };
  }

  const now = Date.now();
  const endsAt = now + current.pausedRemainingMs;

  await chrome.alarms.clear(SESSION_ALARM_NAME);
  await chrome.alarms.create(SESSION_ALARM_NAME, { when: endsAt });

  const nextState = await persistState({
    ...current,
    studyModeEnabled: true,
    sessionStatus: 'active',
    sessionEndsAt: endsAt,
    pausedRemainingMs: null,
    lastResumedAt: now
  });

  const stats = await readStats();
  await broadcastStateToYouTubeTabs(nextState);
  return { ok: true, state: nextState, stats };
}

/**
 * Exits Study Mode manually (status: 'idle') or automatically on timer completion ('completed').
 * @param {'idle' | 'completed'} targetStatus
 */
async function stopFocusSession(targetStatus = 'idle') {
  const current = await readReconciledState();
  await chrome.alarms.clear(SESSION_ALARM_NAME);
  await commitActiveFocusSegment(current, Date.now());

  const nextState = await persistState({
    ...current,
    studyModeEnabled: false,
    sessionStatus: targetStatus,
    sessionStartedAt: null,
    sessionEndsAt: null,
    pausedRemainingMs: null,
    elapsedActiveMs: 0,
    lastResumedAt: null
  });

  const stats = await readStats();
  await broadcastStateToYouTubeTabs(nextState);
  return { ok: true, state: nextState, stats };
}

/**
 * Finalizes a session whose timer has reached sessionEndsAt.
 * @param {ReturnType<typeof normalizeState>} current
 */
async function completeExpiredSession(current) {
  await chrome.alarms.clear(SESSION_ALARM_NAME);
  await commitActiveFocusSegment(current, current.sessionEndsAt || Date.now());

  const nextState = await persistState({
    ...current,
    studyModeEnabled: false,
    sessionStatus: 'completed',
    sessionStartedAt: null,
    sessionEndsAt: null,
    pausedRemainingMs: null,
    elapsedActiveMs: 0,
    lastResumedAt: null
  });
  await broadcastStateToYouTubeTabs(nextState);
  return nextState;
}

/**
 * Saves draft study topic or timer preset without altering an active or paused session timer.
 * @param {{ studyTopic?: string, durationMinutes?: number }} payload
 */
async function updateDraftSettings(payload = {}) {
  const current = await readReconciledState();
  if (current.sessionStatus === 'active' || current.sessionStatus === 'paused') {
    const stats = await readStats();
    return { ok: true, state: current, stats };
  }

  const nextTopic = typeof payload.studyTopic === 'string'
    ? payload.studyTopic.slice(0, MAX_TOPIC_LENGTH)
    : current.studyTopic;

  const requestedDuration = Number(payload.durationMinutes);
  const nextDuration = VALID_DURATIONS.has(requestedDuration)
    ? requestedDuration
    : current.durationMinutes;

  const nextState = await persistState({
    ...current,
    studyTopic: nextTopic,
    durationMinutes: nextDuration,
    sessionStatus: current.sessionStatus === 'completed' ? 'idle' : current.sessionStatus
  });

  const stats = await readStats();
  return { ok: true, state: nextState, stats };
}

/**
 * Updates user-configured trusted educational channels.
 * @param {{ customTrustedChannels?: string[] }} payload
 */
async function updateTrustedChannels(payload = {}) {
  const current = await readReconciledState();
  const nextChannels = normalizeTrustedChannels(payload.customTrustedChannels);
  const nextState = await persistState({
    ...current,
    customTrustedChannels: nextChannels
  });
  const stats = await readStats();
  return { ok: true, state: nextState, stats };
}

/**
 * Updates configurable transcript relevance thresholds and syncs tabs.
 * @param {{ allowMinScore?: number, blockMaxScore?: number, minConfidence?: number }} payload
 */
async function updateTranscriptThresholds(payload = {}) {
  const current = await readReconciledState();
  const nextThresholds = normalizeTranscriptThresholds({
    ...current.transcriptThresholds,
    ...(payload && typeof payload === 'object' ? payload : {})
  });
  const nextState = await persistState({
    ...current,
    transcriptThresholds: nextThresholds
  });
  await broadcastStateToYouTubeTabs(nextState);
  const stats = await readStats();
  return { ok: true, state: nextState, stats };
}

/**
 * Updates AI provider settings independently (`gemini` | `ollama`) and syncs YouTube tabs.
 * @param {{ aiProvider?: string, ollamaConfig?: object }} payload
 */
async function updateAiProviderSettings(payload = {}) {
  const current = await readReconciledState();
  const rawProvider = typeof payload.aiProvider === 'string'
    ? payload.aiProvider.trim().toLowerCase()
    : current.aiProvider;
  const nextProvider = VALID_AI_PROVIDERS.has(rawProvider) ? rawProvider : current.aiProvider;
  const nextOllamaConfig = normalizeOllamaConfig({
    ...current.ollamaConfig,
    ...(payload.ollamaConfig && typeof payload.ollamaConfig === 'object' ? payload.ollamaConfig : {})
  });

  const nextState = await persistState({
    ...current,
    aiProvider: nextProvider,
    ollamaConfig: nextOllamaConfig
  });
  await broadcastStateToYouTubeTabs(nextState);
  const stats = await readStats();
  return { ok: true, state: nextState, stats };
}

/**
 * Updates persisted AI Topic Finder subtopics and score thresholds cleanly.
 */
async function updateTopicFinderInputs(payload = {}) {
  const current = await readReconciledState();
  const nextSubtopics = payload.requestedSubtopics !== undefined
    ? normalizeRequestedSubtopics(payload.requestedSubtopics)
    : current.requestedSubtopics;
  const nextThresholds = payload.topicFinderThresholds !== undefined
    ? normalizeTopicFinderThresholds(payload.topicFinderThresholds)
    : current.topicFinderThresholds;

  let nextTopic = current.studyTopic;
  if (typeof payload.studyTopic === 'string') {
    nextTopic = payload.studyTopic.slice(0, MAX_TOPIC_LENGTH);
  }

  const nextState = await persistState({
    ...current,
    studyTopic: nextTopic,
    requestedSubtopics: nextSubtopics,
    topicFinderThresholds: nextThresholds
  });
  await broadcastStateToYouTubeTabs(nextState);
  const stats = await readStats();
  return { ok: true, state: nextState, stats };
}

async function readLatestTopicFinder() {
  try {
    const res = await chrome.storage.local.get(LATEST_TOPIC_FINDER_KEY);
    return res[LATEST_TOPIC_FINDER_KEY] || null;
  } catch (_err) {
    return null;
  }
}

async function persistLatestTopicFinder(record) {
  try {
    await chrome.storage.local.set({ [LATEST_TOPIC_FINDER_KEY]: record || null });
  } catch (_err) {
    // Non-critical if storage write transiently fails.
  }
}

async function readTopicFinderSessionCache() {
  try {
    if (!chrome.storage?.session) return {};
    const stored = await chrome.storage.session.get(TOPIC_FINDER_CACHE_KEY);
    return stored[TOPIC_FINDER_CACHE_KEY] && typeof stored[TOPIC_FINDER_CACHE_KEY] === 'object'
      ? stored[TOPIC_FINDER_CACHE_KEY]
      : {};
  } catch (_err) {
    return {};
  }
}

async function writeTopicFinderSessionCache(cacheKey, record) {
  try {
    if (!chrome.storage?.session) return;
    const map = await readTopicFinderSessionCache();
    map[cacheKey] = record;
    const keys = Object.keys(map);
    if (keys.length > 20) {
      keys.sort((a, b) => (map[a]?.evaluatedAt || 0) - (map[b]?.evaluatedAt || 0));
      for (const staleKey of keys.slice(0, keys.length - 20)) {
        delete map[staleKey];
      }
    }
    await chrome.storage.session.set({ [TOPIC_FINDER_CACHE_KEY]: map });
  } catch (_err) {
    // Ignore storage.session limits safely.
  }
}

async function queryActiveYouTubeTabInfo(fallbackVideo) {
  let activeTabVideo = null;
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs?.[0];
    if (tab && typeof tab.id === 'number' && typeof tab.url === 'string' && tab.url.includes('youtube.com')) {
      const response = await chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_VIDEO_INFO' });
      if (response?.ok && response.video) {
        activeTabVideo = sanitizeVideoPayload(response.video);
      }
    }
  } catch (_err) {
    // Active tab may not be YouTube or content script is loading.
  }

  const video = activeTabVideo || fallbackVideo || null;
  const latest = await readLatestTopicFinder();
  const matchingLatest = latest && video?.videoId && latest.videoId === video.videoId ? latest : null;
  return { video, latestTopicFinder: matchingLatest };
}

const topicFinderInFlight = new Map();

/**
 * Runs AI Topic Finder against a YouTube video's transcript (captions cache -> backend yt-dlp
 * or manual fallback) using the selected AI provider without silent cross-provider switching.
 */
async function runTopicFinderAnalysis(payload = {}, stateSnapshot) {
  const studyTopic = typeof payload.studyTopic === 'string' && payload.studyTopic.trim()
    ? payload.studyTopic.trim().slice(0, MAX_TOPIC_LENGTH)
    : (stateSnapshot.studyTopic || '').trim();
  const requestedSubtopics = payload.requestedSubtopics !== undefined
    ? normalizeRequestedSubtopics(payload.requestedSubtopics)
    : (stateSnapshot.requestedSubtopics || []);

  if (!studyTopic && requestedSubtopics.length === 0) {
    return {
      ok: false,
      error: 'Enter a primary study topic or at least one subtopic first.'
    };
  }

  const effectivePrimaryTopic = studyTopic || requestedSubtopics[0];
  const effectiveSubtopics = requestedSubtopics.length > 0 ? requestedSubtopics : [effectivePrimaryTopic];

  const liveInfo = await queryActiveYouTubeTabInfo(stateSnapshot.lastActiveVideo);
  const video = sanitizeVideoPayload(payload.video) || liveInfo.video;
  if (!video || (!video.videoId && !payload.manualTranscript?.trim())) {
    return {
      ok: false,
      error: 'Open a YouTube video first so FocusGuard can analyze its transcript.'
    };
  }

  const manualTranscript = typeof payload.manualTranscript === 'string'
    ? payload.manualTranscript.trim()
    : '';
  const provider = stateSnapshot.aiProvider || 'gemini';
  const ollamaCfg = normalizeOllamaConfig(stateSnapshot.ollamaConfig);
  const thresholds = normalizeTopicFinderThresholds(
    payload.thresholds || stateSnapshot.topicFinderThresholds
  );

  const cacheKey = JSON.stringify([
    'tf-v1',
    provider,
    provider === 'ollama' ? ollamaCfg.model : 'gemini',
    video.videoId || 'manual',
    effectivePrimaryTopic.toLowerCase(),
    effectiveSubtopics.map((s) => s.toLowerCase()),
    thresholds.highlyRecommendedMinScore,
    thresholds.partiallyUsefulMinScore,
    manualTranscript ? manualTranscript.slice(0, 120) : 'auto'
  ]);

  if (!payload.forceRefresh && !manualTranscript) {
    const cacheMap = await readTopicFinderSessionCache();
    const cached = cacheMap[cacheKey];
    if (cached && cached.result?.status === 'ANALYZED') {
      const hydrated = { ...cached, cached: true, evaluatedAt: Date.now() };
      await persistLatestTopicFinder(hydrated);
      return { ok: true, latestTopicFinder: hydrated };
    }
  }

  if (topicFinderInFlight.has(cacheKey)) {
    return await topicFinderInFlight.get(cacheKey);
  }

  const workPromise = (async () => {
    let cachedTranscript = null;
    if (!manualTranscript && video.videoId) {
      try {
        if (chrome.storage?.session) {
          const tStored = await chrome.storage.session.get(TRANSCRIPT_CACHE_KEY);
          const entry = tStored[TRANSCRIPT_CACHE_KEY]?.[video.videoId];
          if (entry && Array.isArray(entry.segments) && entry.segments.length > 0) {
            cachedTranscript = entry;
          }
        }
      } catch (_err) {
        // Ignore transcript cache lookup errors.
      }
    }

    const requestBody = {
      videoId: video.videoId || '',
      title: video.title || '',
      channelName: video.channelName || '',
      durationSeconds: Number(video.durationSeconds) || 0,
      studyTopic: effectivePrimaryTopic,
      requestedSubtopics: effectiveSubtopics,
      segments: manualTranscript ? [] : (cachedTranscript?.segments || []),
      manualTranscript,
      hasRealTimestamps: manualTranscript ? undefined : (cachedTranscript?.hasRealTimestamps ?? true),
      transcriptSource: manualTranscript ? 'manual' : (cachedTranscript?.transcriptSource || 'yt-dlp'),
      allowBackendExtraction: !manualTranscript,
      provider,
      ollamaConfig: ollamaCfg,
      thresholds
    };

    const controller = new AbortController();
    const timeoutMs = provider === 'ollama' ? 185000 : 100000;
    const timerId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(BACKEND_TOPIC_FINDER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        signal: controller.signal
      });
      const json = await response.json().catch(() => null);
      if (!response.ok || !json?.ok || !json?.result) {
        return {
          ok: false,
          code: json?.code || 'TOPIC_FINDER_ERROR',
          error: json?.error || `Backend returned HTTP ${response.status} during Topic Finder analysis.`
        };
      }

      const record = {
        videoId: video.videoId || '',
        url: video.url || '',
        title: video.title || '',
        channelName: video.channelName || '',
        durationSeconds: Number(video.durationSeconds) || Number(json.result.duration_seconds) || 0,
        studyTopic: effectivePrimaryTopic,
        requestedSubtopics: effectiveSubtopics,
        evaluatedAt: Date.now(),
        cached: false,
        provider: json.provider || provider,
        model: json.model || '',
        source: json.source || '',
        result: json.result
      };

      await persistLatestTopicFinder(record);
      if (json.result.status === 'ANALYZED' && !manualTranscript) {
        await writeTopicFinderSessionCache(cacheKey, record);
      }

      try {
        const tabs = await chrome.tabs.query({ url: YOUTUBE_URL_PATTERNS });
        for (const tab of tabs) {
          if (typeof tab.id === 'number') {
            try {
              await chrome.tabs.sendMessage(tab.id, {
                type: 'TOPIC_FINDER_UPDATED',
                videoId: record.videoId,
                latestTopicFinder: record
              });
            } catch (_tabErr) {
              // Tab may not have content script loaded yet.
            }
          }
        }
      } catch (_err) {
        // Non-critical broadcast failure.
      }

      return { ok: true, latestTopicFinder: record };
    } catch (err) {
      const isTimeout = err?.name === 'AbortError';
      return {
        ok: false,
        code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
        error: isTimeout
          ? 'Topic Finder took too long on this video. Please retry.'
          : 'Could not reach FocusGuard backend server on 127.0.0.1:3001.'
      };
    } finally {
      clearTimeout(timerId);
    }
  })();

  topicFinderInFlight.set(cacheKey, workPromise);
  try {
    return await workPromise;
  } finally {
    topicFinderInFlight.delete(cacheKey);
  }
}

/**
 * Queries Express backend `/api/providers/status` and `/api/providers/test`.
 */
async function checkProviderStatusViaBackend(payload = {}, mode = 'status') {
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), 6000);
  const current = await readReconciledState();
  const cfg = normalizeOllamaConfig({
    ...current.ollamaConfig,
    ...(payload.ollamaConfig || payload)
  });

  try {
    const response = mode === 'test'
      ? await fetch(BACKEND_PROVIDER_TEST_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: payload.provider || current.aiProvider,
          endpoint: cfg.endpoint,
          model: cfg.model
        }),
        signal: controller.signal
      })
      : await fetch(
        `${BACKEND_PROVIDER_STATUS_URL}?endpoint=${encodeURIComponent(cfg.endpoint)}&model=${encodeURIComponent(cfg.model)}`,
        { method: 'GET', signal: controller.signal }
      );

    const data = await response.json();
    return { ...data, backendReachable: true };
  } catch (_err) {
    return {
      ok: false,
      backendReachable: false,
      provider: payload.provider || current.aiProvider,
      connected: false,
      modelAvailable: false,
      endpoint: cfg.endpoint,
      model: cfg.model,
      error: 'FocusGuard Express server (http://127.0.0.1:3001) is offline or unreachable.',
      instructions: 'Start FocusGuard backend (`npm start` in focusguard/server) and click Retry.'
    };
  } finally {
    clearTimeout(timerId);
  }
}

/* -------------------------------------------------------------------------- */
/* Local Rule Engine + Gemini Backend Proxy                                   */
/* -------------------------------------------------------------------------- */

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsToken(text, token) {
  if (!text || !token) return false;
  const escaped = escapeRegExp(token);
  const hasOnlyWordChars = /^[a-z0-9_]+$/i.test(token);
  const pattern = hasOnlyWordChars
    ? new RegExp(`\\b${escaped}\\b`, 'i')
    : new RegExp(`(?:^|[\\s,.;:!?()\\[\\]/|_-])${escaped}(?:$|[\\s,.;:!?()\\[\\]/|_-])`, 'i');
  return pattern.test(text);
}

function extractTopicTokens(studyTopic) {
  const normalized = studyTopic.toLowerCase().trim();
  const rawTokens = normalized.split(/[\s,;/|&]+/).filter(Boolean);
  const meaningful = rawTokens.filter((token) => {
    if (TOPIC_STOP_WORDS.has(token)) return false;
    return token.length >= 2 || /^[cr]$/i.test(token);
  });
  return {
    normalizedPhrase: normalized,
    tokens: meaningful.length > 0 ? meaningful : rawTokens
  };
}

/**
 * Checks whether a channel matches built-in educational defaults or user-configured channels.
 * @param {string} channelLower
 * @param {string[]} customChannels
 */
function matchTrustedChannel(channelLower, customChannels) {
  if (!channelLower) return { matched: false, isUserConfigured: false, name: '' };

  for (const custom of customChannels) {
    const customLower = custom.toLowerCase();
    if (customLower && channelLower.includes(customLower)) {
      return { matched: true, isUserConfigured: true, name: custom };
    }
  }

  for (const builtin of DEFAULT_TRUSTED_CHANNELS) {
    if (channelLower.includes(builtin)) {
      return { matched: true, isUserConfigured: false, name: builtin };
    }
  }

  return { matched: false, isUserConfigured: false, name: '' };
}

/**
 * Layer 1 Local Rule Engine.
 * Evaluates trusted educational channels and obvious distraction signals with
 * contextual safeguards to prevent false positives. Returns null when local
 * rules cannot decide confidently so the video is escalated to Gemini AI.
 *
 * @param {{ videoId: string | null, title: string, channelName: string, description: string, pageType: string }} video
 * @param {string} studyTopic
 * @param {string[]} customTrustedChannels
 * @returns {{ outcome: 'ALLOW' | 'BLOCK' | 'REVIEW', confidence: number, reason: string, matchedTopic: string, source: 'local-rules' } | null}
 */
function evaluateLocalRules(video, studyTopic, customTrustedChannels = []) {
  const cleanTopic = (studyTopic || '').trim();
  const title = (video.title || '').trim();
  const channel = (video.channelName || '').trim();
  const description = (video.description || '').trim();

  if (!cleanTopic) {
    return {
      outcome: 'REVIEW',
      confidence: 0,
      reason: 'No study topic is set. Choose Allow Once or Go Back.',
      matchedTopic: '',
      source: 'local-rules'
    };
  }

  const titleLower = title.toLowerCase();
  const channelLower = channel.toLowerCase();
  const descriptionLower = description.toLowerCase();
  const metadataCombined = `${titleLower} ${channelLower} ${descriptionLower}`;

  const { normalizedPhrase, tokens } = extractTopicTokens(cleanTopic);
  const phraseInTitle = Boolean(normalizedPhrase && containsToken(titleLower, normalizedPhrase));
  const phraseInMeta = Boolean(normalizedPhrase && containsToken(metadataCombined, normalizedPhrase));
  const titleTokenHits = tokens.filter((t) => containsToken(titleLower, t));
  const metaTokenHits = tokens.filter((t) => containsToken(metadataCombined, t));

  const strongTitleMatch = phraseInTitle || (tokens.length > 0 && titleTokenHits.length >= Math.min(2, tokens.length));
  const partialTitleMatch = titleTokenHits.length > 0;
  const hasTopicMatch = phraseInMeta || metaTokenHits.length > 0;

  const trusted = matchTrustedChannel(channelLower, customTrustedChannels);
  const matchedEduKeywords = EDUCATIONAL_KEYWORDS.filter((kw) =>
    containsToken(titleLower, kw) || containsToken(descriptionLower, kw)
  );
  const hasEducationalContext = trusted.matched || matchedEduKeywords.length > 0;

  const matchedHighDistractions = HIGH_CONFIDENCE_DISTRACTION_PHRASES.filter((phrase) =>
    containsToken(titleLower, phrase) || containsToken(channelLower, phrase)
  );
  const matchedContextualDistractions = CONTEXTUAL_DISTRACTION_SIGNALS.filter((signal) =>
    containsToken(titleLower, signal) || containsToken(channelLower, signal)
  );

  // 1. Trusted educational channel + clear topic relevance -> ALLOW locally
  if (trusted.matched && hasTopicMatch && matchedHighDistractions.length === 0) {
    return {
      outcome: 'ALLOW',
      confidence: 0.95,
      reason: `Trusted educational channel (${channel}) covering "${cleanTopic}".`,
      matchedTopic: cleanTopic,
      source: 'local-rules'
    };
  }

  // 2. User-configured trusted channel with educational context and no distraction cues -> ALLOW locally
  if (trusted.matched && trusted.isUserConfigured && matchedContextualDistractions.length === 0 && matchedHighDistractions.length === 0) {
    return {
      outcome: 'ALLOW',
      confidence: 0.88,
      reason: `Allowed from your trusted educational channel (${channel}).`,
      matchedTopic: cleanTopic,
      source: 'local-rules'
    };
  }

  // 3. Strong title match paired with educational cues and no distraction cues -> ALLOW locally
  if (strongTitleMatch && hasEducationalContext && matchedContextualDistractions.length === 0 && matchedHighDistractions.length === 0) {
    return {
      outcome: 'ALLOW',
      confidence: 0.9,
      reason: `Educational video clearly matches "${cleanTopic}" based on its title and metadata.`,
      matchedTopic: cleanTopic,
      source: 'local-rules'
    };
  }

  // 4. Context-aware distraction check: require high-confidence entertainment phrases OR
  // multiple contextual cues, AND zero topic match AND zero educational context.
  const hasStrongDistractionContext =
    matchedHighDistractions.length > 0 ||
    matchedContextualDistractions.length >= 2 ||
    (matchedContextualDistractions.length >= 1 && video.pageType === 'shorts');

  if (hasStrongDistractionContext && !hasTopicMatch && !hasEducationalContext && !partialTitleMatch) {
    const signalLabel = matchedHighDistractions[0] || matchedContextualDistractions.slice(0, 2).join(', ');
    return {
      outcome: 'BLOCK',
      confidence: 0.91,
      reason: `This video appears to be off-topic entertainment (${signalLabel}) rather than "${cleanTopic}".`,
      matchedTopic: '',
      source: 'local-rules'
    };
  }

  // Ambiguous or unverified locally -> escalate to Gemini AI
  return null;
}

// Ephemeral in-memory map strictly for coalescing concurrent duplicate fetches
// while the service worker is awake; persistent cache lives in chrome.storage.session.
const inFlightAnalysisRequests = new Map();

/**
 * Produces a lightweight deterministic hash string for cache key discrimination.
 * @param {string} value
 */
function fastHashString(value) {
  let hash = 2166136261;
  const text = String(value || '');
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Builds cache key incorporating study topic, videoId, thresholds, and optional transcript source variant.
 */
function buildAiCacheKey(studyTopic, videoId, cacheSuffix = '') {
  return `${String(studyTopic || '').trim().toLowerCase()}::${String(videoId || '').trim()}::${cacheSuffix}`;
}

/**
 * Reads cached extracted transcript payload by YouTube videoId to avoid re-fetching captions.
 */
async function readCachedTranscript(videoId) {
  if (!videoId || !chrome.storage.session) return null;
  try {
    const stored = await chrome.storage.session.get(TRANSCRIPT_CACHE_KEY);
    const cache = stored[TRANSCRIPT_CACHE_KEY] || {};
    const entry = cache[videoId];
    if (!entry) return null;
    if (Date.now() - entry.cachedAt > TRANSCRIPT_CACHE_TTL_MS) return null;
    return entry.data;
  } catch (_err) {
    return null;
  }
}

async function writeCachedTranscript(videoId, data) {
  if (!videoId || !data || !Array.isArray(data.segments) || data.segments.length === 0) return;
  if (!chrome.storage.session) return;

  try {
    const stored = await chrome.storage.session.get(TRANSCRIPT_CACHE_KEY);
    const cache = { ...(stored[TRANSCRIPT_CACHE_KEY] || {}) };
    cache[videoId] = { cachedAt: Date.now(), data };

    const entries = Object.entries(cache);
    if (entries.length > MAX_TRANSCRIPT_CACHE_ENTRIES) {
      entries.sort((a, b) => a[1].cachedAt - b[1].cachedAt);
      for (const [oldKey] of entries.slice(0, entries.length - MAX_TRANSCRIPT_CACHE_ENTRIES)) {
        delete cache[oldKey];
      }
    }

    await chrome.storage.session.set({ [TRANSCRIPT_CACHE_KEY]: cache });
  } catch (_err) {
    // Transcript cache writes are best-effort only.
  }
}

async function persistLatestAnalysis(record) {
  try {
    await chrome.storage.local.set({ [LATEST_ANALYSIS_KEY]: record });
  } catch (_err) {
    // Best effort persistence for popup inspection.
  }
}

async function readLatestAnalysis() {
  try {
    const stored = await chrome.storage.local.get(LATEST_ANALYSIS_KEY);
    return stored[LATEST_ANALYSIS_KEY] || null;
  } catch (_err) {
    return null;
  }
}

/**
 * Reads cached Gemini classifications from chrome.storage.session when available.
 */
async function readCachedAiDecision(studyTopic, videoId, cacheSuffix = '') {
  if (!videoId || !chrome.storage.session) return null;
  try {
    const stored = await chrome.storage.session.get(CACHE_STORAGE_KEY);
    const cache = stored[CACHE_STORAGE_KEY] || {};
    const key = buildAiCacheKey(studyTopic, videoId, cacheSuffix);
    const entry = cache[key];
    if (!entry) return null;
    if (Date.now() - entry.cachedAt > AI_CACHE_TTL_MS) return null;
    return entry.result;
  } catch (_err) {
    return null;
  }
}

async function writeCachedAiDecision(studyTopic, videoId, result, cacheSuffix = '') {
  if (!videoId || !chrome.storage.session) return;
  const cacheableMetadata =
    result.source !== 'transcript-analysis' &&
    result.source !== 'gemini-transcript' &&
    (result.outcome === 'ALLOW' || result.outcome === 'BLOCK');
  const cacheableTranscript =
    (result.source === 'gemini-transcript' || result.source === 'transcript-analysis') &&
    result.transcriptAnalysis?.status === 'ANALYZED';

  if (!cacheableMetadata && !cacheableTranscript) return;

  try {
    const stored = await chrome.storage.session.get(CACHE_STORAGE_KEY);
    const cache = { ...(stored[CACHE_STORAGE_KEY] || {}) };
    const key = buildAiCacheKey(studyTopic, videoId, cacheSuffix);
    cache[key] = { cachedAt: Date.now(), result };

    const entries = Object.entries(cache);
    if (entries.length > MAX_AI_CACHE_ENTRIES) {
      entries.sort((a, b) => a[1].cachedAt - b[1].cachedAt);
      for (const [oldKey] of entries.slice(0, entries.length - MAX_AI_CACHE_ENTRIES)) {
        delete cache[oldKey];
      }
    }

    await chrome.storage.session.set({ [CACHE_STORAGE_KEY]: cache });
  } catch (_err) {
    // Cache writes are best-effort only.
  }
}

/**
 * Calls the configured AI backend (`gemini` or `ollama`) to classify metadata.
 * Strict isolation: when provider === 'ollama', NEVER falls back to Gemini.
 */
async function classifyViaBackend(video, studyTopic, stateSnapshot = null) {
  const provider = stateSnapshot?.aiProvider || 'gemini';
  const ollamaConfig = normalizeOllamaConfig(stateSnapshot?.ollamaConfig);
  const cacheSuffix = provider === 'ollama'
    ? `meta:ollama:${ollamaConfig.model}:${ollamaConfig.numCtx}`
    : 'meta:gemini';

  const cached = await readCachedAiDecision(studyTopic, video.videoId, cacheSuffix);
  if (cached) {
    return {
      ...cached,
      cached: true,
      provider,
      model: provider === 'ollama' ? ollamaConfig.model : cached.model,
      source: provider === 'ollama' ? 'ollama-cache' : 'gemini-cache'
    };
  }

  const dedupeKey = buildAiCacheKey(studyTopic, video.videoId || video.url, cacheSuffix);
  if (inFlightAnalysisRequests.has(dedupeKey)) {
    return await inFlightAnalysisRequests.get(dedupeKey);
  }

  const taskPromise = (async () => {
    const timeoutMs = provider === 'ollama' ? OLLAMA_CLASSIFY_TIMEOUT_MS : BACKEND_TIMEOUT_MS;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(BACKEND_CLASSIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          ollama: provider === 'ollama' ? ollamaConfig : undefined,
          studyTopic,
          video: {
            videoId: video.videoId,
            title: video.title,
            channelName: video.channelName,
            description: video.description,
            pageType: video.pageType
          }
        }),
        signal: controller.signal
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch (_err) {
        return {
          outcome: 'REVIEW',
          confidence: 0,
          reason: provider === 'ollama'
            ? 'Local AI returned an unreadable response. Please retry or check Ollama.'
            : 'Received an unreadable response from the verification server. Choose Allow Once or Go Back.',
          matchedTopic: studyTopic,
          provider,
          model: provider === 'ollama' ? ollamaConfig.model : undefined,
          source: 'fallback',
          fallback: true
        };
      }

      if (response.ok && payload?.ok && payload.result) {
        const outcome = ['ALLOW', 'BLOCK', 'REVIEW'].includes(payload.result.decision)
          ? payload.result.decision
          : 'REVIEW';

        const normalizedResult = {
          outcome,
          confidence: Number(payload.result.confidence) || 0,
          relevanceScore: Number(payload.result.relevance_score) || 0,
          matchedConcepts: Array.isArray(payload.result.matched_concepts) ? payload.result.matched_concepts : [],
          unrelatedConcepts: Array.isArray(payload.result.unrelated_concepts) ? payload.result.unrelated_concepts : [],
          summary: typeof payload.result.summary === 'string' ? payload.result.summary : '',
          reason: typeof payload.result.reason === 'string' && payload.result.reason.trim()
            ? payload.result.reason.trim()
            : 'Classification complete.',
          matchedTopic: typeof payload.result.matched_topic === 'string' ? payload.result.matched_topic : studyTopic,
          provider: payload.provider || provider,
          model: payload.model || (provider === 'ollama' ? ollamaConfig.model : undefined),
          cached: false,
          source: payload.source || provider
        };

        await writeCachedAiDecision(studyTopic, video.videoId, normalizedResult, cacheSuffix);
        return normalizedResult;
      }

      const fallback = payload?.fallback;
      const fallbackReason = provider === 'ollama' && payload?.code === 'OLLAMA_UNREACHABLE'
        ? 'Local AI is unavailable. Please start Ollama and retry.'
        : (fallback?.reason || payload?.error || 'AI classification is currently unavailable. Choose Allow Once or Go Back.');

      return {
        outcome: 'REVIEW',
        confidence: 0,
        reason: fallbackReason,
        matchedTopic: fallback?.matched_topic || studyTopic,
        provider,
        model: provider === 'ollama' ? ollamaConfig.model : undefined,
        providerErrorCode: payload?.code || 'PROVIDER_ERROR',
        source: 'fallback',
        fallback: true
      };
    } catch (err) {
      const isTimeout = err?.name === 'AbortError';
      return {
        outcome: 'REVIEW',
        confidence: 0,
        reason: provider === 'ollama'
          ? (isTimeout
            ? `Local AI (${ollamaConfig.model}) timed out. Retry or switch provider manually.`
            : 'Local AI backend is unreachable. Start Express + Ollama and retry.')
          : (isTimeout
            ? 'AI verification timed out. Choose Allow Once if this is for studying, or Go Back.'
            : 'FocusGuard backend server is offline or unreachable. Choose Allow Once or Go Back.'),
        matchedTopic: studyTopic,
        provider,
        model: provider === 'ollama' ? ollamaConfig.model : undefined,
        providerErrorCode: isTimeout ? 'TIMEOUT' : 'BACKEND_UNREACHABLE',
        source: 'fallback',
        fallback: true
      };
    } finally {
      clearTimeout(timeoutId);
      inFlightAnalysisRequests.delete(dedupeKey);
    }
  })();

  inFlightAnalysisRequests.set(dedupeKey, taskPromise);
  return await taskPromise;
}

/**
 * Calls the Express backend `/api/analyze-transcript` endpoint for chunked
 * spoken-transcript analysis via either Gemini or local Ollama (`qwen3.5:4b`).
 */
async function analyzeTranscriptViaBackend(video, studyTopic, transcriptPayload, stateSnapshot) {
  const provider = stateSnapshot?.aiProvider || 'gemini';
  const ollamaConfig = normalizeOllamaConfig(stateSnapshot?.ollamaConfig);
  const thresholds = normalizeTranscriptThresholds(stateSnapshot?.transcriptThresholds);

  const manualText = typeof transcriptPayload?.manualTranscript === 'string'
    ? transcriptPayload.manualTranscript.trim()
    : '';
  const segments = Array.isArray(transcriptPayload?.segments) ? transcriptPayload.segments : [];
  const sourceTag = transcriptPayload?.transcriptSource || (manualText ? 'manual' : 'youtube-captions');
  const suffix = [
    'tx',
    provider,
    provider === 'ollama' ? ollamaConfig.model : 'gemini',
    thresholds.allowMinScore,
    thresholds.blockMaxScore,
    Math.round(thresholds.minConfidence * 100),
    sourceTag,
    manualText ? fastHashString(manualText) : String(segments.length)
  ].join(':');

  const cached = await readCachedAiDecision(studyTopic, video.videoId, suffix);
  if (cached) {
    return {
      ...cached,
      cached: true,
      provider,
      source: 'transcript-cache'
    };
  }

  const dedupeKey = buildAiCacheKey(studyTopic, video.videoId || video.url, suffix);
  if (inFlightAnalysisRequests.has(dedupeKey)) {
    return await inFlightAnalysisRequests.get(dedupeKey);
  }

  const taskPromise = (async () => {
    const timeoutMs = provider === 'ollama' ? OLLAMA_TRANSCRIPT_TIMEOUT_MS : TRANSCRIPT_BACKEND_TIMEOUT_MS;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(BACKEND_ANALYZE_TRANSCRIPT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          ollama: provider === 'ollama' ? ollamaConfig : undefined,
          studyTopic,
          video: {
            videoId: video.videoId,
            title: video.title,
            channelName: video.channelName,
            description: video.description,
            pageType: video.pageType,
            durationSeconds: video.durationSeconds
          },
          transcriptStatus: transcriptPayload?.status || 'AVAILABLE',
          transcriptSource: sourceTag,
          language: transcriptPayload?.language || '',
          hasRealTimestamps: transcriptPayload?.hasRealTimestamps !== false,
          segments,
          manualTranscript: manualText || undefined,
          thresholds
        }),
        signal: controller.signal
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch (_err) {
        return {
          outcome: 'REVIEW',
          confidence: 0,
          reason: provider === 'ollama'
            ? 'Local AI returned an unreadable transcript response. Retry or switch provider manually.'
            : 'Received an unreadable transcript verification response. Choose Allow Once or Go Back.',
          matchedTopic: studyTopic,
          provider,
          model: provider === 'ollama' ? ollamaConfig.model : undefined,
          source: 'fallback',
          fallback: true,
          transcriptStatus: 'ERROR',
          transcriptAnalysis: null
        };
      }

      if (response.ok && payload?.ok && payload.result) {
        const resultObj = payload.result;
        const recommendation = ['ALLOW', 'BLOCK', 'REVIEW'].includes(resultObj.recommendation)
          ? resultObj.recommendation
          : 'REVIEW';

        const normalizedResult = {
          outcome: recommendation,
          confidence: Number(resultObj.confidence) || 0,
          reason: typeof resultObj.reason === 'string' && resultObj.reason.trim()
            ? resultObj.reason.trim()
            : 'Transcript verification completed.',
          matchedTopic: resultObj.study_topic || studyTopic,
          provider: payload.provider || resultObj.provider || provider,
          model: payload.model || resultObj.model || (provider === 'ollama' ? ollamaConfig.model : undefined),
          source: payload.source || (provider === 'ollama' ? 'ollama-transcript' : 'gemini-transcript'),
          cached: false,
          transcriptStatus: resultObj.status || 'ANALYZED',
          transcriptAnalysis: resultObj
        };

        if (resultObj.status === 'ANALYZED') {
          await writeCachedAiDecision(studyTopic, video.videoId, normalizedResult, suffix);
        }
        return normalizedResult;
      }

      const fallback = payload?.fallback;
      const offlineMsg = provider === 'ollama' && payload?.code === 'OLLAMA_UNREACHABLE'
        ? 'Local AI is unavailable. Please start Ollama and retry.'
        : (fallback?.reason || payload?.error || 'AI transcript verification is unavailable. Choose Allow Once or Go Back.');

      return {
        outcome: 'REVIEW',
        confidence: 0,
        reason: offlineMsg,
        matchedTopic: studyTopic,
        provider,
        model: provider === 'ollama' ? ollamaConfig.model : undefined,
        providerErrorCode: payload?.code || 'PROVIDER_ERROR',
        source: 'fallback',
        fallback: true,
        transcriptStatus: fallback?.status || 'ERROR',
        transcriptAnalysis: fallback || null
      };
    } catch (err) {
      const isTimeout = err?.name === 'AbortError';
      return {
        outcome: 'REVIEW',
        confidence: 0,
        reason: provider === 'ollama'
          ? (isTimeout
            ? `Local AI (${ollamaConfig.model}) timed out during transcript verification. Retry or switch manually.`
            : 'Local AI backend is unreachable. Start FocusGuard server + Ollama and retry.')
          : (isTimeout
            ? 'Deep transcript verification timed out. Choose Allow Once if this is for studying, or Go Back.'
            : 'FocusGuard backend server is offline or unreachable. Choose Allow Once or Go Back.'),
        matchedTopic: studyTopic,
        provider,
        model: provider === 'ollama' ? ollamaConfig.model : undefined,
        providerErrorCode: isTimeout ? 'TIMEOUT' : 'BACKEND_UNREACHABLE',
        source: 'fallback',
        fallback: true,
        transcriptStatus: 'ERROR',
        transcriptAnalysis: null
      };
    } finally {
      clearTimeout(timeoutId);
      inFlightAnalysisRequests.delete(dedupeKey);
    }
  })();

  inFlightAnalysisRequests.set(dedupeKey, taskPromise);
  return await taskPromise;
}

/**
 * Evaluates a video using transcript intelligence when captions/manual text exist,
 * or returns TRANSCRIPT_UNAVAILABLE and routes through the metadata REVIEW flow.
 */
async function evaluateVideoWithTranscriptIntelligence(video, studyTopic, stateSnapshot, transcriptPayload) {
  const incomingSegments = Array.isArray(transcriptPayload?.segments) ? transcriptPayload.segments : [];
  const manualTranscript = typeof transcriptPayload?.manualTranscript === 'string'
    ? transcriptPayload.manualTranscript.trim()
    : '';
  let effectiveTranscript = transcriptPayload || { status: 'TRANSCRIPT_UNAVAILABLE', segments: [] };

  // Save freshly extracted YouTube captions into session cache or reuse cached segments.
  if (!manualTranscript && incomingSegments.length > 0 && video.videoId) {
    await writeCachedTranscript(video.videoId, {
      segments: incomingSegments,
      language: transcriptPayload?.language || '',
      transcriptSource: transcriptPayload?.transcriptSource || 'youtube-captions',
      hasRealTimestamps: transcriptPayload?.hasRealTimestamps !== false
    });
  } else if (!manualTranscript && incomingSegments.length === 0 && video.videoId && transcriptPayload?.useCachedTranscript !== false) {
    const cachedTranscript = await readCachedTranscript(video.videoId);
    if (cachedTranscript && cachedTranscript.segments?.length > 0) {
      effectiveTranscript = {
        status: 'AVAILABLE',
        segments: cachedTranscript.segments,
        language: cachedTranscript.language || '',
        transcriptSource: cachedTranscript.transcriptSource || 'youtube-captions-cache',
        hasRealTimestamps: cachedTranscript.hasRealTimestamps !== false
      };
    } else if (/^[a-zA-Z0-9_-]{11}$/.test(video.videoId)) {
      // Backend yt-dlp subtitle extraction fallback when browser-side DOM extraction could not read captions.
      const ytdlpTimeout = 18000;
      const controller = new AbortController();
      const timerId = setTimeout(() => controller.abort(), ytdlpTimeout);
      try {
        const txResp = await fetch(BACKEND_TRANSCRIPT_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoId: video.videoId }),
          signal: controller.signal
        });
        if (txResp.ok) {
          const txData = await txResp.json();
          if (txData?.ok && txData.status === 'AVAILABLE' && Array.isArray(txData.segments) && txData.segments.length > 0) {
            effectiveTranscript = {
              status: 'AVAILABLE',
              segments: txData.segments,
              language: txData.language || '',
              transcriptSource: txData.transcriptSource || 'yt-dlp',
              hasRealTimestamps: txData.hasRealTimestamps !== false
            };
            await writeCachedTranscript(video.videoId, {
              segments: txData.segments,
              language: txData.language || '',
              transcriptSource: txData.transcriptSource || 'yt-dlp',
              hasRealTimestamps: txData.hasRealTimestamps !== false
            });
          }
        }
      } catch (_txErr) {
        // Backend offline or yt-dlp timed out -> gracefully fall through to metadata REVIEW flow.
      } finally {
        clearTimeout(timerId);
      }
    }
  }

  const hasSpokenPayload =
    Boolean(manualTranscript) ||
    (Array.isArray(effectiveTranscript.segments) && effectiveTranscript.segments.length > 0 && effectiveTranscript.status !== 'TRANSCRIPT_UNAVAILABLE');

  if (hasSpokenPayload) {
    const analyzed = await analyzeTranscriptViaBackend(
      video,
      studyTopic,
      {
        ...effectiveTranscript,
        manualTranscript
      },
      stateSnapshot
    );

    // If backend failed/offline and returned fallback, check static local rules only for clear distractions
    if (analyzed.source === 'fallback' && !analyzed.providerErrorCode) {
      const localCheck = evaluateLocalRules(video, studyTopic, stateSnapshot.customTrustedChannels);
      if (localCheck && localCheck.outcome === 'BLOCK') {
        return {
          ...localCheck,
          provider: stateSnapshot.aiProvider,
          transcriptStatus: analyzed.transcriptStatus || 'ERROR',
          transcriptAnalysis: analyzed.transcriptAnalysis
        };
      }
    }

    return analyzed;
  }

  // Fallback path when captions/transcript are unavailable: return explicit
  // TRANSCRIPT_UNAVAILABLE status and use existing metadata-based REVIEW flow.
  const localMeta = evaluateLocalRules(video, studyTopic, stateSnapshot.customTrustedChannels);
  let metaDecision = localMeta;
  if (!metaDecision) {
    metaDecision = await classifyViaBackend(video, studyTopic, stateSnapshot);
  }

  const safeOutcome = metaDecision.outcome === 'BLOCK' ? 'BLOCK' : 'REVIEW';
  const metaReason = metaDecision.reason ? ` Metadata insight: ${metaDecision.reason}` : '';
  const combinedReason = metaDecision.providerErrorCode === 'OLLAMA_UNREACHABLE'
    ? 'Local AI is unavailable. Please start Ollama and retry.'
    : (safeOutcome === 'BLOCK'
      ? `No captions available (${metaDecision.reason})`
      : `No video captions could be obtained (TRANSCRIPT_UNAVAILABLE). Falling back to review.${metaReason}`);

  return {
    outcome: safeOutcome,
    confidence: Number(metaDecision.confidence) || 0,
    reason: combinedReason.trim().slice(0, 260),
    matchedTopic: metaDecision.matchedTopic || studyTopic,
    provider: metaDecision.provider || stateSnapshot.aiProvider,
    model: metaDecision.model,
    providerErrorCode: metaDecision.providerErrorCode,
    source: `metadata-fallback:${metaDecision.source || 'review'}`,
    fallback: true,
    transcriptStatus: 'TRANSCRIPT_UNAVAILABLE',
    transcriptAnalysis: {
      status: 'TRANSCRIPT_UNAVAILABLE',
      decision: safeOutcome === 'BLOCK' ? 'UNRELATED' : 'UNCERTAIN',
      relevance_score: Number(metaDecision.relevanceScore) || 0,
      confidence: Number(metaDecision.confidence) || 0,
      study_topic: studyTopic,
      summary: 'Captions or spoken transcript were unavailable for this video.',
      relevant_sections: [],
      irrelevant_sections: [],
      recommendation: safeOutcome,
      reason: combinedReason.trim().slice(0, 260),
      thresholds: stateSnapshot.transcriptThresholds,
      has_real_timestamps: false,
      transcript_source: 'none',
      chunk_count: 0,
      provider: metaDecision.provider || stateSnapshot.aiProvider
    }
  };
}

/**
 * Sanitizes incoming video metadata payload before storing or evaluating.
 * @param {unknown} rawVideo
 */
function sanitizeVideoPayload(rawVideo) {
  if (!rawVideo || typeof rawVideo !== 'object') return null;
  const rawDuration = Number(rawVideo.durationSeconds);

  return {
    videoId: typeof rawVideo.videoId === 'string' ? rawVideo.videoId.slice(0, 64) : null,
    url: typeof rawVideo.url === 'string' ? rawVideo.url.slice(0, 500) : '',
    title: typeof rawVideo.title === 'string' ? rawVideo.title.slice(0, 300) : '',
    channelName: typeof rawVideo.channelName === 'string' ? rawVideo.channelName.slice(0, 160) : '',
    description: typeof rawVideo.description === 'string' ? rawVideo.description.slice(0, 1000) : '',
    pageType: ['watch', 'shorts', 'browse'].includes(rawVideo.pageType) ? rawVideo.pageType : 'browse',
    durationSeconds: Number.isFinite(rawDuration) && rawDuration > 0 && rawDuration <= 86400
      ? Math.round(rawDuration)
      : null,
    detectedAt: Date.now()
  };
}

/**
 * Handles navigation events on YouTube tabs (SPA history updates and full loads).
 * @param {{ tabId: number, frameId: number, url: string }} details
 */
async function handleYouTubeNavigation(details) {
  if (details.frameId !== 0 || typeof details.tabId !== 'number') return;

  try {
    const state = await readReconciledState();
    await chrome.tabs.sendMessage(details.tabId, {
      type: 'YOUTUBE_NAVIGATION',
      url: details.url,
      state
    });
  } catch (_err) {
    // Content script may still be initializing on fresh navigation.
  }
}

/* -------------------------------------------------------------------------- */
/* Top-level synchronous MV3 event registrations                               */
/* -------------------------------------------------------------------------- */

chrome.runtime.onInstalled.addListener(async () => {
  try {
    await enqueueStateMutation(async () => {
      const stored = await chrome.storage.local.get([STORAGE_KEY, STATS_STORAGE_KEY]);
      if (!stored[STORAGE_KEY]) {
        await persistState(DEFAULT_STATE);
      } else {
        const state = await readReconciledState();
        await updateActionBadge(state);
      }
      if (!stored[STATS_STORAGE_KEY]) {
        await persistStats(DEFAULT_STATS);
      }
    });
  } catch (err) {
    console.error('[FocusGuard] Initialization error:', err);
  }
});

chrome.runtime.onStartup.addListener(async () => {
  try {
    await enqueueStateMutation(async () => {
      const state = await readReconciledState();
      await updateActionBadge(state);
      if (state.studyModeEnabled && state.sessionStatus === 'active' && state.sessionEndsAt) {
        await chrome.alarms.create(SESSION_ALARM_NAME, { when: state.sessionEndsAt });
      }
    });
  } catch (err) {
    console.error('[FocusGuard] Startup sync error:', err);
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== SESSION_ALARM_NAME) return;

  try {
    await enqueueStateMutation(async () => {
      const stored = await chrome.storage.local.get(STORAGE_KEY);
      const current = normalizeState(stored[STORAGE_KEY]);
      if (current.studyModeEnabled && current.sessionStatus === 'active') {
        await completeExpiredSession(current);
      }
    });
  } catch (err) {
    console.error('[FocusGuard] Alarm expiration error:', err);
  }
});

chrome.webNavigation.onHistoryStateUpdated.addListener(
  (details) => {
    void handleYouTubeNavigation(details);
  },
  { url: [{ hostSuffix: 'youtube.com' }] }
);

chrome.webNavigation.onCompleted.addListener(
  (details) => {
    void handleYouTubeNavigation(details);
  },
  { url: [{ hostSuffix: 'youtube.com' }] }
);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') {
    return false;
  }

  (async () => {
    try {
      switch (message.type) {
        case 'GET_STATE': {
          const result = await enqueueStateMutation(async () => {
            const state = await readReconciledState();
            const stats = await readStats();
            const latestAnalysis = await readLatestAnalysis();
            return { ok: true, state, stats, latestAnalysis };
          });
          sendResponse(result);
          break;
        }

        case 'UPDATE_DRAFT_SETTINGS': {
          const result = await enqueueStateMutation(() => updateDraftSettings(message.payload));
          sendResponse(result);
          break;
        }

        case 'UPDATE_TRUSTED_CHANNELS': {
          const result = await enqueueStateMutation(() => updateTrustedChannels(message.payload));
          sendResponse(result);
          break;
        }

        case 'UPDATE_TRANSCRIPT_THRESHOLDS': {
          const result = await enqueueStateMutation(() => updateTranscriptThresholds(message.payload));
          sendResponse(result);
          break;
        }

        case 'UPDATE_AI_PROVIDER':
        case 'SWITCH_AI_PROVIDER': {
          const result = await enqueueStateMutation(() => updateAiProviderSettings(message.payload));
          sendResponse(result);
          break;
        }

        case 'GET_AI_PROVIDER_STATUS': {
          const status = await checkProviderStatusViaBackend(message.payload, 'status');
          sendResponse(status);
          break;
        }

        case 'TEST_AI_PROVIDER_CONNECTION': {
          const status = await checkProviderStatusViaBackend(message.payload, 'test');
          sendResponse(status);
          break;
        }

        case 'GET_CACHED_TRANSCRIPT': {
          const videoId = typeof message.payload?.videoId === 'string'
            ? message.payload.videoId.slice(0, 64)
            : '';
          const data = await readCachedTranscript(videoId);
          sendResponse({ ok: true, cached: Boolean(data), data });
          break;
        }

        case 'START_SESSION': {
          const result = await enqueueStateMutation(() => startFocusSession(message.payload));
          sendResponse(result);
          break;
        }

        case 'PAUSE_SESSION': {
          const result = await enqueueStateMutation(() => pauseFocusSession());
          sendResponse(result);
          break;
        }

        case 'RESUME_SESSION': {
          const result = await enqueueStateMutation(() => resumeFocusSession());
          sendResponse(result);
          break;
        }

        case 'END_SESSION': {
          const result = await enqueueStateMutation(() => stopFocusSession('idle'));
          sendResponse(result);
          break;
        }

        case 'RECORD_MANUAL_ALLOW': {
          const stats = await enqueueStateMutation(async () => {
            const currentStats = await readStats();
            return await persistStats({
              ...currentStats,
              manuallyAllowed: currentStats.manuallyAllowed + 1
            });
          });
          sendResponse({ ok: true, stats });
          break;
        }

        case 'RESET_STATS': {
          const result = await enqueueStateMutation(async () => {
            const current = await readReconciledState();
            if (current.sessionStatus === 'active') {
              await persistState({
                ...current,
                lastResumedAt: Date.now()
              });
            }
            const stats = await persistStats(DEFAULT_STATS);
            return { ok: true, stats };
          });
          sendResponse(result);
          break;
        }

        case 'CONTENT_READY': {
          const state = await enqueueStateMutation(() => readReconciledState());
          sendResponse({ ok: true, state, tabId: sender.tab?.id ?? null });
          break;
        }

        case 'VIDEO_DETECTED': {
          const nextState = await enqueueStateMutation(async () => {
            const current = await readReconciledState();
            const video = sanitizeVideoPayload(message.payload);
            return await persistState({
              ...current,
              lastActiveVideo: video
            });
          });

          sendResponse({
            ok: true,
            state: nextState
          });
          break;
        }

        case 'CLASSIFY_VIDEO': {
          const requestId = typeof message.payload?.requestId === 'string'
            ? message.payload.requestId
            : '';
          const video = sanitizeVideoPayload(message.payload?.video);
          const transcriptPayload = message.payload?.transcript && typeof message.payload.transcript === 'object'
            ? message.payload.transcript
            : { status: 'TRANSCRIPT_UNAVAILABLE', segments: [] };
          const skipStatsIncrement = Boolean(message.payload?.isManualReanalysis);

          if (!video) {
            sendResponse({
              ok: false,
              requestId,
              error: 'Missing video metadata for classification.'
            });
            break;
          }

          const stateSnapshot = await enqueueStateMutation(async () => {
            const current = await readReconciledState();
            return await persistState({
              ...current,
              lastActiveVideo: video
            });
          });

          if (!stateSnapshot.studyModeEnabled || stateSnapshot.sessionStatus !== 'active') {
            sendResponse({
              ok: true,
              requestId,
              videoId: video.videoId,
              studyModeEnabled: false,
              outcome: 'ALLOW',
              confidence: 1,
              reason: 'Study Mode is turned off.',
              matchedTopic: '',
              source: 'state',
              transcriptStatus: 'SKIPPED',
              transcriptAnalysis: null
            });
            break;
          }

          const decision = await evaluateVideoWithTranscriptIntelligence(
            video,
            stateSnapshot.studyTopic,
            stateSnapshot,
            transcriptPayload
          );

          await persistLatestAnalysis({
            videoId: video.videoId,
            url: video.url,
            title: video.title,
            channelName: video.channelName,
            studyTopic: stateSnapshot.studyTopic,
            evaluatedAt: Date.now(),
            outcome: decision.outcome,
            provider: decision.provider || stateSnapshot.aiProvider,
            model: decision.model,
            source: decision.source,
            cached: Boolean(decision.cached),
            transcriptStatus: decision.transcriptStatus || decision.transcriptAnalysis?.status || 'TRANSCRIPT_UNAVAILABLE',
            transcriptAnalysis: decision.transcriptAnalysis || null
          });

          // Record session statistics only if the session is still active
          const latestState = await enqueueStateMutation(async () => {
            const current = await readReconciledState();
            if (!current.studyModeEnabled || current.sessionStatus !== 'active') {
              return current;
            }
            if (!skipStatsIncrement) {
              const stats = await readStats();
              await persistStats({
                ...stats,
                videosChecked: stats.videosChecked + 1,
                relevantAllowed: stats.relevantAllowed + (decision.outcome === 'ALLOW' ? 1 : 0),
                distractingBlocked: stats.distractingBlocked + (decision.outcome === 'BLOCK' ? 1 : 0)
              });
            }
            return current;
          });

          console.info(
            '[FocusGuard] Classified video:',
            video.videoId || video.url,
            '->',
            decision.outcome,
            `(${decision.source})`,
            `(${video.title || 'untitled'})`
          );

          sendResponse({
            ok: true,
            requestId,
            videoId: video.videoId,
            studyModeEnabled: latestState.studyModeEnabled,
            studyTopic: latestState.studyTopic,
            ...decision
          });
          break;
        }

        case 'ANALYZE_MANUAL_TRANSCRIPT_FOR_ACTIVE': {
          const manualTranscript = typeof message.payload?.manualTranscript === 'string'
            ? message.payload.manualTranscript.trim()
            : '';
          if (!manualTranscript) {
            sendResponse({ ok: false, error: 'Please paste a transcript before analyzing.' });
            break;
          }

          const current = await enqueueStateMutation(() => readReconciledState());
          const video = sanitizeVideoPayload(message.payload?.video) || current.lastActiveVideo;
          if (!video) {
            sendResponse({ ok: false, error: 'Open a YouTube video first so FocusGuard knows which video to evaluate.' });
            break;
          }
          if (!current.studyTopic?.trim()) {
            sendResponse({ ok: false, error: 'Enter or start a study topic before running transcript verification.' });
            break;
          }

          const analyzed = await analyzeTranscriptViaBackend(
            video,
            current.studyTopic,
            {
              status: 'MANUAL',
              transcriptSource: 'manual',
              segments: [],
              manualTranscript
            },
            current
          );

          const latestRecord = {
            videoId: video.videoId,
            url: video.url,
            title: video.title,
            channelName: video.channelName,
            studyTopic: current.studyTopic,
            evaluatedAt: Date.now(),
            outcome: analyzed.outcome,
            provider: analyzed.provider || current.aiProvider,
            model: analyzed.model,
            source: analyzed.source,
            cached: Boolean(analyzed.cached),
            transcriptStatus: analyzed.transcriptStatus || analyzed.transcriptAnalysis?.status || 'ANALYZED',
            transcriptAnalysis: analyzed.transcriptAnalysis || null
          };
          await persistLatestAnalysis(latestRecord);

          // Notify active YouTube tabs so the content script overlay updates too.
          try {
            const tabs = await chrome.tabs.query({ url: YOUTUBE_URL_PATTERNS });
            for (const tab of tabs) {
              if (typeof tab.id === 'number') {
                try {
                  await chrome.tabs.sendMessage(tab.id, {
                    type: 'TRANSCRIPT_ANALYSIS_UPDATED',
                    videoId: video.videoId,
                    result: analyzed,
                    latestAnalysis: latestRecord
                  });
                } catch (_tabErr) {
                  // Tab may not have content script ready yet.
                }
              }
            }
          } catch (_err) {
            // Best-effort tab notification.
          }

          sendResponse({ ok: true, result: analyzed, latestAnalysis: latestRecord });
          break;
        }

        case 'GET_ACTIVE_VIDEO_INFO': {
          const current = await enqueueStateMutation(() => readReconciledState());
          const info = await queryActiveYouTubeTabInfo(current.lastActiveVideo);
          if (info.video && info.video.videoId !== current.lastActiveVideo?.videoId) {
            await enqueueStateMutation(async () => {
              const latest = await readReconciledState();
              return await persistState({ ...latest, lastActiveVideo: info.video });
            });
          }
          sendResponse({
            ok: true,
            video: info.video,
            latestTopicFinder: info.latestTopicFinder
          });
          break;
        }

        case 'UPDATE_TOPIC_FINDER_INPUTS': {
          const result = await enqueueStateMutation(() => updateTopicFinderInputs(message.payload));
          sendResponse(result);
          break;
        }

        case 'ANALYZE_TOPIC_FINDER': {
          const current = await enqueueStateMutation(async () => {
            await updateTopicFinderInputs(message.payload || {});
            return await readReconciledState();
          });
          const outcome = await runTopicFinderAnalysis(message.payload || {}, current);
          sendResponse(outcome);
          break;
        }

        case 'CLEAR_TOPIC_FINDER_FOR_VIDEO': {
          const currentLatest = await readLatestTopicFinder();
          const newVideoId = typeof message.payload?.videoId === 'string' ? message.payload.videoId : '';
          if (currentLatest && currentLatest.videoId && newVideoId && currentLatest.videoId !== newVideoId) {
            await persistLatestTopicFinder(null);
          }
          sendResponse({ ok: true });
          break;
        }

        default: {
          sendResponse({ ok: false, error: `Unknown message type: ${message.type}` });
        }
      }
    } catch (err) {
      console.error(`[FocusGuard] Error handling message "${message.type}":`, err);
      sendResponse({ ok: false, error: err?.message || 'Internal service worker error' });
    }
  })();

  return true; // Keep message channel open for async sendResponse.
});
