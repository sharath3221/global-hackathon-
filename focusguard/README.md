# FocusGuard — AI Cognitive Guardrail for Neurodivergent & ADHD Learners

**FocusGuard** is a lightweight Chrome Extension (Manifest V3) backed by a Node.js + Express.js Gemini API proxy. It transforms YouTube into a focused study workspace—allowing relevant lectures and tutorials to play normally while gently intercepting distractions with clear explanations and reversible choices.

> **Scope & Ethics Note**: FocusGuard is a self-directed study productivity tool. It does **not** diagnose or treat ADHD or any medical condition, does not collect personal browsing history, and never fabricates video transcripts or claims the AI watched a video.

---

## 1. Architecture Explanation

FocusGuard splits responsibilities cleanly across four isolated boundaries so API credentials never reach the browser frontend and service worker restarts never lose session state:

1. **Extension Popup (`extension/popup.html`, `popup.css`, `popup.js`)**:
   - Stateless dark-charcoal UI where learners enter a study topic, select `25m` / `45m` / `60m`, toggle Study Mode, Pause/Resume/End sessions, customize trusted educational channels, monitor local session statistics, and use **AI Topic Finder & Smart Video Navigation** (entering subtopics, inspecting `Detailed`/`Moderate`/`Brief`/`Not Found` coverage tables + Worth-Watching scores `0–100`, expanding Study Summaries, and jumping directly to timestamped sections).
   - Displays explicit loading (`Syncing…`), empty (no custom channels), and recoverable error (`Retry`) states.
2. **Background Service Worker (`extension/background.js`)**:
   - Single source of truth storing session timestamps and statistics in `chrome.storage.local` and short-lived AI verdicts in `chrome.storage.session`.
   - Serializes all storage mutations with `enqueueStateMutation()`, schedules automatic session exit via `chrome.alarms`, tracks YouTube navigation via `chrome.webNavigation`, runs **Layer 1 local rules**, and proxies uncertain videos to **Layer 2 (Express + Gemini)**.
3. **YouTube Content Script (`extension/content.js`)**:
   - Monitors YouTube's Single-Page App (SPA) transitions across normal videos, suggested clicks, Shorts, playlists, autoplay, Back/Forward, direct URLs, and new tabs.
   - Extracts metadata and legitimate available captions (`TextTracks`, verified `ytInitialPlayerResponse`, or active-watch same-origin JSON3/XML/WebVTT) strictly for the active video, pauses non-ad `<video>` playback during checks, cancels stale in-flight fetches on navigation switches via `AbortController` + `navigationSeq`, and renders isolated Shadow DOM overlays with Green/Red/Amber Transcript Intelligence, clickable timestamps, and manual paste fallback.
4. **Node.js + Express.js Backend (`server/server.js`)**:
   - Holds `GEMINI_API_KEY` exclusively on the server side (`server/.env`).
   - Enforces request validation (`512kb` JSON cap), CORS restrictions, per-IP sliding-window rate limiting, timestamp-preserving transcript chunking with rolling cross-chunk continuity, strict JSON schema & timestamp clamping against `gemini-2.5-flash`, configurable relevance thresholds, and safe `REVIEW` fallbacks.

---

## 2. System Workflow Diagram

```mermaid
flowchart TD
    A["Student opens/navigates to YouTube video"] --> B{"Study Mode Active?"}
    B -- "No" --> Z["Normal YouTube playback (no gating)"]
    B -- "Yes" --> C{"Ad Playing? (.ad-showing)"}
    C -- "Yes" --> D["Do not touch ad; observe until ad ends"]
    D --> E["Pause main &lt;video&gt; &amp; show CHECKING overlay"]
    C -- "No" --> E
    E --> F["Extract title, channel, description &amp; pageType"]
    F --> G["Send CLASSIFY_VIDEO to background.js"]
    G --> H{"Layer 1: Local Rules"}
    H -- "Trusted channel + topic match" --> ALLOW["ALLOW: Toast + Resume video"]
    H -- "Multi-signal entertainment distraction" --> BLOCK["BLOCK: Keep paused + Go Back"]
    H -- "Ambiguous / Uncertain" --> I["Layer 2: Session Cache or POST /api/classify"]
    I --> J["Express validates + rate-limits + calls Gemini API"]
    J -- "Structured JSON: ALLOW" --> ALLOW
    J -- "Structured JSON: BLOCK" --> BLOCK
    J -- "REVIEW / Timeout / Offline / Error" --> REVIEW["REVIEW: Allow Once or Go Back"]
```

---

## 3. Technology Stack Explanation

| Layer | Technology | Why It Was Chosen |
| :--- | :--- | :--- |
| **Extension Standard** | Chrome Manifest V3 | Preserves YouTube's native UI, search, captions, and safety policies without fragile iframes or heavy desktop wrappers. |
| **Frontend UI** | HTML5, CSS3, Vanilla JS, Shadow DOM | Zero framework overhead, strict MV3 CSP compliance, and Shadow DOM prevents YouTube CSS from breaking FocusGuard overlays. |
| **Persistence & Timers** | `chrome.storage` + `chrome.alarms` | MV3 service workers terminate when idle; persistent timestamps (`sessionEndsAt`, `pausedRemainingMs`) survive worker sleeps. |
| **Navigation & Media** | `chrome.webNavigation`, `yt-navigate-finish`, `<video>` capture | Catches YouTube SPA swaps, Shorts swipes, autoplay, playlists, and Back/Forward without polling heavy DOM subtrees. |
| **API Proxy** | Node.js + Express.js (`^5.3.0`) | Keeps `GEMINI_API_KEY` off the client and enforces request validation, timeouts, and rate limiting. |
| **AI Providers** | **Gemini Cloud (`gemini-2.5-flash`)** OR **Local Ollama (`qwen3.5:4b`)** | Independent dual-provider architecture: run fast cloud Gemini checks or 100% local on-device inference via Ollama (`http://localhost:11434`) with structured JSON outputs, small-model transcript chunking, and strict zero-leak privacy isolation. |

---

## 4. Setup & Environment Variable Instructions

### Step 1: Configure & Start the Express Backend

```bash
# Install yt-dlp (macOS Homebrew) for reliable backend transcript extraction:
brew install yt-dlp
yt-dlp --version

cd focusguard/server
npm install
cp .env.example .env
```

- **Option A — Using Local AI (Ollama + `qwen3.5:4b`, No Gemini Key Required)**:
  Ensure Ollama (`ollama --version`) and `qwen3.5:4b` are installed and running locally:
  ```bash
  ollama serve                # skip if Ollama desktop app is already running
  ollama pull qwen3.5:4b      # verifies / installs qwen3.5:4b (4.0 GB)
  ```
  You can select **Local AI — Ollama (`qwen3.5:4b`)** directly inside the FocusGuard popup's **AI Provider** panel without adding any Gemini API key.

- **Option B — Using Gemini Cloud AI**:
  Open `focusguard/server/.env` and set your key (generated from Google AI Studio):

  ```env
  HOST=127.0.0.1
  PORT=3001
  GEMINI_API_KEY=your_actual_gemini_api_key_here
  GEMINI_MODEL=gemini-2.5-flash
  GEMINI_TIMEOUT_MS=8000
  RATE_LIMIT_WINDOW_MS=60000
  RATE_LIMIT_MAX_REQUESTS=30
  ALLOWED_ORIGIN=
  ```

Optional Ollama overrides in `.env` (defaults work out-of-the-box):
`OLLAMA_ENDPOINT=http://localhost:11434`, `OLLAMA_MODEL=qwen3.5:4b`, `OLLAMA_TEMPERATURE=0.1`, `OLLAMA_NUM_CTX=4096`, `OLLAMA_NUM_PREDICT=512`, `OLLAMA_TIMEOUT_MS=25000`, `OLLAMA_TRANSCRIPT_TOTAL_TIMEOUT_MS=90000`.

Start the server and verify health/provider readiness:

```bash
npm start
# In another terminal:
curl http://127.0.0.1:3001/health
curl http://127.0.0.1:3001/api/providers/status
```

> **Security & Privacy**: Never copy `GEMINI_API_KEY` into `extension/` files or Markdown files, and never commit `.env`. When **Local AI — Ollama** is active, FocusGuard never silently falls back to Gemini and never sends video titles or transcripts outside `localhost`.

### Step 2: Load the Chrome Extension

1. Open Google Chrome and visit `chrome://extensions`.
2. Toggle **Developer mode** ON (top-right).
3. Click **Load unpacked** and select `focusguard/extension`.
4. Pin **FocusGuard** from Chrome's Extensions toolbar menu.
5. Whenever you edit extension code, click **Reload** (↻) on the FocusGuard card and refresh open YouTube tabs.

---

## 5. Known Limitations & Future Enhancements

### Known Limitations
- **Caption availability**: Deep transcript checks rely on YouTube public captions or manually pasted text; uncaptioned/private videos yield `TRANSCRIPT_UNAVAILABLE` and fall back safely to metadata `REVIEW`.
- **Small local model (`4B`) constraints**: First cold model load on `qwen3.5:4b` takes ~8s and longer multi-chunk lectures take longer on CPU/GPU than cloud Gemini; extremely subtle academic distinctions can produce lower confidence and default safely to `REVIEW`.
- **Ambiguous titles without descriptions**: Short or cryptic titles without transcripts intentionally trigger `REVIEW` (`Allow Once` / `Go Back`) rather than risking false blocks.
- **Academic prototype**: Built for local Developer Mode demonstration; requires running the local Express backend (and Ollama locally when Local AI is selected).

### Future Enhancements
- Transcript-level deep verification and relevant timestamp auto-jump (`startSeconds` / `endSeconds`) for long multi-topic lectures.
- Optional visual distraction reduction (collapsing YouTube Shorts shelves and comments during active sessions).
- Multi-session study analytics export (strictly local JSON/CSV) and optional break-timer intervals.

---

## 6. Two-Minute Live Demonstration Script

- **0:00 – 0:20 (Problem & Setup)**: *"Students with ADHD often lose an hour to YouTube rabbit holes when opening one lecture. FocusGuard keeps YouTube usable while acting as a cognitive guardrail."* Open the FocusGuard popup, type **`Data Structures`**, select **`25m`**, and click **Start Focus Session**. Point out the live countdown, `ON` badge, and local statistics panel.
- **0:20 – 0:45 (`ALLOW` — Relevant Lecture)**: On YouTube, open `"Data Structures: Binary Search Trees"` (e.g., Khan Academy or freeCodeCamp). Show the brief **"FocusGuard is checking whether this video matches your study goal."** overlay, followed immediately by playback resuming and the **"Relevant to your study topic."** confirmation toast.
- **0:45 – 1:10 (`BLOCK` — Distraction Protection)**: Click a prank/gaming entertainment video or open an off-topic **YouTube Short**. Show playback pausing instantly with **"This video does not appear to match your current learning goal."** and click **Go Back** to return safely.
- **1:10 – 1:35 (`REVIEW` + Gemini AI + Fallback)**: Open an ambiguous video (e.g., `"How I Organize My Desk"` or `"Red-Black Trees"`). Point out Gemini evaluating metadata via the local Express server—showing **"We're not sure whether this video matches your goal."** Click **Allow Once**, then show how clicking a sidebar video resets approval cleanly.
- **1:35 – 2:00 (Pause/Resume, Stats & Wrap-Up)**: Re-open the popup to show **Videos Checked**, **Relevant Allowed**, **Blocked**, **Manual Allow**, and **Focus Duration** updated live. Click **Pause** → **Resume** → **End Session** to demonstrate persistent timer control and automatic restoration of normal YouTube behavior.

---

## 7. Likely Technical Jury Questions & Answers

1. **Why build a Chrome Extension instead of a web app embedding YouTube?**
   - YouTube restricts full-site iframe embedding and loses native search/captions/sign-in inside single-video embeds. An extension preserves 100% of YouTube's interface with minimal complexity.
2. **How do you prevent Manifest V3 service workers from losing timer state?**
   - We never store persistent state in service worker variables. Timers persist `sessionEndsAt` and `pausedRemainingMs` in `chrome.storage.local` paired with `chrome.alarms`, and concurrent writes serialize through `enqueueStateMutation()`.
3. **Why is there an Express backend instead of calling Gemini directly from the extension?**
   - Chrome extensions ship client-side code that anyone can inspect. Keeping `GEMINI_API_KEY` in `server/.env` ensures secrets never leak into `extension/` and lets Express enforce validation and rate limiting.
4. **How do you handle race conditions when a student rapidly clicks videos in YouTube's SPA?**
   - Every navigation increments `navigationSeq`, generates a unique `requestId`, checks `ytd-watch-flexy[video-id]` synchronization, and discards stale async responses if the active video key changed.
5. **How do you avoid blocking YouTube ads or creating false positives?**
   - `isAdPlaying()` checks `.ad-showing`, `.ad-interrupting`, and ad overlays so FocusGuard never pauses or covers ads. Meanwhile, Layer 1 local distraction rules require multi-signal context without educational cues before blocking—otherwise delegating to Gemini.
6. **What happens if Gemini or the backend goes down mid-demo?**
   - Timeouts (`8000ms` server / `9500ms` extension), invalid JSON, HTTP errors, and offline errors all fall back safely to `REVIEW`, so a video is never permanently stuck paused.

---

## 8. Final Verification Checklist

### Verified in Automated Checks (Latest Run)
- [x] `node --check` syntax validation across `server.js`, `background.js`, `content.js`, `popup.js`.
- [x] Static MV3 & security check (zero `.then()` chains, zero inline scripts/handlers, zero `innerHTML`, zero API keys or Gemini endpoints in `extension/`).
- [x] Full 10-scenario Feature 1 Transcript Intelligence verification (`verify_transcript_intelligence.mjs` over real `createApp()` Express + `background.js` & `content.js` VM harnesses):
  - [x] Fully relevant educational video (`ANALYZED` → `RELEVANT` / `ALLOW`)
  - [x] Unrelated video with misleading title (`BLOCK` + anti-single-mention guard)
  - [x] Partially relevant long lecture (`PARTIALLY_RELEVANT` / `REVIEW` + exact `12:00–18:00` clickable sections)
  - [x] Video without captions (`TRANSCRIPT_UNAVAILABLE` + metadata `REVIEW` fallback + manual transcript paste override)
  - [x] Inaccurate/incomplete captions (safe `UNCERTAIN` / `REVIEW` + strict timestamp clamping)
  - [x] Very long transcript (multi-chunk splitting with rolling prior-chunk context continuity)
  - [x] Ambiguous study objective + configurable `allowMinScore`/`blockMaxScore` thresholds
  - [x] Transcript extraction failure, malformed Gemini JSON, and offline backend fallback (`REVIEW`)
  - [x] Rapid video switch mid-analysis (`AbortController` + `navigationSeq` cancellation & ad-safe timestamp seek guard)
  - [x] Reopening an already analyzed video (`videoId` transcript cache + AI verdict cache hit with 0 duplicate requests)

- [x] **Local AI (`Ollama` + `qwen3.5:4b`) Dual-Provider Suite (`verify_ollama_integration.mjs`)**:
  - [x] Live Ollama `0.40.19` + `qwen3.5:4b` installed check (`Connected`, `modelAvailable: true`)
  - [x] Live `qwen3.5:4b` metadata `ALLOW` (`92%`) and distraction `BLOCK` (`15%`)
  - [x] Live `qwen3.5:4b` transcript intelligence (`PARTIALLY_RELEVANT` → `REVIEW` + preserved sections)
  - [x] Stopped Ollama isolation (`"Local AI is unavailable. Please start Ollama and retry."`, zero silent Gemini calls)
  - [x] Unavailable model detection (`ollama pull qwen3.5:4b` instructions, zero auto-download)
  - [x] Local AI working with missing `GEMINI_API_KEY`
  - [x] Gemini ↔ Qwen switching + cache isolation + repeated-video zero-duplicate caching
  - [x] Bounded 4B transcript chunking, malformed JSON single-retry → `REVIEW`, and low-confidence `REVIEW`

- [x] **AI Topic Finder & Smart Video Navigation (`verify_topic_finder.mjs` — 12/12 + live `qwen3.5:4b` + live `yt-dlp` & Gemini)**:
  - [x] All topics explained in detail (`100/100` `Highly Recommended`) vs partial coverage (`68/100` `Partially Useful`, missing topic explicitly flagged `Not Found`)
  - [x] Misleading video title with unrelated speech (`0/100` `Not Recommended`) & zero educational content (`0/100`)
  - [x] Multiple separate occurrences of the same topic preserved cleanly (`240–390s` & `1090–1380s`) with clickable `[Jump to Topic]` buttons
  - [x] Unavailable captions returning exact guidance (`"Transcript unavailable. We couldn't accurately analyze this video's spoken content."`) + inline manual paste fallback
  - [x] >1-hour multi-chunk lecture analysis (`70m` across `6` chunks) & coarse/incomplete timestamp detection (`timestamps_approximate: true` + clamped bounds)
  - [x] Rapid/manual video switches discarding stale previous reports immediately + verified HTML5 `<video>.currentTime` seek, ad-safety block, seek failure feedback, and Retry recovery
  - [x] Live end-to-end tests: local Ollama `qwen3.5:4b` (`63/100` `Partially Useful`) AND real multi-hour YouTube lecture `RBSGKlAvoiM` (`15,340s` via `yt-dlp` + Gemini → `79/100` `Partially Useful`, `16` sections)

### Live Browser & API Checks
- [x] Verify `curl http://127.0.0.1:3001/health`, `/api/providers/status`, live Gemini (`/api/classify`, `/api/analyze-transcript`, `/api/topic-finder`), and live Ollama (`qwen3.5:4b` via `http://localhost:11434`).
- [ ] Reload `focusguard/extension` in `chrome://extensions` with Developer Mode ON and smoke-test AI Provider switching, AI Topic Finder, Transcript UI, and clickable timestamps on live `youtube.com`.
