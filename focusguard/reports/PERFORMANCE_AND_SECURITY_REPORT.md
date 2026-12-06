# FocusFlow — Performance & Security Testing Report

## 1. Actual Measured Performance Benchmarks

All numbers below were measured directly in automated runs of [qa_live_ai_and_perf.mjs](file:///Users/sharath/Projects/global-hackathon-/focusguard/tests/qa_live_ai_and_perf.mjs) and [verify_ytdlp_live.mjs](file:///Users/sharath/.gemini/antigravity/brain/ba137c8d-665f-4fda-be3c-3b90000d3102/scratch/verify_ytdlp_live.mjs) (macOS, Node.js `v24.15.0`, Express `^5.3.0`). No numbers were extrapolated or estimated.

| Operation / Benchmark | Conditions | Measured Latency / Metric | Notes |
| :--- | :--- | :---: | :--- |
| **Backend `/health` Check** | Localhost Express (`127.0.0.1:3001`) + `yt-dlp --version` check | `294 ms` (`268 ms` prior run) | Spawns OS `yt-dlp --version` health probe unless skipped |
| **Provider Readiness Check (`/api/providers/status`)** | Local Express + live Ollama `/api/tags` + `yt-dlp` | `170 ms` (`181 ms` prior run) | Verifies `qwen3.5:4b` presence without downloading models |
| **Gemini Metadata Classify (`POST /api/classify`)** | Live `gemini-2.5-flash` across 15 queries | **Avg `685 ms`** (`542 – 967 ms`) | Interactive video verification response < `1s` |
| **Ollama `qwen3.5:4b` Classify (`POST /api/classify`)** | Live local Ollama `0.40.19` across 15 queries (`think: false`) | **Avg `5,736 ms`** (`4,875 – 6,655 ms`) | Local GPU inference (~`5–6.7s` per uncached video) |
| **`yt-dlp` Caption Extraction (`RBSGKlAvoiM`, `4,040` segments)** | Cold live YouTube fetch vs backend `15m` cache hit | Cold `3,243 ms` → **Warm Cache `2–3 ms`** | Repeat hit avoids subprocess + network (~`1,000x+` faster) |
| **Service Worker Session Start (`START_SESSION`)** | Mocked `chrome.storage.local` + `alarms` | `< 1 ms` (`0 ms` rounded) | Synchronous-feeling popup response |
| **Rapid `10`-Video SPA Navigation Loop** | `10` back-to-back navigation switches in VM (`40ms` simulated AI) | **`1 ms` loop time; `1` API request fired** | `9` superseded requests discarded cleanly via `navigationSeq` & `AbortController` |
| **Local Distraction Rule + Repeat Check** | Layer 1 local match + repeat same video | **`0` backend AI calls** | Eliminates unnecessary API usage on clear entertainment & repeats |

### Performance Observations & Bottleneck Recommendations
1. **Live Ollama 4B Latency (~`5.7s`)**: Expected for local quantized 4B inference; keep **Transcript/AI verdict caches** (`15–30m`) enabled so Back/Forward navigation resolves instantaneously.
2. **Backend `/health` Subprocess Spawn (`~270–294ms`)**: Calling `yt-dlp --version` on every `/health` adds ~`250ms` process overhead. Caching `yt-dlp` binary availability for e.g. `5` minutes would drop `/health` below `5ms`.

---

## 2. Security & Privacy Verification Matrix (Section 12)

| Check # | Requirement | Method | Observed Result | Status |
| :---: | :--- | :--- | :--- | :---: |
| **1** | No API keys exposed in extension code | Regex scan across all `focusguard/extension/*` (`AIza...`, `generativelanguage.googleapis.com`) | `0` API keys, `0` Gemini endpoints (`popup.js:884` contains non-secret setup text `"Add GEMINI_API_KEY in server/.env"`) | **PASS** |
| **2** | Minimal sensitive storage | Storage schema inspection (`focusguard/extension/background.js`) | Only active session settings, local counters, and short-lived video metadata/caches kept in browser storage; zero full browsing history stored | **PASS** |
| **3** | Backend input validation & bounds | Express payload tests (`malformed JSON`, `missing fields`, `>512kb`) | Malformed JSON -> HTTP `400`; `>512kb` payload -> HTTP `413`; missing `studyTopic`/`videoId` rejected cleanly; rate limiter triggers HTTP `429` | **PASS** |
| **4** | Strict AI JSON & enum validation | Mocked bad JSON, empty responses, invalid enum (`MAYBE_ALLOW`), out-of-range timestamps | Rejected malformed/invalid responses -> safe `REVIEW` fallback; Topic Finder timestamps clamped `[0, durationSeconds]` | **PASS** |
| **5** | Malicious metadata stability | `5000+` char strings, nulls `\u0000`, emojis | Clamped safely cleanly (`title <= 300`, `desc <= 1000`, `studyTopic <= 120`) without crash | **PASS** |
| **6** | Zero unsafe HTML insertion (`XSS`) | Static scan + live DOM payload `<img src=x onerror=alert(1)>` in `TC64` | Zero `.innerHTML =` in extension; `0` injected `<img>`/`<script>` tags inside Shadow DOM overlays (`textContent` only) | **PASS** |
| **7** | Minimal Chrome permissions | Manifest audit ([manifest.json](file:///Users/sharath/Projects/global-hackathon-/focusguard/extension/manifest.json)) | Only `storage`, `alarms`, `tabs`, `webNavigation`, `scripting`; host access restricted to `youtube.com`, `127.0.0.1:3001`, `localhost:3001` (`<all_urls>`, `history`, `cookies` absent) | **PASS** |
| **8** | Safe user settings handling | Corrupted storage injection (`STOR-CORRUPT`) | Invalid types/values safely coerced cleanly via `normalizeState`, `normalizeStats`, `normalizeOllamaConfig` | **PASS** |
| **9** | Error redaction (no stack trace leaks) | Tested `400`/`500` Express responses | Zero `/Users/...` file paths or stack traces exposed in JSON responses | **PASS** |
| **10** | Safe external / subprocess protection | Static audit + `invalid;rm -rf` payload against `POST /api/transcript` | `ytdlp.js` uses `execFile` (no shell) + strict `/^[a-zA-Z0-9_-]{11}$/` check; safely returned `TRANSCRIPT_UNAVAILABLE` without execution *(Minor note: returns HTTP `200` rather than `400`)* | **PASS** |
