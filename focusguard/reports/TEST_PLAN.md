# FocusFlow — Comprehensive QA Test Plan

## 1. Objective & Strategy

Validate FocusFlow across all functional, AI classification, failure recovery, storage persistence, YouTube SPA navigation, timer lifecycle, multi-tab concurrency, performance, and security requirements without distorting results or masking mocked vs live checks.

## 2. Test Environment & Classification

1. **Automated Mocked VM + Express Integration (`focusguard/tests/`)**:
   - Exercises real [server.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/server/server.js) (`createApp`), [topicFinder.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/server/topicFinder.js), [ollama.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/server/providers/ollama.js), [background.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/extension/background.js), [content.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/extension/content.js), and [popup.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/extension/popup.js) inside controlled Node.js `v24.15.0` VM & loopback HTTP harnesses with deterministic clocks, storage mocks, and multi-tab dispatchers.
2. **Live AI & Backend Integration (`focusguard/tests/qa_live_ai_and_perf.mjs`)**:
   - Runs the 15-video classification benchmark dataset against **live `POST /api/classify`** (`http://127.0.0.1:3001`) on both **Gemini `2.5-flash`** and **Ollama `qwen3.5:4b`**, plus live latency & caching measurements.
3. **Static Security & Permission Audit**:
   - Scans extension files for hardcoded API keys, `.then()` chains, `innerHTML` usage, CSP issues, and manifest permission scope.
4. **Manual Chrome E2E Execution (`focusguard/reports/MANUAL_TESTING_CHECKLIST.md`)**:
   - Covers real Google Chrome visual layout, live `chrome.alarms` wakeup behavior, actual YouTube DOM clicks, window resizing UI checks, and Scenarios 1–5 (explicitly tracked separately as Pending Interactive Verification / User Verified where confirmed).

## 3. Test Suites Planned

| Suite File | Coverage Scope | Cases Covered |
| :--- | :--- | :--- |
| [qa_functional_timer_storage.mjs](file:///Users/sharath/Projects/global-hackathon-/focusguard/tests/qa_functional_timer_storage.mjs) | Study Mode, Timer Lifecycle, Storage Resilience & Concurrency | `TC01–TC07`, `TC39–TC52`, Storage specs `1–7`, Multi-tab (`1/2/3` tabs), Popup UI state & validation checks |
| [qa_classification_nav_failures.mjs](file:///Users/sharath/Projects/global-hackathon-/focusguard/tests/qa_classification_nav_failures.mjs) | Metadata Rules, Overlays, SPA Navigation, Edge Cases & AI Failures | `TC08–TC38`, `TC53–TC64` |
| [qa_live_ai_and_perf.mjs](file:///Users/sharath/Projects/global-hackathon-/focusguard/tests/qa_live_ai_and_perf.mjs) | Live 15-Video AI Dataset (`Gemini` + `Ollama`), Live Failure Edge Tests, Real Latency/Cache Benchmarks & Static Security Audit | Dataset `1–15` (×2 providers), Live Performance & Security specs |

## 4. Acceptance Criteria

- Mocked deterministic unit/VM assertions must not be reported as live Chrome UI or live AI proof.
- AI classification cases (`REVIEW` where genuinely ambiguous vs strict `ALLOW`/`BLOCK`) record full metadata input, raw score/confidence, reason, expected outcome, and pass/fail justification.
- Pass percentage formula strictly follows `(Passed / Executed) * 100`, excluding `Blocked` and `Not Run` items from the denominator.
