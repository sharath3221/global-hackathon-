# FocusFlow — Complete Project File Reference

This document is the single source of truth describing **every file** in the FocusFlow repository (`focusguard/`): its purpose, runtime environment, internal structure, constants, functions, storage/message contracts, and exact relationships to other files.

---

## 1. Repository Tree

```text
global-hackathon-/
  AGENTS.md                         # Cross-tool AI assistant rules, approval gate & engineering conventions
  PROJECT_CONTEXT.md                # Persistent project architecture, contracts, decisions & constraints
  PROGRESS.md                       # Living task checklist, test status & resolved issues tracker
  AI_HANDOVER.md                    # Session handover summary & START HERE block for next AI
  Focus_mode.md                     # Original project plan & phased engineering guide
  README.md                         # Top-level repository title placeholder
  focusguard/
    .gitignore                      # Secret, node_modules, log, and OS artifact exclusions
    README.md                       # Setup, usage, and Gemini backend run instructions
    FILES_REFERENCE.md              # This complete file-by-file technical reference
    extension/
      manifest.json                 # Chrome Extension Manifest V3 configuration
      background.js                 # Service worker: state, pause/resume timers, stats, local rules, Gemini proxy
      content.js                    # YouTube content script: SPA detection, metadata, playback gate & feedback UI
      popup.html                    # Extension popup semantic HTML (timer, controls, trusted channels, stats)
      popup.css                     # Dark charcoal SaaS styling, switch pill, channels chips & stats grid
      popup.js                      # Popup state hydration, pause/resume/end, channels CRUD & live stats display
      icons/
        icon-16.png                 # 16x16 RGBA extension toolbar/favicon icon
        icon-48.png                 # 48x48 RGBA extension management page icon
        icon-128.png                # 128x128 RGBA Chrome Web Store / install dialog icon
    server/
      package.json                  # Node.js ESM package metadata (Express.js dependency & scripts)
      package-lock.json             # Locked Express dependency tree
      server.js                     # Express.js HTTP server routing between Gemini Cloud, Ollama & yt-dlp
      topicFinder.js                # AI Topic Finder engine: subtopic depth, multi-occurrence seek intervals, Worth-Watching score & Study Summary
      providers/
        ollama.js                   # Local AI provider adapter for Ollama (default: qwen3.5:4b at localhost:11434)
      transcript/
        ytdlp.js                    # Safe backend yt-dlp subtitle extractor (--skip-download, VTT/JSON3/XML parsing)
      .env.example                  # Template for PORT, GEMINI_API_KEY, GEMINI_MODEL, timeouts, rate limits & CORS
```

---

## 2. Cross-File Relationship & Data Flow Overview

| Component | Context | Communicates With | Purpose |
| :--- | :--- | :--- | :--- |
| `extension/manifest.json` | Extension metadata | Chrome browser, `background.js`, `content.js`, `popup.html`, `icons/*` | Declares permissions, YouTube + localhost backend `host_permissions`, popup, service worker, and content script injection. |
| `extension/popup.html` / `popup.css` / `popup.js` | Extension popup window | `background.js` (`chrome.runtime.sendMessage`), `chrome.storage.local` | Controls Study Mode (`Start`, `Pause`, `Resume`, `End`), `25/45/60m` presets, custom trusted educational channels, and displays local session statistics. |
| `extension/background.js` | MV3 Service Worker | `popup.js`, `content.js`, `chrome.storage.local`, `chrome.storage.session`, `chrome.alarms`, `chrome.webNavigation`, `server/server.js` | Serializes persistent state & statistics, runs Layer 1 context-aware local rules, caches and proxies uncertain videos to `POST /api/classify`, and handles `REVIEW` fallbacks. |
| `extension/content.js` | Isolated world on `youtube.com` | `background.js`, `chrome.storage.local`, YouTube DOM (`<video>`, `#movie_player`, `ytd-watch-flexy`, `ytd-reel-video-renderer`, `ytd-miniplayer`) | Detects YouTube SPA transitions and active `ytd-miniplayer` playback on browse pages, extracts active video metadata, pauses unapproved non-ad videos during checks, renders feedback/gate overlays (`Go Back` / `Close Miniplayer`), and reports `Allow Once` clicks to stats. |
| `server/server.js`, `providers/ollama.js` & `transcript/ytdlp.js` | Local Node.js + Express process | `.env`, Google Gemini API, Local Ollama (`http://localhost:11434`), `yt-dlp` binary, `background.js` | Extracts real YouTube captions safely via `yt-dlp` (`POST /api/transcript`) when browser DOM lacks captions, and dispatches analysis independently to Gemini Cloud or local Ollama (`qwen3.5:4b`). |

---

## 3. Shared Data & Messaging Contracts

### 3.1 `chrome.storage.local` — Session State (`STORAGE_KEY = 'focusGuardState'`)

| Field | Type | Default | Meaning |
| :--- | :--- | :--- | :--- |
| `studyModeEnabled` | `boolean` | `false` | Whether YouTube playback gating is actively enforcing right now (`false` while idle, paused, or completed). |
| `studyTopic` | `string` | `''` | Learner's active or draft study topic (trimmed/capped to 120 chars). |
| `durationMinutes` | `25 \| 45 \| 60` | `25` | Selected focus timer preset in minutes (`VALID_DURATIONS`). |
| `sessionStatus` | `'idle' \| 'active' \| 'paused' \| 'completed'` | `'idle'` | Focus session lifecycle state. |
| `sessionStartedAt` | `number \| null` | `null` | Epoch ms when the focus session started. |
| `sessionEndsAt` | `number \| null` | `null` | Epoch ms when the active timer expires (`null` when paused/idle/completed). |
| `pausedRemainingMs` | `number \| null` | `null` | Remaining milliseconds saved when paused so Resume reconstructs `sessionEndsAt` accurately. |
| `elapsedActiveMs` | `number` | `0` | Accumulated active ms across pause/resume segments for the current session. |
| `lastResumedAt` | `number \| null` | `null` | Epoch ms when the current active timing segment began. |
| `customTrustedChannels` | `string[]` | `[]` | User-configured educational channels (up to `MAX_CUSTOM_CHANNELS = 20`). |
| `transcriptThresholds` | `{ allowMinScore, blockMaxScore, minConfidence }` | `{ 70, 25, 0.6 }` | Configurable Transcript Intelligence decision thresholds. |
| `requestedSubtopics` | `string[]` | `[]` | Subtopics entered in **AI Topic Finder** (up to `12` deduplicated topics). |
| `topicFinderThresholds` | `{ highlyRecommendedMinScore, partiallyUsefulMinScore }` | `{ 80, 50 }` | Configurable **Worth-Watching** tier cutoffs. |
| `lastActiveVideo` | `object \| null` | `null` | Sanitized metadata of the most recently detected YouTube video/page (`videoId`, `url`, `title`, `channelName`, `description`, `pageType`, `durationSeconds`, `detectedAt`). |

Also stored under `LATEST_ANALYSIS_KEY = 'focusGuardLatestAnalysis'` (`chrome.storage.local`) and `LATEST_TOPIC_FINDER_KEY = 'focusGuardLatestTopicFinder'` (`chrome.storage.local`, invalidated cleanly on video switches).

### 3.2 `chrome.storage.local` — Session Statistics (`STATS_STORAGE_KEY = 'focusGuardStats'`)

| Field | Type | Default | Meaning |
| :--- | :--- | :--- | :--- |
| `videosChecked` | `number` | `0` | Total videos evaluated while Study Mode was active. |
| `relevantAllowed` | `number` | `0` | Videos classified as `ALLOW` (local rules or Gemini). |
| `distractingBlocked` | `number` | `0` | Videos classified as `BLOCK` (local rules or Gemini). |
| `manuallyAllowed` | `number` | `0` | Videos unlocked by clicking **Allow Once** (`RECORD_MANUAL_ALLOW`). |
| `focusDurationMs` | `number` | `0` | Total accumulated active focus milliseconds committed on pause, end, or expiration (popup adds live active segment on top for display). |

### 3.3 `chrome.storage.session` — Caches (`CACHE_STORAGE_KEY`, `TRANSCRIPT_CACHE_KEY`)

- `focusGuardAiCache`: Caches metadata `ALLOW`/`BLOCK` verdicts and analyzed transcript results (`15` min TTL `AI_CACHE_TTL_MS`, max `50` entries `MAX_AI_CACHE_ENTRIES`) keyed by study topic, `videoId`, thresholds, and transcript variant so Back/Forward or revisiting a video avoids duplicate AI requests.
- `focusGuardTranscriptCache`: Caches extracted timestamped caption segments (`30` min TTL `TRANSCRIPT_CACHE_TTL_MS`, max `25` videos `MAX_TRANSCRIPT_CACHE_ENTRIES`) keyed by `videoId` so switching topics/thresholds or reopening a video avoids repeated YouTube caption extraction.
- `focusGuardTopicFinderCache`: Caches **AI Topic Finder** reports (max `20` entries) keyed by provider, model, `videoId`, study topic, subtopics, and score thresholds.

### 3.4 Extension Runtime Messages

| Message `type` | Sender → Receiver | Payload | Response / Side Effects |
| :--- | :--- | :--- | :--- |
| `GET_STATE` | `popup.js` / `content.js` → `background.js` | None | Reconciles expired timers and returns `{ ok: true, state, stats, latestAnalysis }`. |
| `UPDATE_DRAFT_SETTINGS` | `popup.js` → `background.js` | `{ studyTopic, durationMinutes }` | Updates draft settings when not active/paused and returns `{ ok: true, state, stats }`. |
| `UPDATE_TRUSTED_CHANNELS` | `popup.js` → `background.js` | `{ customTrustedChannels }` | Normalizes/persists custom educational channels and returns `{ ok: true, state, stats }`. |
| `UPDATE_TRANSCRIPT_THRESHOLDS` | `popup.js` → `background.js` | `{ allowMinScore, blockMaxScore, minConfidence }` | Normalizes thresholds (`allowMinScore` 40–95, `blockMaxScore` 0–70), persists state, broadcasts `STUDY_STATE_UPDATED`. |
| `GET_CACHED_TRANSCRIPT` | `content.js` → `background.js` | `{ videoId }` | Returns `{ ok: true, cached, data }` from `focusGuardTranscriptCache` to avoid re-fetching captions. |
| `START_SESSION` | `popup.js` → `background.js` | `{ studyTopic, durationMinutes }` | Validates topic, sets persistent timestamps, creates `focusguard-session-end` alarm, sets badge `ON`, broadcasts `STUDY_STATE_UPDATED`. |
| `PAUSE_SESSION` | `popup.js` → `background.js` | None | Clears alarm, commits active segment duration to stats, stores `pausedRemainingMs`, sets status `'paused'` and badge `II`, broadcasts `STUDY_STATE_UPDATED`. |
| `RESUME_SESSION` | `popup.js` → `background.js` | None | Rebuilds `sessionEndsAt = now + pausedRemainingMs`, recreates alarm, sets status `'active'` and badge `ON`, broadcasts `STUDY_STATE_UPDATED`. |
| `END_SESSION` | `popup.js` → `background.js` | None | Clears alarm, commits active segment duration (if active), resets session fields to `'idle'`, clears badge, broadcasts `STUDY_STATE_UPDATED`. |
| `RECORD_MANUAL_ALLOW` | `content.js` → `background.js` | `{ videoId }` | Increments `focusGuardStats.manuallyAllowed` and returns `{ ok: true, stats }`. |
| `RESET_STATS` | `popup.js` → `background.js` | None | Resets `focusGuardStats` to zeros (and resets `lastResumedAt = Date.now()` if active). |
| `CONTENT_READY` | `content.js` → `background.js` | None | Handshake on YouTube tab mount; returns `{ ok: true, state, tabId }`. |
| `VIDEO_DETECTED` | `content.js` → `background.js` | Sanitized route/video metadata | Persists `lastActiveVideo` passively on browse pages or when Study Mode is OFF. |
| `CLASSIFY_VIDEO` | `content.js` → `background.js` | `{ requestId, video, transcript?, isManualReanalysis? }` | Evaluates captions/manual text via `/api/analyze-transcript` (with `videoId` caching & deduplication), or falls back cleanly on `TRANSCRIPT_UNAVAILABLE` into metadata `REVIEW` flow; persists `focusGuardLatestAnalysis` & stats. |
| `UPDATE_AI_PROVIDER` / `SWITCH_AI_PROVIDER` | `popup.js` / `content.js` → `background.js` | `{ aiProvider: 'gemini' \| 'ollama', ollamaConfig? }` | Validates/persists active provider and Ollama settings (`endpoint`, `model`, `numCtx`, `temperature`) cleanly without cross-provider leaks; broadcasts `STUDY_STATE_UPDATED`. |
| `GET_AI_PROVIDER_STATUS` / `TEST_AI_PROVIDER_CONNECTION` | `popup.js` → `background.js` | `{ provider, endpoint?, model? }` | Checks live Express `/api/providers/status` or `/api/providers/test` for Ollama connection + exact `qwen3.5:4b` availability and Gemini key readiness. |
| `ANALYZE_MANUAL_TRANSCRIPT_FOR_ACTIVE` | `popup.js` → `background.js` | `{ manualTranscript, video }` | Analyzes manually pasted transcript via active provider (`/api/analyze-transcript`), saves `focusGuardLatestAnalysis`, and broadcasts `TRANSCRIPT_ANALYSIS_UPDATED`. |
| `STUDY_STATE_UPDATED` | `background.js` → `content.js` | `{ state }` | Broadcast to all YouTube tabs on session start, pause, resume, stop, threshold update, or auto-expiration. |
| `YOUTUBE_NAVIGATION` | `background.js` → `content.js` | `{ url, state }` | Sent on main-frame `webNavigation.onHistoryStateUpdated` and `onCompleted` for `youtube.com`. |
| `TRANSCRIPT_ANALYSIS_UPDATED` | `background.js` → `content.js` | `{ videoId, result, latestAnalysis }` | Updates active YouTube tab immediately after popup manual transcript analysis. |
| `SEEK_VIDEO_TIMESTAMP` | `popup.js` → `content.js` | `{ videoId, startSeconds, topic }` | Seeks `<video>.currentTime` on user click from popup, verifies post-seek readiness/progress, replies `{ ok, seekedTo, error }` (strictly blocked while `.ad-showing` ad plays). |
| `GET_ACTIVE_VIDEO_INFO` | `popup.js` → `background.js` | None | Queries active YouTube tab (`GET_PAGE_VIDEO_INFO`) and returns `{ ok, video, latestTopicFinder }` scoped strictly to that `videoId`. |
| `UPDATE_TOPIC_FINDER_INPUTS` | `popup.js` → `background.js` | `{ studyTopic?, requestedSubtopics?, topicFinderThresholds? }` | Persists Topic Finder subtopics/thresholds cleanly and syncs tabs. |
| `ANALYZE_TOPIC_FINDER` | `popup.js` → `background.js` | `{ studyTopic, requestedSubtopics, manualTranscript?, forceRefresh?, video? }` | Runs `POST /api/topic-finder`, stores `focusGuardLatestTopicFinder`, caches in `focusGuardTopicFinderCache`, and broadcasts `TOPIC_FINDER_UPDATED`. |
| `CLEAR_TOPIC_FINDER_FOR_VIDEO` | `content.js` → `background.js` | `{ videoId }` | Clears prior video's `focusGuardLatestTopicFinder` cleanly on SPA video switches. |
| `GET_PAGE_VIDEO_INFO` / `TOPIC_FINDER_UPDATED` | `background.js` ↔ `content.js` | `{ videoId, latestTopicFinder }` / metadata | Returns active YouTube page DOM metadata + updates open Analysis Drawer cleanly. |

### 3.5 HTTP Endpoints (`server/server.js`)

| Route | Method | Request | Response |
| :--- | :--- | :--- | :--- |
| `/health` | `GET` | — | `200`: `{ ok, service, phase: 'dual-ai-providers-ytdlp', transcriptExtractor: { engine: 'yt-dlp', available, version }, aiClassificationEnabled, transcriptAnalysisEnabled, geminiKeyConfigured, model, providers }` (never exposes secrets). |
| `/api/transcript` | `POST` | `{ videoId }` | `200`: `{ ok, videoId, status: 'AVAILABLE' \| 'TRANSCRIPT_UNAVAILABLE' \| 'EXTRACTOR_UNAVAILABLE', transcriptSource: 'yt-dlp', language, hasRealTimestamps, cached, segments }`. |
| `/api/providers/status` | `GET` | `?endpoint=&model=` | `200`: Live readiness for Gemini (`configured`, `model`), Ollama (`connected`, `modelAvailable`, `availableModels`, `endpoint`, `model`), and `ytdlp` (`available`, `version`, `binary`). |
| `/api/providers/test` | `POST` | `{ provider, endpoint?, model? }` | `200`: Tests Gemini key readiness or live Ollama connectivity + exact model installation (`qwen3.5:4b`, never auto-downloads). |
| `/api/classify` | `POST` | `{ provider?: 'gemini' \| 'ollama', ollama?, studyTopic, learningObjective?, video }` | `200`: `{ ok: true, provider, source, model?, result: { decision, relevance_score, confidence, reason, matched_topic, matched_concepts, unrelated_concepts, summary, provider } }`; errors return safe `REVIEW` `fallback` without silent cloud fallback in Local AI mode. |
| `/api/analyze-transcript` | `POST` | `{ provider?: 'gemini' \| 'ollama', ollama?, studyTopic, learningObjective?, video, segments?, manualTranscript?, thresholds? }` | `200`: `{ ok: true, provider, source, model?, result: { status, decision, relevance_score, confidence, study_topic, summary, relevant_sections, irrelevant_sections, recommendation, reason, thresholds, has_real_timestamps, transcript_source, chunk_count, provider } }`; errors include safe `REVIEW` `fallback`. |
| `/api/topic-finder` | `POST` | `{ studyTopic, requestedSubtopics, videoId?, title?, durationSeconds?, segments?, manualTranscript?, allowBackendExtraction?, provider?, ollamaConfig?, thresholds? }` | `200`: `{ ok, provider, source, model, result: { status, study_topic, requested_subtopics, relevance_score, recommendation, recommendation_tier, reason, topics, relevant_sections, missing_topics, recommended_timestamps, main_concepts, summary, sufficiency_verdict, timestamps_approximate, evaluation_note } }`. |

---

## 4. Detailed File-by-File Breakdown

### 4.1 `focusguard/extension/manifest.json`
- **Role**: Manifest V3 extension definition loaded via `chrome://extensions`.
- **Permissions**: `storage`, `alarms`, `tabs`, `webNavigation`, `scripting`.
- **Host Permissions**: `https://www.youtube.com/*`, `https://m.youtube.com/*`, `http://127.0.0.1:3001/*`, `http://localhost:3001/*`.
- **Entries**: `action.default_popup: "popup.html"`, `background.service_worker: "background.js"`, `content_scripts` running `content.js` at `run_at: "document_end"`, and icons `16`, `48`, `128`.

---

### 4.2 `focusguard/extension/background.js`
- **Role**: Authoritative MV3 service worker for persistent state (`aiProvider`, `ollamaConfig`, `transcriptThresholds`, `requestedSubtopics`, `topicFinderThresholds`), timers, stats, local rules, provider-scoped caches, request deduplication, and Express backend proxy calls.
- **New/Updated Functions**: `normalizeOllamaConfig`, `updateAiProviderSettings`, `checkProviderStatusViaBackend`, `normalizeTranscriptThresholds`, `updateTranscriptThresholds`, `normalizeRequestedSubtopics`, `normalizeTopicFinderThresholds`, `updateTopicFinderInputs`, `readLatestTopicFinder`, `persistLatestTopicFinder`, `queryActiveYouTubeTabInfo`, `runTopicFinderAnalysis`, `fastHashString`, `buildAiCacheKey`, `readCachedTranscript`, `writeCachedTranscript`, `persistLatestAnalysis`, `readLatestAnalysis`, `classifyViaBackend` (`provider`-isolated), `analyzeTranscriptViaBackend` (`provider`-isolated), `evaluateVideoWithTranscriptIntelligence`.

---

### 4.3 `focusguard/extension/content.js`
- **Role**: YouTube SPA & Miniplayer monitoring, legitimate caption extraction (`TextTracks`, verified `ytInitialPlayerResponse`, same-origin active-watch TimedText JSON3/XML/VTT), ad-safe playback gating (`CLASSIFY_TIMEOUT_MS = 45000`, `OLLAMA_UI_TIMEOUT_MS = 110000`), minimal Shadow DOM gate card hiding explanatory details (`reason`, metric chips, Transcript Analysis drawer) behind an accessible **`i` info toggle button** (`.fg-info-btn`, `#fg-gate-details`, `syncGateDetailsVisibility`), compact `.is-miniplayer` layout (`Close Miniplayer`, `z-index: 2147483500`), Status Pill Drawer, clickable timestamps, `LOCAL AI` indicator chips, and manual `Switch to Gemini` recovery.
- **New/Updated Functions**: `parseVideoIdFromHref`, `firstTextFromSelectors`, `getActiveMiniplayerElement`, `extractMiniplayerContext`, `getEffectiveYouTubeRoute`, `getMiniplayerSignature`, `closeMiniplayerSafely`, `shouldUseMiniplayer`, `ensureMiniplayerObserverAttached`, `syncGateDetailsVisibility`, `formatTimestampSeconds`, `decodeCaptionText`, `extractJsonBlockAfterMarker`, `pickPreferredCaptionTrack`, `parseJson3Transcript`, `parseTimedTextXml`, `parseWebVttTranscript`, `readCaptionTracksFromInlineScripts`, `fetchCaptionTrackSegments`, `extractYouTubeTranscript`, `getAnalysisVisualTone`, `populateMetricsBadges`, `waitForVideoSeekReadiness`, `jumpToVideoTimestamp`, `populateTranscriptAnalysisBody`, `handleManualTranscriptSubmit`, `handleSwitchToGeminiClick`, `removeAnalysisDrawer`, `renderAnalysisDrawer`, `handleVideoSectionMonitor`, `syncSectionEndMonitor`, `applyClassificationOutcome` (plus `GET_PAGE_VIDEO_INFO`, `TOPIC_FINDER_UPDATED`, and guarded async `SEEK_VIDEO_TIMESTAMP` response handling).

---

### 4.4 `focusguard/extension/popup.html`, `popup.css`, `popup.js`
- **Updated Elements & Handlers**:
  - **AI Provider Card (`#provider-card`)**: `#active-provider-badge`, `#provider-details-panel`, radio group (`#provider-gemini`, `#provider-ollama`), live readouts (`Provider`, `Runtime`, `Model`, `Connection`, `Model availability`), Ollama settings (`#ollama-model-input`, `#ollama-endpoint-input`, `#ollama-ctx-input`), privacy note (`#local-privacy-note`), error alert + recovery (`#provider-error-box`, `#provider-retry-btn`, `#provider-switch-gemini-btn`), and action buttons (`#save-provider-btn`, `#test-provider-btn`).
  - **AI Topic Finder Card (`#topic-finder-card`)**: `#tf-video-banner`, `#tf-primary-topic-input`, `#tf-subtopic-input`, removable `#tf-subtopics-chips`, configurable score thresholds `#tf-thresholds-details`, `#tf-analyze-btn`, `<progress>` spinner/skeleton `#tf-loading-box`, `@container` responsive coverage table `#tf-coverage-tbody`, clickable multi-occurrence `[Jump to Topic]` buttons `#tf-sections-list`, collapsible `#tf-summary-panel`, manual fallback `#tf-unavailable-box`, and `#tf-error-box` Retry.
  - Configurable `#thresholds-panel` and Transcript Intelligence card (`#analysis-card`, `#toggle-analysis-btn`).
  - Popup functions added: `getDraftProviderSelection`, `renderProviderSection`, `refreshProviderStatus`, `handleSaveProviderSettings`, `handleTestProviderConnection`, `handleSwitchProviderToGemini`, `normalizePopupSubtopics`, `renderActiveVideoBanner`, `renderTopicFinderControls`, `seekActiveTabWithFeedback`, `renderTopicFinderReport`, `handleAddSubtopicsFromInput`, `handleRemoveSubtopicChip`, `handleSaveTopicFinderThresholds`, `handleAnalyzeTopicFinder`, `handleTopicFinderManualSubmit`, `loadActiveVideoAndTopicFinder`, `formatSectionTime`, `renderThresholds`, `seekActiveTabTimestamp`, `renderLatestTranscriptAnalysis`, `handleSaveThresholds`, `handlePopupManualTranscriptSubmit`.

---

### 4.8 `focusguard/server/server.js`, `topicFinder.js`, `providers/ollama.js` & `transcript/ytdlp.js`
- **`server.js`**: Express.js API router (`512kb` body cap) keeping Gemini REST calls (`gemini-2.5-flash`) independent while exposing unified provider routing (`resolveProviderSelection`, `classifyWithSelectedProvider`, `analyzeTranscriptWithSelectedProvider`, `/api/transcript`, `/api/providers/status`, `/api/providers/test`, `/api/topic-finder`) alongside shared chunking & validation (`chunkTranscriptSegments`, `parseAndValidateTranscriptChunkResponse`, `aggregateChunkAnalyses`).
- **`topicFinder.js`**: Pure ESM **AI Topic Finder** engine exposing `executeTopicFinderAnalysis`, `validateTopicFinderRequest`, `groupTranscriptWindows`, `detectApproximateTimestamps`, `buildTopicFinderChunks`, `parseAndValidateTopicChunk`, `aggregateTopicFinderReport`, and `toLowercaseJsonSchema` (for Ollama GBNF compatibility).
- **`providers/ollama.js`**: Dedicated Ollama Local AI adapter enforcing `http://localhost` / `127.0.0.1` loopback privacy, `/api/tags` availability verification without auto-downloading (`checkOllamaHealth`), `/api/chat` structured JSON calls (`think: false`, schema format with `'json'` compatibility fallback, single retry on malformed JSON), compact 4B-model transcript chunking (`DEFAULT_OLLAMA_CHUNK_CHARS = 3600`), and safe `REVIEW` fallback (`"Local AI is unavailable. Please start Ollama and retry."`).
- **`transcript/ytdlp.js`**: Safe OS `yt-dlp` runner via `child_process.execFile` (no shell interpolation, strict `/^[a-zA-Z0-9_-]{11}$/` `videoId` check, `--skip-download --no-playlist`, JSON3/WebVTT/XML parsing with rolling auto-caption deduplication, automatic temp-dir cleanup, `15m` in-memory `videoId` cache, and `inFlightExtractions` deduplication).

---

### 4.9 `focusguard/server/package.json`, `package-lock.json` & `.env.example`
- **`server/package.json` & `package-lock.json`**: Declares `"express": "^5.3.0"`, ESM module mode, `"start"` / `"dev"` scripts, and locked dependency resolutions.
- **`server/.env.example`**: Template for `HOST`, `PORT`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_TIMEOUT_MS`, `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX_REQUESTS`, and `ALLOWED_ORIGIN`.

---

### 4.10 Documentation, Config & AI Memory Files
- `focusguard/README.md`, `focusguard/.gitignore`, `focusguard/FILES_REFERENCE.md`
- `../AGENTS.md`: Cross-tool AI instructions enforcing the Ask Before Acting workflow, session startup reads, security rules, and doc/Git sync rules.
- `../PROJECT_CONTEXT.md`: Permanent architecture, feature requirements, storage/API contracts, conventions, and project constraints for cross-AI continuity.
- `../PROGRESS.md`: Checkbox progress log separating verified checks from pending live browser/API tests and tracking resolved bugs.
- `../AI_HANDOVER.md`: Latest session summary, modified files, relevant commands, blockers, and `START HERE — NEXT AI ASSISTANT` instructions.
- `../Focus_mode.md`, `../README.md`.
