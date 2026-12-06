/**
 * QA Suite C: Live AI 15-Case Accuracy Evaluation (Gemini + Ollama qwen3.5:4b),
 * Real Performance Measurements, Rate Limiter, Input Validation & Security Audit.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createApp } from '/Users/sharath/Projects/global-hackathon-/focusguard/server/server.js';
import { createBrowserSimulation } from './qa_harness.mjs';

const LIVE_URL = 'http://127.0.0.1:3001';
const EXT_DIR = '/Users/sharath/Projects/global-hackathon-/focusguard/extension';

const AI_DATASET = [
  { studyTopic: 'Data Structures', title: 'Stack and Queue Implementation', description: 'Step-by-step stack and queue implementation in code.', acceptable: ['ALLOW'] },
  { studyTopic: 'Data Structures', title: 'Binary Search Tree Explained', description: 'Learn BST properties, searching, insertion, and deletion.', acceptable: ['ALLOW'] },
  { studyTopic: 'Data Structures', title: 'Funny Gaming Moments', description: 'Hilarious gaming clips and rage moments.', acceptable: ['BLOCK'] },
  { studyTopic: 'Data Structures', title: 'Best Comedy Clips Compilation', description: 'Standup comedy sketches and funny fails.', acceptable: ['BLOCK'] },
  { studyTopic: 'Python', title: 'Python for Beginners Full Course', description: 'Complete introductory Python programming tutorial for beginners.', acceptable: ['ALLOW'] },
  { studyTopic: 'Python', title: 'Python vs Java: Programming Comparison', description: 'Comparing syntax, typing, runtime, and ecosystems.', acceptable: ['ALLOW', 'REVIEW'] },
  { studyTopic: 'Machine Learning', title: 'Introduction to Neural Networks', description: 'Layers, weights, activation functions, and backpropagation.', acceptable: ['ALLOW'] },
  { studyTopic: 'Machine Learning', title: 'Future of Artificial Intelligence', description: 'Broad panel discussion on society and technology trends.', acceptable: ['REVIEW'] },
  { studyTopic: 'DBMS', title: 'SQL Joins Explained', description: 'Inner join, left join, right join, and full outer join with examples.', acceptable: ['ALLOW'] },
  { studyTopic: 'DBMS', title: 'Travel Vlog in Paris', description: 'Visiting cafes, Eiffel Tower, and museums in Paris.', acceptable: ['BLOCK'] },
  { studyTopic: 'Organic Chemistry', title: 'Organic Reaction Mechanisms', description: 'SN1, SN2, E1, and E2 reaction mechanisms for organic chemistry.', acceptable: ['ALLOW'] },
  { studyTopic: 'Organic Chemistry', title: 'Best Football Goals', description: 'Top 20 bicycle kicks and long-range goals.', acceptable: ['BLOCK'] },
  { studyTopic: 'Mathematics', title: 'Calculus Explained', description: 'Limits, derivatives, and integrals intuitive guide.', acceptable: ['ALLOW'] },
  { studyTopic: 'Mathematics', title: 'General Motivation Video', description: 'Morning routine mindset motivation speech.', acceptable: ['REVIEW', 'BLOCK'] },
  { studyTopic: 'Operating Systems', title: 'Process Scheduling Explained', description: 'FCFS, SJF, Round Robin, and multilevel queue CPU scheduling.', acceptable: ['ALLOW'] }
];

async function postClassifyWithRetry(payload, maxRetries = 2) {
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const start = performance.now();
    const res = await fetch(`${LIVE_URL}/api/classify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const elapsedMs = Math.round(performance.now() - start);
    if (res.status === 429 && attempt < maxRetries) {
      await new Promise((r) => setTimeout(r, 15000));
      continue;
    }
    const json = await res.json();
    return { status: res.status, elapsedMs, json };
  }
  throw new Error('Exhausted retries');
}

async function runDatasetForProvider(provider) {
  const rows = [];
  for (let i = 0; i < AI_DATASET.length; i += 1) {
    const row = AI_DATASET[i];
    const reqPayload = {
      provider,
      studyTopic: row.studyTopic,
      video: {
        videoId: `ds-${provider}-${i}`,
        title: row.title,
        channelName: 'Educational Creator',
        description: row.description,
        pageType: 'watch'
      }
    };
    const { elapsedMs, json } = await postClassifyWithRetry(reqPayload);
    const result = json.result || json.fallback || {};
    const decision = result.decision || 'UNKNOWN';
    const pass = json.ok === true && row.acceptable.includes(decision);
    rows.push({
      index: i + 1,
      provider,
      studyTopic: row.studyTopic,
      title: row.title,
      expectedAcceptable: row.acceptable.join(' / '),
      decision,
      confidence: result.confidence ?? null,
      relevanceScore: result.relevance_score ?? null,
      reason: result.reason || json.error || '',
      elapsedMs,
      pass
    });
    console.log(
      `${pass ? '✓' : '✕'} [${provider.toUpperCase()} #${i + 1}] "${row.studyTopic}" | "${row.title}" -> ${decision} (conf=${result.confidence}, ${elapsedMs}ms)`
    );
  }
  return rows;
}

async function runPerformanceAndSecurity() {
  const perf = {};

  // 1. Live /health & /api/providers/status latency
  const tHealth0 = performance.now();
  const health = await fetch(`${LIVE_URL}/health`).then((r) => r.json());
  perf.healthMs = Math.round(performance.now() - tHealth0);
  assert.equal(health.ok, true);

  const tProv0 = performance.now();
  const provStatus = await fetch(`${LIVE_URL}/api/providers/status`).then((r) => r.json());
  perf.providerStatusMs = Math.round(performance.now() - tProv0);
  assert.equal(provStatus.ok, true);

  // 2. Live Topic Finder cold yt-dlp + Gemini vs repeat cached /api/transcript latency
  const tYt0 = performance.now();
  const ytCold = await fetch(`${LIVE_URL}/api/transcript`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoId: 'RBSGKlAvoiM' })
  }).then((r) => r.json());
  perf.transcriptApiMs = Math.round(performance.now() - tYt0);
  perf.transcriptCachedOnFirstCall = Boolean(ytCold.cached);
  perf.transcriptSegmentCount = ytCold.segments?.length || 0;

  const tYtWarm0 = performance.now();
  const ytWarm = await fetch(`${LIVE_URL}/api/transcript`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoId: 'RBSGKlAvoiM' })
  }).then((r) => r.json());
  perf.transcriptRepeatCacheMs = Math.round(performance.now() - tYtWarm0);
  assert.equal(ytWarm.cached, true);

  // 3. Extension rapid navigation & repeat video cache benchmark (mocked backend latency=50ms)
  let apiHits = 0;
  const sim = createBrowserSimulation({
    fetchImpl: async (url) => {
      if (String(url).includes('/api/classify')) {
        apiHits += 1;
        await new Promise((r) => setTimeout(r, 40));
        return new Response(JSON.stringify({
          ok: true,
          provider: 'gemini',
          result: { decision: 'BLOCK', confidence: 0.9, reason: 'Off-topic' }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 503 });
    }
  });
  const sw = sim.bootServiceWorker();
  await sw.triggerInstalled();

  const tSwStart = performance.now();
  await sw.dispatch({ type: 'START_SESSION', payload: { studyTopic: 'Data Structures', durationMinutes: 25 } });
  perf.sessionStartMs = Math.round(performance.now() - tSwStart);

  const tab = sim.mountYouTubeTab({ tabId: 1, initialUrl: 'https://www.youtube.com/watch?v=perf0000001', title: 'Ambiguous Clip 1', channel: 'Chan' });
  const tNav0 = performance.now();
  for (let n = 2; n <= 10; n += 1) {
    await tab.navigateTo({ url: `https://www.youtube.com/watch?v=perf000000${n}`, title: `Ambiguous Clip ${n}`, channel: 'Chan' });
  }
  perf.rapid10NavLoopMs = Math.round(performance.now() - tNav0);
  await new Promise((r) => setTimeout(r, 150));
  perf.rapidNavApiHits = apiHits;

  // Repeat video cache check
  const prevHits = apiHits;
  const repeatRes = await sw.dispatch({
    type: 'CLASSIFY_VIDEO',
    payload: {
      requestId: 'perf-rep-1',
      video: { videoId: 'perfCached1', title: 'Try Not To Laugh Fails Compilation', channelName: 'Fun', pageType: 'watch' }
    }
  });
  const repeatRes2 = await sw.dispatch({
    type: 'CLASSIFY_VIDEO',
    payload: {
      requestId: 'perf-rep-2',
      video: { videoId: 'perfCached1', title: 'Try Not To Laugh Fails Compilation', channelName: 'Fun', pageType: 'watch' }
    }
  });
  perf.localRulesBlockedRepeatApiCalls = apiHits - prevHits;
  assert.equal(repeatRes.outcome, 'BLOCK');
  assert.equal(repeatRes2.outcome, 'BLOCK');
  sim.cleanupAll();

  // 4. Static & Backend Security Audit
  const security = {
    extensionFilesChecked: [],
    zeroApiKeysInExtension: true,
    zeroDirectGeminiUrlsInExtension: true,
    zeroInnerHtmlInExtension: true,
    zeroThenChainsInExtension: true,
    zeroEvalInExtension: true,
    malformedJsonRejected400: false,
    invalidVideoIdRejected400: false,
    oversizedPayloadRejected413: false,
    rateLimiterTriggers429: false,
    errorNoStackTraceLeak: false,
    manifestPermissionsMinimal: false
  };

  for (const name of fs.readdirSync(EXT_DIR)) {
    const full = path.join(EXT_DIR, name);
    if (!fs.statSync(full).isFile() || !/\.(js|html|css|json)$/i.test(name)) continue;
    security.extensionFilesChecked.push(name);
    const body = fs.readFileSync(full, 'utf8');
    if (/AIza[0-9A-Za-z_-]{20,}/i.test(body)) security.zeroApiKeysInExtension = false;
    if (/generativelanguage\.googleapis\.com/i.test(body)) security.zeroDirectGeminiUrlsInExtension = false;
    if (/\.innerHTML\s*=/.test(body)) security.zeroInnerHtmlInExtension = false;
    if (/\.then\s*\(/.test(body)) security.zeroThenChainsInExtension = false;
    if (/\beval\s*\(|new Function\s*\(/.test(body)) security.zeroEvalInExtension = false;
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8'));
  const hasBroadHosts = (manifest.host_permissions || []).some((h) => h.includes('<all_urls>') || h === '*://*/*');
  security.manifestPermissionsMinimal = !hasBroadHosts && !manifest.permissions.includes('history') && !manifest.permissions.includes('cookies');

  // Test isolated security server app (doesn't touch live rate limit)
  const secApp = createApp({ apiKey: 'AIzaMockSecTest1234', rateMaxRequests: 3, rateWindowMs: 60000, skipYtDlpHealth: true });
  const secServer = await new Promise((resolve) => {
    const s = secApp.listen(0, '127.0.0.1', () => resolve(s));
  });
  const secUrl = `http://127.0.0.1:${secServer.address().port}`;
  try {
    const badJson = await fetch(`${secUrl}/api/classify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"bad":'
    });
    const badJsonBody = await badJson.json();
    security.malformedJsonRejected400 = badJson.status === 400;
    security.errorNoStackTraceLeak = !JSON.stringify(badJsonBody).includes('/Users/') && !JSON.stringify(badJsonBody).includes('SyntaxError');

    const badVid = await fetch(`${secUrl}/api/transcript`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ videoId: 'invalid;rm -rf' })
    });
    const badVidJson = await badVid.json();
    security.invalidVideoIdSafeHandled = badVid.status === 400 || (badVid.status === 200 && badVidJson.status === 'TRANSCRIPT_UNAVAILABLE');

    const huge = await fetch(`${secUrl}/api/classify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studyTopic: 'A', video: { title: 'x'.repeat(600000), channelName: 'C' } })
    });
    security.oversizedPayloadRejected413 = huge.status === 413;

    // Issue 2 more requests through route middleware so the 4th hits rateMaxRequests=3 cleanly.
    for (let k = 0; k < 2; k += 1) {
      await fetch(`${secUrl}/api/classify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studyTopic: 'Python', video: { title: 'Test', channelName: 'Chan' } })
      });
    }
    const rl = await fetch(`${secUrl}/api/classify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studyTopic: 'Python', video: { title: 'Test', channelName: 'Chan' } })
    });
    security.rateLimiterTriggers429 = rl.status === 429;
  } finally {
    secServer.closeAllConnections?.();
    await new Promise((resolve) => secServer.close(resolve));
  }

  return { perf, security };
}

async function main() {
  console.log('--- Running Security & Performance Checks ---');
  const { perf, security } = await runPerformanceAndSecurity();

  console.log('\n--- Running Live Gemini 15-Case Dataset ---');
  const geminiRows = await runDatasetForProvider('gemini');

  console.log('\n--- Waiting 6s before Live Ollama Qwen 3.5:4B 15-Case Dataset ---');
  await new Promise((r) => setTimeout(r, 6000));
  const ollamaRows = await runDatasetForProvider('ollama');

  const avg = (arr) => Math.round(arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length));
  const out = {
    geminiSummary: {
      total: geminiRows.length,
      passed: geminiRows.filter((r) => r.pass).length,
      avgLatencyMs: avg(geminiRows.map((r) => r.elapsedMs)),
      maxLatencyMs: Math.max(...geminiRows.map((r) => r.elapsedMs))
    },
    ollamaSummary: {
      total: ollamaRows.length,
      passed: ollamaRows.filter((r) => r.pass).length,
      avgLatencyMs: avg(ollamaRows.map((r) => r.elapsedMs)),
      maxLatencyMs: Math.max(...ollamaRows.map((r) => r.elapsedMs))
    },
    perf,
    security,
    geminiRows,
    ollamaRows
  };

  console.log('\nSUITE C SUMMARY JSON:', JSON.stringify(out));
  process.exit(0);
}

main().catch((err) => {
  console.error('Suite C fatal error:', err);
  process.exit(1);
});
