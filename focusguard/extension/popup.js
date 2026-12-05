/**
 * FocusGuard Popup Script
 *
 * Hydrates UI and local session statistics from chrome.storage via the
 * background service worker, manages Start / Pause / Resume / End Session
 * flows with persistent timestamps, and lets learners customize trusted
 * educational channels.
 */

const STORAGE_KEY = 'focusGuardState';
const STATS_STORAGE_KEY = 'focusGuardStats';
const LATEST_ANALYSIS_KEY = 'focusGuardLatestAnalysis';
const LATEST_TOPIC_FINDER_KEY = 'focusGuardLatestTopicFinder';

const els = {
  popupShell: document.getElementById('popup-shell'),
  studyModeToggle: document.getElementById('study-mode-toggle'),
  studyModeState: document.getElementById('study-mode-state'),
  statusPill: document.getElementById('status-pill'),
  statusBadgeText: document.getElementById('status-badge-text'),
  sessionMeta: document.getElementById('session-meta'),
  timerDisplay: document.getElementById('timer-display'),
  sessionProgress: document.getElementById('session-progress'),
  sessionProgressFill: document.getElementById('session-progress-fill'),
  statusMessage: document.getElementById('status-message'),
  sessionForm: document.getElementById('session-form'),
  studyTopicInput: document.getElementById('study-topic'),
  topicError: document.getElementById('topic-error'),
  durationRadios: Array.from(document.querySelectorAll('input[name="duration"]')),
  trustedCountBadge: document.getElementById('trusted-count-badge'),
  customChannelInput: document.getElementById('custom-channel-input'),
  addChannelBtn: document.getElementById('add-channel-btn'),
  channelFeedback: document.getElementById('channel-feedback'),
  trustedEmpty: document.getElementById('trusted-empty'),
  customChannelsList: document.getElementById('custom-channels-list'),
  thresholdSummaryBadge: document.getElementById('threshold-summary-badge'),
  allowThresholdInput: document.getElementById('allow-threshold-input'),
  blockThresholdInput: document.getElementById('block-threshold-input'),
  saveThresholdsBtn: document.getElementById('save-thresholds-btn'),
  activeProviderBadge: document.getElementById('active-provider-badge'),
  providerSummaryLabel: document.getElementById('provider-summary-label'),
  providerConnPill: document.getElementById('provider-conn-pill'),
  providerRadios: Array.from(document.querySelectorAll('input[name="aiProvider"]')),
  providerReadoutName: document.getElementById('provider-readout-name'),
  providerReadoutRuntime: document.getElementById('provider-readout-runtime'),
  providerReadoutModel: document.getElementById('provider-readout-model'),
  providerReadoutConnection: document.getElementById('provider-readout-connection'),
  providerReadoutAvailability: document.getElementById('provider-readout-availability'),
  ollamaSettingsFields: document.getElementById('ollama-settings-fields'),
  ollamaModelInput: document.getElementById('ollama-model-input'),
  ollamaEndpointInput: document.getElementById('ollama-endpoint-input'),
  ollamaCtxInput: document.getElementById('ollama-ctx-input'),
  providerErrorBox: document.getElementById('provider-error-box'),
  providerErrorText: document.getElementById('provider-error-text'),
  providerRetryBtn: document.getElementById('provider-retry-btn'),
  providerSwitchGeminiBtn: document.getElementById('provider-switch-gemini-btn'),
  saveProviderBtn: document.getElementById('save-provider-btn'),
  testProviderBtn: document.getElementById('test-provider-btn'),
  tfDurationPill: document.getElementById('tf-duration-pill'),
  tfVideoTitle: document.getElementById('tf-video-title'),
  tfVideoChannel: document.getElementById('tf-video-channel'),
  tfPrimaryTopicInput: document.getElementById('tf-primary-topic-input'),
  tfSubtopicInput: document.getElementById('tf-subtopic-input'),
  tfAddSubtopicBtn: document.getElementById('tf-add-subtopic-btn'),
  tfSubtopicsChips: document.getElementById('tf-subtopics-chips'),
  tfThresholdSummary: document.getElementById('tf-threshold-summary'),
  tfHighThresholdInput: document.getElementById('tf-high-threshold-input'),
  tfMidThresholdInput: document.getElementById('tf-mid-threshold-input'),
  tfSaveThresholdsBtn: document.getElementById('tf-save-thresholds-btn'),
  tfAnalyzeBtn: document.getElementById('tf-analyze-btn'),
  tfLoadingBox: document.getElementById('tf-loading-box'),
  tfLoadingText: document.getElementById('tf-loading-text'),
  tfErrorBox: document.getElementById('tf-error-box'),
  tfErrorText: document.getElementById('tf-error-text'),
  tfRetryBtn: document.getElementById('tf-retry-btn'),
  tfReportBox: document.getElementById('tf-report-box'),
  tfRecBadge: document.getElementById('tf-rec-badge'),
  tfScoreText: document.getElementById('tf-score-text'),
  tfReasonText: document.getElementById('tf-reason-text'),
  tfApproxNotice: document.getElementById('tf-approx-notice'),
  tfUnavailableBox: document.getElementById('tf-unavailable-box'),
  tfManualTranscript: document.getElementById('tf-manual-transcript'),
  tfManualError: document.getElementById('tf-manual-error'),
  tfManualSubmitBtn: document.getElementById('tf-manual-submit-btn'),
  tfCoverageWrap: document.getElementById('tf-coverage-wrap'),
  tfCoverageTbody: document.getElementById('tf-coverage-tbody'),
  tfSectionsWrap: document.getElementById('tf-sections-wrap'),
  tfSeekFeedback: document.getElementById('tf-seek-feedback'),
  tfSectionsList: document.getElementById('tf-sections-list'),
  tfSummaryToggle: document.getElementById('tf-summary-toggle'),
  tfSummaryPanel: document.getElementById('tf-summary-panel'),
  tfSummaryOverview: document.getElementById('tf-summary-overview'),
  tfSummaryMain: document.getElementById('tf-summary-main'),
  tfSummaryMissing: document.getElementById('tf-summary-missing'),
  tfSummaryRecommended: document.getElementById('tf-summary-recommended'),
  tfSummaryVerdict: document.getElementById('tf-summary-verdict'),
  tfSummaryNote: document.getElementById('tf-summary-note'),
  toggleAnalysisBtn: document.getElementById('toggle-analysis-btn'),
  analysisDecisionBadge: document.getElementById('analysis-decision-badge'),
  analysisScoreText: document.getElementById('analysis-score-text'),
  analysisDetailsPanel: document.getElementById('analysis-details-panel'),
  analysisVideoTitle: document.getElementById('analysis-video-title'),
  analysisStatusLine: document.getElementById('analysis-status-line'),
  analysisSummaryText: document.getElementById('analysis-summary-text'),
  analysisRelevantWrap: document.getElementById('analysis-relevant-wrap'),
  analysisRelevantList: document.getElementById('analysis-relevant-list'),
  analysisIrrelevantWrap: document.getElementById('analysis-irrelevant-wrap'),
  analysisIrrelevantList: document.getElementById('analysis-irrelevant-list'),
  popupManualTranscript: document.getElementById('popup-manual-transcript'),
  popupManualError: document.getElementById('popup-manual-error'),
  popupManualSubmitBtn: document.getElementById('popup-manual-submit-btn'),
  lockHint: document.getElementById('lock-hint'),
  pauseResumeBtn: document.getElementById('pause-resume-btn'),
  sessionActionBtn: document.getElementById('session-action-btn'),
  runtimeError: document.getElementById('runtime-error'),
  runtimeErrorText: document.getElementById('runtime-error-text'),
  retrySyncBtn: document.getElementById('retry-sync-btn'),
  resetStatsBtn: document.getElementById('reset-stats-btn'),
  statChecked: document.getElementById('stat-checked'),
  statAllowed: document.getElementById('stat-allowed'),
  statBlocked: document.getElementById('stat-blocked'),
  statManual: document.getElementById('stat-manual'),
  statDuration: document.getElementById('stat-duration')
};

let currentState = {
  studyModeEnabled: false,
  studyTopic: '',
  durationMinutes: 25,
  sessionStatus: 'idle',
  sessionStartedAt: null,
  sessionEndsAt: null,
  pausedRemainingMs: null,
  elapsedActiveMs: 0,
  lastResumedAt: null,
  customTrustedChannels: [],
  transcriptThresholds: {
    allowMinScore: 70,
    blockMaxScore: 25,
    minConfidence: 0.6
  },
  aiProvider: 'gemini',
  ollamaConfig: {
    endpoint: 'http://localhost:11434',
    model: 'qwen3.5:4b',
    temperature: 0.1,
    numCtx: 4096,
    numPredict: 512
  },
  requestedSubtopics: [],
  topicFinderThresholds: {
    highlyRecommendedMinScore: 80,
    partiallyUsefulMinScore: 50
  },
  lastActiveVideo: null
};

let latestAnalysisRecord = null;
let lastProviderProbe = null;
let activeTopicFinderVideo = null;
let latestTopicFinderRecord = null;
let draftSubtopics = [];

let currentStats = {
  videosChecked: 0,
  relevantAllowed: 0,
  distractingBlocked: 0,
  manuallyAllowed: 0,
  focusDurationMs: 0
};

let countdownIntervalId = null;
let topicSaveDebounceId = null;
let isReconcilingExpiration = false;
let isSessionTransitioning = false;

function cancelPendingDraftSave() {
  if (topicSaveDebounceId) {
    clearTimeout(topicSaveDebounceId);
    topicSaveDebounceId = null;
  }
}

function setSessionControlsPending(pending) {
  isSessionTransitioning = pending;
  els.sessionActionBtn.disabled = pending;
  els.pauseResumeBtn.disabled = pending;
  els.studyModeToggle.disabled = pending;
}

function formatDurationMs(ms) {
  const safeMs = Math.max(0, ms);
  const totalSeconds = Math.ceil(safeMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function formatStatsDuration(ms) {
  const totalSeconds = Math.floor(Math.max(0, ms) / 1000);
  if (totalSeconds === 0) return '0m';
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m`;
  }
  return secs > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${mins}m`;
}

async function sendToBackground(type, payload) {
  const response = await chrome.runtime.sendMessage({ type, payload });
  if (!response || response.ok === false) {
    throw new Error(response?.error || 'Request to background service worker failed.');
  }
  return response;
}

function setTopicError(message) {
  if (message) {
    els.topicError.textContent = message;
    els.topicError.hidden = false;
    els.studyTopicInput.setAttribute('aria-invalid', 'true');
  } else {
    els.topicError.textContent = '';
    els.topicError.hidden = true;
    els.studyTopicInput.removeAttribute('aria-invalid');
  }
}

function setRuntimeError(message) {
  if (message) {
    els.runtimeErrorText.textContent = message;
    els.runtimeError.hidden = false;
  } else {
    els.runtimeErrorText.textContent = '';
    els.runtimeError.hidden = true;
  }
}

function setChannelFeedback(message) {
  if (message) {
    els.channelFeedback.textContent = message;
    els.channelFeedback.hidden = false;
  } else {
    els.channelFeedback.textContent = '';
    els.channelFeedback.hidden = true;
  }
}

function getSelectedDuration() {
  const checked = els.durationRadios.find((radio) => radio.checked);
  return Number(checked?.value || currentState.durationMinutes || 25);
}

/**
 * Updates live countdown display, progress bar, and real-time Focus Duration stat.
 */
function updateLiveTimerView() {
  const totalSessionMs = Math.max(1, Number(currentState.durationMinutes || 25) * 60 * 1000);
  const isActive = Boolean(currentState.studyModeEnabled && currentState.sessionStatus === 'active');
  const isPaused = currentState.sessionStatus === 'paused' && typeof currentState.pausedRemainingMs === 'number';

  if (isActive && currentState.sessionEndsAt) {
    const now = Date.now();
    const remainingMs = Math.max(0, currentState.sessionEndsAt - now);
    const elapsedPct = Math.min(100, Math.max(0, Math.round(((totalSessionMs - remainingMs) / totalSessionMs) * 100)));

    els.timerDisplay.textContent = formatDurationMs(remainingMs);
    els.sessionProgressFill.style.width = `${elapsedPct}%`;
    els.sessionProgress.setAttribute('aria-valuenow', String(elapsedPct));

    // Add live active segment onto committed stats focusDurationMs without double counting.
    const segmentStart = currentState.lastResumedAt || currentState.sessionStartedAt || now;
    const liveSegmentMs = Math.max(0, Math.min(now, currentState.sessionEndsAt) - segmentStart);
    els.statDuration.textContent = formatStatsDuration(currentStats.focusDurationMs + liveSegmentMs);

    if (remainingMs <= 0 && !isReconcilingExpiration) {
      void reconcileExpiredTimer();
    }
    return;
  }

  if (isPaused) {
    const remainingMs = Math.max(0, currentState.pausedRemainingMs);
    const elapsedPct = Math.min(100, Math.max(0, Math.round(((totalSessionMs - remainingMs) / totalSessionMs) * 100)));
    els.timerDisplay.textContent = formatDurationMs(remainingMs);
    els.sessionProgressFill.style.width = `${elapsedPct}%`;
    els.sessionProgress.setAttribute('aria-valuenow', String(elapsedPct));
    els.statDuration.textContent = formatStatsDuration(currentStats.focusDurationMs);
    return;
  }

  const presetMinutes = getSelectedDuration();
  els.timerDisplay.textContent = `${String(presetMinutes).padStart(2, '0')}:00`;
  const pct = currentState.sessionStatus === 'completed' ? 100 : 0;
  els.sessionProgressFill.style.width = `${pct}%`;
  els.sessionProgress.setAttribute('aria-valuenow', String(pct));
  els.statDuration.textContent = formatStatsDuration(currentStats.focusDurationMs);
}

async function reconcileExpiredTimer() {
  isReconcilingExpiration = true;
  try {
    await refreshStateFromBackground();
  } finally {
    isReconcilingExpiration = false;
  }
}

function syncCountdownTicker() {
  const isActive = Boolean(currentState.studyModeEnabled && currentState.sessionStatus === 'active');

  if (isActive && !countdownIntervalId) {
    countdownIntervalId = setInterval(updateLiveTimerView, 250);
  } else if (!isActive && countdownIntervalId) {
    clearInterval(countdownIntervalId);
    countdownIntervalId = null;
  }
}

function renderTrustedChannels(channels) {
  const list = Array.isArray(channels) ? channels : [];
  els.trustedCountBadge.textContent = `Defaults + ${list.length}`;
  els.trustedEmpty.hidden = list.length > 0;
  els.customChannelsList.replaceChildren();

  for (const channelName of list) {
    const li = document.createElement('li');
    li.className = 'channel-chip';

    const nameSpan = document.createElement('span');
    nameSpan.textContent = channelName;

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'channel-chip-remove';
    removeBtn.setAttribute('aria-label', `Remove ${channelName} from trusted channels`);
    removeBtn.textContent = '×';
    removeBtn.addEventListener('click', () => {
      void handleRemoveTrustedChannel(channelName);
    });

    li.append(nameSpan, removeBtn);
    els.customChannelsList.appendChild(li);
  }
}

function renderStats(stats) {
  if (!stats || typeof stats !== 'object') return;
  currentStats = { ...currentStats, ...stats };

  els.statChecked.textContent = String(currentStats.videosChecked || 0);
  els.statAllowed.textContent = String(currentStats.relevantAllowed || 0);
  els.statBlocked.textContent = String(currentStats.distractingBlocked || 0);
  els.statManual.textContent = String(currentStats.manuallyAllowed || 0);
  updateLiveTimerView();
}

function renderState(state, stats) {
  if (els.popupShell) {
    els.popupShell.dataset.hydrated = 'true';
  }
  if (!isSessionTransitioning) {
    els.studyModeToggle.disabled = false;
    els.sessionActionBtn.disabled = false;
  }

  if (state && typeof state === 'object') {
    currentState = { ...currentState, ...state };
  }
  if (stats && typeof stats === 'object') {
    currentStats = { ...currentStats, ...stats };
  }

  const isActive = Boolean(currentState.studyModeEnabled && currentState.sessionStatus === 'active');
  const isPaused = currentState.sessionStatus === 'paused';
  const isCompleted = !isActive && !isPaused && currentState.sessionStatus === 'completed';
  const isLocked = isActive || isPaused;

  els.studyModeToggle.checked = isActive;
  els.studyModeState.textContent = isActive ? 'ON' : 'OFF';

  if (document.activeElement !== els.studyTopicInput) {
    els.studyTopicInput.value = currentState.studyTopic || '';
  }
  els.studyTopicInput.disabled = isLocked;

  for (const radio of els.durationRadios) {
    radio.checked = Number(radio.value) === Number(currentState.durationMinutes);
    radio.disabled = isLocked;
  }

  els.lockHint.hidden = !isLocked;
  renderTrustedChannels(currentState.customTrustedChannels);
  renderThresholds(currentState.transcriptThresholds);
  const syncedProvider = currentState.aiProvider === 'ollama' ? 'ollama' : 'gemini';
  for (const radio of els.providerRadios) {
    radio.checked = radio.value === syncedProvider;
  }
  renderProviderSection();
  renderLatestTranscriptAnalysis(latestAnalysisRecord);

  if (isActive) {
    els.statusPill.dataset.state = 'active';
    els.statusBadgeText.textContent = 'Study Mode Active';
    els.sessionMeta.textContent = `${currentState.durationMinutes} min session`;
    els.statusMessage.textContent = `Studying: ${currentState.studyTopic}. YouTube checks align with your topic.`;
    els.pauseResumeBtn.hidden = false;
    els.pauseResumeBtn.textContent = 'Pause';
    els.pauseResumeBtn.classList.remove('is-resume-cta');
    els.sessionActionBtn.textContent = 'End Session';
    els.sessionActionBtn.classList.add('is-active-session');
  } else if (isPaused) {
    els.statusPill.dataset.state = 'paused';
    els.statusBadgeText.textContent = 'Session Paused';
    els.sessionMeta.textContent = `${currentState.durationMinutes} min session`;
    els.statusMessage.textContent = `Paused "${currentState.studyTopic}". Resume anytime to re-enable Study Mode.`;
    els.pauseResumeBtn.hidden = false;
    els.pauseResumeBtn.textContent = 'Resume';
    els.pauseResumeBtn.classList.add('is-resume-cta');
    els.sessionActionBtn.textContent = 'End Session';
    els.sessionActionBtn.classList.add('is-active-session');
  } else if (isCompleted) {
    els.statusPill.dataset.state = 'completed';
    els.statusBadgeText.textContent = 'Session Complete';
    els.sessionMeta.textContent = `${currentState.durationMinutes} min completed`;
    els.statusMessage.textContent = `Timer finished for "${currentState.studyTopic || 'your session'}". Study Mode exited automatically.`;
    els.pauseResumeBtn.hidden = true;
    els.sessionActionBtn.textContent = 'Start Focus Session';
    els.sessionActionBtn.classList.remove('is-active-session');
  } else {
    els.statusPill.dataset.state = 'idle';
    els.statusBadgeText.textContent = 'Idle';
    els.sessionMeta.textContent = `${currentState.durationMinutes} min preset`;
    els.statusMessage.textContent = currentState.studyTopic.trim()
      ? `Ready to study "${currentState.studyTopic.trim()}" for ${currentState.durationMinutes} minutes.`
      : 'Enter a study topic and choose a focus duration to begin.';
    els.pauseResumeBtn.hidden = true;
    els.sessionActionBtn.textContent = 'Start Focus Session';
    els.sessionActionBtn.classList.remove('is-active-session');
  }

  renderStats(currentStats);
  syncCountdownTicker();
}

async function refreshStateFromBackground() {
  try {
    const response = await sendToBackground('GET_STATE');
    setRuntimeError('');
    if (response.latestAnalysis !== undefined) {
      latestAnalysisRecord = response.latestAnalysis;
    }
    renderState(response.state, response.stats);
    void refreshProviderStatus();
  } catch (err) {
    if (els.popupShell) {
      els.popupShell.dataset.hydrated = 'true';
    }
    els.studyModeToggle.disabled = false;
    els.sessionActionBtn.disabled = false;
    els.statusPill.dataset.state = 'idle';
    els.statusBadgeText.textContent = 'Unavailable';
    els.statusMessage.textContent = 'Could not reach FocusGuard background service.';
    setRuntimeError(err.message || 'Unable to connect to FocusGuard background worker.');
  }
}

async function persistDraftSettings() {
  if (isSessionTransitioning || currentState.sessionStatus === 'active' || currentState.sessionStatus === 'paused') {
    return;
  }

  try {
    const response = await sendToBackground('UPDATE_DRAFT_SETTINGS', {
      studyTopic: els.studyTopicInput.value,
      durationMinutes: getSelectedDuration()
    });
    if (!isSessionTransitioning && response?.state && response.state.sessionStatus !== 'active') {
      renderState(response.state, response.stats);
    }
  } catch (err) {
    setRuntimeError(err.message || 'Could not save study settings.');
  }
}

async function handleStartSession() {
  if (isSessionTransitioning) return;

  cancelPendingDraftSave();
  setRuntimeError('');
  const topic = els.studyTopicInput.value.trim();

  if (!topic) {
    els.studyModeToggle.checked = false;
    els.studyModeState.textContent = 'OFF';
    setTopicError('Enter a study topic before starting Study Mode.');
    els.studyTopicInput.focus();
    return;
  }

  setTopicError('');
  setSessionControlsPending(true);

  try {
    const response = await sendToBackground('START_SESSION', {
      studyTopic: topic,
      durationMinutes: getSelectedDuration()
    });
    renderState(response.state, response.stats);
  } catch (err) {
    els.studyModeToggle.checked = false;
    els.studyModeState.textContent = 'OFF';
    setRuntimeError(err.message || 'Failed to start focus session.');
  } finally {
    setSessionControlsPending(false);
  }
}

async function handlePauseOrResumeSession() {
  if (isSessionTransitioning) return;

  setRuntimeError('');
  setSessionControlsPending(true);

  const actionType = currentState.sessionStatus === 'paused' ? 'RESUME_SESSION' : 'PAUSE_SESSION';
  try {
    const response = await sendToBackground(actionType);
    renderState(response.state, response.stats);
  } catch (err) {
    setRuntimeError(err.message || 'Failed to update session state.');
  } finally {
    setSessionControlsPending(false);
  }
}

async function handleEndSession() {
  if (isSessionTransitioning) return;

  cancelPendingDraftSave();
  setRuntimeError('');
  setSessionControlsPending(true);

  try {
    const response = await sendToBackground('END_SESSION');
    renderState(response.state, response.stats);
  } catch (err) {
    els.studyModeToggle.checked = Boolean(currentState.studyModeEnabled);
    els.studyModeState.textContent = els.studyModeToggle.checked ? 'ON' : 'OFF';
    setRuntimeError(err.message || 'Failed to end focus session.');
  } finally {
    setSessionControlsPending(false);
  }
}

async function handleAddTrustedChannel() {
  const channel = els.customChannelInput.value.trim();
  if (!channel) {
    setChannelFeedback('Enter a channel name to add.');
    els.customChannelInput.focus();
    return;
  }

  const existing = currentState.customTrustedChannels || [];
  if (existing.some((item) => item.toLowerCase() === channel.toLowerCase())) {
    setChannelFeedback(`"${channel}" is already in your trusted list.`);
    return;
  }

  setChannelFeedback('');
  const next = [...existing, channel];
  els.customChannelInput.value = '';

  try {
    const response = await sendToBackground('UPDATE_TRUSTED_CHANNELS', {
      customTrustedChannels: next
    });
    renderState(response.state, response.stats);
  } catch (err) {
    setRuntimeError(err.message || 'Could not save trusted channel.');
  }
}

async function handleRemoveTrustedChannel(channelToRemove) {
  const next = (currentState.customTrustedChannels || []).filter(
    (item) => item.toLowerCase() !== channelToRemove.toLowerCase()
  );

  try {
    const response = await sendToBackground('UPDATE_TRUSTED_CHANNELS', {
      customTrustedChannels: next
    });
    renderState(response.state, response.stats);
  } catch (err) {
    setRuntimeError(err.message || 'Could not remove trusted channel.');
  }
}

async function handleResetStats() {
  try {
    const response = await sendToBackground('RESET_STATS');
    renderStats(response.stats);
  } catch (err) {
    setRuntimeError(err.message || 'Could not reset statistics.');
  }
}

/* -------------------------------------------------------------------------- */
/* Transcript Intelligence & Threshold Controls                               */
/* -------------------------------------------------------------------------- */

function formatSectionTime(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function renderThresholds(thresholds) {
  const cfg = thresholds || currentState.transcriptThresholds || { allowMinScore: 70, blockMaxScore: 25 };
  els.thresholdSummaryBadge.textContent = `Allow ≥${cfg.allowMinScore}% · Block ≤${cfg.blockMaxScore}%`;
  if (document.activeElement !== els.allowThresholdInput) {
    els.allowThresholdInput.value = String(cfg.allowMinScore);
  }
  if (document.activeElement !== els.blockThresholdInput) {
    els.blockThresholdInput.value = String(cfg.blockMaxScore);
  }
}

async function seekActiveTabTimestamp(videoId, startSeconds, topic) {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (tab && typeof tab.id === 'number') {
      await chrome.tabs.sendMessage(tab.id, {
        type: 'SEEK_VIDEO_TIMESTAMP',
        videoId,
        startSeconds,
        topic
      });
    }
  } catch (_err) {
    // Active tab may not be a YouTube watch page.
  }
}

function renderLatestTranscriptAnalysis(record) {
  latestAnalysisRecord = record || null;
  if (!record || !record.transcriptAnalysis) {
    els.analysisDecisionBadge.dataset.tone = 'neutral';
    els.analysisDecisionBadge.textContent = 'Idle';
    els.analysisScoreText.textContent = 'Open a YouTube video during Study Mode to inspect transcript relevance.';
    els.analysisVideoTitle.textContent = '';
    els.analysisStatusLine.textContent = '';
    els.analysisSummaryText.textContent = '';
    els.analysisRelevantWrap.hidden = true;
    els.analysisIrrelevantWrap.hidden = true;
    return;
  }

  const analysis = record.transcriptAnalysis;
  const rawDecision = String(analysis.decision || '').toUpperCase();
  let tone = 'partial';
  let badgeText = `? Uncertain · ${record.outcome || 'REVIEW'}`;

  if (rawDecision === 'RELEVANT' || record.outcome === 'ALLOW') {
    tone = 'relevant';
    badgeText = `✓ Relevant · ${record.outcome || 'ALLOW'}`;
  } else if (rawDecision === 'UNRELATED' || record.outcome === 'BLOCK') {
    tone = 'unrelated';
    badgeText = `✕ Unrelated · ${record.outcome || 'BLOCK'}`;
  } else if (rawDecision === 'PARTIALLY_RELEVANT') {
    tone = 'partial';
    badgeText = `◐ Partially Relevant · ${record.outcome || 'REVIEW'}`;
  }

  els.analysisDecisionBadge.dataset.tone = tone;
  els.analysisDecisionBadge.textContent = badgeText;

  const statusTag = record.transcriptStatus || analysis.status || 'TRANSCRIPT_UNAVAILABLE';
  const confPct = Math.round((Number(analysis.confidence) || 0) * 100);
  if (analysis.status === 'ANALYZED') {
    els.analysisScoreText.textContent = `${analysis.relevance_score}% relevance · ${confPct}% confidence · ${record.cached ? 'Cached' : statusTag}`;
  } else {
    els.analysisScoreText.textContent = `${statusTag} · ${analysis.reason || record.reason || 'Metadata review fallback active.'}`;
  }

  els.analysisVideoTitle.textContent = record.title || record.videoId || 'Current video';
  els.analysisStatusLine.textContent = `Status: ${statusTag} · Topic: ${record.studyTopic || analysis.study_topic || ''}`;
  els.analysisSummaryText.textContent = analysis.summary || analysis.reason || '';

  els.analysisRelevantList.replaceChildren();
  const rel = Array.isArray(analysis.relevant_sections) ? analysis.relevant_sections : [];
  for (const sec of rel) {
    const li = document.createElement('li');
    const rangeLabel = `${formatSectionTime(sec.start_time)} – ${formatSectionTime(sec.end_time)}`;
    if (analysis.has_real_timestamps !== false) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'analysis-ts-btn';
      btn.setAttribute('aria-label', `Jump to ${rangeLabel}, ${sec.topic}`);
      const left = document.createElement('span');
      left.textContent = `${rangeLabel} | ${sec.topic}`;
      const right = document.createElement('span');
      right.textContent = 'Jump →';
      btn.append(left, right);
      btn.addEventListener('click', () => {
        void seekActiveTabTimestamp(record.videoId, sec.start_time, sec.topic);
      });
      li.appendChild(btn);
    } else {
      const row = document.createElement('div');
      row.className = 'analysis-static-row';
      row.textContent = sec.topic;
      li.appendChild(row);
    }
    els.analysisRelevantList.appendChild(li);
  }
  els.analysisRelevantWrap.hidden = rel.length === 0;

  els.analysisIrrelevantList.replaceChildren();
  const irr = Array.isArray(analysis.irrelevant_sections) ? analysis.irrelevant_sections : [];
  for (const sec of irr) {
    const li = document.createElement('li');
    const row = document.createElement('div');
    row.className = 'analysis-static-row';
    const rangeLabel = `${formatSectionTime(sec.start_time)} – ${formatSectionTime(sec.end_time)}`;
    row.textContent = analysis.has_real_timestamps !== false ? `${rangeLabel} | ${sec.topic}` : sec.topic;
    li.appendChild(row);
    els.analysisIrrelevantList.appendChild(li);
  }
  els.analysisIrrelevantWrap.hidden = irr.length === 0;
}

async function handleSaveThresholds() {
  setRuntimeError('');
  els.saveThresholdsBtn.disabled = true;
  try {
    const response = await sendToBackground('UPDATE_TRANSCRIPT_THRESHOLDS', {
      allowMinScore: Number(els.allowThresholdInput.value),
      blockMaxScore: Number(els.blockThresholdInput.value)
    });
    renderState(response.state, response.stats);
  } catch (err) {
    setRuntimeError(err.message || 'Could not update relevance thresholds.');
  } finally {
    els.saveThresholdsBtn.disabled = false;
  }
}

async function handlePopupManualTranscriptSubmit() {
  const text = els.popupManualTranscript.value.trim();
  if (!text) {
    els.popupManualError.textContent = 'Paste a transcript before analyzing.';
    els.popupManualError.hidden = false;
    els.popupManualTranscript.focus();
    return;
  }
  els.popupManualError.hidden = true;
  els.popupManualSubmitBtn.disabled = true;
  els.popupManualSubmitBtn.textContent = 'Analyzing...';

  try {
    const response = await sendToBackground('ANALYZE_MANUAL_TRANSCRIPT_FOR_ACTIVE', {
      manualTranscript: text,
      video: currentState.lastActiveVideo
    });
    if (response?.latestAnalysis) {
      renderLatestTranscriptAnalysis(response.latestAnalysis);
      els.analysisDetailsPanel.hidden = false;
      els.toggleAnalysisBtn.setAttribute('aria-expanded', 'true');
    }
  } catch (err) {
    els.popupManualError.textContent = err.message || 'Manual transcript analysis failed.';
    els.popupManualError.hidden = false;
  } finally {
    els.popupManualSubmitBtn.disabled = false;
    els.popupManualSubmitBtn.textContent = 'Analyze Pasted Transcript';
  }
}

/* -------------------------------------------------------------------------- */
/* AI Provider Selection, Testing & Local Ollama Isolation                    */
/* -------------------------------------------------------------------------- */

function getDraftProviderSelection() {
  const checked = els.providerRadios.find((r) => r.checked);
  return checked ? checked.value : (currentState.aiProvider || 'gemini');
}

function renderProviderSection() {
  renderTopicFinderControls();
  const activeProvider = currentState.aiProvider === 'ollama' ? 'ollama' : 'gemini';
  const ollamaCfg = currentState.ollamaConfig || {
    endpoint: 'http://localhost:11434',
    model: 'qwen3.5:4b',
    numCtx: 4096
  };

  if (document.activeElement !== els.ollamaModelInput) {
    els.ollamaModelInput.value = ollamaCfg.model || 'qwen3.5:4b';
  }
  if (document.activeElement !== els.ollamaEndpointInput) {
    els.ollamaEndpointInput.value = ollamaCfg.endpoint || 'http://localhost:11434';
  }
  if (document.activeElement !== els.ollamaCtxInput) {
    els.ollamaCtxInput.value = String(ollamaCfg.numCtx || 4096);
  }

  const displayProvider = getDraftProviderSelection();
  els.ollamaSettingsFields.hidden = displayProvider !== 'ollama';

  els.activeProviderBadge.dataset.provider = activeProvider;
  els.activeProviderBadge.textContent = activeProvider === 'ollama'
    ? `LOCAL AI · ${ollamaCfg.model || 'qwen3.5:4b'}`
    : 'GEMINI CLOUD';

  els.providerSummaryLabel.textContent = activeProvider === 'ollama'
    ? `Local AI (Ollama · ${ollamaCfg.model || 'qwen3.5:4b'})`
    : 'Gemini Cloud AI · Switch to Local Ollama';

  if (displayProvider === 'ollama') {
    els.providerReadoutName.textContent = 'Local AI';
    els.providerReadoutRuntime.textContent = 'Ollama';
    els.providerReadoutModel.textContent = els.ollamaModelInput.value.trim() || ollamaCfg.model || 'qwen3.5:4b';

    const probe = lastProviderProbe?.ollama || (lastProviderProbe?.provider === 'ollama' ? lastProviderProbe : null);
    if (!probe) {
      els.providerReadoutConnection.dataset.state = '';
      els.providerReadoutConnection.textContent = 'Checking...';
      els.providerReadoutAvailability.dataset.state = '';
      els.providerReadoutAvailability.textContent = 'Checking model...';
      els.providerConnPill.textContent = 'Checking...';
      els.providerErrorBox.hidden = true;
    } else if (probe.connected && probe.modelAvailable) {
      els.providerReadoutConnection.dataset.state = 'ok';
      els.providerReadoutConnection.textContent = 'Connected';
      els.providerReadoutAvailability.dataset.state = 'ok';
      els.providerReadoutAvailability.textContent = `${probe.model} Available`;
      els.providerConnPill.textContent = 'Connected';
      els.providerErrorBox.hidden = true;
    } else {
      els.providerReadoutConnection.dataset.state = probe.connected ? 'ok' : 'error';
      els.providerReadoutConnection.textContent = probe.connected ? 'Connected' : 'Disconnected';
      els.providerReadoutAvailability.dataset.state = 'error';
      els.providerReadoutAvailability.textContent = probe.connected ? `${probe.model} Unavailable` : 'Unavailable';
      els.providerConnPill.textContent = probe.connected ? 'Model missing' : 'Disconnected';
      els.providerErrorText.textContent =
        probe.error
          ? `${probe.error}${probe.instructions ? ` ${probe.instructions}` : ''}`
          : 'Local AI is unavailable. Please start Ollama and retry.';
      els.providerSwitchGeminiBtn.hidden = false;
      els.providerErrorBox.hidden = false;
    }
  } else {
    els.providerReadoutName.textContent = 'Gemini Cloud AI';
    els.providerReadoutRuntime.textContent = 'Google Gemini REST';
    const gProbe = lastProviderProbe?.gemini || (lastProviderProbe?.provider === 'gemini' ? lastProviderProbe : null);
    els.providerReadoutModel.textContent = gProbe?.model || 'gemini-2.5-flash';
    if (!gProbe) {
      els.providerReadoutConnection.dataset.state = '';
      els.providerReadoutConnection.textContent = 'Checking...';
      els.providerReadoutAvailability.dataset.state = '';
      els.providerReadoutAvailability.textContent = 'Checking key...';
      els.providerConnPill.textContent = 'Gemini';
      els.providerErrorBox.hidden = true;
    } else if (gProbe.configured || gProbe.connected) {
      els.providerReadoutConnection.dataset.state = 'ok';
      els.providerReadoutConnection.textContent = 'Connected';
      els.providerReadoutAvailability.dataset.state = 'ok';
      els.providerReadoutAvailability.textContent = 'API key ready';
      els.providerConnPill.textContent = 'Ready';
      els.providerErrorBox.hidden = true;
    } else {
      els.providerReadoutConnection.dataset.state = 'error';
      els.providerReadoutConnection.textContent = 'Key missing';
      els.providerReadoutAvailability.dataset.state = 'error';
      els.providerReadoutAvailability.textContent = 'Add GEMINI_API_KEY in server/.env';
      els.providerConnPill.textContent = 'Key missing';
      els.providerErrorText.textContent = gProbe.error || 'Gemini API key is not configured on backend server.';
      els.providerSwitchGeminiBtn.hidden = true;
      els.providerErrorBox.hidden = false;
    }
  }
}

async function refreshProviderStatus() {
  try {
    const status = await sendToBackground('GET_AI_PROVIDER_STATUS', {
      provider: getDraftProviderSelection(),
      endpoint: els.ollamaEndpointInput.value.trim() || 'http://localhost:11434',
      model: els.ollamaModelInput.value.trim() || 'qwen3.5:4b'
    });
    lastProviderProbe = status;
    renderProviderSection();
  } catch (err) {
    lastProviderProbe = {
      ok: false,
      provider: getDraftProviderSelection(),
      connected: false,
      modelAvailable: false,
      model: els.ollamaModelInput.value.trim() || 'qwen3.5:4b',
      error: err.message || 'Could not reach FocusGuard backend server.'
    };
    renderProviderSection();
  }
}

async function handleSaveProviderSettings() {
  setRuntimeError('');
  els.saveProviderBtn.disabled = true;
  try {
    const selectedProvider = getDraftProviderSelection();
    const response = await sendToBackground('UPDATE_AI_PROVIDER', {
      aiProvider: selectedProvider,
      ollamaConfig: {
        endpoint: els.ollamaEndpointInput.value.trim() || 'http://localhost:11434',
        model: els.ollamaModelInput.value.trim() || 'qwen3.5:4b',
        numCtx: Number(els.ollamaCtxInput.value) || 4096
      }
    });
    renderState(response.state, response.stats);
    await handleTestProviderConnection();
  } catch (err) {
    setRuntimeError(err.message || 'Could not save AI provider settings.');
  } finally {
    els.saveProviderBtn.disabled = false;
  }
}

async function handleTestProviderConnection() {
  els.testProviderBtn.disabled = true;
  els.testProviderBtn.textContent = 'Testing...';
  try {
    const selectedProvider = getDraftProviderSelection();
    const testRes = await sendToBackground('TEST_AI_PROVIDER_CONNECTION', {
      provider: selectedProvider,
      endpoint: els.ollamaEndpointInput.value.trim() || 'http://localhost:11434',
      model: els.ollamaModelInput.value.trim() || 'qwen3.5:4b'
    });
    lastProviderProbe = testRes;
    renderProviderSection();
  } catch (err) {
    lastProviderProbe = {
      ok: false,
      provider: getDraftProviderSelection(),
      connected: false,
      modelAvailable: false,
      error: err.message || 'Local AI is unavailable. Please start Ollama and retry.'
    };
    renderProviderSection();
  } finally {
    els.testProviderBtn.disabled = false;
    els.testProviderBtn.textContent = 'Test Connection';
  }
}

async function handleSwitchProviderToGemini() {
  els.providerSwitchGeminiBtn.disabled = true;
  try {
    const response = await sendToBackground('SWITCH_AI_PROVIDER', {
      aiProvider: 'gemini'
    });
    renderState(response.state, response.stats);
    await refreshProviderStatus();
  } catch (err) {
    setRuntimeError(err.message || 'Could not switch provider to Gemini.');
  } finally {
    els.providerSwitchGeminiBtn.disabled = false;
  }
}

/* -------------------------------------------------------------------------- */
/* AI Topic Finder & Smart Video Navigation                                   */
/* -------------------------------------------------------------------------- */

function normalizePopupSubtopics(rawList) {
  let items = Array.isArray(rawList) ? rawList : String(rawList || '').split(/[\n,;]+/);
  const seen = new Set();
  const normalized = [];
  for (const raw of items) {
    if (typeof raw !== 'string') continue;
    const cleaned = raw.replace(/^[-*•\d.)\s]+/, '').replace(/\s+/g, ' ').trim().slice(0, 100);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(cleaned);
    if (normalized.length >= 12) break;
  }
  return normalized;
}

function renderActiveVideoBanner(video) {
  activeTopicFinderVideo = video || null;
  if (!video || !video.title) {
    els.tfVideoTitle.textContent = 'Open a YouTube video to analyze its topics.';
    els.tfVideoChannel.textContent = '';
    els.tfDurationPill.dataset.tone = 'neutral';
    els.tfDurationPill.textContent = 'No video';
    return;
  }

  els.tfVideoTitle.textContent = video.title;
  els.tfVideoChannel.textContent = video.channelName
    ? `Channel: ${video.channelName}`
    : 'YouTube video ready';
  if (Number(video.durationSeconds) > 0) {
    els.tfDurationPill.dataset.tone = 'relevant';
    els.tfDurationPill.textContent = formatSectionTime(video.durationSeconds);
  } else {
    els.tfDurationPill.dataset.tone = 'neutral';
    els.tfDurationPill.textContent = video.pageType === 'shorts' ? 'Shorts' : 'Live / Active';
  }
}

function renderTopicFinderControls() {
  if (document.activeElement !== els.tfPrimaryTopicInput) {
    els.tfPrimaryTopicInput.value = currentState.studyTopic || '';
  }

  draftSubtopics = normalizePopupSubtopics(currentState.requestedSubtopics || []);
  els.tfSubtopicsChips.replaceChildren();
  for (const topic of draftSubtopics) {
    const li = document.createElement('li');
    li.className = 'tf-chip';
    const label = document.createElement('span');
    label.textContent = topic;
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'tf-chip-remove';
    removeBtn.setAttribute('aria-label', `Remove subtopic ${topic}`);
    removeBtn.textContent = '×';
    removeBtn.addEventListener('click', () => {
      void handleRemoveSubtopicChip(topic);
    });
    li.append(label, removeBtn);
    els.tfSubtopicsChips.appendChild(li);
  }
  els.tfSubtopicsChips.hidden = draftSubtopics.length === 0;

  const tfThresholds = currentState.topicFinderThresholds || {
    highlyRecommendedMinScore: 80,
    partiallyUsefulMinScore: 50
  };
  if (document.activeElement !== els.tfHighThresholdInput) {
    els.tfHighThresholdInput.value = String(tfThresholds.highlyRecommendedMinScore ?? 80);
  }
  if (document.activeElement !== els.tfMidThresholdInput) {
    els.tfMidThresholdInput.value = String(tfThresholds.partiallyUsefulMinScore ?? 50);
  }
  els.tfThresholdSummary.textContent = `${tfThresholds.highlyRecommendedMinScore ?? 80} / ${tfThresholds.partiallyUsefulMinScore ?? 50}`;
}

function setTopicFinderLoading(loading, message = 'Extracting transcript and checking topics...') {
  els.tfLoadingBox.hidden = !loading;
  els.tfLoadingText.textContent = message;
  els.tfAnalyzeBtn.disabled = loading;
  els.tfAnalyzeBtn.textContent = loading ? 'Analyzing Video...' : 'Analyze Video';
}

function setTopicFinderError(message) {
  if (message) {
    els.tfErrorText.textContent = message;
    els.tfErrorBox.hidden = false;
  } else {
    els.tfErrorText.textContent = '';
    els.tfErrorBox.hidden = true;
  }
}

function setSeekFeedback(message, isError = false) {
  if (!message) {
    els.tfSeekFeedback.textContent = '';
    els.tfSeekFeedback.hidden = true;
    delete els.tfSeekFeedback.dataset.tone;
    return;
  }
  els.tfSeekFeedback.textContent = message;
  els.tfSeekFeedback.hidden = false;
  if (isError) {
    els.tfSeekFeedback.dataset.tone = 'error';
  } else {
    delete els.tfSeekFeedback.dataset.tone;
  }
}

async function seekActiveTabWithFeedback(videoId, startSeconds, topicLabel) {
  setSeekFeedback(`Jumping to ${formatSectionTime(startSeconds)} · ${topicLabel}...`);
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs?.[0];
    if (!tab || typeof tab.id !== 'number') {
      setSeekFeedback('Open the active YouTube tab before jumping to a timestamp.', true);
      return;
    }
    const response = await chrome.tabs.sendMessage(tab.id, {
      type: 'SEEK_VIDEO_TIMESTAMP',
      videoId,
      startSeconds,
      topic: topicLabel
    });
    if (response?.ok) {
      const reached = response.seekedTo ?? startSeconds;
      setSeekFeedback(`Jumped to ${formatSectionTime(reached)} · ${topicLabel}`);
    } else {
      setSeekFeedback(response?.error || 'Could not seek player. Start video playback briefly and retry.', true);
    }
  } catch (_err) {
    setSeekFeedback('Could not reach YouTube player in the active tab. Ensure the video tab is active.', true);
  }
}

function renderTopicFinderReport(record) {
  if (
    !record ||
    !record.result ||
    (activeTopicFinderVideo?.videoId && record.videoId && record.videoId !== activeTopicFinderVideo.videoId)
  ) {
    latestTopicFinderRecord = null;
    els.tfReportBox.hidden = true;
    return;
  }

  latestTopicFinderRecord = record;
  const r = record.result;
  els.tfReportBox.hidden = false;
  setSeekFeedback('');

  let tone = 'partial';
  if (r.status === 'TRANSCRIPT_UNAVAILABLE') {
    tone = 'neutral';
  } else if (r.recommendation_tier === 'highly_recommended' || r.recommendation === 'Highly Recommended') {
    tone = 'relevant';
  } else if (r.recommendation_tier === 'not_recommended' || r.recommendation === 'Not Recommended') {
    tone = 'unrelated';
  }

  els.tfRecBadge.dataset.tone = tone;
  els.tfRecBadge.textContent = r.status === 'TRANSCRIPT_UNAVAILABLE'
    ? 'Transcript Unavailable'
    : (r.recommendation || 'Partially Useful');

  const providerTag = r.provider === 'ollama' ? 'Local AI' : 'Gemini';
  const cacheTag = record.cached ? ' · Cached' : '';
  els.tfScoreText.textContent = `Relevance Score: ${Number(r.relevance_score) || 0}/100 · ${providerTag}${cacheTag}`;
  els.tfReasonText.textContent = r.reason || '';
  els.tfApproxNotice.hidden = !r.timestamps_approximate;

  const isUnavailable = r.status === 'TRANSCRIPT_UNAVAILABLE';
  els.tfUnavailableBox.hidden = !isUnavailable;
  els.tfManualError.hidden = true;

  els.tfCoverageTbody.replaceChildren();
  const topicRows = Array.isArray(r.topics) ? r.topics : [];
  for (const item of topicRows) {
    const tr = document.createElement('tr');
    const thTopic = document.createElement('th');
    thTopic.scope = 'row';
    thTopic.textContent = item.topic;

    const tdStatus = document.createElement('td');
    tdStatus.textContent = item.status || 'Not Found';

    const tdDepth = document.createElement('td');
    const depthSpan = document.createElement('span');
    depthSpan.className = 'tf-depth-tag';
    depthSpan.dataset.depth = item.depth || 'Not Found';
    depthSpan.textContent = item.depth === 'Not Found' ? '—' : (item.depth || '—');
    tdDepth.appendChild(depthSpan);

    const tdEvidence = document.createElement('td');
    tdEvidence.textContent = item.evidence || (item.status === 'Not Found' ? 'No explanation found in transcript.' : 'Mentioned.');

    tr.append(thTopic, tdStatus, tdDepth, tdEvidence);
    els.tfCoverageTbody.appendChild(tr);
  }
  els.tfCoverageWrap.hidden = isUnavailable || topicRows.length === 0;

  els.tfSectionsList.replaceChildren();
  const sections = Array.isArray(r.relevant_sections) ? r.relevant_sections : [];
  for (const sec of sections) {
    const li = document.createElement('li');
    const rangeLabel = `${formatSectionTime(sec.start_time)} – ${formatSectionTime(sec.end_time)}`;
    if (r.has_real_timestamps !== false) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'analysis-ts-btn';
      btn.setAttribute('aria-label', `Jump to ${rangeLabel}, ${sec.topic}`);
      const left = document.createElement('span');
      left.textContent = `${rangeLabel} | ${sec.topic} (${sec.depth || 'Found'})`;
      const right = document.createElement('span');
      right.textContent = 'Jump to Topic →';
      btn.append(left, right);
      btn.addEventListener('click', () => {
        void seekActiveTabWithFeedback(record.videoId || activeTopicFinderVideo?.videoId, sec.start_time, sec.topic);
      });
      li.appendChild(btn);
    } else {
      const staticDiv = document.createElement('div');
      staticDiv.className = 'analysis-static-row';
      staticDiv.textContent = `${sec.topic} (${sec.depth || 'Found'}): ${sec.explanation || ''}`;
      li.appendChild(staticDiv);
    }
    els.tfSectionsList.appendChild(li);
  }
  els.tfSectionsWrap.hidden = sections.length === 0;

  els.tfSummaryOverview.textContent = r.summary || '';
  const mainList = Array.isArray(r.main_concepts) ? r.main_concepts : [];
  els.tfSummaryMain.textContent = mainList.length > 0 ? `Main concepts discussed: ${mainList.join(', ')}` : '';
  els.tfSummaryMain.hidden = mainList.length === 0;

  const missingList = Array.isArray(r.missing_topics) ? r.missing_topics : [];
  els.tfSummaryMissing.textContent = missingList.length > 0 ? `Missing topics: ${missingList.join(', ')}` : 'All requested subtopics were found.';

  const recTimes = Array.isArray(r.recommended_timestamps) ? r.recommended_timestamps : [];
  els.tfSummaryRecommended.textContent = recTimes.length > 0 ? `Recommended timestamps: ${recTimes.slice(0, 6).join('; ')}` : '';
  els.tfSummaryRecommended.hidden = recTimes.length === 0;

  els.tfSummaryVerdict.textContent = r.sufficiency_verdict || '';
  els.tfSummaryNote.textContent = r.evaluation_note || '';
}

async function handleAddSubtopicsFromInput() {
  const incoming = normalizePopupSubtopics(els.tfSubtopicInput.value);
  if (incoming.length === 0) return;
  const merged = normalizePopupSubtopics([...draftSubtopics, ...incoming]);
  els.tfSubtopicInput.value = '';
  const response = await sendToBackground('UPDATE_TOPIC_FINDER_INPUTS', {
    studyTopic: els.tfPrimaryTopicInput.value.trim(),
    requestedSubtopics: merged
  });
  renderState(response.state, response.stats);
}

async function handleRemoveSubtopicChip(topicToRemove) {
  const remaining = draftSubtopics.filter((item) => item.toLowerCase() !== topicToRemove.toLowerCase());
  const response = await sendToBackground('UPDATE_TOPIC_FINDER_INPUTS', {
    requestedSubtopics: remaining
  });
  renderState(response.state, response.stats);
}

async function handleSaveTopicFinderThresholds() {
  try {
    const response = await sendToBackground('UPDATE_TOPIC_FINDER_INPUTS', {
      topicFinderThresholds: {
        highlyRecommendedMinScore: Number(els.tfHighThresholdInput.value),
        partiallyUsefulMinScore: Number(els.tfMidThresholdInput.value)
      }
    });
    renderState(response.state, response.stats);
  } catch (err) {
    setTopicFinderError(err.message || 'Could not update Worth-Watching thresholds.');
  }
}

async function handleAnalyzeTopicFinder({ manualTranscript = '', forceRefresh = false } = {}) {
  setTopicFinderError('');
  const pendingTyped = normalizePopupSubtopics(els.tfSubtopicInput.value);
  let targetSubtopics = normalizePopupSubtopics([...draftSubtopics, ...pendingTyped]);
  if (pendingTyped.length > 0) {
    els.tfSubtopicInput.value = '';
  }

  const primaryTopic = els.tfPrimaryTopicInput.value.trim() || currentState.studyTopic.trim() || targetSubtopics[0] || '';
  if (!primaryTopic) {
    setTopicFinderError('Enter a primary study topic or at least one subtopic before analyzing.');
    els.tfPrimaryTopicInput.focus();
    return;
  }

  if (targetSubtopics.length === 0) {
    targetSubtopics = [primaryTopic];
  }

  setTopicFinderLoading(
    true,
    currentState.aiProvider === 'ollama'
      ? `Analyzing spoken transcript locally with ${currentState.ollamaConfig?.model || 'qwen3.5:4b'}...`
      : 'Extracting captions and analyzing requested topics...'
  );

  try {
    const latestInfo = await sendToBackground('GET_ACTIVE_VIDEO_INFO');
    if (latestInfo?.video) {
      renderActiveVideoBanner(latestInfo.video);
    }

    const response = await sendToBackground('ANALYZE_TOPIC_FINDER', {
      studyTopic: primaryTopic,
      requestedSubtopics: targetSubtopics,
      manualTranscript,
      forceRefresh,
      video: activeTopicFinderVideo
    });

    renderTopicFinderReport(response.latestTopicFinder);
    const refreshed = await sendToBackground('GET_STATE');
    if (refreshed?.state) {
      renderState(refreshed.state, refreshed.stats);
    }
  } catch (err) {
    setTopicFinderError(err.message || 'AI Topic Finder failed. Check backend connection and retry.');
  } finally {
    setTopicFinderLoading(false);
  }
}

async function handleTopicFinderManualSubmit() {
  const text = els.tfManualTranscript.value.trim();
  if (!text) {
    els.tfManualError.textContent = 'Paste a transcript before analyzing.';
    els.tfManualError.hidden = false;
    els.tfManualTranscript.focus();
    return;
  }
  els.tfManualError.hidden = true;
  await handleAnalyzeTopicFinder({ manualTranscript: text, forceRefresh: true });
}

async function loadActiveVideoAndTopicFinder() {
  try {
    const info = await sendToBackground('GET_ACTIVE_VIDEO_INFO');
    renderActiveVideoBanner(info?.video || currentState.lastActiveVideo);
    renderTopicFinderControls();
    renderTopicFinderReport(info?.latestTopicFinder || null);
  } catch (_err) {
    renderTopicFinderControls();
  }
}

/* -------------------------------------------------------------------------- */
/* Event Listeners                                                            */
/* -------------------------------------------------------------------------- */

els.studyTopicInput.addEventListener('input', () => {
  cancelPendingDraftSave();
  if (els.studyTopicInput.value.trim()) {
    setTopicError('');
  }
  topicSaveDebounceId = setTimeout(() => {
    topicSaveDebounceId = null;
    void persistDraftSettings();
  }, 200);
});

els.studyTopicInput.addEventListener('blur', () => {
  cancelPendingDraftSave();
  if (isSessionTransitioning || currentState.sessionStatus === 'active' || currentState.sessionStatus === 'paused') {
    return;
  }
  if (els.studyTopicInput.value !== currentState.studyTopic) {
    void persistDraftSettings();
  }
});

for (const radio of els.durationRadios) {
  radio.addEventListener('change', () => {
    void persistDraftSettings();
  });
}

els.addChannelBtn.addEventListener('click', () => {
  void handleAddTrustedChannel();
});

els.customChannelInput.addEventListener('input', () => {
  if (els.customChannelInput.value.trim()) {
    setChannelFeedback('');
  }
});

els.customChannelInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    void handleAddTrustedChannel();
  }
});

els.retrySyncBtn.addEventListener('click', () => {
  void refreshStateFromBackground();
});

for (const radio of els.providerRadios) {
  radio.addEventListener('change', () => {
    renderProviderSection();
    void refreshProviderStatus();
  });
}

els.saveProviderBtn.addEventListener('click', () => {
  void handleSaveProviderSettings();
});

els.testProviderBtn.addEventListener('click', () => {
  void handleTestProviderConnection();
});

els.providerRetryBtn.addEventListener('click', () => {
  void handleTestProviderConnection();
});

els.providerSwitchGeminiBtn.addEventListener('click', () => {
  void handleSwitchProviderToGemini();
});

els.tfPrimaryTopicInput.addEventListener('blur', async () => {
  const nextTopic = els.tfPrimaryTopicInput.value.trim();
  if (nextTopic !== currentState.studyTopic) {
    try {
      const res = await sendToBackground('UPDATE_TOPIC_FINDER_INPUTS', { studyTopic: nextTopic });
      renderState(res.state, res.stats);
    } catch (_err) {
      // Non-critical draft save error.
    }
  }
});

els.tfAddSubtopicBtn.addEventListener('click', () => {
  void handleAddSubtopicsFromInput();
});

els.tfSubtopicInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    void handleAddSubtopicsFromInput();
  }
});

els.tfSaveThresholdsBtn.addEventListener('click', () => {
  void handleSaveTopicFinderThresholds();
});

els.tfAnalyzeBtn.addEventListener('click', () => {
  void handleAnalyzeTopicFinder({ forceRefresh: false });
});

els.tfRetryBtn.addEventListener('click', () => {
  void handleAnalyzeTopicFinder({ forceRefresh: true });
});

els.tfManualSubmitBtn.addEventListener('click', () => {
  void handleTopicFinderManualSubmit();
});

els.tfSummaryToggle.addEventListener('click', () => {
  const nextOpen = els.tfSummaryPanel.hidden;
  els.tfSummaryPanel.hidden = !nextOpen;
  els.tfSummaryToggle.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
});

els.saveThresholdsBtn.addEventListener('click', () => {
  void handleSaveThresholds();
});

els.toggleAnalysisBtn.addEventListener('click', () => {
  const nextOpen = els.analysisDetailsPanel.hidden;
  els.analysisDetailsPanel.hidden = !nextOpen;
  els.toggleAnalysisBtn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
});

els.popupManualSubmitBtn.addEventListener('click', () => {
  void handlePopupManualTranscriptSubmit();
});

els.pauseResumeBtn.addEventListener('click', () => {
  void handlePauseOrResumeSession();
});

els.resetStatsBtn.addEventListener('click', () => {
  void handleResetStats();
});

els.studyModeToggle.addEventListener('change', () => {
  if (els.studyModeToggle.checked) {
    if (currentState.sessionStatus === 'paused') {
      void handlePauseOrResumeSession();
    } else {
      void handleStartSession();
    }
  } else {
    void handleEndSession();
  }
});

els.sessionForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (event.isComposing) return;

  if (currentState.sessionStatus === 'active' || currentState.sessionStatus === 'paused') {
    void handleEndSession();
  } else {
    void handleStartSession();
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || isSessionTransitioning) return;
  if (changes[LATEST_ANALYSIS_KEY]?.newValue !== undefined) {
    renderLatestTranscriptAnalysis(changes[LATEST_ANALYSIS_KEY].newValue);
  }
  if (changes[LATEST_TOPIC_FINDER_KEY]?.newValue !== undefined) {
    renderTopicFinderReport(changes[LATEST_TOPIC_FINDER_KEY].newValue);
  }
  if (changes[STORAGE_KEY]?.newValue || changes[STATS_STORAGE_KEY]?.newValue) {
    renderState(changes[STORAGE_KEY]?.newValue, changes[STATS_STORAGE_KEY]?.newValue);
    renderTopicFinderControls();
  }
});

window.addEventListener('unload', () => {
  if (countdownIntervalId) clearInterval(countdownIntervalId);
  cancelPendingDraftSave();
});

document.addEventListener('DOMContentLoaded', () => {
  void refreshStateFromBackground();
  void loadActiveVideoAndTopicFinder();
});
