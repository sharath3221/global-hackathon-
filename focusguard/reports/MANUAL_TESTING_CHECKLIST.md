# FocusFlow — Manual Chrome & UI Verification Checklist

> **Execution Distinction**: Automated headless VM and live Express backend tests ran cleanly in Node.js (`focusguard/tests/`), whereas live Google Chrome UI layout (`chrome://extensions`), window resizing, real YouTube video playback rendering, and interactive mouse/keyboard clicks require interactive browser verification.

## Prerequisites
1. Local backend running: `cd focusguard/server && npm start` (`http://127.0.0.1:3001/health` returns `"ok": true`).
2. Local Ollama running (`qwen3.5:4b` installed) if testing Local AI provider.
3. Chrome unpacked extension loaded/reloaded at `chrome://extensions` from `focusguard/extension/`.

---

## Live End-to-End Scenarios (Section 15)

| Scenario | Preconditions | Execution Steps | Expected Behaviour | Verification Status |
| :--- | :--- | :--- | :--- | :--- |
| **Scenario 1: Educational Video** | Backend up; popup open | 1. Open Chrome & FocusFlow popup.<br>2. Enter `Data Structures` as study topic.<br>3. Select `25m` and click **Start Focus Session**.<br>4. Open a relevant Data Structures tutorial on YouTube. | Video plays without interruption; status pill reads **FocusGuard · Data Structures · 24:xx** *(internal JS string preserved)*. | Interactive Chrome check (Prior Phase 2–4 confirmed by user; repeat after Topic Finder changes recommended) |
| **Scenario 2: Distracting Video** | Study Mode `active` on `Data Structures` | Open an unrelated comedy/gaming entertainment video on YouTube. | Playback pauses cleanly; dark `#focusguard-gate-host` **BLOCK** card appears (`Go Back` primary action). | Interactive Chrome check |
| **Scenario 3: Ambiguous Video** | Switch topic to `Machine Learning` | Open a broad AI news/podcast video with unclear instructional focus. | Playback pauses cleanly; **REVIEW** overlay appears displaying both **Allow Once** and **Go Back**. | Interactive Chrome check |
| **Scenario 4: Allow Once** | Video stopped at `REVIEW` overlay | 1. Click **Allow Once**.<br>2. Video unlocks & plays.<br>3. Click a sidebar recommendation to an unrelated video. | Only the approved video plays; next unrelated video is independently paused & blocked; Study Mode stays active. | Interactive Chrome check |
| **Scenario 5: Timer Completion** | Start active session (inspect remaining time) | 1. Open an unrelated video during active session (paused/blocked).<br>2. Allow timer to expire cleanly. | Restrictions deactivate automatically (`sessionStatus: 'completed'`); overlay disappears and badge clears. | Interactive Chrome check (`TC47` alarm verified automated) |

---

## Visual & Responsive UI Inspection Checklist (Section 11)

- [ ] **Popup Load & Controls (`360px` container)**: Popup opens with zero horizontal overflow; Study Mode switch pill slides cleanly without layout shift.
- [ ] **Topic Validation**: Attempting to start with an empty topic focuses `#study-topic` and surfaces `"Please enter a study topic before starting Study Mode."`.
- [ ] **Timer & Buttons**: `25m` / `45m` / `60m` presets, **Pause**, **Resume**, and **End Session** buttons align without text clipping or overlapping controls.
- [ ] **AI Provider Settings**: Radio toggle switches between `Gemini Cloud` and `Local AI (Ollama · qwen3.5:4b)` cleanly; **Test Connection** displays live status.
- [ ] **AI Topic Finder Card**: Shows video title & duration, accepts subtopic chips, renders accessible spinner/skeleton during load, stacks **Topic Coverage** table cleanly on narrow `360px` width, and jumps HTML5 video cleanly via `[Jump to Topic]`.
- [ ] **YouTube Overlays Across Window Sizes**: Resize browser window (`1440px`, `1024px`, mobile/split `600px`) and confirm `.fg-gate-card` never overflows `#movie_player` or clips buttons.
- [ ] **Session Statistics**: **Videos Checked**, **Relevant Allowed**, **Blocked**, **Manual Allow**, and live **Focus Duration** increment accurately and persist on popup reopen.
