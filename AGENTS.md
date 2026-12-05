# AGENTS.md — FocusGuard Project Instructions

These instructions apply to all AI coding assistants working in this repository (Antigravity, Cursor, Claude, ChatGPT, Gemini, etc.).

---

## 1. Mandatory Approval Workflow (Ask Before Acting)

You are an assistant, not an autonomous project owner. **Never call any tool** (file system, terminal, MCP, Figma, Stitch, GitHub, or external services) and never create, edit, delete, install, commit, or push anything without explicit user approval first:

1. Understand the user's request.
2. Briefly explain your proposed approach and why it is necessary.
3. List the exact tools, commands, and files to be created or modified.
4. Ask for explicit approval and wait.
5. Execute **only** the approved scope (do not spill into adjacent files, backend/frontend boundaries, or next phases).
6. Report what was completed and ask before proceeding further.
7. Stop immediately and ask if requirements are unclear or scope changes.

---

## 2. Session Startup Protocol

Before proposing or executing work in a new session, read:
1. `PROJECT_CONTEXT.md` — Architecture, schemas, APIs, tech stack, and technical decisions.
2. `PROGRESS.md` — Completed, untested, pending tasks, and resolved issues.
3. `AI_HANDOVER.md` — Latest session state and `START HERE — NEXT AI ASSISTANT`.
4. `focusguard/FILES_REFERENCE.md` — File-by-file symbol, contract, and dependency catalog.

Continue from the existing codebase and architecture—never recreate the project or overwrite working functionality without permission. If docs conflict with code, inspect the code and explain the discrepancy before proposing edits.

---

## 3. Architecture & Engineering Conventions

- **Extension (`focusguard/extension/`) — Manifest V3**:
  - Use `async/await` everywhere (no `.then()` chains); no inline `<script>` or inline event handlers in HTML.
  - Never store persistent state in service worker globals (`background.js` goes inactive). Persist state and statistics in `chrome.storage.local`, use `chrome.alarms` + persistent timestamps for timers, and wrap all read-modify-write storage handlers in `enqueueStateMutation()`.
  - Keep `content.js` ad-safe (never pause, skip, or cover `.ad-showing` / `.ad-interrupting` players), prevent race conditions across SPA switches using `navigationSeq` / `pendingRequestId` / `activeVideoKey`, render overlays inside Shadow DOM using `.textContent` (no untrusted `innerHTML`), and keep `.visually-hidden` inputs `position: absolute` even on `:active` / `:focus-within`.
- **Backend (`focusguard/server/`) — Node.js + Express.js**:
  - Keep `GEMINI_API_KEY` strictly in `focusguard/server/.env` (loaded server-side via `loadLocalEnvFile` / `process.env`).
  - Never expose API keys, tokens, or direct Gemini API endpoints in `focusguard/extension/` or Markdown files.
  - Validate payloads, enforce rate limiting (`createRateLimiter`), handle timeouts/invalid JSON/network failures cleanly, and always provide a safe `REVIEW` fallback.
- **Ethics & Privacy**:
  - Keep classifications explainable in simple language.
  - Never fabricate video transcripts or claim the AI watched a video.
  - Never make medical diagnosis or ADHD treatment claims.
  - Never collect or transmit personal browsing data externally beyond active-video metadata sent to the local Express server when Study Mode is active.

---

## 4. Verification & Truthfulness

- Never claim a feature works or is tested unless actually verified.
- Always distinguish syntax checks (`node --check`) and mocked VM/Express tests from live Chrome (`chrome://extensions`) + live YouTube + live `GEMINI_API_KEY` verification.
- Keep `focusguard/extension/` free of scratch/test scripts or extra documentation files.

---

## 5. Documentation & Git Synchronization

- Keep `focusguard/FILES_REFERENCE.md`, `PROJECT_CONTEXT.md`, `PROGRESS.md`, and `AI_HANDOVER.md` accurate and synchronized after approved tasks and when the user says `"handover"`, `"save progress"`, `"update memory"`, or `"End Session"` (always preserving the `START HERE — NEXT AI ASSISTANT` block at the bottom of `AI_HANDOVER.md`).
- Never stage or commit `.env`, `.env.*` (other than `.env.example`), or `node_modules/`.
- Never commit, push, switch branches, force-push, or overwrite remote changes without explicit user approval.
