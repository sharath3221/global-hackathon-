# Project Context — FocusFlow

## 1. Project Overview
- **Name**: **FocusFlow — AI Cognitive Guardrail for Neurodivergent & ADHD Learners** *(directory/internal keys remain `focusguard` / `focusGuard*`)*
- **Repository**: `global-hackathon-` (branch `main`, remote `https://github.com/sharath3221/global-hackathon-.git`)
- **Primary Objective**: Build a lightweight Chrome Extension (Manifest V3) backed by a local Node.js + Express.js Gemini proxy server that transforms YouTube into a focused study environment without blocking access to educational lectures or tutorials.

## 2. Problem Statement & Target Users
- **Problem**: Traditional focus blockers are all-or-nothing—blocking YouTube entirely cuts off lectures and coding tutorials, while unblocking it lets a single autoplay or recommendation pull learners off track.
- **Target Users**: Neurodivergent and ADHD learners, students, and self-paced learners using YouTube for structured study sessions (`25`, `45`, or `60` minutes).

## 3. Core Features & Requirements
1. **Study Session Controls**: Study Mode ON/OFF toggle, persistent study topic input, `25`/`45`/`60`-minute presets, Start / Pause / Resume / End controls, live countdown, and automatic exit when the timer expires.
2. **YouTube SPA Video Detection & Miniplayer Blocking**: Detects normal clicks, suggested sidebar videos, YouTube Shorts, playlists, autoplay transitions, browser Back/Forward navigation, direct video URLs, new YouTube tabs, and active `ytd-miniplayer` playback on browse pages (`Home`, `Search`, `Subscriptions`, `Playlists`) via DOM `MutationObserver`, capture-phase `<video>` events, and URL/miniplayer watcher checks without relying on full page reloads. Keep already-`ALLOW`ed videos playing when minimized (`watch:<videoId>` key match), pause and gate distracting/unapproved Miniplayer videos with a **`Close Miniplayer`** action button (`z-index: 2147483500`), and prevent `Go Back` from bouncing blocked videos into an active Miniplayer.
3. **Active Video Metadata & Transcript Acquisition**: Extracts `videoId`, `title`, `channelName`, `description` (up to 1000 chars), `durationSeconds`, and legitimate available YouTube caption tracks (`TextTracks`, verified `ytInitialPlayerResponse`, or same-origin active-watch TimedText JSON3/XML/VTT) strictly for the currently opened video—never bypassing login/DRM or scraping recommended feeds. Supports manual transcript paste fallback and returns `TRANSCRIPT_UNAVAILABLE` gracefully when captions are absent.
4. **Ad-Safe Playback Gate & Timestamp Intelligence**: Temporarily pauses non-ad HTML5 `<video>` playback during verification and renders one of three outcomes (`ALLOW`, `BLOCK`, `REVIEW`) plus Green/Red/Amber transcript analysis breakdown, clickable `MM:SS – MM:SS | Topic` seek buttons (auto-seek disabled by default, never seeking during `.ad-showing`/`.ad-interrupting` ads), and optional non-intrusive end-of-section notice.
5. **Multi-Layer Verification Engine**:
   - **Transcript Intelligence (`/api/analyze-transcript`)**: When captions or manual text exist, chunks long transcripts preserving timestamps and cross-chunk context (`chunkTranscriptSegments`), validates structured JSON from `gemini-2.5-flash` (`status`, `decision`, `relevance_score`, `confidence`, `relevant_sections`, `irrelevant_sections`, `recommendation`, `reason`), clamps timestamps to real video bounds, enforces configurable thresholds (`allowMinScore`, `blockMaxScore`, `minConfidence`), and prevents single brief topic mentions from auto-allowing.
   - **Metadata Fallback (`TRANSCRIPT_UNAVAILABLE`)**: Preserves Layer 1 local rules (`Khan Academy`, `NPTEL`, `freeCodeCamp`, custom channels) and Layer 2 `/api/classify` metadata checks routed through safe `REVIEW` fallback (`BLOCK` still blocks clear entertainment distractions).
6. **AI Topic Finder & Smart Video Navigation**: Students enter a primary study topic plus requested subtopics (comma-separated or interactive chips) for any active YouTube video (even without enabling full Study Mode gating), analyze the actual spoken transcript via `yt-dlp` / client captions / manual paste across Gemini 2.5 Flash or Ollama `qwen3.5:4b`, inspect per-topic coverage depth (`Detailed`, `Moderate`, `Brief`, `Not Found`) with short transcript evidence, calculate a deterministic **Worth-Watching Score (`0–100`)** (`80–100: Highly Recommended`, `50–79: Partially Useful`, `0–49: Not Recommended`), jump directly to single or multi-occurrence clickable `[MM:SS – MM:SS] [Jump to Topic]` timestamps on the HTML5 player (ad-safe, strictly on user click), and expand a beginner-friendly **Study Summary**.
7. **Local Session Statistics**: Tracks `videosChecked`, `relevantAllowed`, `distractingBlocked`, `manuallyAllowed`, and `focusDurationMs` strictly locally in `chrome.storage.local`.

## 4. Technology Stack
- **Extension**: Chrome Extension Manifest V3, HTML5, CSS3, Vanilla JavaScript (`async/await`), Shadow DOM UI isolation.
- **Chrome APIs**: `chrome.storage` (`local` + `session`), `chrome.alarms`, `chrome.tabs`, `chrome.webNavigation`, `chrome.scripting`, `chrome.runtime`, `chrome.action`.
- **Backend**: Node.js (`>=18.0.0`, tested on `v24.15.0`, ESM), Express.js (`^5.3.0`), native `fetch` + `AbortController`.
- **AI Providers (Dual Independent Architecture)**:
  - **Gemini Cloud AI**: Google Gemini REST API (`gemini-2.5-flash`, key in `focusguard/server/.env`).
  - **Local AI — Ollama**: Local Ollama runtime (`http://localhost:11434`, tested on `ollama 0.40.19`) running `qwen3.5:4b` via `/api/tags` + `/api/chat` structured JSON without needing Gemini keys or sending transcripts externally.

## 5. System Architecture & Structure

```text
global-hackathon-/
  AGENTS.md                         # Cross-tool AI assistant rules & Ask Before Acting protocol
  PROJECT_CONTEXT.md                # Permanent architecture & conventions (this file)
  PROGRESS.md                       # Living task & test status tracker
  AI_HANDOVER.md                    # Session handover & next-AI instructions
  Focus_mode.md                     # Initial student project plan & viva notes
  README.md                         # Root repo placeholder
  focusguard/
    .gitignore                      # Excludes .env, node_modules, logs, OS artifacts
    README.md                       # Setup & local run guide
    FILES_REFERENCE.md              # Detailed file/symbol/contract reference
    extension/
      manifest.json                 # MV3 manifest (permissions, host_permissions, SW, content script)
      background.js                 # Service worker (state, timers, stats, local rules, backend proxy)
      content.js                    # YouTube SPA detector, metadata extractor, playback gate overlays
      popup.html / .css / .js       # Dark charcoal SaaS popup UI + timer/channel/stats controls
      icons/icon-{16,48,128}.png    # Extension PNG icons
    server/
      package.json                  # Express dependency & start/dev scripts
      package-lock.json             # Locked Express dependency tree
      server.js                     # Express router (/health, /api/transcript, /api/providers/*, /api/classify, /api/analyze-transcript, /api/topic-finder)
      topicFinder.js                # AI Topic Finder engine (multi-subtopic depth, multi-occurrence timestamps, Worth-Watching scoring)
      providers/ollama.js           # Isolated Ollama (qwen3.5:4b) local AI client & 4B chunk prompt engine
      transcript/ytdlp.js           # Safe OS yt-dlp subtitle extractor (--skip-download, VTT/JSON3/XML parsing)
      .env.example                  # Env template (HOST, PORT, GEMINI_API_KEY, GEMINI_MODEL, etc.)
```

## 6. Storage Schema & Contracts (Client-Local Chrome Storage)
- **No external database**: All user state and stats stay local on the browser via `chrome.storage`:
  - `chrome.storage.local['focusGuardState']`: `studyModeEnabled`, `studyTopic`, `durationMinutes` (`25|45|60`), `sessionStatus` (`idle|active|paused|completed`), `sessionStartedAt`, `sessionEndsAt`, `pausedRemainingMs`, `elapsedActiveMs`, `lastResumedAt`, `customTrustedChannels`, `transcriptThresholds`, `requestedSubtopics`, `topicFinderThresholds` (`{ highlyRecommendedMinScore: 80, partiallyUsefulMinScore: 50 }`), `aiProvider` (`'gemini' | 'ollama'`), `ollamaConfig` (`{ endpoint, model, temperature, numCtx, numPredict }`), `lastActiveVideo`.
  - `chrome.storage.local['focusGuardStats']`: `videosChecked`, `relevantAllowed`, `distractingBlocked`, `manuallyAllowed`, `focusDurationMs`.
  - `chrome.storage.local['focusGuardLatestAnalysis']`: Latest analyzed video transcript report (`videoId`, `title`, `studyTopic`, `outcome`, `transcriptStatus`, `transcriptAnalysis`) for popup "View Transcript Analysis".
  - `chrome.storage.local['focusGuardLatestTopicFinder']`: Latest AI Topic Finder report (`videoId`, `title`, `durationSeconds`, `studyTopic`, `requestedSubtopics`, `provider`, `result`) invalidated automatically when switching videos.
  - `chrome.storage.session['focusGuardAiCache']`: TTL cache (`15m`, max `50` entries) storing metadata & transcript verification verdicts keyed by study topic, `videoId`, thresholds, and source.
  - `chrome.storage.session['focusGuardTopicFinderCache']`: Session cache (max `20` entries) storing AI Topic Finder reports keyed by provider, model, `videoId`, study topic, subtopics, and score thresholds.
  - `chrome.storage.session['focusGuardTranscriptCache']`: TTL cache (`30m`, max `25` videos) storing extracted timestamped caption segments keyed by `videoId` to avoid repeated caption fetching.
- **Detailed contracts**: Extension runtime messages and HTTP payloads are documented in `focusguard/FILES_REFERENCE.md`.

## 7. APIs & External Integrations
- **Local Express Server (`http://127.0.0.1:3001`)**:
  - `GET /health` → Returns `{ ok, service, phase: 'dual-ai-providers-ytdlp', transcriptExtractor: { engine: 'yt-dlp', available, version }, aiClassificationEnabled, transcriptAnalysisEnabled, geminiKeyConfigured, model, providers }`.
  - `POST /api/transcript` → Runs `yt-dlp --skip-download` safely for an 11-char `videoId` to extract timestamped JSON3/VTT/XML captions with `15m` in-memory caching & in-flight deduplication (`background.js` calls this automatically whenever browser DOM lacks captions).
  - `GET /api/providers/status` & `POST /api/providers/test` → Verify Gemini key readiness, live Ollama connection + exact `qwen3.5:4b` availability, and `yt-dlp` binary status.
  - `POST /api/classify` → Validates `{ provider, ollama, studyTopic, learningObjective, video }`, routes strictly to either Gemini or Ollama (`localhost:11434`), returns unified JSON (`decision`, `relevance_score`, `confidence`, `reason`, `matched_concepts`, `unrelated_concepts`, `summary`, `provider`), retries malformed Ollama JSON once, and falls back safely to `REVIEW`.
  - `POST /api/analyze-transcript` → Routes to selected provider (`gemini` or `ollama`), handles `TRANSCRIPT_UNAVAILABLE`, splits long transcripts cleanly (4B-bounded chunks for Ollama), clamps/validates timestamps, enforces thresholds, and returns safe `REVIEW` fallback without silent cross-provider leaks.
  - `POST /api/topic-finder` → Evaluates `{ studyTopic, requestedSubtopics, videoId, title, durationSeconds, segments?, manualTranscript?, allowBackendExtraction?, provider?, ollamaConfig?, thresholds? }` via `topicFinder.js` across Gemini 2.5 Flash or Ollama `qwen3.5:4b` (supporting `yt-dlp` caption extraction, coarse-timestamp detection, multi-occurrence timestamps, Worth-Watching score `0–100`, recommendation tiers, and Study Summary).

## 8. Coding Conventions & Important Technical Decisions
1. **Strict Secret Isolation**: `GEMINI_API_KEY` lives exclusively in `focusguard/server/.env` (gitignored). Never expose keys or direct Gemini endpoints in `extension/`.
2. **Ephemeral MV3 Service Worker**: No persistent mutable state in globals; persistent timestamps (`sessionEndsAt`, `pausedRemainingMs`, `lastResumedAt`) + `chrome.alarms` drive timers across SW restarts. All read-modify-write storage handlers serialize through `enqueueStateMutation()`.
3. **Pure `async/await`**: Extension scripts avoid `.then()` chains and inline HTML scripts/handlers (MV3 CSP).
4. **Race-Free Gating & Ad Safety**: `content.js` tracks `navigationSeq` + `pendingRequestId` + `activeVideoKey` to reject stale async classification results, ignores hover previews and inactive Shorts reels, and checks `.ad-showing`/`.ad-interrupting`/ad overlays before touching `<video>`.
5. **Shadow DOM Isolation**: Page overlays (`#focusguard-gate-host`, `#focusguard-status-host`, `#focusguard-toast-host`) render inside open Shadow DOM roots using `.textContent` only (XSS-safe).
6. **Unconditional `.visually-hidden`**: Hidden switch/radio inputs must remain `position: absolute` on `:active`/`:focus-within` so clicking `<label>` never shifts layout.

## 9. Project Constraints & Guardrails
- Never claim medical diagnosis or ADHD treatment.
- Never fabricate video transcripts or claim the AI watched the video.
- Never collect or transmit personal user browsing data externally beyond sending active video metadata to the user's local server when Study Mode is active.
- **User Approval Rule Active**: Ask for explicit user approval (explaining intent, rationale, exact tools, and file changes) before calling tools, editing files, installing packages, or committing/pushing to GitHub.
