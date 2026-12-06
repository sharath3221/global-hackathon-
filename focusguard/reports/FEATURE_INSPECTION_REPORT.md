# FocusFlow — Initial Project Inspection & Feature Inventory

- **Inspection Date**: 2026-12-06
- **Project**: FocusFlow — Smart Study Mode (Chrome Manifest V3 Extension + Node.js/Express Backend)
- **Code Modification During Inspection**: None (Strict read-only audit per QA protocol)

---

## 1. Environment & Architecture Audit

| Component | Observed Details | Source |
| :--- | :--- | :--- |
| **Extension Standard** | Chrome Manifest V3 (`manifest_version: 3`, `version: 0.1.0`) | [manifest.json](file:///Users/sharath/Projects/global-hackathon-/focusguard/extension/manifest.json) |
| **Permissions** | `storage`, `alarms`, `tabs`, `webNavigation`, `scripting`; scoped `host_permissions` (`youtube.com`, `127.0.0.1:3001`, `localhost:3001`) | [manifest.json](file:///Users/sharath/Projects/global-hackathon-/focusguard/extension/manifest.json) |
| **Background Worker** | Vanilla JS ESM-free MV3 service worker (`2310` lines), timestamp + `chrome.alarms` timers, serialized mutations (`enqueueStateMutation`) | [background.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/extension/background.js) |
| **Content Script** | Isolated YouTube script (`3205` lines), SPA listeners, `<video>` ad-safe gating, Shadow DOM overlays & drawer, direct HTML5 seek | [content.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/extension/content.js) |
| **Popup UI** | Semantic HTML5 + CSS3 + Vanilla JS (`popup.html`, `popup.css`, `popup.js`) | [popup.html](file:///Users/sharath/Projects/global-hackathon-/focusguard/extension/popup.html) |
| **Backend Server** | Node.js `v24.15.0` (ESM), Express `^5.3.0` (`127.0.0.1:3001`), live `/health` & `/api/providers/status` confirmed active | [server.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/server/server.js) |
| **AI Providers** | Gemini Cloud REST (`gemini-2.5-flash` configured server-side in `.env`) + Local Ollama (`qwen3.5:4b` at `localhost:11434` ready) | [ollama.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/server/providers/ollama.js) |
| **Caption Extractor** | Native YouTube DOM (`TextTracks`/player metadata) + server-side `yt-dlp 2026.11.23` (`--skip-download`) + manual paste fallback | [ytdlp.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/server/transcript/ytdlp.js) |
| **Browser Testing Tooling** | Google Chrome app present (`/Applications/Google Chrome.app`); Playwright / headless Chromium automation CLI not installed | Environment check |

---

## 2. Feature Inventory

| Feature Name | Relevant Source Files | Current Implementation Status | Testing Method | Dependencies | Known Limitations / Initial Inspection Findings |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Study Mode Session Toggle & Lifecycle** | `popup.js`, `popup.html`, `background.js` | Implemented (`idle` / `active` / `paused` / `completed`, badge `ON` / `II`) | Automated VM + Manual Chrome | `chrome.storage.local`, `chrome.tabs` | Popup `#study-topic` intentionally locks during active/paused sessions (`TC07` requires ending/restarting or Topic Finder update). |
| **Focus Timer & Auto-Expiration** | `background.js`, `popup.js`, `content.js` | Implemented for `25`, `45`, `60`m presets (`sessionEndsAt`, `pausedRemainingMs`, `chrome.alarms`) | Automated VM (time-warped & live clock) + Manual Chrome | `chrome.alarms`, `chrome.storage.local`, `Date.now()` | **Scope Gap (`TC42`/`TC43`)**: No custom duration input UI exists (`VALID_DURATIONS = {25,45,60}`); invalid durations silently coerce to `25m` rather than returning a validation error. |
| **Local Layer 1 Metadata Rules & Trusted Channels** | `background.js` (`evaluateLocalRules`) | Implemented (`HIGH_CONFIDENCE_DISTRACTION_PHRASES`, `CONTEXTUAL_DISTRACTION_SIGNALS`, built-in + custom trusted channels) | Automated Unit / VM | `chrome.storage.local` | **Bug (`BUG-001` / `TC13`)**: User-added custom channels auto-allow videos at `background.js:1201` without requiring `hasTopicMatch` or `hasEducationalContext`. Also no editable **blocked keywords** list (`GAP-002`). |
| **AI Metadata Classification (`ALLOW`/`BLOCK`/`REVIEW`)** | `background.js`, `server.js`, `providers/ollama.js` | Implemented (`/api/classify`, Gemini + Ollama `qwen3.5:4b`, rate limiter, timeouts, `REVIEW` fallback) | Mocked Express + Live AI Dataset (Gemini & Qwen) | Express `^5.3.0`, Gemini API key or Ollama | Requires local Express backend running (`127.0.0.1:3001`); when backend is offline or key fails, falls back safely to `REVIEW` (`BLOCK` local distractions still block). |
| **YouTube SPA Navigation & Multi-Tab Gating** | `content.js`, `background.js` | Implemented (`yt-navigate-*`, `popstate`, capture `<video>` listeners, `navigationSeq`, `pendingRequestId`, `webNavigation`) | Automated Multi-Tab VM + Manual Chrome | YouTube DOM, `chrome.webNavigation` | Browser-specific DOM mutations on live `youtube.com` require manual Chrome confirmation alongside VM harness checks. |
| **Playback Gate Overlays (`ALLOW`, `BLOCK`, `REVIEW`, `Allow Once`, `Go Back`)** | `content.js` | Implemented (Shadow DOM `#focusguard-gate-host`, ad safety `.ad-showing` / `.ad-interrupting`, `.textContent` XSS safe) | Automated DOM VM + Manual Chrome | HTML5 `<video>`, `#movie_player`, Shadow DOM | `Go Back` falls back to `https://www.youtube.com/` after `400ms` when `window.history.length <= 1` or URL doesn't change. |
| **Transcript Intelligence & `yt-dlp` Extraction** | `server.js`, `ytdlp.js`, `background.js`, `content.js` | Implemented (`/api/transcript`, `/api/analyze-transcript`, chunking, manual paste fallback) | Automated + Live `yt-dlp` / Gemini / Qwen | `yt-dlp 2026.11.23`, Express, Gemini/Ollama | Only verifies spoken audio captions (not visual-only frames). |
| **AI Topic Finder & Smart Video Navigation** | `topicFinder.js`, `server.js`, `background.js`, `content.js`, `popup.*` | Implemented (`POST /api/topic-finder`, subtopic depth, multi-occurrence seek, `0–100` score, Study Summary) | Automated + Live YouTube Lecture (`RBSGKlAvoiM`) + Manual Chrome | Express, `yt-dlp`, Gemini/Ollama | Coarse captions marked approximate (`timestamps_approximate: true`); `Seek` disabled safely while ads play. |
| **Local Session Statistics & Caching** | `background.js`, `popup.js` | Implemented (`focusGuardStats` in `local`, `focusGuardAiCache` / `TranscriptCache` / `TopicFinderCache` in `session`) | Automated VM + Storage Corruption Tests | `chrome.storage.local`, `chrome.storage.session` | Session caches clear automatically when browser exits; storage errors surface cleanly via message response errors. |

---

## 3. Initial Inspection Findings (Prior to Test Execution)

1. **Defect Candidate (`BUG-001`, High Severity)**: In [background.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/extension/background.js#L1200-L1209), branch 2 of `evaluateLocalRules()` permits *any* non-distracting video from a user-configured trusted channel (`trusted.isUserConfigured`) **without checking `hasTopicMatch` or `hasEducationalContext`**. That contradicts the inline comment and causes **TC13** (*Irrelevant video from a trusted channel must not be automatically allowed*) to fail for user-added channels.
2. **Missing Scope vs Test Matrix (`TC42` / `TC43`)**: Custom timer duration inputs (`<input type="number">`) do not exist in [popup.html](file:///Users/sharath/Projects/global-hackathon-/focusguard/extension/popup.html#L109-L155); `VALID_DURATIONS` in `background.js` restricts sessions strictly to `25`, `45`, or `60` minutes and silently coerces unsupported values instead of rejecting `0` or `-5` with an error message.
3. **Topic Editing Mid-Session (`TC07`)**: Popup `#study-topic` locks while `'active'` or `'paused'` (`persistDraftSettings` returns early), requiring users to end/restart or update `studyTopic` via backend state/Topic Finder rather than seamlessly editing mid-session.
4. **Blocked Keywords Configurability (Section 9)**: Distraction keywords are hardcoded (`HIGH_CONFIDENCE_DISTRACTION_PHRASES` and `CONTEXTUAL_DISTRACTION_SIGNALS`) rather than user-configurable in `chrome.storage.local`.
