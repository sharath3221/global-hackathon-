# AI Handover — FocusGuard

## 1. Current Project Status
FocusGuard now includes **AI Topic Finder & Smart Video Navigation** (`focusguard/server/topicFinder.js` + `POST /api/topic-finder` + multi-subtopic popup UI + verified YouTube timestamp jumps), **`yt-dlp` Server-Side Transcript Extraction (`yt-dlp 2026.11.23`)**, **Dual Independent AI Providers (Gemini Cloud AI + Local Ollama `qwen3.5:4b`)**, and **Transcript Intelligence**, while preserving all Cognitive Protection features. Syntax checks, static security audits, the 12-scenario AI Topic Finder suite (including live Qwen 3.5:4B and live `yt-dlp` + Gemini analysis of a `15,340s` lecture), the 10-scenario Transcript Intelligence suite, live `yt-dlp`, and the Ollama Dual-Provider suite all pass.

GitHub push prepared: replaced `focusguard/server/.env.example` placeholder cleanly, reset unpushed blocked commit `30147cf`, and pushed clean feature work to `origin/main` after user Chrome verification.

## 2. Summary of Latest Session
1. Built `focusguard/server/topicFinder.js` and `POST /api/topic-finder` in `focusguard/server/server.js`: compact caption window grouping, multi-hour chunking across Gemini 2.5 Flash & Ollama `qwen3.5:4b` (lowercase JSON Schema conversion + `'json'` fallback), multi-occurrence timestamp extraction, coarse-timestamp warnings, deterministic `0–100` Worth-Watching scoring (`Highly Recommended`, `Partially Useful`, `Not Recommended`), Study Summary synthesis, and exact `TRANSCRIPT_UNAVAILABLE` messaging.
2. Wired MV3 service worker support (`focusguard/extension/background.js`): persisted `requestedSubtopics` and `topicFinderThresholds`, added `focusGuardLatestTopicFinder`, `focusGuardTopicFinderCache`, `GET_ACTIVE_VIDEO_INFO`, `UPDATE_TOPIC_FINDER_INPUTS`, `ANALYZE_TOPIC_FINDER`, and `CLEAR_TOPIC_FINDER_FOR_VIDEO` stale-report cleanup.
3. Upgraded `focusguard/extension/content.js` direct seeking (`jumpToVideoTimestamp` with `readyState === 0` wait, synchronous seek + async `seeked` verification, `.ad-showing` guard, `sendResponse` safety guard, `GET_PAGE_VIDEO_INFO`, `TOPIC_FINDER_UPDATED`, and Shadow DOM drawer sections).
4. Built the accessible **AI Topic Finder** section inside `focusguard/extension/popup.html`, `popup.css`, and `popup.js` using a native `<progress>` spinner + skeleton, `@container` responsive coverage table, clickable multi-occurrence `[Jump to Topic]` buttons, `View Study Summary`, inline manual paste fallback, and Retry recovery.

## 3. Files Created or Modified
- **Created**: `focusguard/server/topicFinder.js`, `focusguard/server/transcript/ytdlp.js`, `focusguard/server/providers/ollama.js`
- **Modified Code & UI**: `focusguard/server/server.js`, `focusguard/extension/background.js`, `focusguard/extension/content.js`, `focusguard/extension/popup.html`, `focusguard/extension/popup.css`, `focusguard/extension/popup.js`
- **Modified Docs**: `focusguard/FILES_REFERENCE.md`, `focusguard/README.md`, `PROJECT_CONTEXT.md`, `PROGRESS.md`, `AI_HANDOVER.md`
- **Scratch Verification Scripts** (outside repo): `<appDataDir>/brain/ba137c8d-665f-4fda-be3c-3b90000d3102/scratch/verify_topic_finder.mjs`, `verify_ytdlp_live.mjs`, `verify_transcript_intelligence.mjs`, `verify_ollama_integration.mjs`, `probe_ollama.mjs`, `live_api_probe.mjs`

## 4. Unfinished Work & Blockers
- **None currently open**: Live Chrome behavior verified by user; `.env.example` sanitized cleanly before push (`origin/main`).
- **Behavioral Constraint**: Always follow `AGENTS.md` (**Ask Before Acting**).

## 5. Relevant Commands
- **Verify `yt-dlp` & Ollama locally**:
  ```bash
  yt-dlp --version         # 2026.11.23 via /opt/homebrew/bin/yt-dlp
  ollama list              # verify qwen3.5:4b is installed
  ```
- **Start Express/Provider backend**:
  ```bash
  cd focusguard/server
  npm start
  curl http://127.0.0.1:3001/health
  curl http://127.0.0.1:3001/api/providers/status
  ```
- **Syntax check all JS files**:
  ```bash
  node --check focusguard/server/transcript/ytdlp.js focusguard/server/providers/ollama.js focusguard/server/server.js focusguard/extension/background.js focusguard/extension/content.js focusguard/extension/popup.js
  ```

## 6. Exact Next Steps
1. Optional next feature work: YouTube distraction hiding (Shorts shelves/comments) or expanded playlist/dashboard tools when requested and approved by the user.

---

START HERE — NEXT AI ASSISTANT
Project: FocusGuard – AI Cognitive Guardrail for Neurodivergent & ADHD Learners
Current Status: AI Topic Finder & Smart Video Navigation, `yt-dlp` (`2026.11.23`) backend subtitle extractor, Dual-Provider Local AI (Ollama `qwen3.5:4b`) + Gemini Cloud AI, and Transcript Intelligence are implemented, verified across all 4 automated/live suites plus user Chrome testing, and pushed cleanly to `origin/main`.
Last Completed Task: Cleaned `focusguard/server/.env.example` placeholder, created clean secret-free commit after AI Topic Finder verification, and pushed `main` to `origin/main`.
Current Unfinished Task: None (ready for optional enhancements if requested).
Relevant Files: AGENTS.md, PROJECT_CONTEXT.md, PROGRESS.md, AI_HANDOVER.md, focusguard/FILES_REFERENCE.md, focusguard/README.md, focusguard/extension/manifest.json, focusguard/extension/background.js, focusguard/extension/content.js, focusguard/extension/popup.html, focusguard/extension/popup.css, focusguard/extension/popup.js, focusguard/server/server.js, focusguard/server/topicFinder.js, focusguard/server/providers/ollama.js, focusguard/server/transcript/ytdlp.js, focusguard/server/package.json, focusguard/server/.env.example
Next Action: Ask the user what optional enhancement or next FocusGuard milestone they want to tackle next.
Expected Result: Continued development following `AGENTS.md` (Ask Before Acting) cleanly on synced `main`.
Verification: Ensure `yt-dlp --version`, Ollama (`qwen3.5:4b`), & `npm start` inside `focusguard/server` are running, verify `curl http://127.0.0.1:3001/health` shows `transcriptExtractor.available: true`, and test extension via `chrome://extensions`.
Important Warnings: (1) NEVER read or leak `focusguard/server/.env` or line 6 of `.env.example`; NEVER commit `.env` or `node_modules/`. (2) NEVER call tools, edit files, or run Git commits/pushes without explicit user approval first. (3) Keep `focusguard/FILES_REFERENCE.md`, `PROJECT_CONTEXT.md`, `PROGRESS.md`, and `AI_HANDOVER.md` synchronized after approved tasks.
