# FocusFlow — Bug & Issue Tracking Report

*Per testing rules (`AGENTS.md` Rule 1 & QA Rule 8/16), source code was NOT modified during QA. Every discovered issue is logged below with root cause, reproduction, and minimal proposed fix for authorization.*

---

### `BUG-001` — User-Configured Trusted Channels Auto-Allow Off-Topic Videos (`TC13` FAIL)
- **Severity**: **HIGH** | **Priority**: `P1`
- **Feature Affected**: Layer 1 Local Rules & Trusted Channels
- **Relevant File**: [background.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/extension/background.js#L1200-L1209)
- **Description**: When a learner adds a custom channel (e.g., `Veritasium`), `evaluateLocalRules()` matches `trusted.matched && trusted.isUserConfigured` and returns `ALLOW` (`0.88`) **without requiring `hasTopicMatch` or `hasEducationalContext`**, despite the comment claiming `"with educational context"`.
- **Steps to Reproduce**:
  1. Start Study Mode on `Data Structures`.
  2. Add `"Veritasium"` as a custom trusted channel.
  3. Open an off-topic video from `"Veritasium"` that lacks distraction trigger keywords (e.g. `"Japanese Temple Ceramics Architecture Tour"`).
- **Expected Behaviour**: Should pass through to AI (`BLOCK` for unrelated non-CS content), just like built-in trusted channels (`line 1190`).
- **Actual Behaviour**: Intercepted locally as `ALLOW` (then downgraded to `REVIEW` if uncaptioned at `line 1447`), bypassing AI `BLOCK`.
- **Suggested Minimal Fix**: Require `(hasTopicMatch || matchedEduKeywords.length > 0)` inside the `trusted.isUserConfigured` branch (or require `hasTopicMatch` consistently across both branches).
- **Resolution Status**: Open (Pending fix authorization)

---

### `BUG-002` — Previously Blocked/Reviewed Video Remains Paused When Ending Study Mode (`TC46` FAIL)
- **Severity**: **MEDIUM** | **Priority**: `P2`
- **Feature Affected**: Study Mode Deactivation / Playback Restoration
- **Relevant File**: [content.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/extension/content.js) (`resetPlaybackGate`)
- **Description**: When the user clicks **End Session** while stopped on a `BLOCK` or `REVIEW` gate overlay, FocusFlow clears the overlay cleanly yet leaves `<video>` paused because `resetPlaybackGate` only checks `options.resumeIfGuarded && prevDecision === 'checking'`.
- **Steps to Reproduce**:
  1. Open a blocked or review-gated video while Study Mode is active (FocusFlow pauses playback).
  2. Click **End Session** in the popup.
- **Expected Behaviour**: Restrictions deactivate and guard-paused video playback resumes (or notifies clearly).
- **Actual Behaviour**: Overlay disappears while `video.paused` stays `true`.
- **Suggested Minimal Fix**: Check `options.resumeIfGuarded && gateState.pausedByGuard` when Study Mode transitions from active to inactive.
- **Resolution Status**: Open (Pending fix authorization)

---

### `BUG-003` — No Custom Timer Duration Input & Invalid `0`/Negative Values Coerced (`TC42` / `TC43` FAIL)
- **Severity**: **MEDIUM** | **Priority**: `P2`
- **Feature Affected**: Focus Timer Configuration
- **Relevant Files**: [popup.html](file:///Users/sharath/Projects/global-hackathon-/focusguard/extension/popup.html#L109-L155), [background.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/extension/background.js#L518-L522)
- **Description**: Popup timer only supports `25m`, `45m`, and `60m` radio presets. Submitting a custom duration (e.g. `15m`) or invalid `0`/`-10` values directly to `START_SESSION` silently coerces back to `current.durationMinutes` instead of accepting custom minutes or rejecting `<= 0` with an error.
- **Suggested Minimal Fix**: Add optional custom minutes `<input type="number" min="1" max="180">` or validate `durationMinutes > 0` explicitly in `startFocusSession()`.
- **Resolution Status**: Open (Feature scope / UX enhancement)

---

### `BUG-004` — Ollama `qwen3.5:4b` Over-Blocks Ambiguous AI Panel Title Instead of Returning `REVIEW` (`Ollama #8`)
- **Severity**: **LOW** | **Priority**: `P3`
- **Feature Affected**: Local AI Metadata Classification
- **Relevant File**: [ollama.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/server/providers/ollama.js)
- **Description**: On `"Future of Artificial Intelligence"` (`"Broad panel discussion on society and technology trends"`) for study topic `Machine Learning`, Gemini returned `REVIEW (conf=0.80)`, while local `qwen3.5:4b` returned `BLOCK (conf=0.92)`.
- **Resolution Status**: Documented model characteristic (`Allow` via switching to Gemini or Topic Finder; safe bias toward blocking non-technical talk).

---

### `BUG-005` — Study Topic Input Locked Mid-Session in Popup Form (`TC07` FAIL)
- **Severity**: **LOW** | **Priority**: `P3`
- **Feature Affected**: Session Configuration UI
- **Relevant Files**: [popup.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/extension/popup.js#L423-L439)
- **Description**: `#study-topic` disables while `sessionStatus` is `'active'` or `'paused'` by design (`persistDraftSettings` ignores active changes). Meanwhile, the AI Topic Finder primary input permits updating `studyTopic` without stopping the timer, creating inconsistent mid-session behavior.
- **Resolution Status**: Documented UX trade-off.

---

### `BUG-006` — `POST /api/transcript` Returns HTTP `200` (`TRANSCRIPT_UNAVAILABLE`) Rather Than `400` on Malformed `videoId` Strings
- **Severity**: **LOW** | **Priority**: `P3`
- **Feature Affected**: Transcript API Input Validation
- **Relevant Files**: [server.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/server/server.js#L1491-L1512), [ytdlp.js](file:///Users/sharath/Projects/global-hackathon-/focusguard/server/transcript/ytdlp.js)
- **Description**: Missing empty `videoId` returns `400`, whereas malformed strings like `"invalid;rm -rf"` fail `ytdlp.js`'s 11-char regex cleanly and return HTTP `200 { ok: false, status: 'TRANSCRIPT_UNAVAILABLE' }` rather than `400`. Zero command injection risk exists because `execFile` never executes invalid IDs.
- **Resolution Status**: Open (API hygiene cleanup only)
