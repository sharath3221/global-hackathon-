# Project Progress — FocusFlow

Last Updated: 2026-12-06

## 1. Completed & Verified (Syntax + Mocked/In-Memory Harnesses)
- [x] **AI Project Memory & Agent Instructions**: Created `AGENTS.md`, `PROJECT_CONTEXT.md`, `PROGRESS.md`, and `AI_HANDOVER.md` at the repository root.
- [x] **Project Structure & Assets**: Created `focusguard/` structure (`extension/`, `server/`, `icons/icon-{16,48,128}.png`, `.gitignore`, `README.md`, `FILES_REFERENCE.md`).
- [x] **Manifest V3 Core** (`focusguard/extension/manifest.json`): Permissions (`storage`, `alarms`, `tabs`, `webNavigation`, `scripting`), scoped YouTube + local backend `host_permissions`, `run_at: "document_end"`.
- [x] **Popup Interface & Controls** (`focusguard/extension/popup.html`, `popup.css`, `popup.js`):
  - [x] Dark charcoal SaaS theme, sliding Study Mode switch pill, `25m`/`45m`/`60m` presets, accessible topic validation, initial loading state (`data-hydrated`), empty states, and recoverable retry error banner.
  - [x] Persistent-timestamp **Pause**, **Resume**, **End Session** buttons.
  - [x] Collapsible **Trusted educational channels** add/remove UI.
  - [x] Local **Session Statistics** panel (checked, allowed, blocked, manual allow, live focus duration, reset).
- [x] **Background Engine** (`focusguard/extension/background.js`):
  - [x] `enqueueStateMutation` serialization preventing concurrent storage overwrites.
  - [x] Layer 1 context-aware local rules (trusted channels + multi-signal distraction avoidance).
  - [x] Layer 2 `classifyViaBackend` proxy + `chrome.storage.session` TTL cache + safe `REVIEW` fallback.
  - [x] `chrome.alarms` auto-expiration and local `focusGuardStats` tracking.
- [x] **YouTube SPA Monitoring & Playback Gate** (`focusguard/extension/content.js`):
  - [x] **Multi-signal detection & Miniplayer blocking**: Detects `yt-navigate-start/finish`, `yt-page-data-updated`, `popstate`, capture-phase `<video>` events, `<head>` `MutationObserver`, `ytd-miniplayer` `MutationObserver` (`active`, `hidden`, `video-id`), `500ms` URL + miniplayer signature watcher, and `webNavigation`. Pauses and gates unapproved videos playing in `ytd-miniplayer` while on browse routes (`/` home, `/results` search, etc.) with a compact `.is-miniplayer` overlay (`Close Miniplayer` button) while letting previously `ALLOW`-verified lectures keep playing when minimized.
  - [x] Active-video metadata extraction (`videoId`, `title`, `channelName`, `description`) with `ytd-watch-flexy[video-id]` staleness guard.
  - [x] Shadow DOM gate overlays (`"FocusGuard is checking whether this video matches your study goal."`, `"This video does not appear to match your current learning goal."`, `"We're not sure whether this video matches your goal."`) keeping explanatory reason text, metadata/provider pills, and the Transcript Analysis drawer collapsed by default behind an accessible **`i` info toggle button** (`aria-expanded`, `aria-controls`), plus `"Relevant to your study topic."` confirmation toast, `Allow Once` (`RECORD_MANUAL_ALLOW`), `Go Back` / `Close Miniplayer`, `Retry Check`, and ad-safety (`.ad-showing`).
- [x] **Express.js + Gemini Backend** (`focusguard/server/server.js`, `package.json`, `.env.example`):
  - [x] Installed `express` (`^5.3.0`).
  - [x] Implemented `/health`, `/api/classify`, validation, sliding-window rate limiter, `gemini-2.5-flash` structured JSON schema call (`x-goog-api-key`), timeout/parse/network/missing-key `REVIEW` fallbacks.
  - [x] Verified via Node VM harnesses and local loopback Express test with mocked `fetchImpl`.
- [x] **Hackathon Presentation & Docs** (`focusguard/README.md`): Added architecture & workflow diagram, tech stack rationale, setup & `.env` guide, limitations, future enhancements, 2-minute live demo script, technical jury Q&A, and verification checklist.

- [x] **Feature 1 — Transcript Intelligence & Deep Video Relevance Verification**:
  - [x] **Express Chunked Transcript Engine** (`focusguard/server/server.js`): Added `POST /api/analyze-transcript`, JSON body limit `512kb`, timestamp-preserving chunker (`chunkTranscriptSegments`) with cross-chunk continuity (`prior_context_only`), structured schema validation, strict timestamp clamping (never inventing timestamps), anti-single-mention safeguard, configurable thresholds (`allowMinScore`, `blockMaxScore`, `minConfidence`), manual plain/timestamped transcript parser, and `TRANSCRIPT_UNAVAILABLE` / timeout / error `REVIEW` fallbacks.
  - [x] **Service Worker Cache & Deduplication** (`focusguard/extension/background.js`): Added `focusGuardTranscriptCache` (`videoId`, `30m`), analysis cache keyed by topic/video/thresholds, ephemeral concurrent in-flight deduplication (`inFlightAnalysisRequests`), `focusGuardLatestAnalysis`, `UPDATE_TRANSCRIPT_THRESHOLDS`, `GET_CACHED_TRANSCRIPT`, `ANALYZE_MANUAL_TRANSCRIPT_FOR_ACTIVE`, and `evaluateVideoWithTranscriptIntelligence` routing `TRANSCRIPT_UNAVAILABLE` into metadata `REVIEW` fallback.
  - [x] **YouTube Extraction, Shadow DOM Transcript UI & Timestamp Jumping** (`focusguard/extension/content.js`): Added legitimate caption acquisition (`TextTracks`, verified `ytInitialPlayerResponse`, active-watch same-origin JSON3/XML/WebVTT parser), `AbortController` + `navigationSeq` cancellation on rapid video switches, Green/Red/Amber status badges, `<details>` Transcript Analysis disclosure, floating Status Pill Analysis Drawer, clickable `MM:SS – MM:SS | Topic` timestamp jumps (ad-safe, no auto-seek), end-of-section notice, and manual transcript fallback form.
  - [x] **Popup Controls** (`focusguard/extension/popup.html`, `popup.css`, `popup.js`): Added configurable **Relevance thresholds** (`Allow min %`, `Block max %`), **View Transcript Analysis** toggle + timeline breakdown + clickable seek, and inline manual transcript paste fallback.

- [x] **Local AI Integration — Ollama + `qwen3.5:4b` Dual-Provider Architecture**:
  - [x] **Ollama Provider Adapter** (`focusguard/server/providers/ollama.js`): Implemented `http://localhost:11434` health/model check (`/api/tags`, zero auto-pulls), `/api/chat` structured JSON inference (`think: false`, schema format with `json` fallback), 4B-model compact transcript chunking, single malformed-JSON retry → safe `REVIEW` fallback, and localhost-only privacy guard.
  - [x] **Independent Dual-Provider Router** (`focusguard/server/server.js`): Added `/api/providers/status`, `/api/providers/test`, and strict provider routing across `/api/classify` & `/api/analyze-transcript` keeping Gemini independent and never requiring Gemini keys for Local AI. Refined `aggregateChunkAnalyses` so dedicated multi-topic chapters (e.g. `12:00–18:00`) cleanly surface as `PARTIALLY_RELEVANT` / `REVIEW` rather than false `BLOCK`.
  - [x] **Privacy Isolation, Caching & UI Controls** (`background.js`, `content.js`, `popup.*`): Persisted `aiProvider` & `ollamaConfig`, isolated provider caches/errors with zero silent Gemini fallback, added Popup **AI Provider** settings card (`Test Connection`, live `Connected`/`Disconnected`, model availability, `Switch to Gemini` recovery), and added `LOCAL AI` indicators + manual `Switch to Gemini` button on YouTube gate overlays.

- [x] **AI Topic Finder & Smart Video Navigation**:
  - [x] **Backend Topic Finder Engine** (`focusguard/server/topicFinder.js`, `POST /api/topic-finder` in `server.js`): Implemented multi-subtopic transcript verification (`Detailed` / `Moderate` / `Brief` / `Not Found`), short grounded transcript evidence, compact caption window grouping + bounded multi-hour lecture chunking, lowercase JSON schema compilation for Ollama `qwen3.5:4b` alongside Gemini 2.5 Flash `responseSchema`, multi-occurrence interval extraction (clamped strictly within duration, flagging approximate/coarse timestamps), deterministic Worth-Watching scoring (`80–100: Highly Recommended`, `50–79: Partially Useful`, `0–49: Not Recommended`), beginner-friendly Study Summary, and exact `"Transcript unavailable. We couldn't accurately analyze this video's spoken content."` unavailability payload.
  - [x] **Service Worker State & Cross-Video Isolation** (`focusguard/extension/background.js`): Added `requestedSubtopics`, `topicFinderThresholds`, `focusGuardLatestTopicFinder`, `focusGuardTopicFinderCache`, active-video inspection (`GET_ACTIVE_VIDEO_INFO`), `UPDATE_TOPIC_FINDER_INPUTS`, `ANALYZE_TOPIC_FINDER`, and stale-report invalidation via `CLEAR_TOPIC_FINDER_FOR_VIDEO`.
  - [x] **Verified Direct Player Seek & Drawer Integration** (`focusguard/extension/content.js`): Upgraded `jumpToVideoTimestamp` with `readyState === 0` loading readiness checks, immediate player seek + `seeked` verification, user-click playback trigger, `.ad-showing` / `.ad-interrupting` ad-safety blocks, helpful failure messages, `GET_PAGE_VIDEO_INFO`, `TOPIC_FINDER_UPDATED`, and Shadow DOM drawer integration.
  - [x] **Accessible Popup UI** (`focusguard/extension/popup.html`, `popup.css`, `popup.js`): Added **AI Topic Finder** card with video banner/duration pill, primary topic + interactive subtopic chips, configurable Worth-Watching thresholds, accessible `<progress>` spinner + loading skeleton (`prefers-reduced-motion` + `forced-colors` safe), `@container` responsive Topic Coverage table, multi-occurrence clickable `[Jump to Topic]` buttons with seek status notice, collapsible `View Study Summary`, inline manual transcript fallback, and Retry recovery.

## 2. Live Browser & Live Gemini API Verification
- [x] **Live `yt-dlp` Backend Transcript Extraction**: Installed `yt-dlp 2026.11.23` via Homebrew and verified live `POST /api/transcript` + `POST /api/analyze-transcript` (`RBSGKlAvoiM` course extracted into `4,040` timestamped segments, cached repeat in `3ms`, analyzed cleanly across 12 chunks → `PARTIALLY_RELEVANT` / `REVIEW`).
- [x] **Live Ollama (`qwen3.5:4b`) & Live Gemini Verification**: Verified live `ollama 0.40.19` with `qwen3.5:4b` (`GET /api/providers/status`, live `ALLOW`/`BLOCK` metadata, live `PARTIALLY_RELEVANT` BST transcript sections) AND independent live Gemini `POST /api/classify` + `POST /api/analyze-transcript`.
- [x] **Live AI Topic Finder Verification**: Verified `POST /api/topic-finder` live on BOTH Ollama `qwen3.5:4b` (`63/100 Partially Useful`) AND real >45m YouTube lecture `RBSGKlAvoiM` (`15,340s` via `yt-dlp` + Gemini 2.5 Flash → `79/100 Partially Useful`, `16` timestamped sections, `Quantum Fourier Transform` flagged `Not Found`).
- [x] **Earlier Phase 2–4 Chrome Extension Verification**: User confirmed live Chrome/YouTube testing worked cleanly before Transcript + Ollama + Topic Finder upgrades.
- [x] **Feature 1 + Ollama + `yt-dlp` + AI Topic Finder Live Chrome Extension Smoke Test**: User confirmed live Chrome/YouTube behavior works smoothly.

## 3. Pending / Future Enhancements (Not Started)
- [x] **Git Secrets Cleanup & Commit Preparation**: Replaced blocked key placeholder inside `focusguard/server/.env.example` cleanly ahead of pushing to `origin/main`.
- [ ] **Optional Future Enhancements**: Optional YouTube distraction hiding (Shorts shelves/comments) during Study Mode.

## 4. Issues Resolved
- **Toggle layout jump & stuck thumb**: Fixed `.visually-hidden` CSS (`:not(:focus-within, :active)` caused hidden inputs to jump into layout on click) and built proper sliding `.switch-track` + `.switch-thumb` (`translateX(18px)`).
- **Popup/Background toggle race**: Serialized all storage mutations in `background.js` (`enqueueStateMutation`) and added `isSessionTransitioning` / `cancelPendingDraftSave` guards in `popup.js`.
- **Timeout ordering across layers**: Aligned timeouts for multi-chunk transcripts (`content.js` `36000ms` > `background.js` `30000ms` > `server.js` `28000ms` total / `10000ms` per chunk) and widened `maxSpanSeconds` to avoid over-splitting concise 25-minute transcripts (`1` chunk in live check).
- **Gemini parse error message masking**: Surfaced `INVALID_AI_*` error messages cleanly in `server.js` fallback responses.

## 5. Testing & Build Status (Latest Checks)
- `node --check` on `topicFinder.js`, `transcript/ytdlp.js`, `providers/ollama.js`, `server.js`, `background.js`, `content.js`, `popup.js`: **PASS**
- Static MV3 & security audit (`.then()`, `innerHTML`, API secret patterns): **PASS** (0 matches)
- Full 12-scenario AI Topic Finder suite (`verify_topic_finder.mjs` covering all Topics Detailed, Partial Topics, Misleading Title, Zero Relevant, Multiple Occurrences, Unavailable Captions + Manual Paste, >1 Hour Chunking, Coarse Timestamps + Clamping, Switching Videos Stale Reset, Direct Seek + Ad Safety + Seek Failure, Retry + Live Qwen 3.5:4B `63/100`, and Live `yt-dlp` + Gemini multi-hour YouTube lecture `15,340s` `79/100`): **PASS (12/12 + live Gemini & Qwen)**
- Full 10-scenario Feature 1 suite (`verify_transcript_intelligence.mjs` after final code edits): **PASS (10/10 scenarios printed)**
- Full 12-scenario Ollama + Dual-Provider suite (`verify_ollama_integration.mjs`): **PASS**
- Live `yt-dlp` suite (`verify_ytdlp_live.mjs`): **PASS**
- `node --check` on `content.js`, `qa_harness.mjs`, `qa_classification_nav_failures.mjs` + `.then(`/`innerHTML` audit on `content.js`: **PASS**
- `node focusguard/tests/qa_functional_timer_storage.mjs`: **21/25 PASS** (unchanged 4 known baseline findings: `TC07`, `TC42`, `TC43`, `TC46`)
- `node focusguard/tests/qa_classification_nav_failures.mjs`: **46/47 PASS** (only known `TC13` custom-channel `BUG-001` baseline failing; Miniplayer cases `TC-MINI-01..03` and info disclosure check **`TC-UI-INFO-01` all PASS**)
- Live Chrome Miniplayer + compact `i` info button check: Ready on `origin/main` (pushed per user approval; automated harnesses verified cleanly)

## 6. Recently Modified Files
- `focusguard/server/topicFinder.js` (new), `focusguard/server/transcript/ytdlp.js`, `focusguard/server/providers/ollama.js`, `focusguard/server/server.js`
- `focusguard/extension/background.js`, `content.js`, `popup.html`, `popup.css`, `popup.js`
- `focusguard/README.md`, `focusguard/FILES_REFERENCE.md`
- `AGENTS.md`, `PROJECT_CONTEXT.md`, `PROGRESS.md`, `AI_HANDOVER.md`
