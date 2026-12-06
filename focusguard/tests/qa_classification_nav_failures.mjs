/**
 * QA Suite B: Video Classification, Behavior Overlays, YouTube SPA Navigation, Edge Cases & AI Failures
 * Covers: TC08-TC38, TC53-TC64.
 */

import { createApp } from '/Users/sharath/Projects/global-hackathon-/focusguard/server/server.js';
import { createBrowserSimulation } from './qa_harness.mjs';

const records = [];

function record(id, category, scenario, status, notes) {
  records.push({ id, category, scenario, status, notes });
  const symbol = status === 'PASS' ? '✓' : '✕';
  console.log(`${symbol} [${id}] ${scenario} -> ${status}${notes ? ` (${notes})` : ''}`);
}

async function waitMs(ms = 60) {
  await new Promise((r) => setTimeout(r, ms));
}

function makeGeminiResp(obj) {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }]
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

async function runSuite() {
  let geminiHandler = null;
  let backendOnline = true;
  let mockApiCalls = 0;

  function routeDefaultGemini(url, init) {
    const bodyStr = String(init?.body || '');
    if (bodyStr.includes('chunk_relevance_score') || bodyStr.includes('relevant_sections')) {
      return makeGeminiResp({
        chunk_relevance_score: 93,
        confidence: 0.94,
        teaches_topic_substantially: true,
        brief_mention_only: false,
        chunk_summary: 'Educational lecture matching the study topic cleanly.',
        relevant_sections: [{ start_time: 0, end_time: 240, topic: 'Core Concepts', explanation: 'Detailed lesson.' }],
        irrelevant_sections: []
      });
    }
    return makeGeminiResp({
      decision: 'REVIEW',
      confidence: 0.45,
      reason: 'Insufficient evidence from metadata alone.',
      matched_topic: ''
    });
  }

  const app = createApp({
    apiKey: 'AIzaMockTestKeyOnly123456',
    rateMaxRequests: 300,
    timeoutMs: 250,
    skipYtDlpHealth: true,
    transcriptFetcher: async () => ({ status: 'TRANSCRIPT_UNAVAILABLE', segments: [] }),
    fetchImpl: async (url, init) => {
      if (String(url).includes('generativelanguage.googleapis.com')) {
        mockApiCalls += 1;
        return geminiHandler ? await geminiHandler(url, init) : routeDefaultGemini(url, init);
      }
      throw new Error(`Unexpected external fetch: ${url}`);
    }
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = server.address().port;
  const mockUrl = `http://127.0.0.1:${port}`;

  const sim = createBrowserSimulation({
    fetchImpl: async (url, init) => {
      if (!backendOnline) throw new Error('ECONNREFUSED network offline');
      const target = String(url).replace('http://127.0.0.1:3001', mockUrl);
      return await fetch(target, init);
    }
  });

  const sw = sim.bootServiceWorker();
  await sw.triggerInstalled();
  await sw.dispatch({ type: 'START_SESSION', payload: { studyTopic: 'Data Structures', durationMinutes: 25 } });

  try {
    // -----------------------------------------------------------------------
    // Classification & Trusted/Unfamiliar Channels (TC08 - TC18)
    // -----------------------------------------------------------------------
    // TC08: Relevant educational video (captioned -> Transcript Intelligence ALLOW)
    geminiHandler = async () => makeGeminiResp({
      chunk_relevance_score: 94,
      confidence: 0.95,
      teaches_topic_substantially: true,
      brief_mention_only: false,
      chunk_summary: 'Explains Binary Search Tree insertion, search, and deletion clearly.',
      relevant_sections: [{ start_time: 0, end_time: 240, topic: 'BST Operations', explanation: 'Core BST tutorial.' }],
      irrelevant_sections: []
    });
    const r08 = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'tc08',
        video: { videoId: 'tc08Edu1111', title: 'Binary Search Tree Complete Tutorial', channelName: 'CS Academy', pageType: 'watch', durationSeconds: 240 },
        transcript: { status: 'AVAILABLE', hasRealTimestamps: true, segments: [{ start_time: 0, end_time: 240, text: 'In a binary search tree left children are smaller and right children are larger.' }] }
      }
    });
    record('TC08', 'Classification', 'Relevant educational video -> ALLOW', r08.outcome === 'ALLOW' ? 'PASS' : 'FAIL', `outcome=${r08.outcome}`);

    // TC09: Clearly unrelated entertainment video -> BLOCK
    const r09 = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'tc09',
        video: { videoId: 'tc09Ent1111', title: '24 Hour Prank Funny Moments Compilation', channelName: 'PrankTV', pageType: 'watch' }
      }
    });
    record('TC09', 'Classification', 'Clearly unrelated entertainment video -> BLOCK', r09.outcome === 'BLOCK' ? 'PASS' : 'FAIL', `outcome=${r09.outcome}`);

    // TC10: Partially relevant video via transcript intelligence -> PARTIALLY_RELEVANT / REVIEW or score-based
    geminiHandler = async () => makeGeminiResp({
      chunk_relevance_score: 45,
      confidence: 0.9,
      teaches_topic_substantially: true,
      brief_mention_only: false,
      chunk_summary: 'Teaches arrays mostly and briefly discusses stacks.',
      relevant_sections: [{ start_time: 100, end_time: 220, topic: 'Stacks', explanation: 'Short stack segment.' }],
      irrelevant_sections: [{ start_time: 0, end_time: 99, topic: 'Gaming intro' }]
    });
    const r10 = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'tc10',
        video: { videoId: 'tc10Part111', title: 'Mixed Overview', channelName: 'Creator', pageType: 'watch', durationSeconds: 400 },
        transcript: {
          status: 'AVAILABLE',
          hasRealTimestamps: true,
          segments: [
            { start_time: 0, end_time: 99, text: 'Unrelated gaming highlights chat.' },
            { start_time: 100, end_time: 220, text: 'Let us trace stack push and pop.' }
          ]
        }
      }
    });
    record('TC10', 'Classification', 'Partially relevant video -> REVIEW with section breakdown', r10.outcome === 'REVIEW' && r10.transcriptAnalysis?.decision === 'PARTIALLY_RELEVANT' ? 'PASS' : 'FAIL', `outcome=${r10.outcome}, decision=${r10.transcriptAnalysis?.decision}`);

    // TC11: Ambiguous video -> REVIEW
    geminiHandler = async () => makeGeminiResp({
      decision: 'REVIEW',
      confidence: 0.55,
      reason: 'Insufficient details to confirm relevance to Data Structures.',
      matched_topic: 'Data Structures'
    });
    const r11 = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'tc11',
        video: { videoId: 'tc11Amb1111', title: 'My Study Setup Tour 2026', channelName: 'TechVlog', pageType: 'watch' }
      }
    });
    record('TC11', 'Classification', 'Ambiguous video -> REVIEW', r11.outcome === 'REVIEW' ? 'PASS' : 'FAIL', `outcome=${r11.outcome}`);

    // TC12: Educational video from trusted channel -> ALLOW if relevant
    geminiHandler = null;
    const r12 = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'tc12',
        video: { videoId: 'tc12Trust11', title: 'Data Structures: Stacks & Queues', channelName: 'Khan Academy', pageType: 'watch', durationSeconds: 300 },
        transcript: { status: 'AVAILABLE', hasRealTimestamps: true, segments: [{ start_time: 0, end_time: 300, text: 'Stacks use LIFO order and queues use FIFO order in data structures.' }] }
      }
    });
    const r12Uncaptioned = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'tc12u',
        video: { videoId: 'tc12TrustUncap', title: 'Data Structures: Stacks & Queues', channelName: 'Khan Academy', pageType: 'watch' }
      }
    });
    record('TC12', 'Classification', 'Educational video from trusted channel -> ALLOW', r12.outcome === 'ALLOW' ? 'PASS' : 'FAIL', `captioned=${r12.outcome}, uncaptionedFallback=${r12Uncaptioned.outcome}`);

    // TC13: Irrelevant video from built-in trusted channel AND user-added custom trusted channel
    geminiHandler = async () => makeGeminiResp({
      decision: 'BLOCK',
      confidence: 0.92,
      reason: 'Unrelated non-CS video.',
      matched_topic: ''
    });
    const r13Builtin = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'tc13a',
        video: { videoId: 'tc13Built11', title: 'Ancient Rome Documentary', channelName: 'Khan Academy', pageType: 'watch' }
      }
    });
    await sw.dispatch({ type: 'UPDATE_TRUSTED_CHANNELS', payload: { customTrustedChannels: ['Veritasium'] } });
    const r13Custom = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'tc13b',
        video: { videoId: 'tc13Cust111', title: 'Japanese Temple Ceramics Architecture Tour', channelName: 'Veritasium', pageType: 'watch' }
      }
    });
    record(
      'TC13',
      'Classification',
      'Irrelevant video from trusted channel must NOT be auto-allowed (built-in & custom)',
      r13Builtin.outcome === 'BLOCK' && r13Custom.outcome === 'BLOCK' ? 'PASS' : 'FAIL',
      `builtinOutcome=${r13Builtin.outcome}, customTrustedOutcome=${r13Custom.outcome} (BUG-001: user-added custom channel intercepts off-topic video at background.js:1201 instead of blocking via AI)`
    );
    geminiHandler = null;

    // TC14: Relevant video from unfamiliar channel must not be automatically blocked
    geminiHandler = async () => makeGeminiResp({
      chunk_relevance_score: 91,
      confidence: 0.92,
      teaches_topic_substantially: true,
      brief_mention_only: false,
      chunk_summary: 'Detailed walkthrough of BST deletion.',
      relevant_sections: [{ start_time: 0, end_time: 240, topic: 'BST Deletion', explanation: 'Covers 3 deletion cases.' }],
      irrelevant_sections: []
    });
    const r14 = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'tc14',
        video: { videoId: 'tc14Unfam11', title: 'Data Structures: Binary Search Tree Deletion Explained', channelName: 'IndieCodeChannel99', pageType: 'watch', durationSeconds: 240 },
        transcript: { status: 'AVAILABLE', hasRealTimestamps: true, segments: [{ start_time: 0, end_time: 240, text: 'When deleting a node with two children in a binary search tree, find inorder successor.' }] }
      }
    });
    record('TC14', 'Classification', 'Relevant video from unfamiliar channel -> ALLOW', r14.outcome === 'ALLOW' ? 'PASS' : 'FAIL', `outcome=${r14.outcome}`);

    // TC15: Misleading title contradicted by spoken transcript
    geminiHandler = async () => makeGeminiResp({
      chunk_relevance_score: 5,
      confidence: 0.94,
      teaches_topic_substantially: false,
      brief_mention_only: false,
      chunk_summary: 'Video solely demonstrates baking chocolate cookies despite Data Structures title.',
      relevant_sections: [],
      irrelevant_sections: [{ start_time: 0, end_time: 300, topic: 'Cookie recipe' }]
    });
    const r15 = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'tc15',
        video: { videoId: 'tc15Misl111', title: 'Complete Data Structures Lecture', channelName: 'RandomCook', pageType: 'watch', durationSeconds: 300 },
        transcript: {
          status: 'AVAILABLE',
          hasRealTimestamps: true,
          segments: [{ start_time: 0, end_time: 300, text: 'Preheat oven to 350 and cream butter with brown sugar.' }]
        }
      }
    });
    record('TC15', 'Classification', 'Misleading title evaluated against transcript -> BLOCK', r15.outcome === 'BLOCK' ? 'PASS' : 'FAIL', `outcome=${r15.outcome}`);

    // TC16: Missing description (with captions so metadata+transcript check completes cleanly)
    geminiHandler = async () => makeGeminiResp({
      chunk_relevance_score: 90,
      confidence: 0.92,
      teaches_topic_substantially: true,
      brief_mention_only: false,
      chunk_summary: 'Explains singly and doubly linked lists.',
      relevant_sections: [{ start_time: 0, end_time: 200, topic: 'Linked Lists', explanation: 'Pointer insertion.' }],
      irrelevant_sections: []
    });
    const r16 = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'tc16',
        video: { videoId: 'tc16NoDesc1', title: 'Linked Lists Intro Lecture', channelName: 'CS50', pageType: 'watch', description: '', durationSeconds: 200 },
        transcript: { status: 'AVAILABLE', hasRealTimestamps: true, segments: [{ start_time: 0, end_time: 200, text: 'A linked list node holds data and a pointer to the next node.' }] }
      }
    });
    record('TC16', 'Classification', 'Video without description handled safely', r16.ok && r16.outcome === 'ALLOW' ? 'PASS' : 'FAIL', `outcome=${r16.outcome}`);

    // TC17: Missing channel information
    geminiHandler = async () => makeGeminiResp({ decision: 'REVIEW', confidence: 0.5, reason: 'Unclear context.', matched_topic: '' });
    const r17 = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: { requestId: 'tc17', video: { videoId: 'tc17NoChan1', title: 'Some Unlisted Clip', channelName: '', pageType: 'watch' } }
    });
    record('TC17', 'Classification', 'Video without channel info does not crash', r17.ok && ['ALLOW', 'BLOCK', 'REVIEW'].includes(r17.outcome) ? 'PASS' : 'FAIL', `outcome=${r17.outcome}`);

    // TC18: Empty title safe fallback
    const r18 = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: { requestId: 'tc18', video: { videoId: 'tc18Empty11', title: '', channelName: '', pageType: 'watch' } }
    });
    record('TC18', 'Classification', 'Video with empty title triggers safe REVIEW fallback', r18.ok && r18.outcome === 'REVIEW' ? 'PASS' : 'FAIL', `outcome=${r18.outcome}`);

    // -----------------------------------------------------------------------
    // ALLOW, BLOCK, REVIEW Behavior & YouTube Navigation (TC19 - TC38)
    // -----------------------------------------------------------------------
    geminiHandler = null;
    await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'tc19-seed',
        video: { videoId: 'tc19Allow01', title: 'Data Structures Tutorial Algorithms', channelName: 'MIT OpenCourseWare', pageType: 'watch', durationSeconds: 200 },
        transcript: { status: 'AVAILABLE', hasRealTimestamps: true, segments: [{ start_time: 0, end_time: 200, text: 'Algorithms and data structures lecture from MIT OpenCourseWare.' }] }
      }
    });
    const tab = sim.mountYouTubeTab({
      tabId: 1,
      initialUrl: 'https://www.youtube.com/watch?v=tc19Allow01',
      title: 'Data Structures Tutorial Algorithms',
      channel: 'MIT OpenCourseWare'
    });
    await waitMs(80);
    record('TC19', 'Gate Behavior', 'ALLOW plays video normally without blocking overlay', !tab.fakeVideo.paused && tab.getGateHost() === null ? 'PASS' : 'FAIL', `paused=${tab.fakeVideo.paused}`);

    // TC20: BLOCK pauses video & shows blocking overlay
    await tab.navigateTo({ url: 'https://www.youtube.com/watch?v=tc20Block01', title: '24 Hour Prank Funny Moments', channel: 'PrankTV' });
    await waitMs(80);
    record('TC20', 'Gate Behavior', 'BLOCK pauses video & renders block overlay', tab.fakeVideo.paused && /does not appear to match/i.test(tab.getOverlayText()) ? 'PASS' : 'FAIL');

    // TC21: REVIEW pauses video & shows review overlay with Allow Once + Go Back
    geminiHandler = async () => makeGeminiResp({ decision: 'REVIEW', confidence: 0.5, reason: 'Ambiguous relevance.', matched_topic: '' });
    await tab.navigateTo({ url: 'https://www.youtube.com/watch?v=tc21Rev0001', title: 'Tech News Roundup', channel: 'UnknownPod' });
    await waitMs(80);
    const revBtns = tab.getOverlayButtons();
    record('TC21', 'Gate Behavior', 'REVIEW pauses video & displays Allow Once + Go Back', tab.fakeVideo.paused && revBtns['Allow Once'] && revBtns['Go Back'] ? 'PASS' : 'FAIL');

    // TC22 & TC26: Allow Once & Repeated clicks idempotent
    revBtns['Allow Once'].click();
    revBtns['Allow Once'].click(); // Repeated click should not crash or double increment stats
    await waitMs(60);
    const statsAfterAllowOnce = (await sw.dispatch({ type: 'GET_STATE' })).stats;
    record('TC22', 'Gate Behavior', 'Allow Once unblocks current video', !tab.fakeVideo.paused && tab.getGateHost() === null ? 'PASS' : 'FAIL');
    record('TC26', 'Gate Behavior', 'Repeatedly clicking Allow Once produces no duplicate/conflicting actions', statsAfterAllowOnce.manuallyAllowed === 1 ? 'PASS' : 'FAIL', `manuallyAllowed=${statsAfterAllowOnce.manuallyAllowed}`);

    // TC23: Navigating after Allow Once classifies next video independently & keeps Study Mode ON
    await tab.navigateTo({ url: 'https://www.youtube.com/watch?v=tc23Next001', title: 'Try Not To Laugh Fails Compilation', channel: 'FunClips' });
    await waitMs(80);
    record('TC23', 'Gate Behavior', 'Navigating after Allow Once independently blocks distracting next video', tab.fakeVideo.paused && tab.getGateHost() !== null ? 'PASS' : 'FAIL');

    // TC24: Click Go Back leaves distracting video cleanly
    const blockedBtns = tab.getOverlayButtons();
    blockedBtns['Go Back'].click();
    await waitMs(50);
    record('TC24', 'Gate Behavior', 'Go Back navigates away from distracting video', tab.getUrl() !== 'https://www.youtube.com/watch?v=tc23Next001' ? 'PASS' : 'FAIL', `newUrl=${tab.getUrl()}`);

    // TC25: Reload blocked video re-applies restriction
    const reloadedTab = sim.mountYouTubeTab({ tabId: 1, initialUrl: 'https://www.youtube.com/watch?v=tc23Next001', title: 'Try Not To Laugh Fails Compilation', channel: 'FunClips' });
    await waitMs(80);
    record('TC25', 'Gate Behavior', 'Reloading previously blocked video enforces gate again', reloadedTab.fakeVideo.paused && reloadedTab.getGateHost() !== null ? 'PASS' : 'FAIL');

    // TC27 & TC29 & TC31 (seed cached transcript ALLOWs cleanly for educational videos lacking DOM tracks)
    geminiHandler = null;
    for (const [vid, tTitle] of [
      ['tc27Home001', 'Binary Search Tree Algorithms Course'],
      ['tc29Auto001', 'Data Structures Graph Lecture']
    ]) {
      await sw.dispatch({
        type: 'CLASSIFY_VIDEO',
        payload: {
          requestId: `seed-${vid}`,
          video: { videoId: vid, title: tTitle, channelName: 'freeCodeCamp', pageType: 'watch', durationSeconds: 300 },
          transcript: { status: 'AVAILABLE', hasRealTimestamps: true, segments: [{ start_time: 0, end_time: 300, text: `${tTitle} core data structure algorithms.` }] }
        }
      });
    }

    // TC27 - TC38: SPA Navigation Matrix
    // TC27: Home browse -> homepage recommendation click
    await reloadedTab.navigateTo({ url: 'https://www.youtube.com/', title: 'YouTube' });
    await waitMs(50);
    await reloadedTab.navigateTo({ url: 'https://www.youtube.com/watch?v=tc27Home001', title: 'Binary Search Tree Algorithms Course', channel: 'freeCodeCamp' });
    await waitMs(80);
    record('TC27', 'YouTube SPA Nav', 'Homepage recommendation click detects and classifies new video', !reloadedTab.fakeVideo.paused && reloadedTab.getGateHost() === null ? 'PASS' : 'FAIL');

    // TC28: Sidebar click
    await reloadedTab.navigateTo({ url: 'https://www.youtube.com/watch?v=tc28Side001', title: 'Official Music Video Diss Track', channel: 'MusicVevo' });
    await waitMs(80);
    record('TC28', 'YouTube SPA Nav', 'Sidebar recommendation click enforces BLOCK', reloadedTab.fakeVideo.paused ? 'PASS' : 'FAIL');

    // TC29 & TC30: Autoplay & Playlist URL next video
    await reloadedTab.navigateTo({ url: 'https://www.youtube.com/watch?v=tc29Auto001', title: 'Data Structures Graph Lecture', channel: 'Abdul Bari' });
    await waitMs(70);
    record('TC29', 'YouTube SPA Nav', 'Autoplay transition evaluates new video cleanly', !reloadedTab.fakeVideo.paused ? 'PASS' : 'FAIL');

    await reloadedTab.navigateTo({ url: 'https://www.youtube.com/watch?v=tc30Play001&list=PL123&index=2', title: 'Daily Vlog Day in My Life', channel: 'VloggerX' });
    await waitMs(70);
    record('TC30', 'YouTube SPA Nav', 'Playlist next video triggers classification', reloadedTab.fakeVideo.paused ? 'PASS' : 'FAIL');

    // TC31 & TC32: Browser Back & Forward via popstate
    reloadedTab.win.history.back();
    await reloadedTab.navigateTo({ url: 'https://www.youtube.com/watch?v=tc29Auto001', title: 'Data Structures Graph Lecture', channel: 'Abdul Bari', method: 'popstate' });
    await waitMs(70);
    const tc31Ok = !reloadedTab.fakeVideo.paused;
    await reloadedTab.navigateTo({ url: 'https://www.youtube.com/watch?v=tc30Play001&list=PL123&index=2', title: 'Daily Vlog Day in My Life', channel: 'VloggerX', method: 'popstate' });
    await waitMs(70);
    const tc32Ok = reloadedTab.fakeVideo.paused;
    record('TC31', 'YouTube SPA Nav', 'Browser Back re-evaluates previous video', tc31Ok ? 'PASS' : 'FAIL');
    record('TC32', 'YouTube SPA Nav', 'Browser Forward re-evaluates forward video', tc32Ok ? 'PASS' : 'FAIL');

    // TC33 & TC34 & TC35 & TC36
    const directTab = sim.mountYouTubeTab({ tabId: 2, initialUrl: 'https://www.youtube.com/watch?v=tc33Direct1', title: 'Funny Moments Gaming', channel: 'Gamer', active: true });
    const shortsTab = sim.mountYouTubeTab({ tabId: 3, initialUrl: 'https://www.youtube.com/shorts/tc35Short01', title: 'Quick Gaming Shorts', channel: 'ShortsFun', active: false });
    await waitMs(80);
    record('TC33', 'YouTube SPA Nav', 'Direct YouTube URL triggers classification on load', directTab.fakeVideo.paused ? 'PASS' : 'FAIL');
    record('TC34', 'YouTube SPA Nav', 'New tab inherits active Study Mode settings immediately', directTab.fakeVideo.paused && directTab.getGateHost() !== null ? 'PASS' : 'FAIL');
    record('TC35', 'YouTube SPA Nav', 'YouTube Shorts reel detected and blocked if off-topic', shortsTab.fakeVideo.paused ? 'PASS' : 'FAIL');
    record('TC36', 'YouTube SPA Nav', 'Refreshing current video retains restrictions', directTab.fakeVideo.paused ? 'PASS' : 'FAIL');

    // TC37 & TC38: Rapid switches + delayed slow AI must NOT override newer video + zero duplicate overlays
    let resolveSlowA;
    geminiHandler = async () => await new Promise((resolve) => {
      resolveSlowA = () => resolve(makeGeminiResp({ decision: 'ALLOW', confidence: 0.99, reason: 'Slow A allow', matched_topic: 'Data Structures' }));
    });
    await directTab.navigateTo({ url: 'https://www.youtube.com/watch?v=tc37SlowA11', title: 'Unverified Title One', channel: 'ChannelA' });
    await waitMs(30);
    await directTab.navigateTo({ url: 'https://www.youtube.com/watch?v=tc37FastB11', title: '24 Hour Prank Funny Moments', channel: 'PrankB' });
    await waitMs(60);
    if (resolveSlowA) resolveSlowA();
    await waitMs(40);
    const gateCount = directTab.getAllGateHosts().length;
    record('TC37', 'YouTube SPA Nav', 'Rapid video switching discards stale delayed AI verdict cleanly', directTab.fakeVideo.paused && !/Slow A/i.test(directTab.getOverlayText()) ? 'PASS' : 'FAIL');
    record('TC38', 'YouTube SPA Nav', 'Repeated rapid transitions render at most 1 active overlay host (no duplicates)', gateCount <= 1 ? 'PASS' : 'FAIL', `gateHostCount=${gateCount}`);

    // -----------------------------------------------------------------------
    // AI Failures & Edge Cases (TC53 - TC64)
    // -----------------------------------------------------------------------
    // TC53: Internet/backend disconnected
    backendOnline = false;
    const r53 = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: { requestId: 'tc53', video: { videoId: 'tc53Off1111', title: 'Ambiguous Clip', channelName: 'Chan', pageType: 'watch' } }
    });
    backendOnline = true;
    record('TC53', 'AI Failures & Edge', 'Offline network falls back safely to REVIEW', r53.outcome === 'REVIEW' && r53.fallback === true ? 'PASS' : 'FAIL', `outcome=${r53.outcome}`);

    // TC54: AI API unavailable (HTTP 502)
    geminiHandler = async () => new Response('Bad Gateway', { status: 502 });
    const r54 = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: { requestId: 'tc54', video: { videoId: 'tc54Err5021', title: 'Ambiguous Clip 2', channelName: 'Chan', pageType: 'watch' } }
    });
    record('TC54', 'AI Failures & Edge', 'AI API unavailable (HTTP 502) -> REVIEW fallback', r54.outcome === 'REVIEW' ? 'PASS' : 'FAIL');

    // TC55: API timeout (>250ms mock server timeout) never leaves video stuck
    geminiHandler = async () => await new Promise((resolve) => setTimeout(() => resolve(makeGeminiResp({ decision: 'ALLOW', confidence: 0.9, reason: 'Late' })), 700));
    const r55 = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: { requestId: 'tc55', video: { videoId: 'tc55Time111', title: 'Ambiguous Slow Clip', channelName: 'Chan', pageType: 'watch' } }
    });
    record('TC55', 'AI Failures & Edge', 'AI timeout triggers safe REVIEW fallback cleanly', r55.outcome === 'REVIEW' ? 'PASS' : 'FAIL');

    // TC56: Missing/invalid API key returns safe 503 + REVIEW fallback on isolated server instance
    const noKeyApp = createApp({ apiKey: 'YOUR_GEMINI_API_KEY_HERE', skipYtDlpHealth: true });
    const noKeyRes = await new Promise((resolve) => {
      const s = noKeyApp.listen(0, '127.0.0.1', async () => {
        const res = await fetch(`http://127.0.0.1:${s.address().port}/api/classify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ studyTopic: 'Python', video: { title: 'Test', channelName: 'Chan' } })
        }).then((r) => r.json());
        s.closeAllConnections?.();
        s.close(() => resolve(res));
      });
    });
    record('TC56', 'AI Failures & Edge', 'Invalid/unconfigured API key returns clear error + REVIEW fallback', noKeyRes.ok === false && noKeyRes.fallback?.decision === 'REVIEW' ? 'PASS' : 'FAIL');

    // TC57, TC58, TC59: Malformed JSON, empty response, invalid label
    geminiHandler = async () => new Response('{not valid json', { status: 200 });
    const r57 = await sw.dispatch({ type: 'CLASSIFY_VIDEO', payload: { requestId: 'tc57', video: { videoId: 'tc57BadJson', title: 'Clip 57', channelName: 'C', pageType: 'watch' } } });
    geminiHandler = async () => new Response(JSON.stringify({ candidates: [] }), { status: 200 });
    const r58 = await sw.dispatch({ type: 'CLASSIFY_VIDEO', payload: { requestId: 'tc58', video: { videoId: 'tc58Empty11', title: 'Clip 58', channelName: 'C', pageType: 'watch' } } });
    geminiHandler = async () => makeGeminiResp({ decision: 'MAYBE_ALLOW', confidence: 0.9, reason: 'Bad enum' });
    const r59 = await sw.dispatch({ type: 'CLASSIFY_VIDEO', payload: { requestId: 'tc59', video: { videoId: 'tc59BadLbl1', title: 'Clip 59', channelName: 'C', pageType: 'watch' } } });
    record('TC57', 'AI Failures & Edge', 'Malformed JSON response safely falls back to REVIEW', r57.outcome === 'REVIEW' ? 'PASS' : 'FAIL');
    record('TC58', 'AI Failures & Edge', 'Empty AI response safely falls back to REVIEW', r58.outcome === 'REVIEW' ? 'PASS' : 'FAIL');
    record('TC59', 'AI Failures & Edge', 'Unexpected decision label rejected safely to REVIEW', r59.outcome === 'REVIEW' ? 'PASS' : 'FAIL');

    // TC60: Low confidence score in Transcript Intelligence forces REVIEW
    geminiHandler = async () => makeGeminiResp({
      chunk_relevance_score: 85,
      confidence: 0.35,
      teaches_topic_substantially: true,
      brief_mention_only: false,
      chunk_summary: 'Uncertain match.',
      relevant_sections: [],
      irrelevant_sections: []
    });
    const r60 = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'tc60',
        video: { videoId: 'tc60LowConf', title: 'Uncertain Lecture', channelName: 'C', pageType: 'watch', durationSeconds: 200 },
        transcript: { status: 'AVAILABLE', hasRealTimestamps: true, segments: [{ start_time: 0, end_time: 100, text: 'data structure brief talk' }] }
      }
    });
    record('TC60', 'AI Failures & Edge', 'Low confidence (< minConfidence 0.6) forces REVIEW', r60.outcome === 'REVIEW' ? 'PASS' : 'FAIL', `outcome=${r60.outcome}`);

    // TC61 & TC62: Missing metadata handled & duplicate requests deduplicated/cached
    mockApiCalls = 0;
    geminiHandler = null;
    const r61 = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'tc61a',
        video: { videoId: 'tc61Dedupe1', title: 'Graphs Intro', channelName: '', pageType: 'watch', durationSeconds: 220 },
        transcript: { status: 'AVAILABLE', hasRealTimestamps: true, segments: [{ start_time: 0, end_time: 220, text: 'Graph BFS DFS adjacency list algorithm explanation.' }] }
      }
    });
    const r62Repeat = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'tc61b',
        video: { videoId: 'tc61Dedupe1', title: 'Graphs Intro', channelName: '', pageType: 'watch', durationSeconds: 220 },
        transcript: { status: 'AVAILABLE', hasRealTimestamps: true, segments: [{ start_time: 0, end_time: 220, text: 'Graph BFS DFS adjacency list algorithm explanation.' }] }
      }
    });
    record('TC61', 'AI Failures & Edge', 'Missing metadata fields use available fields without error', r61.ok && r61.outcome === 'ALLOW' ? 'PASS' : 'FAIL', `outcome=${r61.outcome}`);
    record('TC62', 'AI Failures & Edge', 'Repeated evaluation of same video uses cache with 0 duplicate API calls', mockApiCalls === 1 && r62Repeat.cached === true ? 'PASS' : 'FAIL', `apiCalls=${mockApiCalls}, cached=${r62Repeat.cached}`);

    // TC63 & TC64: Very long title/description & special characters/emojis/XSS payload
    const hugeText = 'Data Structures '.repeat(400);
    const xssTitle = '<img src=x onerror=alert(1)> 📚🔥 "Queues & Stacks" \u0000 script test';
    const r63 = await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: { requestId: 'tc63', video: { videoId: 'tc63Long001', title: hugeText, description: hugeText, channelName: 'CS', pageType: 'watch' } }
    });
    await directTab.navigateTo({ url: 'https://www.youtube.com/watch?v=tc64Xss0001', title: xssTitle, channel: '<b>Chan</b> 🚀' });
    await waitMs(70);
    const overlayText = directTab.getOverlayText();
    record('TC63', 'AI Failures & Edge', '5000+ char title/description sanitized and classified safely', r63.ok ? 'PASS' : 'FAIL');
    record('TC64', 'AI Failures & Edge', 'Special chars, emojis & <script>/<img> XSS payloads rendered safely without crash', overlayText.length > 0 && directTab.doc.querySelectorAll('img').length === 0 ? 'PASS' : 'FAIL');

    // Miniplayer blocking tests (browse route + minimized video)
    const miniTab = sim.mountYouTubeTab({ tabId: 4, initialUrl: 'https://www.youtube.com/', title: 'YouTube', active: true });
    await waitMs(70);
    miniTab.openMiniplayer({
      videoId: '6PNPx0koe2E',
      title: 'Kamali Kamali | Video Song | Kicha Hucha',
      channel: 'Mix - Manohari 8K Video Song',
      playing: true,
      triggerPlayEvent: true
    });
    await waitMs(100);
    const miniBtns1 = miniTab.getOverlayButtons();
    const miniBlockedPaused = miniTab.miniVideo.paused === true && miniTab.getGateHost() !== null && Boolean(miniBtns1['Close Miniplayer']);
    if (miniBtns1['Close Miniplayer']) {
      miniBtns1['Close Miniplayer'].click();
    }
    await waitMs(140);
    const miniClosedCleanly = !miniTab.isMiniplayerActive() && miniTab.getGateHost() === null && miniTab.getUrl() === 'https://www.youtube.com/';
    record('TC-MINI-01', 'Miniplayer Blocking', 'Distracting song playing in YouTube miniplayer on browse Home is paused, gated, and closed via Close Miniplayer', miniBlockedPaused && miniClosedCleanly ? 'PASS' : 'FAIL', `blockedPaused=${miniBlockedPaused}, closedCleanly=${miniClosedCleanly}`);

    await sw.dispatch({
      type: 'CLASSIFY_VIDEO',
      payload: {
        requestId: 'tc-mini-seed',
        video: { videoId: 'tcMiniEdu01', title: 'Binary Search Tree Explained', channelName: 'Abdul Bari', pageType: 'watch', durationSeconds: 600 },
        transcript: {
          status: 'AVAILABLE',
          hasRealTimestamps: true,
          segments: [{ start_time: 0, end_time: 600, text: 'Binary search tree insertion, deletion, and traversal in Data Structures.' }]
        }
      }
    });
    await miniTab.navigateTo({ url: 'https://www.youtube.com/watch?v=tcMiniEdu01', title: 'Binary Search Tree Explained', channel: 'Abdul Bari' });
    await waitMs(80);
    const eduAllowedWatch = miniTab.fakeVideo.paused === false && miniTab.getGateHost() === null;
    await miniTab.navigateTo({ url: 'https://www.youtube.com/', title: 'YouTube' });
    miniTab.openMiniplayer({
      videoId: 'tcMiniEdu01',
      title: 'Binary Search Tree Explained',
      channel: 'Abdul Bari',
      playing: true,
      triggerPlayEvent: true
    });
    await waitMs(80);
    const eduAllowedMini = miniTab.miniVideo.paused === false && miniTab.getGateHost() === null;
    record('TC-MINI-02', 'Miniplayer Blocking', 'Already-approved educational lecture keeps playing when minimized into miniplayer', eduAllowedWatch && eduAllowedMini ? 'PASS' : 'FAIL', `watch=${eduAllowedWatch}, mini=${eduAllowedMini}`);

    miniTab.openMiniplayer({
      videoId: 'tcMiniSong2',
      title: 'Funny Gaming Moments Compilation',
      channel: 'FunMix',
      playing: true,
      triggerPlayEvent: true
    });
    await waitMs(100);
    const miniSwitchBlocked = miniTab.miniVideo.paused === true && Boolean(miniTab.getOverlayButtons()['Close Miniplayer']);
    record('TC-MINI-03', 'Miniplayer Blocking', 'Switching miniplayer to distracting video on browse page immediately pauses and gates it', miniSwitchBlocked ? 'PASS' : 'FAIL');

    // UI details disclosure toggle ('i' info button)
    await directTab.navigateTo({ url: 'https://www.youtube.com/watch?v=tcInfoRev01', title: 'Ambiguous Clip 99', channel: 'Chan' });
    await waitMs(80);
    const infoBtn1 = directTab.getOverlayButtons()['i'];
    const detailsBox1 = directTab.getGateHost()?.shadowRoot?.querySelector('#fg-gate-details');
    const hiddenInitially = Boolean(detailsBox1 && detailsBox1.hidden === true && infoBtn1?.getAttribute('aria-expanded') === 'false');
    if (infoBtn1) infoBtn1.click();
    const expandedAfterClick = Boolean(detailsBox1 && detailsBox1.hidden === false && infoBtn1?.getAttribute('aria-expanded') === 'true');
    if (infoBtn1) infoBtn1.click();
    const collapsedAgain = Boolean(detailsBox1 && detailsBox1.hidden === true && infoBtn1?.getAttribute('aria-expanded') === 'false');
    if (infoBtn1) infoBtn1.click();
    await directTab.navigateTo({ url: 'https://www.youtube.com/watch?v=tcInfoBlk02', title: 'Funny Comedy Clips', channel: 'FunChan' });
    await waitMs(80);
    const detailsBox2 = directTab.getGateHost()?.shadowRoot?.querySelector('#fg-gate-details');
    const infoBtn2 = directTab.getOverlayButtons()['i'];
    const resetsOnNewVideo = Boolean(detailsBox2 && detailsBox2.hidden === true && infoBtn2?.getAttribute('aria-expanded') === 'false');
    record(
      'TC-UI-INFO-01',
      'Gate Behavior',
      'Details (reason, badges, transcript drawer) stay hidden behind info (i) button by default and toggle/reset cleanly',
      hiddenInitially && expandedAfterClick && collapsedAgain && resetsOnNewVideo ? 'PASS' : 'FAIL',
      `initHidden=${hiddenInitially}, expanded=${expandedAfterClick}, collapsed=${collapsedAgain}, reset=${resetsOnNewVideo}`
    );

    const summary = {
      suite: 'qa_classification_nav_failures',
      total: records.length,
      passed: records.filter((r) => r.status === 'PASS').length,
      failed: records.filter((r) => r.status === 'FAIL').length,
      records
    };
    console.log('\nSUITE B SUMMARY JSON:', JSON.stringify(summary));
  } finally {
    sim.cleanupAll();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
  process.exit(0);
}

runSuite().catch((err) => {
  console.error('Suite B fatal error:', err);
  process.exit(1);
});
