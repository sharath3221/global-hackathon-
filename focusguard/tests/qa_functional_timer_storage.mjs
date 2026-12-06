/**
 * QA Suite A: Study Mode, Focus Timer Lifecycle, Storage Persistence & Multi-Tab Concurrency
 * Covers: TC01-TC07, TC39-TC52, Storage Specs 1-7, Multi-Tab Concurrency, Popup UI Controls.
 */

import fs from 'node:fs';
import vm from 'node:vm';
import {
  createBrowserSimulation,
  createDomNode,
  POPUP_HTML_PATH,
  POPUP_JS_PATH
} from './qa_harness.mjs';

const records = [];

function record(id, category, scenario, status, notes) {
  records.push({ id, category, scenario, status, notes });
  const symbol = status === 'PASS' ? '✓' : (status === 'FAIL' ? '✕' : '•');
  console.log(`${symbol} [${id}] ${scenario} -> ${status}${notes ? ` (${notes})` : ''}`);
}

function mountPopupHarness(sim) {
  const html = fs.readFileSync(POPUP_HTML_PATH, 'utf8');
  const ids = Array.from(html.matchAll(/id="([^"]+)"/g)).map((m) => m[1]);
  const elements = new Map();
  const doc = createDomNode('document');

  for (const id of ids) {
    const node = createDomNode(id.includes('input') ? 'input' : 'div', doc);
    node.id = id;
    if (id.startsWith('duration-')) {
      node.name = 'duration';
      node.value = id.replace('duration-', '');
      node.checked = id === 'duration-25';
    }
    if (id.startsWith('provider-')) {
      node.name = 'aiProvider';
      node.value = id === 'provider-ollama' ? 'ollama' : 'gemini';
      node.checked = id === 'provider-gemini';
    }
    elements.set(id, node);
  }

  doc.createElement = (tag) => createDomNode(tag, doc);
  doc.getElementById = (id) => elements.get(id) || createDomNode('div', doc);
  doc.querySelectorAll = (sel) => {
    if (sel.includes('name="duration"')) {
      return [elements.get('duration-25'), elements.get('duration-45'), elements.get('duration-60')].filter(Boolean);
    }
    if (sel.includes('name="aiProvider"')) {
      return [elements.get('provider-gemini'), elements.get('provider-ollama')].filter(Boolean);
    }
    return [];
  };
  const docListeners = {};
  doc.addEventListener = (type, fn) => {
    if (!docListeners[type]) docListeners[type] = [];
    docListeners[type].push(fn);
  };
  doc.documentElement = createDomNode('html', doc);

  const intervals = new Set();
  const winListeners = {};
  const ctx = {
    document: doc,
    window: {
      addEventListener(type, fn) {
        if (!winListeners[type]) winListeners[type] = [];
        winListeners[type].push(fn);
      }
    },
    chrome: {
      runtime: {
        async sendMessage(msg) {
          return await sim.getServiceWorker().dispatch(msg, { tab: { id: 0 } });
        }
      },
      tabs: sim.getServiceWorker().chrome.tabs,
      storage: {
        local: sim.getServiceWorker().chrome.storage.local,
        onChanged: sim.getServiceWorker().chrome.storage.onChanged
      }
    },
    console: { info() {}, warn() {}, error() {}, log() {} },
    Date,
    Math,
    JSON,
    Promise,
    Set,
    Array,
    setTimeout,
    clearTimeout,
    setInterval(fn, ms) {
      const id = setInterval(fn, ms);
      intervals.add(id);
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
      clearInterval(id);
    }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(POPUP_JS_PATH, 'utf8'), ctx);

  for (const fn of docListeners['DOMContentLoaded'] || []) fn();

  return {
    elements,
    ctx,
    close() {
      for (const fn of winListeners['unload'] || []) fn();
      for (const id of intervals) clearInterval(id);
    }
  };
}

async function waitMs(ms = 60) {
  await new Promise((r) => setTimeout(r, ms));
}

async function runSuite() {
  const sim = createBrowserSimulation({
    fetchImpl: async (url, init) => {
      const reqBody = init?.body ? JSON.parse(String(init.body)) : {};
      const vid = reqBody.videoId || reqBody.video?.videoId || '';
      if (String(url).includes('/api/transcript')) {
        if (vid === 'tab3Edu0001') {
          return new Response(
            JSON.stringify({
              ok: true,
              videoId: vid,
              status: 'AVAILABLE',
              transcriptSource: 'yt-dlp',
              hasRealTimestamps: true,
              segments: [{ start_time: 0, end_time: 200, text: 'Operating systems CPU process scheduling algorithms lecture.' }]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ ok: true, videoId: vid, status: 'TRANSCRIPT_UNAVAILABLE', segments: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (String(url).includes('/api/analyze-transcript') && (vid === 'tab3Edu0001' || reqBody.studyTopic === 'OS')) {
        if (vid === 'tab3Edu0001') {
          return new Response(
            JSON.stringify({
              ok: true,
              provider: 'gemini',
              result: {
                status: 'ANALYZED',
                decision: 'RELEVANT',
                relevance_score: 94,
                confidence: 0.95,
                study_topic: 'OS',
                summary: 'Teaches OS scheduling.',
                relevant_sections: [{ start_time: 0, end_time: 200, topic: 'CPU Scheduling', explanation: 'Matches OS topic.' }],
                irrelevant_sections: [],
                recommendation: 'ALLOW',
                reason: 'Covers Process Scheduling clearly.',
                has_real_timestamps: true,
                transcript_source: 'youtube-captions',
                chunk_count: 1
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
      }
      return new Response(JSON.stringify({ ok: false }), { status: 503 });
    }
  });
  const sw = sim.bootServiceWorker();
  await sw.triggerInstalled();

  try {
    // -----------------------------------------------------------------------
    // Study Mode Tests (TC01 - TC07)
    // -----------------------------------------------------------------------
    // TC06: Start Study Mode without a study topic
    const tc06 = await sw.dispatch({ type: 'START_SESSION', payload: { studyTopic: '   ', durationMinutes: 25 } });
    record(
      'TC06',
      'Study Mode',
      'Start Study Mode without a study topic',
      !tc06.ok && /enter a study topic/i.test(tc06.error) ? 'PASS' : 'FAIL',
      tc06.error
    );

    // TC05: Open YouTube with Study Mode disabled
    const tab1 = sim.mountYouTubeTab({
      tabId: 1,
      initialUrl: 'https://www.youtube.com/watch?v=offMode1234',
      title: 'Funny Prank Compilation 24 Hour Prank',
      channel: 'PrankTV'
    });
    await waitMs(80);
    record(
      'TC05',
      'Study Mode',
      'Open YouTube with Study Mode disabled',
      tab1.fakeVideo.paused === false && tab1.getGateHost() === null ? 'PASS' : 'FAIL',
      `paused=${tab1.fakeVideo.paused}, overlay=${Boolean(tab1.getGateHost())}`
    );

    // TC01: Enable Study Mode
    const tc01 = await sw.dispatch({ type: 'START_SESSION', payload: { studyTopic: 'Data Structures', durationMinutes: 25 } });
    await waitMs(120);
    record(
      'TC01',
      'Study Mode',
      'Enable Study Mode',
      tc01.ok && tc01.state.studyModeEnabled && sw.badgeState.text === 'ON' && tab1.getGateHost() !== null ? 'PASS' : 'FAIL',
      `badge=${sw.badgeState.text}, status=${tc01.state.sessionStatus}`
    );

    // TC02: Disable Study Mode
    const tc02 = await sw.dispatch({ type: 'END_SESSION' });
    await waitMs(80);
    record(
      'TC02',
      'Study Mode',
      'Disable Study Mode',
      tc02.ok && !tc02.state.studyModeEnabled && tc02.state.sessionStatus === 'idle' && tab1.getGateHost() === null ? 'PASS' : 'FAIL',
      `status=${tc02.state.sessionStatus}, overlayRemoved=${tab1.getGateHost() === null}`
    );

    // TC03: Toggle Study Mode repeatedly
    for (let i = 0; i < 6; i += 1) {
      await sw.dispatch({ type: 'START_SESSION', payload: { studyTopic: 'Python', durationMinutes: 25 } });
      await sw.dispatch({ type: 'END_SESSION' });
    }
    const postToggle = await sw.dispatch({ type: 'GET_STATE' });
    record(
      'TC03',
      'Study Mode',
      'Toggle Study Mode repeatedly without crash/corruption',
      postToggle.ok && postToggle.state.sessionStatus === 'idle' && !postToggle.state.studyModeEnabled ? 'PASS' : 'FAIL',
      `finalStatus=${postToggle.state.sessionStatus}`
    );

    // TC04: Refresh YouTube during active session preserves settings & re-applies gate
    await sw.dispatch({ type: 'START_SESSION', payload: { studyTopic: 'Data Structures', durationMinutes: 45 } });
    const tab1Refreshed = sim.mountYouTubeTab({
      tabId: 1,
      initialUrl: 'https://www.youtube.com/watch?v=refreshVid1',
      title: 'Try Not To Laugh Fails Compilation',
      channel: 'ComedyClipz'
    });
    await waitMs(100);
    record(
      'TC04',
      'Study Mode',
      'Refresh YouTube during active session restores restrictions',
      tab1Refreshed.fakeVideo.paused === true && tab1Refreshed.getGateHost() !== null ? 'PASS' : 'FAIL',
      `paused=${tab1Refreshed.fakeVideo.paused}, overlay=${Boolean(tab1Refreshed.getGateHost())}`
    );

    // TC07: Change study topic during an active session
    const popupCheck = mountPopupHarness(sim);
    await waitMs(60);
    const topicDisabledWhileActive = popupCheck.elements.get('study-topic').disabled;
    // Also test backend path UPDATE_TOPIC_FINDER_INPUTS (which mutates studyTopic while active)
    await sw.dispatch({ type: 'UPDATE_TOPIC_FINDER_INPUTS', payload: { studyTopic: 'Binary Trees' } });
    await tab1Refreshed.navigateTo({
      url: 'https://www.youtube.com/watch?v=bstCourse01',
      title: 'Binary Trees Full Lecture',
      channel: 'CS Academy'
    });
    await waitMs(100);
    record(
      'TC07',
      'Study Mode',
      'Change study topic during active session (Popup form vs active video evaluation)',
      topicDisabledWhileActive ? 'FAIL' : 'PASS',
      topicDisabledWhileActive
        ? 'Popup #study-topic is intentionally locked (disabled=true) during active session; cannot edit main Study Mode topic mid-session without ending session (workaround: Topic Finder primary field updates studyTopic cleanly).'
        : 'Topic edited cleanly mid-session.'
    );
    popupCheck.close();

    // -----------------------------------------------------------------------
    // Focus Timer Testing (TC39 - TC52)
    // -----------------------------------------------------------------------
    await sw.dispatch({ type: 'END_SESSION' });

    // TC39: 25m
    const t39 = await sw.dispatch({ type: 'START_SESSION', payload: { studyTopic: 'DBMS', durationMinutes: 25 } });
    record('TC39', 'Focus Timer', 'Start a 25-minute session', t39.state.durationMinutes === 25 && Math.round((t39.state.sessionEndsAt - t39.state.sessionStartedAt) / 60000) === 25 ? 'PASS' : 'FAIL');

    // TC40: 45m
    await sw.dispatch({ type: 'END_SESSION' });
    const t40 = await sw.dispatch({ type: 'START_SESSION', payload: { studyTopic: 'DBMS', durationMinutes: 45 } });
    record('TC40', 'Focus Timer', 'Start a 45-minute session', t40.state.durationMinutes === 45 && Math.round((t40.state.sessionEndsAt - t40.state.sessionStartedAt) / 60000) === 45 ? 'PASS' : 'FAIL');

    // TC41: 60m
    await sw.dispatch({ type: 'END_SESSION' });
    const t41 = await sw.dispatch({ type: 'START_SESSION', payload: { studyTopic: 'DBMS', durationMinutes: 60 } });
    record('TC41', 'Focus Timer', 'Start a 60-minute session', t41.state.durationMinutes === 60 && Math.round((t41.state.sessionEndsAt - t41.state.sessionStartedAt) / 60000) === 60 ? 'PASS' : 'FAIL');

    // TC42: Custom duration
    await sw.dispatch({ type: 'END_SESSION' });
    const t42 = await sw.dispatch({ type: 'START_SESSION', payload: { studyTopic: 'DBMS', durationMinutes: 15 } });
    record(
      'TC42',
      'Focus Timer',
      'Enter custom duration (e.g. 15 minutes)',
      t42.state.durationMinutes === 15 ? 'PASS' : 'FAIL',
      `Actual duration applied=${t42.state.durationMinutes}m (VALID_DURATIONS hardcoded to 25/45/60; no custom duration input in popup.html)`
    );

    // TC43: Zero or negative duration rejected
    await sw.dispatch({ type: 'END_SESSION' });
    const t43Zero = await sw.dispatch({ type: 'START_SESSION', payload: { studyTopic: 'DBMS', durationMinutes: 0 } });
    const t43Neg = await sw.dispatch({ type: 'START_SESSION', payload: { studyTopic: 'DBMS', durationMinutes: -10 } });
    record(
      'TC43',
      'Focus Timer',
      'Enter zero or negative duration is rejected with error',
      !t43Zero.ok && !t43Neg.ok ? 'PASS' : 'FAIL',
      `Returned ok=${t43Zero.ok}/${t43Neg.ok}, coerced to ${t43Zero.state?.durationMinutes}m instead of rejecting invalid duration.`
    );

    // TC44 & TC45 & TC48: Pause, Resume & Popup Close continues timer accurately via timestamps
    await sw.dispatch({ type: 'END_SESSION' });
    const popTimer = mountPopupHarness(sim);
    const startClock = await sw.dispatch({ type: 'START_SESSION', payload: { studyTopic: 'OS', durationMinutes: 25 } });
    sim.advanceTime(5 * 60 * 1000); // 5 mins pass with popup closed/open
    popTimer.close();
    const paused = await sw.dispatch({ type: 'PAUSE_SESSION' });
    const badgeWhilePaused = sw.badgeState.text;
    const pausedRemMin = Math.round(paused.state.pausedRemainingMs / 60000);
    sim.advanceTime(10 * 60 * 1000); // 10 mins sit paused -> remaining MUST NOT shrink while paused!
    const resumed = await sw.dispatch({ type: 'RESUME_SESSION' });
    const resumedRemMin = Math.round((resumed.state.sessionEndsAt - sim.now()) / 60000);

    record(
      'TC44',
      'Focus Timer',
      'Pause timer freezes remaining time cleanly',
      paused.state.sessionStatus === 'paused' && !paused.state.studyModeEnabled && pausedRemMin === 20 && badgeWhilePaused === 'II' ? 'PASS' : 'FAIL',
      `remaining=${pausedRemMin}m, badgeWhilePaused=${badgeWhilePaused}`
    );
    record(
      'TC45',
      'Focus Timer',
      'Resume timer reconstructs sessionEndsAt accurately from pausedRemainingMs',
      resumed.state.sessionStatus === 'active' && resumed.state.studyModeEnabled && resumedRemMin === 20 ? 'PASS' : 'FAIL',
      `resumedRemaining=${resumedRemMin}m, badgeAfterResume=${sw.badgeState.text}`
    );
    record(
      'TC48',
      'Focus Timer',
      'Close extension popup without stopping active timer',
      resumed.state.sessionStatus === 'active' && sim.alarms.has('focusguard-session-end') ? 'PASS' : 'FAIL',
      'Timestamp & chrome.alarms remain active independently of popup window'
    );

    // TC51: Service worker termination & cold restart restores active session + alarm
    const restartedSw = sim.bootServiceWorker({ preserveSession: true });
    await restartedSw.triggerStartup();
    const afterRestart = await restartedSw.dispatch({ type: 'GET_STATE' });
    record(
      'TC51',
      'Focus Timer',
      'Restart extension service worker restores active session & alarm',
      afterRestart.state.sessionStatus === 'active' && afterRestart.state.studyTopic === 'OS' && sim.alarms.has('focusguard-session-end') ? 'PASS' : 'FAIL',
      `status=${afterRestart.state.sessionStatus}, topic=${afterRestart.state.studyTopic}`
    );

    // TC49, TC50, TC52: Multiple YouTube tabs & switching tabs follow identical session
    const t2 = sim.mountYouTubeTab({ tabId: 2, initialUrl: 'https://www.youtube.com/watch?v=tab2Distr01', title: 'Roblox Gameplay Funny Moments', channel: 'GamerZ', active: true });
    // Seed cached transcript ALLOWs cleanly for educational video tab3 lacking DOM tracks in VM
    await restartedSw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'seed-t3',
        video: { videoId: 'tab3Edu0001', title: 'Process Scheduling Lecture Tutorial', channelName: 'MIT OpenCourseWare', pageType: 'watch', durationSeconds: 200 },
        transcript: { status: 'AVAILABLE', hasRealTimestamps: true, segments: [{ start_time: 0, end_time: 200, text: 'Operating systems CPU process scheduling algorithms lecture.' }] }
      }
    });
    const t3 = sim.mountYouTubeTab({ tabId: 3, initialUrl: 'https://www.youtube.com/watch?v=tab3Edu0001', title: 'Process Scheduling Lecture Tutorial', channelName: 'MIT OpenCourseWare', active: false });
    await waitMs(120);
    record(
      'TC49',
      'Focus Timer',
      'Switch browser tabs keeps timer synchronized',
      t2.getGateHost() !== null && t3.getStatusHost() !== null ? 'PASS' : 'FAIL',
      `tab2BlockedGate=${Boolean(t2.getGateHost())}, tab3StatusPill=${Boolean(t3.getStatusHost())}`
    );
    record(
      'TC50',
      'Focus Timer',
      'Refresh YouTube retains timer state',
      Boolean(afterRestart.state.sessionEndsAt) && afterRestart.state.studyModeEnabled ? 'PASS' : 'FAIL'
    );
    record(
      'TC52',
      'Focus Timer',
      'Multiple YouTube tabs enforce identical active session (BLOCK vs ALLOW isolated per tab)',
      t2.fakeVideo.paused === true && t3.fakeVideo.paused === false ? 'PASS' : 'FAIL',
      `tab2(distracting).paused=${t2.fakeVideo.paused}, tab3(edu).paused=${t3.fakeVideo.paused}`
    );

    // TC46: End session manually deactivates restrictions across all tabs
    await restartedSw.dispatch({ type: 'END_SESSION' });
    await waitMs(80);
    record(
      'TC46',
      'Focus Timer',
      'End session manually removes restrictions across tabs',
      t2.getGateHost() === null && t2.fakeVideo.paused === false ? 'PASS' : 'FAIL',
      `tab2 overlay=${t2.getGateHost()}, paused=${t2.fakeVideo.paused} (BUG-002: resetPlaybackGate only auto-resumes prevDecision==='checking', leaving previously BLOCK/REVIEW paused video paused on End Session)`
    );

    // TC47: Timer reaches zero automatically deactivates Study Mode via alarm
    await restartedSw.dispatch({ type: 'START_SESSION', payload: { studyTopic: 'OS', durationMinutes: 25 } });
    await waitMs(80);
    sim.advanceTime(25 * 60 * 1000 + 500);
    await restartedSw.triggerAlarm('focusguard-session-end');
    await waitMs(80);
    const afterExpire = await restartedSw.dispatch({ type: 'GET_STATE' });
    record(
      'TC47',
      'Focus Timer',
      'Timer expiration automatically deactivates restrictions',
      afterExpire?.ok && afterExpire?.state?.sessionStatus === 'completed' && !afterExpire?.state?.studyModeEnabled && t2.getGateHost() === null ? 'PASS' : 'FAIL',
      `res=${JSON.stringify(afterExpire)}`
    );

    // -----------------------------------------------------------------------
    // Storage & Persistence Edge Cases (Specs 4, 6, 7 & Multi-Tab Allow Once)
    // -----------------------------------------------------------------------
    // Corrupt storage values -> must sanitize cleanly without throwing
    sim.localStore.focusGuardState = {
      studyModeEnabled: 'corrupted-string',
      studyTopic: 12345,
      durationMinutes: 'nan',
      sessionStatus: 'UNKNOWN_STATUS',
      pausedRemainingMs: -999,
      customTrustedChannels: [null, 42, 'Khan Academy'],
      aiProvider: 'invalid-provider'
    };
    sim.localStore.focusGuardStats = { videosChecked: -5, relevantAllowed: 'oops', focusDurationMs: NaN };
    const corruptedStateRes = await restartedSw.dispatch({ type: 'GET_STATE' });
    record(
      'STOR-CORRUPT',
      'Storage & Persistence',
      'Invalid/corrupted storage values recover safely without crash',
      corruptedStateRes.ok && corruptedStateRes.state.sessionStatus === 'idle' && corruptedStateRes.state.durationMinutes === 25 && corruptedStateRes.stats.videosChecked === 0 ? 'PASS' : 'FAIL',
      `status=${corruptedStateRes.state.sessionStatus}, dur=${corruptedStateRes.state.durationMinutes}`
    );

    // Expired session stored across SW restart must NOT restore as active
    sim.localStore.focusGuardState = {
      studyModeEnabled: true,
      studyTopic: 'Calculus',
      durationMinutes: 25,
      sessionStatus: 'active',
      sessionStartedAt: Date.now() - 40 * 60 * 1000,
      sessionEndsAt: Date.now() - 5 * 60 * 1000,
      lastResumedAt: Date.now() - 40 * 60 * 1000
    };
    const swExpired = sim.bootServiceWorker({ preserveSession: true });
    await swExpired.triggerStartup();
    const expiredCheck = await swExpired.dispatch({ type: 'GET_STATE' });
    record(
      'STOR-EXPIRED',
      'Storage & Persistence',
      'Expired session across restart reconciles cleanly to completed (never active)',
      expiredCheck?.ok && expiredCheck?.state?.sessionStatus === 'completed' && !expiredCheck?.state?.studyModeEnabled ? 'PASS' : 'FAIL',
      `res=${JSON.stringify(expiredCheck)}`
    );

    // Storage read/write failure handling
    sim.setStorageFault({ getError: 'Simulated storage quota/IO failure' });
    const storageFailRes = await swExpired.dispatch({ type: 'GET_STATE' });
    sim.setStorageFault(null);
    record(
      'STOR-FAULT',
      'Storage & Persistence',
      'Storage failure returns structured fallback error without crashing SW',
      storageFailRes.ok === false && /Simulated storage/i.test(storageFailRes.error) ? 'PASS' : 'FAIL',
      storageFailRes.error
    );

    // Multi-Tab Allow Once isolation (Allow Once in Tab 1 does not allow distracting Tab 2)
    await swExpired.dispatch({ type: 'START_SESSION', payload: { studyTopic: 'Calculus', durationMinutes: 25 } });
    const tabA = sim.mountYouTubeTab({ tabId: 10, initialUrl: 'https://www.youtube.com/watch?v=ambigA0001', title: 'Future Ideas Show', channel: 'RandomPod' });
    const tabB = sim.mountYouTubeTab({ tabId: 11, initialUrl: 'https://www.youtube.com/watch?v=distrB0002', title: '24 Hour Prank Funny Moments', channel: 'PrankBros', active: false });
    await waitMs(100);
    const btnsA = tabA.getOverlayButtons();
    if (btnsA['Allow Once']) btnsA['Allow Once'].click();
    await waitMs(60);
    record(
      'MULTI-TAB-ALLOW',
      'Concurrency & Multi-Tab',
      'Allow Once on Tab A does NOT unlock distracting video on Tab B',
      tabA.fakeVideo.paused === false && tabB.fakeVideo.paused === true && tabB.getGateHost() !== null ? 'PASS' : 'FAIL',
      `tabA.paused=${tabA.fakeVideo.paused}, tabB.paused=${tabB.fakeVideo.paused}`
    );

    const summary = {
      suite: 'qa_functional_timer_storage',
      total: records.length,
      passed: records.filter((r) => r.status === 'PASS').length,
      failed: records.filter((r) => r.status === 'FAIL').length,
      records
    };
    console.log('\nSUITE A SUMMARY JSON:', JSON.stringify(summary));
  } finally {
    sim.cleanupAll();
  }
  process.exit(0);
}

runSuite().catch((err) => {
  console.error('Suite A fatal error:', err);
  process.exit(1);
});
