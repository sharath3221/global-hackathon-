# FocusFlow — Comprehensive Test Case Specification & Results (`TC01–TC64`)

## A. Study Mode ([qa_functional_timer_storage.mjs](file:///Users/sharath/Projects/global-hackathon-/focusguard/tests/qa_functional_timer_storage.mjs))

| ID | Test Scenario | Expected Result | Observed Result | Status |
| :--- | :--- | :--- | :--- | :--- |
| **TC01** | Enable Study Mode | Activates successfully (`badge=ON`, active gate) | `status=active`, badge `ON`, gate overlay mounted | **PASS** |
| **TC02** | Disable Study Mode | Restrictions removed across tabs | `status=idle`, overlay removed | **PASS** |
| **TC03** | Toggle Study Mode repeatedly | No crashes or corrupted states (`6` rapid cycles) | `finalStatus=idle`, zero exceptions | **PASS** |
| **TC04** | Refresh YouTube during active session | Settings preserved & gate restored | Distracting video paused with blocking overlay | **PASS** |
| **TC05** | Open YouTube with Study Mode disabled | Normal playback unaffected | `paused=false`, `overlay=false` | **PASS** |
| **TC06** | Start Study Mode without a study topic | User prompted to enter topic | Rejected cleanly (`ok=false`: `"Please enter a study topic..."`) | **PASS** |
| **TC07** | Change study topic during active session | Updated topic used on subsequent videos | Popup `#study-topic` locked (`disabled=true`) during active/paused sessions | **FAIL** *(GAP-002)* |

## B. Video Classification ([qa_classification_nav_failures.mjs](file:///Users/sharath/Projects/global-hackathon-/focusguard/tests/qa_classification_nav_failures.mjs))

| ID | Test Scenario | Expected Result | Observed Result | Status |
| :--- | :--- | :--- | :--- | :--- |
| **TC08** | Relevant educational video (captioned) | `ALLOW` | `outcome=ALLOW` | **PASS** |
| **TC09** | Clearly unrelated entertainment video | `BLOCK` | `outcome=BLOCK` via Layer 1 distraction phrase check | **PASS** |
| **TC10** | Partially relevant video | Appropriate relevance verdict + sections | `outcome=REVIEW` (`decision=PARTIALLY_RELEVANT`) | **PASS** |
| **TC11** | Ambiguous video | `REVIEW` | `outcome=REVIEW` | **PASS** |
| **TC12** | Educational video from trusted channel | `ALLOW` if relevant | `captioned=ALLOW`; uncaptioned safely paused as `REVIEW` | **PASS** |
| **TC13** | Irrelevant video from trusted channel (built-in & custom) | Must NOT be auto-allowed / should block off-topic | Built-in -> `BLOCK`; user-added custom channel (`Veritasium`) -> matched `ALLOW` rule at `background.js:1201` (clamped `REVIEW` at `1447`), never reached AI `BLOCK` | **FAIL** *(BUG-001)* |
| **TC14** | Relevant video from unfamiliar channel | Not auto-blocked; `ALLOW` | `outcome=ALLOW` | **PASS** |
| **TC15** | Video with misleading title vs transcript | Transcript context overrides clickbait -> `BLOCK` | `outcome=BLOCK` | **PASS** |
| **TC16** | Video without description | Missing metadata handled safely (`ALLOW`) | `outcome=ALLOW` | **PASS** |
| **TC17** | Video without channel information | No crash; safe fallback | `outcome=REVIEW` | **PASS** |
| **TC18** | Video with empty title | Safe `REVIEW` fallback | `outcome=REVIEW` | **PASS** |

## C. ALLOW, BLOCK, REVIEW Behaviour

| ID | Test Scenario | Expected Result | Observed Result | Status |
| :--- | :--- | :--- | :--- | :--- |
| **TC19** | `ALLOW` decision | Video plays normally | `paused=false`, no blocking overlay | **PASS** |
| **TC20** | `BLOCK` decision | Video paused & blocking overlay shown | `paused=true`, block card rendered | **PASS** |
| **TC21** | `REVIEW` decision | Video paused & review overlay (`Allow Once`, `Go Back`) | Both buttons rendered cleanly inside Shadow DOM | **PASS** |
| **TC22** | Click `Allow Once` | Current video plays | `paused=false`, overlay removed | **PASS** |
| **TC23** | Navigate after `Allow Once` | Next distracting video independently blocked; Study Mode ON | `paused=true`, gate shown | **PASS** |
| **TC24** | Click `Go Back` | Leaves distracting video (`history.back` / YouTube home fallback) | Navigated away from distracting URL | **PASS** |
| **TC25** | Reload blocked video | Study restrictions enforced again | Re-evaluated & paused | **PASS** |
| **TC26** | Repeatedly click `Allow Once` | No duplicate actions/stats | `manuallyAllowed=1` cleanly | **PASS** |

## D. YouTube SPA Navigation (`TC27–TC38`)

| ID | Navigation Scenario | Expected Result | Observed Result | Status |
| :--- | :--- | :--- | :--- | :--- |
| **TC27** | Click homepage recommendation | New video detected & allowed | `paused=false` | **PASS** |
| **TC28** | Click sidebar recommendation | New video classified (`BLOCK`) | `paused=true` | **PASS** |
| **TC29** | Autoplay next video | New educational video allowed | `paused=false` | **PASS** |
| **TC30** | Move to next playlist video | Playlist off-topic video blocked | `paused=true` | **PASS** |
| **TC31** | Browser Back (`popstate`) | Previous video re-evaluated | `paused=false` | **PASS** |
| **TC32** | Browser Forward (`popstate`) | Forward video re-evaluated | `paused=true` | **PASS** |
| **TC33** | Direct YouTube URL | Classified on load | `paused=true` | **PASS** |
| **TC34** | Open video in new tab | Active session inherited cleanly | Gate enforced on tab load | **PASS** |
| **TC35** | Open YouTube Shorts | Shorts reel detected & evaluated | `paused=true` for off-topic Short | **PASS** |
| **TC36** | Refresh current video | Active restrictions persist | `paused=true` | **PASS** |
| **TC37** | Rapidly switch videos | Delayed AI for Video A never overrides Video B | Newer video remained paused/blocked | **PASS** |
| **TC38** | Repeated browser navigation | Zero duplicate overlays | `gateHostCount=1` | **PASS** |

## E. Focus Timer Lifecycle (`TC39–TC52`)

| ID | Test Scenario | Expected Result | Observed Result | Status |
| :--- | :--- | :--- | :--- | :--- |
| **TC39** | Start `25m` session | Exact `25m` window set | `sessionEndsAt - sessionStartedAt = 25m` | **PASS** |
| **TC40** | Start `45m` session | Exact `45m` window set | `45m` | **PASS** |
| **TC41** | Start `60m` session | Exact `60m` window set | `60m` | **PASS** |
| **TC42** | Custom duration (`15m`) | Valid custom duration accepted | Coerced to preset (`60m`); custom input absent | **FAIL** *(BUG-003/GAP)* |
| **TC43** | Zero/negative duration (`0`, `-10`) | Rejected with validation error | Coerced silently (`ok=true`) to preset | **FAIL** *(BUG-003/GAP)* |
| **TC44** | Pause timer | Countdown stops (`pausedRemainingMs`, badge `II`) | `remaining=20m`, `badge=II` | **PASS** |
| **TC45** | Resume timer | Continues from remaining time accurately | `resumedRemaining=20m`, `badge=ON` | **PASS** |
| **TC46** | End session manually | Restrictions & pause removed cleanly across tabs | Overlay removed, yet `t2.paused` remained `true` | **FAIL** *(BUG-002)* |
| **TC47** | Timer reaches zero (`onAlarm`) | Restrictions auto-deactivate cleanly | `status=completed`, `studyModeEnabled=false` | **PASS** |
| **TC48** | Close popup | Timer & `chrome.alarms` keep running | Alarm active independently | **PASS** |
| **TC49** | Switch browser tabs | Timer synchronized across tabs | Active gate / pill synced (`t2` & `t3`) | **PASS** |
| **TC50** | Refresh YouTube | Timer state retained | Persistent timestamps intact | **PASS** |
| **TC51** | Service worker restart | Session restored & alarm recreated | Active session & alarm restored | **PASS** |
| **TC52** | Multiple YouTube tabs | Identical rules applied per tab cleanly | `tab2(distracting).paused=true`, `tab3(edu).paused=false` | **PASS** |

## F. AI Failure, Edge Cases, Storage & Concurrency (`TC53–TC64` + Extra)

| ID | Test Scenario | Expected Result | Observed Result | Status |
| :--- | :--- | :--- | :--- | :--- |
| **TC53** | Internet/backend disconnected | Graceful `REVIEW` fallback | `outcome=REVIEW` (`fallback=true`) | **PASS** |
| **TC54** | AI HTTP `502` unavailable | Safe `REVIEW` fallback | `outcome=REVIEW` | **PASS** |
| **TC55** | AI timeout (`>250ms` mock) | No hung player; safe fallback | `outcome=REVIEW` | **PASS** |
| **TC56** | Invalid/unconfigured API key | Clear `503`/`400` + `REVIEW` fallback | Rejected with safe `REVIEW` fallback | **PASS** |
| **TC57** | Malformed AI JSON | Validation prevents crash -> `REVIEW` | `outcome=REVIEW` | **PASS** |
| **TC58** | Empty AI response | Safe fallback | `outcome=REVIEW` | **PASS** |
| **TC59** | Unexpected label (`MAYBE_ALLOW`) | Rejected cleanly -> `REVIEW` | `outcome=REVIEW` | **PASS** |
| **TC60** | Low confidence (`0.35 < 0.6`) | Forced `REVIEW` | `outcome=REVIEW` | **PASS** |
| **TC61** | Missing metadata (`channelName=""`) | Uses available fields without error | `outcome=ALLOW` | **PASS** |
| **TC62** | Duplicate/repeat video request | Cache eliminates repeat API calls | `apiCalls=1`, `cached=true` | **PASS** |
| **TC63** | 5000+ char title & description | Clamped & processed safely | `ok=true` | **PASS** |
| **TC64** | Special chars, emojis, `<img onerror>` XSS | Escaped cleanly via `.textContent` | Zero `<img>` injected; zero crash | **PASS** |
| **STOR-CORRUPT** | Corrupted storage fields | `normalizeState`/`Stats` recover safely | Reset safely (`idle`, `25m`, `0` stats) | **PASS** |
| **STOR-EXPIRED** | Expired session across SW restart | Never restores active | Reconciled cleanly to `completed` | **PASS** |
| **STOR-FAULT** | `chrome.storage` I/O failure | Clean error payload, no crash | Returned `{ ok: false, error }` | **PASS** |
| **MULTI-TAB-ALLOW** | `Allow Once` on Tab A vs Tab B | Does NOT unlock distracting Tab B | `tabA.paused=false`, `tabB.paused=true` | **PASS** |
