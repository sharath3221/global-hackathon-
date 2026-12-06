/**
 * FocusGuard Content Script (YouTube)
 *
 * Implements YouTube SPA video detection, active-video metadata extraction,
 * ad-safe HTML5 playback gating, and isolated Shadow DOM overlays for
 * Checking, Block, Review, and Classification-Recovery states.
 */

(() => {
  if (window.__focusGuardInitialized) {
    return;
  }
  window.__focusGuardInitialized = true;

  const STORAGE_KEY = 'focusGuardState';
  const STATUS_HOST_ID = 'focusguard-status-host';
  const GATE_HOST_ID = 'focusguard-gate-host';
  const FEEDBACK_TOAST_HOST_ID = 'focusguard-toast-host';
  const ANALYSIS_DRAWER_HOST_ID = 'focusguard-analysis-drawer-host';
  const CLASSIFY_TIMEOUT_MS = 45000;
  const OLLAMA_UI_TIMEOUT_MS = 110000;
  const TRANSCRIPT_FETCH_TIMEOUT_MS = 6000;
  const METADATA_RETRY_MS = 180;
  const MAX_WATCH_METADATA_ATTEMPTS = 12;
  const MAX_SHORTS_METADATA_ATTEMPTS = 5;

  let currentState = {
    studyModeEnabled: false,
    studyTopic: '',
    durationMinutes: 25,
    sessionStatus: 'idle',
    sessionStartedAt: null,
    sessionEndsAt: null,
    aiProvider: 'gemini',
    ollamaConfig: {
      endpoint: 'http://localhost:11434',
      model: 'qwen3.5:4b',
      temperature: 0.1,
      numCtx: 4096,
      numPredict: 512
    },
    transcriptThresholds: {
      allowMinScore: 70,
      blockMaxScore: 25,
      minConfidence: 0.6
    }
  };

  const gateState = {
    navigationSeq: 0,
    activeVideoKey: null,
    activeVideoId: null,
    decision: 'none', // 'none' | 'checking' | 'allow' | 'block' | 'review' | 'error'
    checkingStage: 'captions', // 'captions' | 'ai' | 'manual'
    isFallback: false,
    reason: '',
    source: '',
    provider: 'gemini',
    model: '',
    providerErrorCode: '',
    cached: false,
    detailsExpanded: false,
    transcriptStatus: 'NONE', // 'NONE' | 'CHECKING' | 'ANALYZED' | 'TRANSCRIPT_UNAVAILABLE' | 'MANUAL' | 'ERROR'
    transcriptAnalysis: null,
    approvedVideoKey: null,
    pausedByGuard: false,
    pendingRequestId: null,
    lastMetadata: null,
    lastRenderedFocusKey: '',
    notifiedSectionEnds: new Set()
  };

  let lastSeenUrl = window.location.href;
  let lastReportedBrowseSignature = '';
  let metadataRetryTimerId = null;
  let countdownIntervalId = null;
  let routeWatchIntervalId = null;
  let goBackFallbackTimerId = null;
  let allowToastTimerId = null;
  let pillDismissedForPage = false;
  let pillAnalysisOpen = false;
  let activeExtractionController = null;
  let sectionMonitorVideoEl = null;

  let statusEls = null;
  let gateEls = null;
  let drawerEls = null;
  let playerResizeObserver = null;
  let observedPlayerEl = null;
  let adClassObserver = null;
  let observedAdPlayerEl = null;
  let headTitleObserver = null;
  let miniplayerObserver = null;
  let observedMiniplayerEl = null;
  let lastMiniplayerSignature = '';
  let pendingMediaEventVideoEl = null;
  let overlayPositionRafId = null;

  /* ------------------------------------------------------------------------ */
  /* Helpers: State & Route Parsing                                           */
  /* ------------------------------------------------------------------------ */

  function isStudyModeActive() {
    return Boolean(currentState.studyModeEnabled && currentState.sessionStatus === 'active');
  }

  /**
   * Parses the current YouTube URL into pageType and videoId.
   * Supports /watch?v=..., /shorts/<id>, /live/<id>, and browse pages.
   * @param {string} rawUrl
   */
  function parseYouTubeRoute(rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      const path = parsed.pathname;

      if (path === '/watch') {
        return {
          pageType: 'watch',
          videoId: parsed.searchParams.get('v') || null,
          url: parsed.href
        };
      }

      if (path.startsWith('/shorts/')) {
        const parts = path.split('/').filter(Boolean);
        return {
          pageType: 'shorts',
          videoId: parts[1] || null,
          url: parsed.href
        };
      }

      if (path.startsWith('/live/')) {
        const parts = path.split('/').filter(Boolean);
        return {
          pageType: 'watch',
          videoId: parts[1] || null,
          url: parsed.href
        };
      }

      return {
        pageType: 'browse',
        videoId: null,
        url: parsed.href
      };
    } catch (_err) {
      return { pageType: 'browse', videoId: null, url: rawUrl };
    }
  }

  /**
   * Builds a stable key representing a single video destination.
   * Timestamp changes (?t=...) on the same video keep the same key.
   * @param {{ pageType: string, videoId: string | null, url: string }} route
   */
  function parseVideoIdFromHref(rawHref) {
    if (!rawHref) return null;
    try {
      const parsed = new URL(rawHref, window.location.origin || 'https://www.youtube.com');
      if (parsed.pathname === '/watch') {
        return parsed.searchParams.get('v') || null;
      }
      if (parsed.pathname.startsWith('/shorts/') || parsed.pathname.startsWith('/live/')) {
        const parts = parsed.pathname.split('/').filter(Boolean);
        return parts[1] || null;
      }
    } catch (_err) {
      return null;
    }
    return null;
  }

  function firstTextFromSelectors(rootEl, selectors) {
    if (!rootEl) return '';
    for (const selector of selectors) {
      const node = rootEl.querySelector(selector);
      const raw = (node?.textContent || node?.getAttribute?.('title') || '').trim();
      if (raw) return raw;
    }
    return '';
  }

  /**
   * Returns YouTube's active floating miniplayer host element when visible/active, or null.
   */
  function getActiveMiniplayerElement() {
    const miniEl = document.querySelector('ytd-miniplayer');
    if (!miniEl || miniEl.hasAttribute('hidden')) return null;
    if (miniEl.style && miniEl.style.display === 'none') return null;

    if (miniEl.hasAttribute('active')) {
      return miniEl;
    }

    const videoEl = miniEl.querySelector('video');
    if (videoEl && !videoEl.paused && !videoEl.ended && Number(videoEl.readyState || 0) > 0) {
      return miniEl;
    }

    return null;
  }

  /**
   * Extracts video ID, URL, title, and channel/mix subtitle from YouTube's miniplayer.
   * @param {Element|null} [explicitMiniEl]
   */
  function extractMiniplayerContext(explicitMiniEl = null) {
    const miniEl = explicitMiniEl || getActiveMiniplayerElement();
    if (!miniEl) return null;

    const videoEl = miniEl.querySelector('video');
    const hasPlayingVideo = Boolean(
      videoEl && !videoEl.paused && !videoEl.ended && Number(videoEl.readyState || 0) > 0
    );

    let videoId = miniEl.getAttribute('video-id') || null;
    if (!videoId) {
      const idHolder = miniEl.querySelector('[video-id], [data-video-id]');
      videoId = idHolder?.getAttribute('video-id') || idHolder?.getAttribute('data-video-id') || null;
    }

    let watchUrl = '';
    const linkEl = miniEl.querySelector(
      'a[href*="/watch?"], a.ytp-title-link[href], a[href*="/shorts/"], a[href*="/live/"]'
    );
    const rawHref = linkEl?.getAttribute?.('href') || '';
    if (rawHref) {
      try {
        watchUrl = new URL(rawHref, window.location.origin || 'https://www.youtube.com').href;
      } catch (_err) {
        watchUrl = '';
      }
      if (!videoId) {
        videoId = parseVideoIdFromHref(rawHref);
      }
    }

    if (!watchUrl && videoId) {
      watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
    }

    let title = firstTextFromSelectors(miniEl, [
      '.miniplayer-title',
      '#info-bar .title',
      'yt-formatted-string.miniplayer-title',
      'yt-formatted-string.title',
      '.ytp-title-link',
      '#video-title',
      'h1',
      '[data-fg-miniplayer-title]'
    ]);
    if (!title) {
      const ariaTitle = (videoEl?.getAttribute?.('aria-label') || '').trim();
      if (ariaTitle && !/^miniplayer$/i.test(ariaTitle)) {
        title = ariaTitle;
      }
    }

    const channelName = firstTextFromSelectors(miniEl, [
      '.miniplayer-subtitle',
      '#info-bar #owner-name',
      'ytd-channel-name #text',
      '.byline',
      'yt-formatted-string.subtitle',
      '[data-fg-miniplayer-channel]'
    ]);

    return {
      element: miniEl,
      videoId: videoId || null,
      url: watchUrl || window.location.href,
      title,
      channelName,
      hasPlayingVideo
    };
  }

  /**
   * Resolves the effective YouTube playback route, treating an active miniplayer on a browse
   * page (Home, Search, Subscriptions) as a guarded 'watch' route so Study Mode rules apply.
   * @param {Element|null} [eventVideoEl]
   */
  function getEffectiveYouTubeRoute(eventVideoEl = null) {
    const baseRoute = parseYouTubeRoute(window.location.href);
    if (baseRoute.pageType !== 'browse') {
      return {
        ...baseRoute,
        isMiniplayer: false,
        miniplayerTitle: '',
        miniplayerChannel: ''
      };
    }

    const eventMiniEl =
      eventVideoEl && typeof eventVideoEl.closest === 'function'
        ? eventVideoEl.closest('ytd-miniplayer')
        : null;
    const activeMiniEl = getActiveMiniplayerElement() || eventMiniEl;
    if (!activeMiniEl || activeMiniEl.hasAttribute('hidden')) {
      return {
        ...baseRoute,
        isMiniplayer: false,
        miniplayerTitle: '',
        miniplayerChannel: ''
      };
    }

    const ctx = extractMiniplayerContext(activeMiniEl);
    if (!ctx || (!ctx.videoId && !ctx.title && !ctx.hasPlayingVideo && !eventMiniEl)) {
      return {
        ...baseRoute,
        isMiniplayer: false,
        miniplayerTitle: '',
        miniplayerChannel: ''
      };
    }

    return {
      pageType: 'watch',
      videoId: ctx.videoId || null,
      url: ctx.url || baseRoute.url,
      isMiniplayer: true,
      miniplayerTitle: ctx.title || '',
      miniplayerChannel: ctx.channelName || ''
    };
  }

  function getMiniplayerSignature() {
    const miniEl = getActiveMiniplayerElement();
    if (!miniEl) return '';
    const ctx = extractMiniplayerContext(miniEl);
    return `1:${ctx?.videoId || ''}:${ctx?.title || ''}:${ctx?.hasPlayingVideo ? 'play' : 'pause'}`;
  }

  function closeMiniplayerSafely() {
    const miniEl = getActiveMiniplayerElement() || document.querySelector('ytd-miniplayer');
    if (!miniEl) return false;

    const videoEl = miniEl.querySelector('video');
    if (videoEl) {
      pauseVideoSafely(videoEl);
    }

    const closeBtn = miniEl.querySelector(
      [
        'button.ytp-miniplayer-close-button',
        '[data-tooltip-target-id="ytp-miniplayer-close-button"]',
        'yt-icon-button#close-button button',
        '#close-button button',
        'button[aria-label*="Close player" i]',
        'button[aria-label*="Close miniplayer" i]',
        'button[aria-label*="Close" i]'
      ].join(', ')
    );

    let clicked = false;
    if (closeBtn && typeof closeBtn.click === 'function') {
      closeBtn.click();
      clicked = true;
    }

    setTimeout(() => {
      const stillOpen = document.querySelector('ytd-miniplayer[active]');
      if (stillOpen && !stillOpen.hasAttribute('hidden')) {
        const innerVideo = stillOpen.querySelector('video');
        if (innerVideo) pauseVideoSafely(innerVideo);
        if (!clicked) {
          stillOpen.removeAttribute('active');
          stillOpen.setAttribute('hidden', '');
        }
      }
      lastMiniplayerSignature = getMiniplayerSignature();
      void evaluateCurrentRoute({ trigger: 'close-miniplayer' });
    }, 80);

    return true;
  }

  /**
   * Builds a stable key representing a single video destination.
   * @param {object} route
   */
  function getVideoKey(route) {
    if (route.pageType === 'browse') return null;
    if (route.videoId) return `${route.pageType}:${route.videoId}`;
    if (route.isMiniplayer && route.miniplayerTitle) {
      return `miniplayer:title:${route.miniplayerTitle}`;
    }
    return `${route.pageType}:url:${route.url}`;
  }

  function cleanDocumentTitle(rawTitle) {
    return (rawTitle || '')
      .replace(/^\(\d+\)\s*/, '')
      .replace(/\s*-\s*YouTube$/i, '')
      .trim();
  }

  /* ------------------------------------------------------------------------ */
  /* Helpers: Active Player & Ad Protection                                   */
  /* ------------------------------------------------------------------------ */

  /**
   * Returns true if a <video> element belongs to thumbnail hover previews or
   * an inactive preloaded YouTube Shorts slide.
   * @param {Element | null} video
   */
  function isPreviewVideo(video) {
    if (!(video instanceof HTMLVideoElement)) return true;
    if (video.closest('ytd-video-preview, #inline-preview-player')) return true;
    const reel = video.closest('ytd-reel-video-renderer');
    return Boolean(reel && !reel.hasAttribute('is-active'));
  }

  /**
   * Finds the primary visible player container for positioning and ad detection.
   * @param {string} pageType
   */
  function shouldUseMiniplayer(pageType, isMiniplayer) {
    if (typeof isMiniplayer === 'boolean') return isMiniplayer;
    return (
      pageType === 'watch' &&
      parseYouTubeRoute(window.location.href).pageType === 'browse' &&
      Boolean(getActiveMiniplayerElement())
    );
  }

  function getActivePlayerContainer(pageType, isMiniplayer) {
    if (shouldUseMiniplayer(pageType, isMiniplayer)) {
      const miniEl = getActiveMiniplayerElement();
      if (miniEl) {
        return (
          miniEl.querySelector('.html5-video-player') ||
          miniEl.querySelector('#player-container') ||
          miniEl.querySelector('.video-container') ||
          miniEl
        );
      }
    }

    if (pageType === 'shorts') {
      return (
        document.querySelector('ytd-reel-video-renderer[is-active] #player-container') ||
        document.querySelector('ytd-reel-video-renderer[is-active] .player-container') ||
        document.querySelector('ytd-reel-video-renderer[is-active]') ||
        document.querySelector('#shorts-player')
      );
    }

    return (
      document.querySelector('#movie_player') ||
      document.querySelector('ytd-player .html5-video-player') ||
      document.querySelector('#player-container-inner')
    );
  }

  /**
   * Finds the active primary HTML5 <video> element for the current route.
   * @param {string} pageType
   * @param {boolean} [isMiniplayer]
   */
  function getActiveMainVideo(pageType, isMiniplayer) {
    if (shouldUseMiniplayer(pageType, isMiniplayer)) {
      const miniEl = getActiveMiniplayerElement();
      if (miniEl) {
        return miniEl.querySelector('video');
      }
    }

    if (pageType === 'shorts') {
      const shortsVideo =
        document.querySelector('ytd-reel-video-renderer[is-active] video') ||
        document.querySelector('#shorts-player video');
      if (shortsVideo instanceof HTMLVideoElement) return shortsVideo;
    }

    const watchVideo =
      document.querySelector('#movie_player video.html5-main-video') ||
      document.querySelector('#movie_player video');
    if (watchVideo instanceof HTMLVideoElement) return watchVideo;

    const candidates = Array.from(document.querySelectorAll('video'));
    return candidates.find((v) => !isPreviewVideo(v)) || null;
  }

  /**
   * Checks whether YouTube is currently playing an advertisement.
   * FocusGuard must never pause, skip, mute, or obscure ads.
   * @param {HTMLVideoElement | null} [video]
   */
  function isAdPlaying(video) {
    const player =
      (video instanceof HTMLVideoElement ? video.closest('.html5-video-player') : null) ||
      document.querySelector('#movie_player');

    if (!player) return false;

    if (
      player.classList.contains('ad-showing') ||
      player.classList.contains('ad-interrupting')
    ) {
      return true;
    }

    const adOverlay = player.querySelector('.ytp-ad-player-overlay, .ytp-ad-player-overlay-layout');
    return Boolean(adOverlay && adOverlay.getBoundingClientRect().height > 0);
  }

  /**
   * Observes the active player's class attribute so that once an ad finishes
   * (.ad-showing removed), FocusGuard immediately enforces the gate on the real video.
   * @param {HTMLVideoElement | null} video
   */
  function ensureAdObserverAttached(video) {
    const player =
      (video instanceof HTMLVideoElement ? video.closest('.html5-video-player') : null) ||
      document.querySelector('#movie_player');

    if (!player || player === observedAdPlayerEl) return;

    if (adClassObserver) {
      adClassObserver.disconnect();
    }
    observedAdPlayerEl = player;

    adClassObserver = new MutationObserver(() => {
      if (!isStudyModeActive()) return;
      const route = getEffectiveYouTubeRoute();
      if (route.pageType === 'browse') return;

      const activeVideo = getActiveMainVideo(route.pageType, route.isMiniplayer);
      if (isAdPlaying(activeVideo)) {
        updateGateOverlayVisibilityForAd(true);
      } else {
        updateGateOverlayVisibilityForAd(false);
        enforceGateOnPlayback();
      }
    });

    adClassObserver.observe(player, {
      attributes: true,
      attributeFilter: ['class']
    });
  }

  function pauseVideoSafely(video) {
    if (!(video instanceof HTMLVideoElement)) return;
    if (isAdPlaying(video)) return;

    if (!video.paused) {
      try {
        video.pause();
        gateState.pausedByGuard = true;
      } catch (err) {
        console.warn('[FocusGuard] Could not pause video:', err);
      }
    } else {
      gateState.pausedByGuard = true;
    }
  }

  function resumeVideoIfGuarded(video) {
    if (!(video instanceof HTMLVideoElement)) return;
    if (!gateState.pausedByGuard) return;
    if (isAdPlaying(video)) {
      gateState.pausedByGuard = false;
      return;
    }

    gateState.pausedByGuard = false;
    if (video.paused) {
      video.play().catch((err) => {
        console.info('[FocusGuard] Playback stays paused (awaiting user gesture or browser policy):', err?.message || err);
      });
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Metadata Extraction (Current Video Only)                                 */
  /* ------------------------------------------------------------------------ */

  /**
   * Checks whether YouTube's watch/shorts metadata DOM belongs to the active route.
   * Prevents reading stale title/description from the previous SPA video.
   * @param {{ pageType: string, videoId: string | null }} route
   */
  function isMetadataDomSynchronized(route) {
    if (route.pageType === 'browse') return true;

    if (route.isMiniplayer) {
      const miniCtx = extractMiniplayerContext();
      if (!miniCtx) return Boolean(route.videoId || route.miniplayerTitle);
      if (route.videoId && miniCtx.videoId && miniCtx.videoId !== route.videoId) return false;
      return Boolean(miniCtx.title || route.miniplayerTitle || miniCtx.videoId);
    }

    if (route.pageType === 'watch' && route.videoId) {
      const watchFlexy = document.querySelector('ytd-watch-flexy');
      const domVideoId = watchFlexy?.getAttribute('video-id');
      if (domVideoId && domVideoId !== route.videoId) {
        return false;
      }
    }

    return true;
  }

  /**
   * Extracts metadata strictly for the currently opened video.
   * Does not scan sidebar recommendations or unrelated feeds.
   * @param {{ pageType: string, videoId: string | null, url: string }} route
   */
  function extractVideoMetadata(route) {
    if (route.isMiniplayer) {
      const miniCtx = extractMiniplayerContext();
      return {
        videoId: route.videoId || miniCtx?.videoId || null,
        pageType: 'watch',
        isMiniplayer: true,
        url: route.url || miniCtx?.url || window.location.href,
        title: (miniCtx?.title || route.miniplayerTitle || '').trim(),
        channelName: (miniCtx?.channelName || route.miniplayerChannel || '').trim(),
        description: '',
        capturedAt: Date.now()
      };
    }

    if (route.pageType === 'browse') {
      return {
        ...route,
        title: cleanDocumentTitle(document.title),
        channelName: '',
        description: ''
      };
    }

    if (route.pageType === 'shorts') {
      const activeReel = document.querySelector('ytd-reel-video-renderer[is-active]');
      const titleEl =
        activeReel?.querySelector('yt-shorts-video-title-view-model h2') ||
        activeReel?.querySelector('h2') ||
        activeReel?.querySelector('#overlay h2');

      const channelEl =
        activeReel?.querySelector('ytd-channel-name a') ||
        activeReel?.querySelector('a[href^="/@"]') ||
        activeReel?.querySelector('a[href^="/channel/"]');

      const descEl =
        activeReel?.querySelector('#description') ||
        activeReel?.querySelector('yt-formatted-string#description');

      const title = titleEl?.textContent?.trim() || cleanDocumentTitle(document.title);
      const channelName = channelEl?.textContent?.trim()?.replace(/^@/, '') || '';
      const description = (descEl?.textContent || '').trim().slice(0, 1000);
      const activeVideo = getActiveMainVideo('shorts');
      const durationSeconds =
        activeVideo && Number.isFinite(activeVideo.duration) && activeVideo.duration > 0
          ? Math.round(activeVideo.duration)
          : null;

      return {
        ...route,
        title: title === 'YouTube' ? '' : title,
        channelName,
        description,
        durationSeconds
      };
    }

    // Watch / Live route
    const watchRoot = document.querySelector('ytd-watch-metadata') || document.querySelector('#above-the-fold') || document;
    const titleEl =
      watchRoot.querySelector('h1 yt-formatted-string') ||
      watchRoot.querySelector('h1') ||
      document.querySelector('h1.ytd-watch-metadata yt-formatted-string');

    const channelEl =
      watchRoot.querySelector('ytd-channel-name #text a') ||
      watchRoot.querySelector('ytd-channel-name a') ||
      watchRoot.querySelector('#owner #channel-name a');

    const descEl =
      watchRoot.querySelector('#description-inline-expander yt-attributed-string') ||
      watchRoot.querySelector('#description yt-attributed-string') ||
      watchRoot.querySelector('#description-inline-expander');

    const rawTitle = titleEl?.textContent?.trim() || cleanDocumentTitle(document.title);
    const title = rawTitle === 'YouTube' ? '' : rawTitle;
    const channelName = channelEl?.textContent?.trim() || '';

    let description = (descEl?.textContent || '').trim();
    if (!description) {
      const canonicalHref = document.querySelector('link[rel="canonical"]')?.getAttribute('href') || '';
      if (!route.videoId || canonicalHref.includes(route.videoId)) {
        description = (document.querySelector('meta[name="description"]')?.getAttribute('content') || '').trim();
      }
    }

    const activeVideo = getActiveMainVideo('watch');
    const durationSeconds =
      activeVideo && Number.isFinite(activeVideo.duration) && activeVideo.duration > 0
        ? Math.round(activeVideo.duration)
        : null;

    return {
      ...route,
      title,
      channelName,
      description: description.slice(0, 1000),
      durationSeconds
    };
  }

  /* ------------------------------------------------------------------------ */
  /* Legitimate YouTube Transcript Extraction & Caption Parsers               */
  /* ------------------------------------------------------------------------ */

  function formatTimestampSeconds(totalSeconds) {
    const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hours = Math.floor(safe / 3600);
    const minutes = Math.floor((safe % 3600) / 60);
    const seconds = safe % 60;
    if (hours > 0) {
      return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    }
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  function decodeCaptionText(raw) {
    return String(raw || '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function extractJsonBlockAfterMarker(text, marker) {
    const idx = text.indexOf(marker);
    if (idx === -1) return null;

    let openIdx = -1;
    let openChar = '{';
    let closeChar = '}';
    for (let i = idx + marker.length; i < Math.min(text.length, idx + marker.length + 120); i += 1) {
      if (text[i] === '{') {
        openIdx = i;
        openChar = '{';
        closeChar = '}';
        break;
      }
      if (text[i] === '[') {
        openIdx = i;
        openChar = '[';
        closeChar = ']';
        break;
      }
    }
    if (openIdx === -1) return null;

    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = openIdx; i < text.length && i < openIdx + 450000; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === openChar) {
        depth += 1;
      } else if (ch === closeChar) {
        depth -= 1;
        if (depth === 0) {
          try {
            return JSON.parse(text.slice(openIdx, i + 1));
          } catch (_err) {
            return null;
          }
        }
      }
    }
    return null;
  }

  function pickPreferredCaptionTrack(tracks) {
    if (!Array.isArray(tracks) || tracks.length === 0) return null;

    const valid = tracks.filter((t) => {
      if (!t || typeof t.baseUrl !== 'string') return false;
      const urlStr = t.baseUrl.trim();
      return (
        urlStr.startsWith('https://www.youtube.com/api/timedtext') ||
        urlStr.startsWith('/api/timedtext')
      );
    });
    if (valid.length === 0) return null;

    const scoreTrack = (t) => {
      const lang = String(t.languageCode || '').toLowerCase();
      const isAsr = t.kind === 'asr' || String(t.vssId || '').startsWith('a.');
      let score = 0;
      if (!isAsr) score += 20;
      if (lang === 'en' || lang.startsWith('en-')) score += 10;
      return score;
    };

    const sorted = [...valid].sort((a, b) => scoreTrack(b) - scoreTrack(a));
    return sorted[0];
  }

  function parseJson3Transcript(jsonData) {
    if (!jsonData || !Array.isArray(jsonData.events)) return [];
    const segments = [];
    for (const evt of jsonData.events) {
      if (!evt || !Array.isArray(evt.segs)) continue;
      const rawText = evt.segs.map((s) => s?.utf8 || '').join(' ');
      const text = decodeCaptionText(rawText);
      if (!text) continue;
      const startMs = Number(evt.tStartMs);
      if (!Number.isFinite(startMs) || startMs < 0) continue;
      const durMs = Number(evt.dDurationMs);
      const startSec = Math.floor(startMs / 1000);
      const endSec = Number.isFinite(durMs) && durMs > 0
        ? Math.max(startSec + 1, Math.ceil((startMs + durMs) / 1000))
        : startSec + 4;
      segments.push({ start_time: startSec, end_time: endSec, text });
    }
    return segments;
  }

  function parseTimedTextXml(xmlText) {
    try {
      const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
      const parserError = doc.querySelector('parsererror');
      if (parserError) return [];

      const nodes = Array.from(doc.querySelectorAll('text, p'));
      const segments = [];
      for (const node of nodes) {
        const text = decodeCaptionText(node.textContent || '');
        if (!text) continue;

        let startSec = null;
        let endSec = null;
        if (node.hasAttribute('t')) {
          const tMs = Number(node.getAttribute('t'));
          const dMs = Number(node.getAttribute('d'));
          if (Number.isFinite(tMs) && tMs >= 0) {
            startSec = Math.floor(tMs / 1000);
            endSec = Number.isFinite(dMs) && dMs > 0
              ? Math.max(startSec + 1, Math.ceil((tMs + dMs) / 1000))
              : startSec + 4;
          }
        } else {
          const s = Number(node.getAttribute('start'));
          const d = Number(node.getAttribute('dur'));
          if (Number.isFinite(s) && s >= 0) {
            startSec = Math.floor(s);
            endSec = Number.isFinite(d) && d > 0
              ? Math.max(startSec + 1, Math.ceil(s + d))
              : startSec + 4;
          }
        }

        if (startSec !== null) {
          segments.push({ start_time: startSec, end_time: endSec, text });
        }
      }
      return segments;
    } catch (_err) {
      return [];
    }
  }

  function parseWebVttTranscript(vttText) {
    const parseVttTime = (token) => {
      const clean = token.trim().split('.')[0];
      const parts = clean.split(':').map((n) => Number(n));
      if (parts.some((n) => !Number.isFinite(n))) return null;
      if (parts.length === 2) return parts[0] * 60 + parts[1];
      if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
      return null;
    };

    const lines = String(vttText || '').split(/\r?\n/);
    const segments = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line.includes('-->')) continue;
      const [rawStart, rawEndPart] = line.split('-->');
      const startSec = parseVttTime(rawStart);
      const endSec = parseVttTime((rawEndPart || '').trim().split(/\s+/)[0]);
      if (startSec === null) continue;

      const textLines = [];
      let j = i + 1;
      while (j < lines.length && lines[j].trim() !== '') {
        textLines.push(lines[j].trim());
        j += 1;
      }
      i = j;

      const cleanText = decodeCaptionText(textLines.join(' '));
      if (!cleanText) continue;
      segments.push({
        start_time: startSec,
        end_time: endSec !== null && endSec > startSec ? endSec : startSec + 4,
        text: cleanText
      });
    }
    return segments;
  }

  function readCaptionTracksFromInlineScripts(videoId) {
    try {
      const scripts = document.querySelectorAll('script');
      for (const script of scripts) {
        const content = script.textContent || '';
        if (!content.includes('captionTracks') || !content.includes(videoId)) continue;
        const playerResponse = extractJsonBlockAfterMarker(content, 'ytInitialPlayerResponse =');
        if (playerResponse?.videoDetails?.videoId === videoId) {
          const playability = playerResponse.playabilityStatus?.status;
          if (playability && playability !== 'OK') {
            return { restricted: true, tracks: [] };
          }
          const tracks = playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
          if (Array.isArray(tracks) && tracks.length > 0) {
            return { restricted: false, tracks };
          }
        }
      }
    } catch (_err) {
      // Fall through cleanly to same-origin watch fetch.
    }
    return { restricted: false, tracks: [] };
  }

  async function fetchCaptionTrackSegments(trackUrl, signal) {
    try {
      const resolvedUrl = trackUrl.startsWith('/')
        ? `https://www.youtube.com${trackUrl}`
        : trackUrl;

      const parsedUrl = new URL(resolvedUrl);
      if (parsedUrl.origin !== 'https://www.youtube.com') return [];

      // Request structured JSON3 subtitles first; fall back to XML / WebVTT.
      const json3Url = new URL(parsedUrl.toString());
      json3Url.searchParams.set('fmt', 'json3');

      const jsonRes = await fetch(json3Url.toString(), { credentials: 'same-origin', signal });
      if (jsonRes.ok) {
        const bodyText = await jsonRes.text();
        if (bodyText.trim().startsWith('{')) {
          try {
            const segments = parseJson3Transcript(JSON.parse(bodyText));
            if (segments.length > 0) return segments;
          } catch (_err) {
            // Fall through to XML/VTT retry.
          }
        } else if (bodyText.includes('WEBVTT')) {
          const vttSegments = parseWebVttTranscript(bodyText);
          if (vttSegments.length > 0) return vttSegments;
        } else if (bodyText.includes('<text') || bodyText.includes('<p ')) {
          const xmlSegments = parseTimedTextXml(bodyText);
          if (xmlSegments.length > 0) return xmlSegments;
        }
      }

      const fallbackUrl = new URL(parsedUrl.toString());
      fallbackUrl.searchParams.delete('fmt');
      const rawRes = await fetch(fallbackUrl.toString(), { credentials: 'same-origin', signal });
      if (!rawRes.ok) return [];
      const rawBody = await rawRes.text();
      if (rawBody.includes('WEBVTT')) return parseWebVttTranscript(rawBody);
      return parseTimedTextXml(rawBody);
    } catch (_err) {
      return [];
    }
  }

  async function extractYouTubeTranscript(route, videoEl, seq, externalSignal) {
    if (!route?.videoId) {
      return { status: 'TRANSCRIPT_UNAVAILABLE', transcriptSource: 'none', hasRealTimestamps: false, segments: [] };
    }

    // 1. Check background transcript cache by videoId first to avoid repeated extraction.
    const cacheResp = await sendRuntimeMessage({
      type: 'GET_CACHED_TRANSCRIPT',
      payload: { videoId: route.videoId }
    });
    if (externalSignal?.aborted || seq !== gateState.navigationSeq) {
      return { status: 'ABORTED', segments: [] };
    }
    if (cacheResp?.ok && cacheResp.cached && cacheResp.data?.segments?.length > 0) {
      return {
        status: 'AVAILABLE',
        transcriptSource: cacheResp.data.transcriptSource || 'youtube-captions-cache',
        language: cacheResp.data.language || '',
        hasRealTimestamps: cacheResp.data.hasRealTimestamps !== false,
        segments: cacheResp.data.segments
      };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), TRANSCRIPT_FETCH_TIMEOUT_MS);
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      // 2. Method A: Inspect active DOM HTML5 video TextTracks cues if already populated.
      if (videoEl?.textTracks && videoEl.textTracks.length > 0) {
        for (const textTrack of Array.from(videoEl.textTracks)) {
          if ((textTrack.kind === 'captions' || textTrack.kind === 'subtitles') && textTrack.cues?.length > 0) {
            const cueSegments = [];
            for (const cue of Array.from(textTrack.cues)) {
              const text = decodeCaptionText(cue.text || '');
              if (!text) continue;
              const startSec = Math.max(0, Math.floor(Number(cue.startTime) || 0));
              const endSec = Math.max(startSec + 1, Math.ceil(Number(cue.endTime) || startSec + 3));
              cueSegments.push({ start_time: startSec, end_time: endSec, text });
            }
            if (cueSegments.length >= 3) {
              return {
                status: 'AVAILABLE',
                transcriptSource: 'html5-texttrack',
                language: textTrack.language || '',
                hasRealTimestamps: true,
                segments: cueSegments
              };
            }
          }
        }
      }

      // 3. Method B: Inline player response for initial watch loads (verified matching videoId).
      let tracksResult = readCaptionTracksFromInlineScripts(route.videoId);

      // 4. Method C: Same-origin watch page fetch strictly for the active videoId (handles SPA navigation cleanly).
      if (!tracksResult.restricted && tracksResult.tracks.length === 0) {
        const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(route.videoId)}&hl=en`;
        const htmlRes = await fetch(watchUrl, {
          credentials: 'same-origin',
          signal: controller.signal
        });
        if (controller.signal.aborted || seq !== gateState.navigationSeq) {
          return { status: 'ABORTED', segments: [] };
        }
        if (htmlRes.ok) {
          const html = await htmlRes.text();
          if (html.includes('"status":"LOGIN_REQUIRED"') || html.includes('"status":"UNPLAYABLE"')) {
            return { status: 'TRANSCRIPT_UNAVAILABLE', transcriptSource: 'none', hasRealTimestamps: false, segments: [] };
          }
          const playerData = extractJsonBlockAfterMarker(html, 'var ytInitialPlayerResponse =');
          if (playerData?.videoDetails?.videoId === route.videoId) {
            const playability = playerData.playabilityStatus?.status;
            if (playability && playability !== 'OK') {
              return { status: 'TRANSCRIPT_UNAVAILABLE', transcriptSource: 'none', hasRealTimestamps: false, segments: [] };
            }
            const candidateTracks = playerData?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
            if (Array.isArray(candidateTracks) && candidateTracks.length > 0) {
              tracksResult = { restricted: false, tracks: candidateTracks };
            }
          } else {
            const rawTracks = extractJsonBlockAfterMarker(html, '"captionTracks":');
            if (Array.isArray(rawTracks) && rawTracks.length > 0) {
              tracksResult = { restricted: false, tracks: rawTracks };
            }
          }
        }
      }

      if (controller.signal.aborted || seq !== gateState.navigationSeq) {
        return { status: 'ABORTED', segments: [] };
      }

      const selectedTrack = !tracksResult.restricted ? pickPreferredCaptionTrack(tracksResult.tracks) : null;
      if (!selectedTrack) {
        return { status: 'TRANSCRIPT_UNAVAILABLE', transcriptSource: 'none', hasRealTimestamps: false, segments: [] };
      }

      const segments = await fetchCaptionTrackSegments(selectedTrack.baseUrl, controller.signal);
      if (controller.signal.aborted || seq !== gateState.navigationSeq) {
        return { status: 'ABORTED', segments: [] };
      }

      const totalTextLength = segments.reduce((sum, s) => sum + (s.text?.length || 0), 0);
      if (segments.length === 0 || totalTextLength < 20) {
        return { status: 'TRANSCRIPT_UNAVAILABLE', transcriptSource: 'none', hasRealTimestamps: false, segments: [] };
      }

      return {
        status: 'AVAILABLE',
        transcriptSource: selectedTrack.kind === 'asr' ? 'youtube-asr' : 'youtube-captions',
        language: selectedTrack.languageCode || '',
        hasRealTimestamps: true,
        segments
      };
    } catch (_err) {
      if (externalSignal?.aborted || seq !== gateState.navigationSeq) {
        return { status: 'ABORTED', segments: [] };
      }
      return { status: 'TRANSCRIPT_UNAVAILABLE', transcriptSource: 'none', hasRealTimestamps: false, segments: [] };
    } finally {
      clearTimeout(timeoutId);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Runtime Messaging & Timeout Protection                                   */
  /* ------------------------------------------------------------------------ */

  async function sendRuntimeMessage(message) {
    try {
      if (!chrome.runtime?.id) return null;
      return await chrome.runtime.sendMessage(message);
    } catch (err) {
      console.warn('[FocusGuard] Runtime message error:', err?.message || err);
      return null;
    }
  }

  async function requestVideoClassification(requestId, video, transcriptPayload, extraOptions = {}) {
    let timeoutId = null;
    const effectiveTimeoutMs = currentState.aiProvider === 'ollama'
      ? OLLAMA_UI_TIMEOUT_MS
      : CLASSIFY_TIMEOUT_MS;

    const timeoutPromise = new Promise((resolve) => {
      timeoutId = setTimeout(() => {
        resolve({
          ok: false,
          timeout: true,
          error: currentState.aiProvider === 'ollama'
            ? 'Local AI timed out. Please retry or check Ollama.'
            : 'Verification timed out before a response arrived.'
        });
      }, effectiveTimeoutMs);
    });

    try {
      const result = await Promise.race([
        sendRuntimeMessage({
          type: 'CLASSIFY_VIDEO',
          payload: {
            requestId,
            video,
            transcript: transcriptPayload,
            isManualReanalysis: Boolean(extraOptions.isManualReanalysis)
          }
        }),
        timeoutPromise
      ]);

      return result || { ok: false, error: 'Background service worker did not respond.' };
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Playback Gate Overlay (Shadow DOM)                                       */
  /* ------------------------------------------------------------------------ */

  function ensureGateOverlayMounted() {
    let host = document.getElementById(GATE_HOST_ID);
    if (host && gateEls) {
      return gateEls;
    }

    host = document.createElement('div');
    host.id = GATE_HOST_ID;

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host {
        all: initial;
      }
      .fg-gate-backdrop {
        position: fixed;
        z-index: 1995;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
        box-sizing: border-box;
        background: rgba(12, 14, 20, 0.88);
        backdrop-filter: blur(12px);
        color: #f3f4f8;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      .fg-gate-backdrop.is-hidden {
        display: none;
      }
      .fg-gate-backdrop.is-miniplayer {
        z-index: 2147483500;
        padding: 8px;
      }
      .fg-gate-backdrop.is-floating {
        inset: auto 20px 20px auto;
        width: min(420px, calc(100vw - 40px));
        height: auto;
        padding: 0;
        background: transparent;
        backdrop-filter: none;
        z-index: 2147483500;
      }
      .fg-gate-backdrop.is-miniplayer .fg-gate-card {
        padding: 10px 12px;
        gap: 6px;
        max-height: 100%;
        border-radius: 10px;
      }
      .fg-gate-backdrop.is-miniplayer .fg-heading {
        font-size: 13px;
        line-height: 1.25;
      }
      .fg-gate-backdrop.is-miniplayer .fg-video-title,
      .fg-gate-backdrop.is-miniplayer .fg-reason {
        font-size: 11px;
        line-height: 1.35;
      }
      .fg-gate-backdrop.is-miniplayer .fg-btn {
        min-height: 30px;
        padding: 5px 10px;
        font-size: 11px;
      }
      .fg-gate-card {
        width: min(490px, 100%);
        max-height: min(calc(100% - 20px), calc(100vh - 48px));
        overflow-y: auto;
        padding: 18px 20px;
        border-radius: 14px;
        background: #171923;
        border: 1px solid rgba(255, 255, 255, 0.14);
        box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55);
        display: flex;
        flex-direction: column;
        gap: 10px;
        box-sizing: border-box;
      }
      .fg-gate-card[data-decision="block"] {
        border-color: rgba(248, 113, 113, 0.55);
      }
      .fg-gate-card[data-decision="review"],
      .fg-gate-card[data-decision="error"] {
        border-color: rgba(245, 158, 11, 0.55);
      }
      .fg-gate-card[data-decision="checking"] {
        border-color: rgba(139, 124, 246, 0.5);
      }
      .fg-top-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
      }
      .fg-badge {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 600;
        background: rgba(139, 124, 246, 0.16);
        color: #ddd6fe;
        border: 1px solid rgba(139, 124, 246, 0.42);
      }
      .fg-gate-card[data-decision="block"] .fg-badge {
        background: rgba(239, 68, 68, 0.18);
        color: #fecaca;
        border-color: rgba(248, 113, 113, 0.52);
      }
      .fg-gate-card[data-decision="review"] .fg-badge,
      .fg-gate-card[data-decision="error"] .fg-badge {
        background: rgba(245, 158, 11, 0.18);
        color: #fde68a;
        border-color: rgba(245, 158, 11, 0.5);
      }
      .fg-badge-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: currentColor;
      }
      .fg-topic-chip {
        font-size: 12px;
        color: #cbd5e1;
        max-width: 220px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .fg-top-right {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        margin-left: auto;
      }
      .fg-info-btn {
        appearance: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 28px;
        min-height: 28px;
        padding: 0 8px;
        border-radius: 999px;
        border: 1px solid rgba(255, 255, 255, 0.24);
        background: rgba(255, 255, 255, 0.06);
        color: #cbd5e1;
        font-family: Georgia, "Times New Roman", serif;
        font-size: 14px;
        font-weight: 700;
        font-style: italic;
        line-height: 1;
        cursor: pointer;
        transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
      }
      .fg-info-btn:hover {
        background: rgba(255, 255, 255, 0.14);
        color: #f8fafc;
        border-color: rgba(255, 255, 255, 0.42);
      }
      .fg-info-btn.is-active {
        background: rgba(139, 124, 246, 0.24);
        border-color: rgba(167, 139, 250, 0.65);
        color: #ede9fe;
      }
      .fg-info-btn:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
      }
      .fg-gate-backdrop.is-miniplayer .fg-topic-chip {
        max-width: 110px;
        font-size: 11px;
      }
      .fg-gate-backdrop.is-miniplayer .fg-info-btn {
        min-width: 24px;
        min-height: 24px;
        padding: 0 6px;
        font-size: 12px;
      }
      .fg-details-panel {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding-top: 8px;
        border-top: 1px solid rgba(255, 255, 255, 0.1);
      }
      .fg-details-panel[hidden] {
        display: none;
      }
      .fg-metrics-row {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        align-items: center;
      }
      .fg-metrics-row[hidden] {
        display: none;
      }
      .fg-metric-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 9px;
        border-radius: 8px;
        font-size: 11px;
        font-weight: 600;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.14);
        color: #e2e8f0;
      }
      .fg-metric-chip[data-tone="relevant"] {
        background: rgba(34, 197, 94, 0.15);
        border-color: rgba(34, 197, 94, 0.45);
        color: #bbf7d0;
      }
      .fg-metric-chip[data-tone="unrelated"] {
        background: rgba(239, 68, 68, 0.15);
        border-color: rgba(248, 113, 113, 0.45);
        color: #fecaca;
      }
      .fg-metric-chip[data-tone="partial"] {
        background: rgba(245, 158, 11, 0.16);
        border-color: rgba(245, 158, 11, 0.48);
        color: #fde68a;
      }
      .fg-analysis-details {
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.03);
        padding: 8px 10px;
      }
      .fg-analysis-details[hidden] {
        display: none;
      }
      .fg-analysis-summary {
        list-style: none;
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        font-weight: 600;
        color: #ddd6fe;
        min-height: 24px;
      }
      .fg-analysis-summary::-webkit-details-marker {
        display: none;
      }
      .fg-analysis-summary::before {
        content: "▸";
        font-size: 11px;
        transition: transform 0.16s ease;
      }
      .fg-analysis-details[open] > .fg-analysis-summary::before {
        transform: rotate(90deg);
      }
      .fg-analysis-summary:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
        border-radius: 6px;
      }
      .fg-analysis-body {
        margin-top: 8px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        font-size: 12px;
        line-height: 1.45;
        color: #cbd5e1;
      }
      .fg-analysis-summary-text {
        margin: 0;
        color: #e2e8f0;
      }
      .fg-section-group-label {
        margin: 0 0 4px;
        font-size: 11px;
        font-weight: 650;
        text-transform: uppercase;
        letter-spacing: 0.03em;
        color: #94a3b8;
      }
      .fg-section-list {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .fg-ts-btn {
        width: 100%;
        text-align: left;
        appearance: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-height: 30px;
        padding: 6px 9px;
        border-radius: 8px;
        border: 1px solid rgba(34, 197, 94, 0.42);
        background: rgba(34, 197, 94, 0.12);
        color: #dcfce7;
        font: inherit;
        font-size: 12px;
        font-weight: 550;
        cursor: pointer;
      }
      .fg-ts-btn:hover {
        background: rgba(34, 197, 94, 0.22);
      }
      .fg-ts-btn:focus-visible {
        outline: 2px solid #4ade80;
        outline-offset: 2px;
      }
      .fg-ts-action {
        font-size: 11px;
        color: #86efac;
        flex-shrink: 0;
      }
      .fg-section-static {
        padding: 5px 9px;
        border-radius: 8px;
        border: 1px solid rgba(248, 113, 113, 0.35);
        background: rgba(239, 68, 68, 0.1);
        color: #fecaca;
        font-size: 12px;
      }
      .fg-manual-box {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-top: 2px;
      }
      .fg-manual-label {
        font-size: 11px;
        font-weight: 600;
        color: #cbd5e1;
      }
      .fg-manual-textarea {
        width: 100%;
        min-height: 64px;
        resize: vertical;
        padding: 7px 9px;
        border-radius: 8px;
        border: 1px solid rgba(255, 255, 255, 0.18);
        background: #0f1118;
        color: #f8fafc;
        font: inherit;
        font-size: 12px;
        box-sizing: border-box;
      }
      .fg-manual-textarea:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 1px;
      }
      .fg-manual-error {
        margin: 0;
        font-size: 11px;
        color: #fca5a5;
      }
      .fg-manual-error[hidden] {
        display: none;
      }
        color: #9ca3af;
        max-width: 220px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .fg-heading {
        margin: 0;
        font-size: 18px;
        font-weight: 650;
        line-height: 1.3;
        color: #f9fafb;
      }
      .fg-video-title {
        margin: 0;
        font-size: 13px;
        font-weight: 500;
        line-height: 1.4;
        color: #cbd5e1;
        overflow: hidden;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
      }
      .fg-reason {
        margin: 0;
        font-size: 14px;
        line-height: 1.5;
        color: #d1d5db;
      }
      .fg-actions {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 10px;
        margin-top: 4px;
        flex-wrap: wrap;
      }
      .fg-btn {
        appearance: none;
        min-height: 38px;
        padding: 8px 16px;
        border-radius: 10px;
        font: inherit;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        border: 1px solid rgba(255, 255, 255, 0.14);
        transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease;
      }
      .fg-btn:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
      }
      .fg-btn-secondary {
        background: #232736;
        color: #f3f4f6;
      }
      .fg-btn-secondary:hover {
        background: #2c3144;
      }
      .fg-btn-primary {
        background: linear-gradient(135deg, #7c6af6, #4d8df7);
        color: #ffffff;
        border-color: rgba(255, 255, 255, 0.16);
      }
      .fg-btn-primary:hover {
        opacity: 0.92;
      }
      .fg-btn[hidden] {
        display: none;
      }
      .fg-spinner {
        width: 14px;
        height: 14px;
        border-radius: 50%;
        border: 2px solid rgba(221, 214, 254, 0.3);
        border-top-color: #c4b5fd;
      }
      @media (prefers-reduced-motion: reduce) {
        .fg-spinner {
          animation: fg-spin 4s linear infinite;
        }
      }
      @keyframes fg-spin {
        to { transform: rotate(360deg); }
      }
    `;

    const backdrop = document.createElement('div');
    backdrop.className = 'fg-gate-backdrop';

    const card = document.createElement('section');
    card.className = 'fg-gate-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-labelledby', 'fg-gate-heading');

    const topRow = document.createElement('div');
    topRow.className = 'fg-top-row';

    const badge = document.createElement('span');
    badge.className = 'fg-badge';

    const spinner = document.createElement('span');
    spinner.className = 'fg-spinner';
    spinner.setAttribute('aria-hidden', 'true');

    const badgeDot = document.createElement('span');
    badgeDot.className = 'fg-badge-dot';
    badgeDot.setAttribute('aria-hidden', 'true');

    const badgeText = document.createElement('span');
    badge.append(spinner, badgeDot, badgeText);

    const topRight = document.createElement('div');
    topRight.className = 'fg-top-right';

    const topicChip = document.createElement('span');
    topicChip.className = 'fg-topic-chip';

    const infoBtn = document.createElement('button');
    infoBtn.type = 'button';
    infoBtn.className = 'fg-info-btn';
    infoBtn.textContent = 'i';
    infoBtn.setAttribute('aria-label', 'Info: verification details');
    infoBtn.setAttribute('aria-expanded', 'false');
    infoBtn.setAttribute('aria-controls', 'fg-gate-details');

    topRight.append(topicChip, infoBtn);
    topRow.append(badge, topRight);

    const heading = document.createElement('h2');
    heading.id = 'fg-gate-heading';
    heading.className = 'fg-heading';

    const videoTitleEl = document.createElement('p');
    videoTitleEl.className = 'fg-video-title';

    const detailsPanel = document.createElement('div');
    detailsPanel.id = 'fg-gate-details';
    detailsPanel.className = 'fg-details-panel';
    detailsPanel.hidden = true;

    const reasonEl = document.createElement('p');
    reasonEl.id = 'fg-gate-reason';
    reasonEl.className = 'fg-reason';

    const metricsRow = document.createElement('div');
    metricsRow.className = 'fg-metrics-row';
    metricsRow.hidden = true;

    const analysisDetails = document.createElement('details');
    analysisDetails.className = 'fg-analysis-details';
    analysisDetails.hidden = true;

    const analysisSummary = document.createElement('summary');
    analysisSummary.className = 'fg-analysis-summary';
    analysisSummary.textContent = 'View Transcript Analysis';

    const analysisBody = document.createElement('div');
    analysisBody.className = 'fg-analysis-body';
    analysisDetails.append(analysisSummary, analysisBody);

    detailsPanel.append(reasonEl, metricsRow, analysisDetails);

    const actions = document.createElement('div');
    actions.className = 'fg-actions';

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'fg-btn fg-btn-secondary';
    retryBtn.textContent = 'Retry Check';

    const switchToGeminiBtn = document.createElement('button');
    switchToGeminiBtn.type = 'button';
    switchToGeminiBtn.className = 'fg-btn fg-btn-secondary';
    switchToGeminiBtn.textContent = 'Switch to Gemini';
    switchToGeminiBtn.hidden = true;

    const goBackBtn = document.createElement('button');
    goBackBtn.type = 'button';
    goBackBtn.className = 'fg-btn fg-btn-secondary';
    goBackBtn.textContent = 'Go Back';

    const allowOnceBtn = document.createElement('button');
    allowOnceBtn.type = 'button';
    allowOnceBtn.className = 'fg-btn fg-btn-primary';
    allowOnceBtn.textContent = 'Allow Once';

    infoBtn.addEventListener('click', () => {
      gateState.detailsExpanded = !gateState.detailsExpanded;
      syncGateDetailsVisibility();
      syncGateOverlayGeometry();
    });
    retryBtn.addEventListener('click', () => {
      void handleRetryCheckClick();
    });
    switchToGeminiBtn.addEventListener('click', () => {
      void handleSwitchToGeminiClick();
    });
    goBackBtn.addEventListener('click', () => {
      handleGoBackClick();
    });
    allowOnceBtn.addEventListener('click', () => {
      handleAllowOnceClick();
    });

    actions.append(retryBtn, switchToGeminiBtn, goBackBtn, allowOnceBtn);
    card.append(topRow, heading, videoTitleEl, detailsPanel, actions);
    backdrop.append(card);
    shadow.append(style, backdrop);

    const targetParent = document.body || document.documentElement;
    targetParent.appendChild(host);

    gateEls = {
      host,
      backdrop,
      card,
      spinner,
      badgeDot,
      badgeText,
      topicChip,
      infoBtn,
      heading,
      videoTitleEl,
      detailsPanel,
      reasonEl,
      metricsRow,
      analysisDetails,
      analysisBody,
      retryBtn,
      switchToGeminiBtn,
      goBackBtn,
      allowOnceBtn
    };

    syncGateDetailsVisibility();
    attachOverlayPositionListeners();
    return gateEls;
  }

  function syncGateDetailsVisibility() {
    if (!gateEls) return;
    const expanded = Boolean(gateState.detailsExpanded);
    gateEls.detailsPanel.hidden = !expanded;
    gateEls.infoBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    gateEls.infoBtn.classList.toggle('is-active', expanded);
    if (expanded) {
      gateEls.card.setAttribute('aria-describedby', 'fg-gate-reason');
    } else {
      gateEls.card.removeAttribute('aria-describedby');
    }
  }

  function getAnalysisVisualTone(analysis, decision) {
    const rawDecision = String(analysis?.decision || '').toUpperCase();
    if (rawDecision === 'RELEVANT' || decision === 'allow') {
      return { tone: 'relevant', icon: '✓', label: 'Relevant' };
    }
    if (rawDecision === 'UNRELATED' || decision === 'block') {
      return { tone: 'unrelated', icon: '✕', label: 'Unrelated' };
    }
    if (rawDecision === 'PARTIALLY_RELEVANT') {
      return { tone: 'partial', icon: '◐', label: 'Partially Relevant' };
    }
    return { tone: 'partial', icon: '?', label: 'Uncertain' };
  }

  function populateMetricsBadges(container, analysis, transcriptStatus, decision, cached) {
    container.replaceChildren();
    if (!analysis && transcriptStatus === 'NONE') {
      container.hidden = true;
      return;
    }

    const toneInfo = getAnalysisVisualTone(analysis, decision);
    const chips = [];

    const decisionChip = document.createElement('span');
    decisionChip.className = 'fg-metric-chip';
    decisionChip.dataset.tone = toneInfo.tone;
    decisionChip.textContent = `${toneInfo.icon} ${toneInfo.label}`;
    chips.push(decisionChip);

    const activeProvider = analysis?.provider || gateState.provider || currentState.aiProvider || 'gemini';
    const providerChip = document.createElement('span');
    providerChip.className = 'fg-metric-chip';
    providerChip.textContent = activeProvider === 'ollama'
      ? `LOCAL AI · ${currentState.ollamaConfig?.model || 'qwen3.5:4b'}`
      : 'Gemini Cloud';
    chips.push(providerChip);

    const statusChip = document.createElement('span');
    statusChip.className = 'fg-metric-chip';
    statusChip.textContent = cached ? `${transcriptStatus || 'ANALYZED'} (Cached)` : `Transcript: ${transcriptStatus || 'NONE'}`;
    chips.push(statusChip);

    if (analysis?.status === 'ANALYZED') {
      const scoreChip = document.createElement('span');
      scoreChip.className = 'fg-metric-chip';
      scoreChip.dataset.tone = toneInfo.tone;
      scoreChip.textContent = `Relevance: ${Number(analysis.relevance_score) || 0}%`;
      chips.push(scoreChip);

      const confPct = Math.round((Number(analysis.confidence) || 0) * 100);
      const confChip = document.createElement('span');
      confChip.className = 'fg-metric-chip';
      confChip.textContent = `Confidence: ${confPct}%`;
      chips.push(confChip);
    }

    container.append(...chips);
    container.hidden = chips.length === 0;
  }

  async function waitForVideoSeekReadiness(video, timeoutMs = 2500) {
    if (!video || typeof video.readyState !== 'number' || video.readyState >= 1) {
      return true;
    }
    if (typeof video.addEventListener !== 'function') {
      return true;
    }
    return await new Promise((resolve) => {
      let settled = false;
      const done = (ready) => {
        if (settled) return;
        settled = true;
        clearTimeout(timerId);
        video.removeEventListener('loadedmetadata', onReady);
        video.removeEventListener('canplay', onReady);
        resolve(ready);
      };
      const onReady = () => done(true);
      const timerId = setTimeout(() => done(video.readyState >= 1), timeoutMs);
      video.addEventListener('loadedmetadata', onReady, { once: true });
      video.addEventListener('canplay', onReady, { once: true });
    });
  }

  async function jumpToVideoTimestamp(startTimeSeconds, topicLabel, approveReviewGate) {
    const route = getEffectiveYouTubeRoute();
    const video = getActiveMainVideo(route.pageType, route.isMiniplayer);
    if (!video) {
      showAllowedFeedbackToast(
        'YouTube video player is not ready yet. Open a video and retry.',
        'Could not seek video'
      );
      return { ok: false, error: 'Active YouTube video player was not found.' };
    }

    if (isAdPlaying(video)) {
      showAllowedFeedbackToast(
        'Advertisement playing — timestamp jump is disabled during ads.',
        'Ad safety active'
      );
      return { ok: false, error: 'Timestamp jump is disabled while an advertisement is playing.' };
    }

    if (typeof video.readyState === 'number' && video.readyState === 0) {
      const ready = await waitForVideoSeekReadiness(video, 2500);
      if (!ready) {
        showAllowedFeedbackToast(
          'Video metadata is still loading. Wait a moment and click Jump again.',
          'Player loading'
        );
        return { ok: false, error: 'Video player is still loading. Try jumping again in a moment.' };
      }
    }

    const seekTarget = Math.max(0, Number(startTimeSeconds) || 0);

    if (approveReviewGate && gateState.activeVideoKey && gateState.decision === 'review') {
      gateState.approvedVideoKey = gateState.activeVideoKey;
      gateState.decision = 'allow';
      gateState.isFallback = false;
      removeGateOverlay();
      renderStudyModeIndicator();
      void sendRuntimeMessage({
        type: 'RECORD_MANUAL_ALLOW',
        payload: { videoId: gateState.activeVideoId }
      });
    }

    try {
      let seekPromise = null;
      if (typeof video.addEventListener === 'function') {
        seekPromise = new Promise((resolve) => {
          let doneFlag = false;
          const finish = () => {
            if (doneFlag) return;
            doneFlag = true;
            clearTimeout(timerId);
            video.removeEventListener('seeked', onSeeked);
            resolve(true);
          };
          const onSeeked = () => finish();
          const timerId = setTimeout(finish, 400);
          video.addEventListener('seeked', onSeeked, { once: true });
        });
      }

      video.currentTime = seekTarget;

      if (video.paused && !isAdPlaying(video) && typeof video.play === 'function') {
        const playResult = video.play();
        if (playResult && typeof playResult.catch === 'function') {
          playResult.catch(() => {});
        }
      }

      if (seekPromise) {
        await seekPromise;
      }

      if (seekTarget > 8 && Math.abs(video.currentTime - seekTarget) > 20 && video.currentTime < 1) {
        showAllowedFeedbackToast(
          'Player did not accept the seek position. Try starting playback briefly first.',
          'Seek failed'
        );
        return { ok: false, error: 'Could not move playback to that timestamp yet.' };
      }

      showAllowedFeedbackToast(
        `${formatTimestampSeconds(seekTarget)} · ${topicLabel || 'Relevant section'}`,
        'Jumped to relevant section'
      );
      return { ok: true, seekedTo: Math.round(video.currentTime || seekTarget) };
    } catch (_err) {
      showAllowedFeedbackToast(
        'Failed to jump to that timestamp. Ensure the player is ready and retry.',
        'Seek failed'
      );
      return { ok: false, error: 'Player seek threw an error while loading this video.' };
    }
  }

  function populateTranscriptAnalysisBody(bodyEl, analysis, transcriptStatus, decision, options = {}) {
    bodyEl.replaceChildren();
    const allowReviewApprove = Boolean(options.allowReviewApprove);

    if (analysis?.summary) {
      const summaryP = document.createElement('p');
      summaryP.className = 'fg-analysis-summary-text';
      summaryP.textContent = analysis.summary;
      bodyEl.appendChild(summaryP);
    }

    const relevant = Array.isArray(analysis?.relevant_sections) ? analysis.relevant_sections : [];
    if (relevant.length > 0) {
      const groupTitle = document.createElement('p');
      groupTitle.className = 'fg-section-group-label';
      groupTitle.textContent = 'Relevant Sections (Click to Jump)';
      bodyEl.appendChild(groupTitle);

      const list = document.createElement('ul');
      list.className = 'fg-section-list';

      for (const sec of relevant) {
        const li = document.createElement('li');
        const rangeLabel = `${formatTimestampSeconds(sec.start_time)} – ${formatTimestampSeconds(sec.end_time)}`;
        if (analysis?.has_real_timestamps !== false) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'fg-ts-btn';
          btn.setAttribute('aria-label', `Jump to ${rangeLabel}, ${sec.topic}`);

          const textSpan = document.createElement('span');
          textSpan.textContent = `${rangeLabel} | ${sec.topic}`;
          const actionSpan = document.createElement('span');
          actionSpan.className = 'fg-ts-action';
          actionSpan.textContent = 'Jump →';

          btn.append(textSpan, actionSpan);
          btn.addEventListener('click', () => {
            jumpToVideoTimestamp(sec.start_time, sec.topic, allowReviewApprove);
          });
          li.appendChild(btn);
        } else {
          const staticRow = document.createElement('div');
          staticRow.className = 'fg-section-static';
          staticRow.textContent = sec.topic;
          li.appendChild(staticRow);
        }
        list.appendChild(li);
      }

      bodyEl.appendChild(list);
    }

    const irrelevant = Array.isArray(analysis?.irrelevant_sections) ? analysis.irrelevant_sections : [];
    if (irrelevant.length > 0) {
      const groupTitle = document.createElement('p');
      groupTitle.className = 'fg-section-group-label';
      groupTitle.textContent = 'Unrelated / Skippable Sections';
      bodyEl.appendChild(groupTitle);

      const list = document.createElement('ul');
      list.className = 'fg-section-list';

      for (const sec of irrelevant) {
        const li = document.createElement('li');
        const div = document.createElement('div');
        div.className = 'fg-section-static';
        const rangeLabel = `${formatTimestampSeconds(sec.start_time)} – ${formatTimestampSeconds(sec.end_time)}`;
        div.textContent = analysis?.has_real_timestamps !== false
          ? `${rangeLabel} | ${sec.topic}`
          : sec.topic;
        li.appendChild(div);
        list.appendChild(li);
      }

      bodyEl.appendChild(list);
    }

    if (options.showManualInput) {
      const box = document.createElement('div');
      box.className = 'fg-manual-box';

      const inputId = `fg-manual-input-${options.contextId || 'gate'}`;
      const label = document.createElement('label');
      label.className = 'fg-manual-label';
      label.setAttribute('for', inputId);
      label.textContent = 'Paste manual transcript fallback (optional MM:SS timestamps):';

      const textarea = document.createElement('textarea');
      textarea.id = inputId;
      textarea.className = 'fg-manual-textarea';
      textarea.placeholder = '12:00 Binary Search Trees insertion\n18:00 Graph Theory overview';

      const errEl = document.createElement('p');
      errEl.className = 'fg-manual-error';
      errEl.setAttribute('role', 'alert');
      errEl.hidden = true;

      const submitBtn = document.createElement('button');
      submitBtn.type = 'button';
      submitBtn.className = 'fg-btn fg-btn-secondary';
      submitBtn.textContent = 'Analyze Manual Transcript';

      submitBtn.addEventListener('click', () => {
        const text = textarea.value.trim();
        if (!text) {
          errEl.textContent = 'Paste some transcript text before analyzing.';
          errEl.hidden = false;
          textarea.focus();
          return;
        }
        errEl.hidden = true;
        void handleManualTranscriptSubmit(text, submitBtn);
      });

      box.append(label, textarea, errEl, submitBtn);
      bodyEl.appendChild(box);
    }
  }

  /**
   * Aligns the gate overlay over the YouTube player container (keeping YouTube's
   * header search bar and sidebar intact), or falls back to a clean floating card.
   */
  function syncGateOverlayGeometry() {
    if (!gateEls) return;
    const { backdrop } = gateEls;
    const route = getEffectiveYouTubeRoute();
    backdrop.classList.toggle('is-miniplayer', Boolean(route.isMiniplayer));
    const playerEl = getActivePlayerContainer(route.pageType, route.isMiniplayer);
    const masthead = document.querySelector('#masthead-container, ytd-masthead');
    const minTop = masthead ? Math.max(0, Math.round(masthead.getBoundingClientRect().bottom)) : 0;

    if (playerEl) {
      if (playerResizeObserver && observedPlayerEl !== playerEl) {
        playerResizeObserver.disconnect();
        playerResizeObserver.observe(playerEl);
        observedPlayerEl = playerEl;
      }

      const rect = playerEl.getBoundingClientRect();
      const clampedTop = Math.max(minTop, rect.top);
      const visibleHeight = rect.bottom - clampedTop;

      if (rect.width >= 300 && visibleHeight >= 250) {
        backdrop.classList.remove('is-floating');
        backdrop.style.top = `${Math.round(clampedTop)}px`;
        backdrop.style.left = `${Math.round(rect.left)}px`;
        backdrop.style.width = `${Math.round(rect.width)}px`;
        backdrop.style.height = `${Math.round(visibleHeight)}px`;
        backdrop.style.bottom = 'auto';
        backdrop.style.right = 'auto';
        return;
      }
    }

    // Fallback when player rect isn't measurable yet or scrolled off-screen
    backdrop.classList.add('is-floating');
    backdrop.style.top = '';
    backdrop.style.left = '';
    backdrop.style.width = '';
    backdrop.style.height = '';
    backdrop.style.bottom = '';
    backdrop.style.right = '';
  }

  function scheduleOverlayPositionSync() {
    if (overlayPositionRafId || !gateEls) return;
    overlayPositionRafId = requestAnimationFrame(() => {
      overlayPositionRafId = null;
      syncGateOverlayGeometry();
    });
  }

  function attachOverlayPositionListeners() {
    if (!playerResizeObserver && typeof ResizeObserver !== 'undefined') {
      playerResizeObserver = new ResizeObserver(() => {
        scheduleOverlayPositionSync();
      });
    }
    window.addEventListener('resize', scheduleOverlayPositionSync, { passive: true });
    window.addEventListener('scroll', scheduleOverlayPositionSync, { passive: true });
  }

  function updateGateOverlayVisibilityForAd(adActive) {
    if (!gateEls) return;
    gateEls.backdrop.classList.toggle('is-hidden', Boolean(adActive));
  }

  function removeGateOverlay() {
    if (playerResizeObserver) {
      playerResizeObserver.disconnect();
      observedPlayerEl = null;
    }
    window.removeEventListener('resize', scheduleOverlayPositionSync);
    window.removeEventListener('scroll', scheduleOverlayPositionSync);
    if (overlayPositionRafId) {
      cancelAnimationFrame(overlayPositionRafId);
      overlayPositionRafId = null;
    }

    const existing = document.getElementById(GATE_HOST_ID);
    if (existing) {
      existing.remove();
    }
    gateEls = null;
    gateState.lastRenderedFocusKey = '';
  }

  /**
   * Renders the active Playback Gate state (checking, block, review, error) or
   * removes the overlay when allowed / Study Mode inactive.
   */
  function renderPlaybackGateOverlay() {
    if (!isStudyModeActive() || !['checking', 'block', 'review', 'error'].includes(gateState.decision)) {
      removeGateOverlay();
      renderStudyModeIndicator();
      return;
    }

    const route = getEffectiveYouTubeRoute();
    const activeVideo = getActiveMainVideo(route.pageType, route.isMiniplayer);
    const adPlaying = isAdPlaying(activeVideo);

    // Exit fullscreen cleanly if an autoplayed non-ad video is intercepted.
    if (!adPlaying && document.fullscreenElement && gateState.decision !== 'checking') {
      document.exitFullscreen().catch(() => {});
    }

    requestAnimationFrame(() => {
      if (!isStudyModeActive() || !['checking', 'block', 'review', 'error'].includes(gateState.decision)) {
        removeGateOverlay();
        return;
      }

      const els = ensureGateOverlayMounted();
      const currentRoute = getEffectiveYouTubeRoute();
      els.card.dataset.decision = gateState.decision;
      els.goBackBtn.textContent = currentRoute.isMiniplayer ? 'Close Miniplayer' : 'Go Back';
      const activeProvider = currentState.aiProvider === 'ollama' ? 'ollama' : 'gemini';
      const localLabel = `LOCAL AI (${currentState.ollamaConfig?.model || 'qwen3.5:4b'})`;
      els.topicChip.textContent = currentState.studyTopic
        ? (activeProvider === 'ollama' ? `${currentState.studyTopic} · LOCAL AI` : currentState.studyTopic)
        : (activeProvider === 'ollama' ? localLabel : 'Study Mode');

      const displayTitle = gateState.lastMetadata?.title || '';
      els.videoTitleEl.textContent = displayTitle;
      els.videoTitleEl.hidden = !displayTitle;

      if (gateState.decision === 'checking') {
        els.spinner.hidden = false;
        els.badgeDot.hidden = true;
        els.badgeText.textContent =
          gateState.checkingStage === 'ai'
            ? (activeProvider === 'ollama' ? `Running ${currentState.ollamaConfig?.model || 'qwen3.5:4b'} locally...` : 'Analyzing transcript...')
            : (gateState.checkingStage === 'manual' ? 'Analyzing manual transcript...' : 'Checking video...');
        els.heading.textContent = 'FocusGuard is checking whether this video matches your study goal.';
        els.reasonEl.textContent =
          gateState.checkingStage === 'ai'
            ? (activeProvider === 'ollama'
              ? `Processing locally via Ollama (${currentState.ollamaConfig?.model || 'qwen3.5:4b'}) — transcripts never leave your device.`
              : `Evaluating spoken transcript sections against "${currentState.studyTopic || 'your study goal'}"...`)
            : (currentState.studyTopic ? `Extracting captions for "${currentState.studyTopic}"...` : 'Verifying topic alignment...');
        els.metricsRow.hidden = true;
        els.analysisDetails.hidden = true;
        els.retryBtn.hidden = true;
        els.switchToGeminiBtn.hidden = true;
        els.goBackBtn.hidden = false;
        els.goBackBtn.className = 'fg-btn fg-btn-secondary';
        els.allowOnceBtn.hidden = true;
      } else if (gateState.decision === 'block') {
        els.spinner.hidden = true;
        els.badgeDot.hidden = false;
        els.badgeText.textContent = 'Distracting content detected.';
        els.heading.textContent = 'This video does not appear to match your current learning goal.';
        els.reasonEl.textContent =
          gateState.reason || `This video does not match your study goal "${currentState.studyTopic}".`;
        populateMetricsBadges(
          els.metricsRow,
          gateState.transcriptAnalysis,
          gateState.transcriptStatus,
          gateState.decision,
          gateState.cached
        );
        populateTranscriptAnalysisBody(
          els.analysisBody,
          gateState.transcriptAnalysis,
          gateState.transcriptStatus,
          gateState.decision,
          { allowReviewApprove: false, contextId: 'block' }
        );
        els.analysisDetails.hidden = !gateState.transcriptAnalysis && gateState.transcriptStatus === 'NONE';
        els.retryBtn.hidden = true;
        els.switchToGeminiBtn.hidden = true;
        els.goBackBtn.hidden = false;
        els.goBackBtn.className = 'fg-btn fg-btn-primary';
        els.allowOnceBtn.hidden = true;
      } else if (gateState.decision === 'review') {
        els.spinner.hidden = true;
        els.badgeDot.hidden = false;
        els.badgeText.textContent =
          gateState.transcriptAnalysis?.decision === 'PARTIALLY_RELEVANT'
            ? 'Partially relevant.'
            : 'Uncertain relevance.';
        els.heading.textContent = "We're not sure whether this video matches your goal.";
        els.reasonEl.textContent =
          gateState.reason || `Could not confirm if this video aligns with "${currentState.studyTopic}".`;
        populateMetricsBadges(
          els.metricsRow,
          gateState.transcriptAnalysis,
          gateState.transcriptStatus,
          gateState.decision,
          gateState.cached
        );
        populateTranscriptAnalysisBody(
          els.analysisBody,
          gateState.transcriptAnalysis,
          gateState.transcriptStatus,
          gateState.decision,
          {
            allowReviewApprove: true,
            showManualInput: gateState.transcriptStatus === 'TRANSCRIPT_UNAVAILABLE',
            contextId: 'review'
          }
        );
        els.analysisDetails.hidden = false;
        if (gateState.transcriptAnalysis?.relevant_sections?.length > 0) {
          els.analysisDetails.open = true;
        }
        els.retryBtn.hidden = !gateState.isFallback;
        els.switchToGeminiBtn.hidden = !(activeProvider === 'ollama' && gateState.isFallback && gateState.providerErrorCode);
        els.goBackBtn.hidden = false;
        els.goBackBtn.className = 'fg-btn fg-btn-secondary';
        els.allowOnceBtn.hidden = false;
      } else if (gateState.decision === 'error') {
        els.spinner.hidden = true;
        els.badgeDot.hidden = false;
        els.badgeText.textContent = 'Uncertain relevance.';
        els.heading.textContent = "We're not sure whether this video matches your goal.";
        els.reasonEl.textContent =
          gateState.reason || 'Verification could not complete. You can retry, allow this video once, or go back.';
        populateMetricsBadges(
          els.metricsRow,
          gateState.transcriptAnalysis,
          gateState.transcriptStatus,
          gateState.decision,
          gateState.cached
        );
        populateTranscriptAnalysisBody(
          els.analysisBody,
          gateState.transcriptAnalysis,
          gateState.transcriptStatus,
          gateState.decision,
          { allowReviewApprove: true, showManualInput: true, contextId: 'error' }
        );
        els.analysisDetails.hidden = false;
        els.retryBtn.hidden = false;
        els.switchToGeminiBtn.hidden = activeProvider !== 'ollama';
        els.goBackBtn.hidden = false;
        els.goBackBtn.className = 'fg-btn fg-btn-secondary';
        els.allowOnceBtn.hidden = false;
      }

      syncGateDetailsVisibility();
      updateGateOverlayVisibilityForAd(adPlaying);
      syncGateOverlayGeometry();

      // Move focus gently once per decision outcome so keyboard users can act immediately.
      const focusKey = `${gateState.navigationSeq}:${gateState.decision}`;
      if (gateState.lastRenderedFocusKey !== focusKey && !adPlaying) {
        gateState.lastRenderedFocusKey = focusKey;
        if (gateState.decision === 'block') {
          els.goBackBtn.focus({ preventScroll: true });
        } else if (gateState.decision === 'review' || gateState.decision === 'error') {
          els.allowOnceBtn.focus({ preventScroll: true });
        }
      }
    });

    // Keep corner status pill hidden while gate card is visible to reduce visual noise.
    removeIndicator();
  }

  /* ------------------------------------------------------------------------ */
  /* Gate Action Handlers (Allow Once, Go Back, Retry)                        */
  /* ------------------------------------------------------------------------ */

  function handleAllowOnceClick() {
    if (!gateState.activeVideoKey || gateState.decision === 'allow') return;
    console.info('[FocusGuard] User selected Allow Once for:', gateState.activeVideoKey);

    gateState.approvedVideoKey = gateState.activeVideoKey;
    gateState.decision = 'allow';
    gateState.isFallback = false;
    gateState.reason = 'Allowed once by user.';
    removeGateOverlay();
    renderStudyModeIndicator();

    void sendRuntimeMessage({
      type: 'RECORD_MANUAL_ALLOW',
      payload: { videoId: gateState.activeVideoId }
    });

    const route = getEffectiveYouTubeRoute();
    resumeVideoIfGuarded(getActiveMainVideo(route.pageType, route.isMiniplayer));
  }

  function handleGoBackClick() {
    const blockedUrl = window.location.href;
    const route = getEffectiveYouTubeRoute();
    pauseVideoSafely(getActiveMainVideo(route.pageType, route.isMiniplayer));

    if (goBackFallbackTimerId) {
      clearTimeout(goBackFallbackTimerId);
      goBackFallbackTimerId = null;
    }

    if (route.isMiniplayer) {
      closeMiniplayerSafely();
      return;
    }

    closeMiniplayerSafely();

    if (window.history.length > 1) {
      window.history.back();
      // Fallback for direct URLs or tabs where history.back() stays on the blocked URL.
      goBackFallbackTimerId = setTimeout(() => {
        if (window.location.href === blockedUrl) {
          window.location.assign('https://www.youtube.com/');
        } else {
          void evaluateCurrentRoute({ trigger: 'post-go-back' });
        }
      }, 400);
    } else {
      window.location.assign('https://www.youtube.com/');
    }
  }

  async function handleManualTranscriptSubmit(manualText, buttonEl) {
    const route = parseYouTubeRoute(window.location.href);
    if (route.pageType === 'browse' || !isStudyModeActive()) return;

    const seq = gateState.navigationSeq;
    const expectedKey = gateState.activeVideoKey || getVideoKey(route);
    const requestId = `manual-${seq}-${Date.now()}`;

    if (buttonEl) {
      buttonEl.disabled = true;
      buttonEl.textContent = 'Analyzing...';
    }

    gateState.checkingStage = 'manual';
    gateState.decision = 'checking';
    gateState.pendingRequestId = requestId;
    renderPlaybackGateOverlay();

    const metadata = gateState.lastMetadata || extractVideoMetadata(route);
    const response = await requestVideoClassification(
      requestId,
      metadata,
      {
        status: 'MANUAL',
        transcriptSource: 'manual',
        segments: [],
        manualTranscript: manualText
      },
      { isManualReanalysis: true }
    );

    if (
      seq !== gateState.navigationSeq ||
      gateState.pendingRequestId !== requestId ||
      gateState.activeVideoKey !== expectedKey ||
      !isStudyModeActive()
    ) {
      return;
    }

    applyClassificationOutcome(response, route, expectedKey);
  }

  async function handleRetryCheckClick() {
    const route = parseYouTubeRoute(window.location.href);
    if (route.pageType === 'browse') return;
    await evaluateCurrentRoute({ forceReEvaluate: true, trigger: 'retry' });
  }

  async function handleSwitchToGeminiClick() {
    const resp = await sendRuntimeMessage({
      type: 'SWITCH_AI_PROVIDER',
      payload: { aiProvider: 'gemini' }
    });
    if (resp?.ok && resp.state) {
      applyState(resp.state);
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Core Playback Gate & Detection Workflow                                  */
  /* ------------------------------------------------------------------------ */

  function enforceGateOnPlayback() {
    if (!isStudyModeActive()) return;
    const route = getEffectiveYouTubeRoute();
    if (route.pageType === 'browse') return;

    const video = getActiveMainVideo(route.pageType, route.isMiniplayer);
    if (!video) return;
    ensureAdObserverAttached(video);

    if (isAdPlaying(video)) {
      updateGateOverlayVisibilityForAd(true);
      return;
    }

    const currentKey = getVideoKey(route);
    if (gateState.approvedVideoKey === currentKey || gateState.decision === 'allow') {
      return;
    }

    if (['checking', 'block', 'review', 'error'].includes(gateState.decision)) {
      pauseVideoSafely(video);
      renderPlaybackGateOverlay();
    }
  }

  function removeAllowToast() {
    if (allowToastTimerId) {
      clearTimeout(allowToastTimerId);
      allowToastTimerId = null;
    }
    const existing = document.getElementById(FEEDBACK_TOAST_HOST_ID);
    if (existing) {
      existing.remove();
    }
  }

  function showAllowedFeedbackToast(reasonText, titleText = 'Relevant to your study topic.') {
    removeAllowToast();
    if (!isStudyModeActive()) return;

    requestAnimationFrame(() => {
      if (!isStudyModeActive()) return;
      const host = document.createElement('div');
      host.id = FEEDBACK_TOAST_HOST_ID;

      const shadow = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = `
        :host { all: initial; }
        .fg-toast {
          position: fixed;
          right: 16px;
          bottom: 58px;
          z-index: 2147483100;
          max-width: min(360px, calc(100vw - 32px));
          padding: 10px 14px;
          border-radius: 12px;
          background: rgba(20, 23, 33, 0.96);
          border: 1px solid rgba(34, 197, 94, 0.45);
          box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45);
          color: #f3f4f8;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .fg-toast-title {
          margin: 0 0 3px;
          font-size: 12px;
          font-weight: 650;
          color: #86efac;
        }
        .fg-toast-reason {
          margin: 0;
          font-size: 12px;
          line-height: 1.4;
          color: #cbd5e1;
        }
      `;

      const toast = document.createElement('div');
      toast.className = 'fg-toast';
      toast.setAttribute('role', 'status');

      const title = document.createElement('p');
      title.className = 'fg-toast-title';
      title.textContent = titleText;

      const reason = document.createElement('p');
      reason.className = 'fg-toast-reason';
      reason.textContent = reasonText || 'Aligned with your current study session.';

      toast.append(title, reason);
      shadow.append(style, toast);
      (document.body || document.documentElement).appendChild(host);

      allowToastTimerId = setTimeout(() => {
        removeAllowToast();
      }, 4200);
    });
  }

  function removeAnalysisDrawer() {
    pillAnalysisOpen = false;
    const existing = document.getElementById(ANALYSIS_DRAWER_HOST_ID);
    if (existing) existing.remove();
    drawerEls = null;
    if (statusEls?.analysisBtn) {
      statusEls.analysisBtn.setAttribute('aria-expanded', 'false');
    }
  }

  function renderAnalysisDrawer() {
    if (!pillAnalysisOpen || !isStudyModeActive()) {
      removeAnalysisDrawer();
      return;
    }

    let host = document.getElementById(ANALYSIS_DRAWER_HOST_ID);
    if (!host || !drawerEls) {
      host = document.createElement('div');
      host.id = ANALYSIS_DRAWER_HOST_ID;
      const shadow = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = `
        :host { all: initial; }
        .fg-drawer {
          position: fixed;
          right: 16px;
          bottom: 58px;
          z-index: 2147483200;
          width: min(380px, calc(100vw - 32px));
          max-height: min(440px, calc(100vh - 90px));
          overflow-y: auto;
          padding: 14px 16px;
          border-radius: 14px;
          background: #171923;
          border: 1px solid rgba(139, 124, 246, 0.42);
          box-shadow: 0 18px 42px rgba(0, 0, 0, 0.55);
          color: #f3f4f8;
          font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          display: flex;
          flex-direction: column;
          gap: 10px;
          box-sizing: border-box;
        }
        .fg-drawer-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .fg-drawer-title {
          margin: 0;
          font-size: 13px;
          font-weight: 650;
          color: #f8fafc;
        }
        .fg-drawer-close {
          appearance: none;
          border: 1px solid rgba(255, 255, 255, 0.16);
          background: rgba(255, 255, 255, 0.06);
          color: #e2e8f0;
          border-radius: 6px;
          min-width: 24px;
          min-height: 24px;
          cursor: pointer;
          font-size: 14px;
        }
        .fg-drawer-close:focus-visible {
          outline: 2px solid #a78bfa;
          outline-offset: 2px;
        }
        .fg-metrics-row { display: flex; flex-wrap: wrap; gap: 6px; }
        .fg-metric-chip {
          display: inline-flex;
          align-items: center;
          padding: 3px 8px;
          border-radius: 8px;
          font-size: 11px;
          font-weight: 600;
          background: rgba(255, 255, 255, 0.06);
          border: 1px solid rgba(255, 255, 255, 0.14);
          color: #e2e8f0;
        }
        .fg-metric-chip[data-tone="relevant"] {
          background: rgba(34, 197, 94, 0.16);
          border-color: rgba(34, 197, 94, 0.45);
          color: #bbf7d0;
        }
        .fg-metric-chip[data-tone="unrelated"] {
          background: rgba(239, 68, 68, 0.16);
          border-color: rgba(248, 113, 113, 0.45);
          color: #fecaca;
        }
        .fg-metric-chip[data-tone="partial"] {
          background: rgba(245, 158, 11, 0.16);
          border-color: rgba(245, 158, 11, 0.45);
          color: #fde68a;
        }
        .fg-analysis-body { display: flex; flex-direction: column; gap: 8px; font-size: 12px; color: #cbd5e1; }
        .fg-analysis-summary-text { margin: 0; color: #e2e8f0; line-height: 1.45; }
        .fg-section-group-label {
          margin: 2px 0 0;
          font-size: 11px;
          font-weight: 650;
          text-transform: uppercase;
          color: #94a3b8;
        }
        .fg-section-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 5px; }
        .fg-ts-btn {
          width: 100%;
          text-align: left;
          appearance: none;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          min-height: 30px;
          padding: 6px 9px;
          border-radius: 8px;
          border: 1px solid rgba(34, 197, 94, 0.42);
          background: rgba(34, 197, 94, 0.12);
          color: #dcfce7;
          font: inherit;
          font-size: 12px;
          cursor: pointer;
        }
        .fg-ts-btn:hover { background: rgba(34, 197, 94, 0.22); }
        .fg-ts-btn:focus-visible { outline: 2px solid #4ade80; outline-offset: 2px; }
        .fg-ts-action { font-size: 11px; color: #86efac; flex-shrink: 0; }
        .fg-section-static {
          padding: 5px 9px;
          border-radius: 8px;
          border: 1px solid rgba(248, 113, 113, 0.35);
          background: rgba(239, 68, 68, 0.1);
          color: #fecaca;
          font-size: 12px;
        }
        .fg-manual-box { display: flex; flex-direction: column; gap: 6px; }
        .fg-manual-label { font-size: 11px; font-weight: 600; color: #cbd5e1; }
        .fg-manual-textarea {
          width: 100%; min-height: 60px; padding: 7px; border-radius: 8px;
          border: 1px solid rgba(255, 255, 255, 0.18); background: #0f1118; color: #f8fafc;
          font: inherit; font-size: 12px; box-sizing: border-box;
        }
        .fg-manual-error { margin: 0; font-size: 11px; color: #fca5a5; }
        .fg-manual-error[hidden] { display: none; }
        .fg-btn {
          appearance: none; min-height: 32px; padding: 6px 12px; border-radius: 8px;
          border: 1px solid rgba(255, 255, 255, 0.16); background: #232736; color: #f3f4f6;
          font: inherit; font-size: 12px; font-weight: 600; cursor: pointer;
        }
      `;

      const panel = document.createElement('section');
      panel.className = 'fg-drawer';
      panel.setAttribute('aria-label', 'Transcript Analysis Inspector');

      const head = document.createElement('div');
      head.className = 'fg-drawer-head';
      const title = document.createElement('h3');
      title.className = 'fg-drawer-title';
      title.textContent = 'Transcript Analysis';
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'fg-drawer-close';
      closeBtn.setAttribute('aria-label', 'Close transcript analysis');
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', () => {
        removeAnalysisDrawer();
      });
      head.append(title, closeBtn);

      const metricsRow = document.createElement('div');
      metricsRow.className = 'fg-metrics-row';
      const body = document.createElement('div');
      body.className = 'fg-analysis-body';

      panel.append(head, metricsRow, body);
      shadow.append(style, panel);
      (document.body || document.documentElement).appendChild(host);
      drawerEls = { host, metricsRow, body };
    }

    populateMetricsBadges(
      drawerEls.metricsRow,
      gateState.transcriptAnalysis,
      gateState.transcriptStatus,
      gateState.decision,
      gateState.cached
    );
    populateTranscriptAnalysisBody(
      drawerEls.body,
      gateState.transcriptAnalysis,
      gateState.transcriptStatus,
      gateState.decision,
      {
        allowReviewApprove: false,
        showManualInput: gateState.transcriptStatus === 'TRANSCRIPT_UNAVAILABLE',
        contextId: 'drawer'
      }
    );

    const activeRoute = parseYouTubeRoute(window.location.href);
    const tfReport = gateState.topicFinderReport;
    if (tfReport?.videoId && tfReport.videoId === activeRoute.videoId && tfReport.result) {
      const tfLabel = document.createElement('p');
      tfLabel.className = 'fg-section-group-label';
      tfLabel.textContent = `AI Topic Finder · ${tfReport.result.relevance_score}/100 (${tfReport.result.recommendation})`;
      drawerEls.body.appendChild(tfLabel);

      const tfSections = Array.isArray(tfReport.result.relevant_sections)
        ? tfReport.result.relevant_sections
        : [];
      if (tfSections.length > 0 && tfReport.result.has_real_timestamps !== false) {
        const tfList = document.createElement('ul');
        tfList.className = 'fg-section-list';
        for (const sec of tfSections.slice(0, 8)) {
          const li = document.createElement('li');
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'fg-ts-btn';
          const rangeLabel = `${formatTimestampSeconds(sec.start_time)} – ${formatTimestampSeconds(sec.end_time)}`;
          const left = document.createElement('span');
          left.textContent = `${rangeLabel} | ${sec.topic} (${sec.depth || 'Found'})`;
          const right = document.createElement('span');
          right.className = 'fg-ts-action';
          right.textContent = 'Jump →';
          btn.append(left, right);
          btn.addEventListener('click', () => {
            void jumpToVideoTimestamp(sec.start_time, sec.topic, true);
          });
          li.appendChild(btn);
          tfList.appendChild(li);
        }
        drawerEls.body.appendChild(tfList);
      }
    }

    if (statusEls?.analysisBtn) {
      statusEls.analysisBtn.setAttribute('aria-expanded', 'true');
    }
  }

  function handleVideoSectionMonitor() {
    if (!isStudyModeActive() || gateState.decision !== 'allow') return;
    const analysis = gateState.transcriptAnalysis;
    if (
      !analysis ||
      !analysis.has_real_timestamps ||
      !Array.isArray(analysis.relevant_sections) ||
      analysis.relevant_sections.length === 0 ||
      !Array.isArray(analysis.irrelevant_sections) ||
      analysis.irrelevant_sections.length === 0
    ) {
      return;
    }

    const route = getEffectiveYouTubeRoute();
    const video = getActiveMainVideo(route.pageType, route.isMiniplayer);
    if (!video || isAdPlaying(video) || video.paused) return;

    const currentSec = video.currentTime;
    for (const sec of analysis.relevant_sections) {
      const key = `${gateState.activeVideoKey}:${sec.start_time}-${sec.end_time}`;
      if (
        !gateState.notifiedSectionEnds.has(key) &&
        currentSec >= sec.end_time &&
        currentSec <= sec.end_time + 3
      ) {
        gateState.notifiedSectionEnds.add(key);
        showAllowedFeedbackToast(
          `Finished relevant section "${sec.topic}" (${formatTimestampSeconds(sec.end_time)}).`,
          'Relevant section completed'
        );
        break;
      }
    }
  }

  function syncSectionEndMonitor(videoEl) {
    if (sectionMonitorVideoEl && sectionMonitorVideoEl !== videoEl) {
      sectionMonitorVideoEl.removeEventListener('timeupdate', handleVideoSectionMonitor);
      sectionMonitorVideoEl = null;
    }
    if (videoEl && videoEl !== sectionMonitorVideoEl) {
      sectionMonitorVideoEl = videoEl;
      sectionMonitorVideoEl.addEventListener('timeupdate', handleVideoSectionMonitor);
    }
  }

  function resetPlaybackGate(options = {}) {
    if (metadataRetryTimerId) {
      clearTimeout(metadataRetryTimerId);
      metadataRetryTimerId = null;
    }
    if (activeExtractionController) {
      activeExtractionController.abort();
      activeExtractionController = null;
    }

    const prevDecision = gateState.decision;

    gateState.navigationSeq += 1;
    gateState.activeVideoKey = null;
    gateState.activeVideoId = null;
    gateState.decision = 'none';
    gateState.checkingStage = 'captions';
    gateState.isFallback = false;
    gateState.reason = '';
    gateState.source = '';
    gateState.cached = false;
    gateState.detailsExpanded = false;
    gateState.transcriptStatus = 'NONE';
    gateState.transcriptAnalysis = null;
    gateState.approvedVideoKey = null;
    gateState.pendingRequestId = null;
    gateState.lastMetadata = null;
    if (options.clearTopicFinder !== false) {
      gateState.topicFinderReport = null;
    }
    gateState.notifiedSectionEnds.clear();
    removeAllowToast();
    removeAnalysisDrawer();
    removeGateOverlay();

    if (options.resumeIfGuarded && prevDecision === 'checking') {
      const route = getEffectiveYouTubeRoute();
      resumeVideoIfGuarded(getActiveMainVideo(route.pageType, route.isMiniplayer));
    } else {
      gateState.pausedByGuard = false;
    }
  }

  /**
   * Waits briefly for YouTube SPA metadata DOM to match the current route, then returns metadata.
   * Returns null if a newer navigation superseded this check.
   */
  async function waitForVideoMetadata(route, seq) {
    const maxAttempts = route.pageType === 'shorts'
      ? MAX_SHORTS_METADATA_ATTEMPTS
      : MAX_WATCH_METADATA_ATTEMPTS;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (seq !== gateState.navigationSeq) return null;

      const domSynced = isMetadataDomSynchronized(route);
      const metadata = extractVideoMetadata(route);

      if (domSynced && metadata.title) {
        return metadata;
      }

      await new Promise((resolve) => {
        metadataRetryTimerId = setTimeout(resolve, METADATA_RETRY_MS);
      });
      metadataRetryTimerId = null;
    }

    if (seq !== gateState.navigationSeq) return null;
    return extractVideoMetadata(route);
  }

  /**
   * Evaluates the current YouTube route. Deduplicates repeated events for the same
   * video visit while guaranteeing a previous video's approval cannot leak across transitions.
   */
  async function evaluateCurrentRoute({ forceReEvaluate = false, trigger = 'navigation' } = {}) {
    if (goBackFallbackTimerId) {
      clearTimeout(goBackFallbackTimerId);
      goBackFallbackTimerId = null;
    }

    const route = getEffectiveYouTubeRoute(pendingMediaEventVideoEl);
    lastSeenUrl = window.location.href;
    lastMiniplayerSignature = getMiniplayerSignature();
    ensureMiniplayerObserverAttached();

    // Browse pages (Home, Search, Subscriptions, Playlists) are never gated unless miniplayer is active.
    if (route.pageType === 'browse') {
      resetPlaybackGate({ resumeIfGuarded: false });

      const browseMetadata = extractVideoMetadata(route);
      const sig = `browse:${browseMetadata.url}:${browseMetadata.title}`;
      if (sig !== lastReportedBrowseSignature) {
        lastReportedBrowseSignature = sig;
        void sendRuntimeMessage({ type: 'VIDEO_DETECTED', payload: browseMetadata });
      }
      renderStudyModeIndicator();
      return;
    }

    const nextKey = getVideoKey(route);

    // If Study Mode is OFF, keep normal YouTube behavior and record passive video context only.
    if (!isStudyModeActive()) {
      const prevVid = gateState.activeVideoId;
      resetPlaybackGate({ resumeIfGuarded: false, clearTopicFinder: prevVid !== route.videoId });
      gateState.activeVideoId = route.videoId || null;
      gateState.activeVideoKey = nextKey;
      if (prevVid && route.videoId && prevVid !== route.videoId) {
        void sendRuntimeMessage({ type: 'CLEAR_TOPIC_FINDER_FOR_VIDEO', payload: { videoId: route.videoId } });
      }
      const passiveMetadata = extractVideoMetadata(route);
      if (passiveMetadata.title) {
        void sendRuntimeMessage({ type: 'VIDEO_DETECTED', payload: passiveMetadata });
      }
      return;
    }

    // Deduplicate repeated navigation events for the exact same active video visit.
    if (!forceReEvaluate && nextKey === gateState.activeVideoKey && gateState.decision !== 'none') {
      enforceGateOnPlayback();
      return;
    }

    if (gateState.activeVideoId && route.videoId && gateState.activeVideoId !== route.videoId) {
      gateState.topicFinderReport = null;
      void sendRuntimeMessage({ type: 'CLEAR_TOPIC_FINDER_FOR_VIDEO', payload: { videoId: route.videoId } });
    }

    if (activeExtractionController) {
      activeExtractionController.abort();
      activeExtractionController = null;
    }

    // Transitioning to a new video: invalidate any prior video's approval and state.
    gateState.navigationSeq += 1;
    const seq = gateState.navigationSeq;
    const requestId = `${seq}-${Date.now()}`;
    const extractionController = new AbortController();
    activeExtractionController = extractionController;

    gateState.activeVideoKey = nextKey;
    gateState.activeVideoId = route.videoId;
    gateState.approvedVideoKey = null;
    gateState.decision = 'checking';
    gateState.checkingStage = 'captions';
    gateState.isFallback = false;
    gateState.reason = '';
    gateState.source = '';
    gateState.cached = false;
    gateState.detailsExpanded = false;
    gateState.transcriptStatus = 'CHECKING';
    gateState.transcriptAnalysis = null;
    gateState.pendingRequestId = requestId;
    gateState.pausedByGuard = false;
    gateState.lastMetadata = null;
    gateState.notifiedSectionEnds.clear();
    removeAllowToast();
    removeAnalysisDrawer();

    console.info(`[FocusGuard] Gating video (${trigger}):`, nextKey);

    const activeVideo = getActiveMainVideo(route.pageType);
    ensureAdObserverAttached(activeVideo);
    pauseVideoSafely(activeVideo);
    renderPlaybackGateOverlay();

    const metadata = await waitForVideoMetadata(route, seq);
    if (!metadata || seq !== gateState.navigationSeq || gateState.activeVideoKey !== nextKey) {
      return;
    }

    gateState.lastMetadata = metadata;
    if (gateState.decision === 'checking') {
      renderPlaybackGateOverlay();
    }

    // Extract available YouTube captions with preserved timestamps cleanly before AI evaluation.
    const transcriptResult = await extractYouTubeTranscript(
      route,
      getActiveMainVideo(route.pageType),
      seq,
      extractionController.signal
    );
    if (activeExtractionController === extractionController) {
      activeExtractionController = null;
    }

    if (
      transcriptResult?.status === 'ABORTED' ||
      seq !== gateState.navigationSeq ||
      gateState.pendingRequestId !== requestId ||
      gateState.activeVideoKey !== nextKey ||
      !isStudyModeActive()
    ) {
      return;
    }

    gateState.checkingStage = 'ai';
    if (gateState.decision === 'checking') {
      renderPlaybackGateOverlay();
    }

    const response = await requestVideoClassification(requestId, metadata, transcriptResult);

    // Guard against stale async responses after rapid navigation or Study Mode toggle-off.
    if (
      seq !== gateState.navigationSeq ||
      gateState.pendingRequestId !== requestId ||
      gateState.activeVideoKey !== nextKey ||
      !isStudyModeActive()
    ) {
      return;
    }

    applyClassificationOutcome(response, route, nextKey);
  }

  function applyClassificationOutcome(response, route, expectedKey) {
    if (!response || !response.ok) {
      console.warn('[FocusGuard] Classification failed:', response?.error);
      gateState.decision = 'error';
      gateState.isFallback = true;
      gateState.reason = response?.error || 'Could not verify this video right now.';
      gateState.transcriptStatus = response?.transcriptStatus || 'ERROR';
      gateState.transcriptAnalysis = response?.transcriptAnalysis || null;
      pauseVideoSafely(getActiveMainVideo(route.pageType, route.isMiniplayer));
      renderPlaybackGateOverlay();
      return;
    }

    const outcome = response.outcome;
    gateState.isFallback = Boolean(response.fallback);
    gateState.reason = response.reason || '';
    gateState.source = response.source || '';
    gateState.provider = response.provider || currentState.aiProvider || 'gemini';
    gateState.model = response.model || '';
    gateState.providerErrorCode = response.providerErrorCode || '';
    gateState.cached = Boolean(response.cached);
    gateState.transcriptStatus =
      response.transcriptStatus ||
      response.transcriptAnalysis?.status ||
      'TRANSCRIPT_UNAVAILABLE';
    gateState.transcriptAnalysis = response.transcriptAnalysis || null;

    const currentVideoEl = getActiveMainVideo(route.pageType, route.isMiniplayer);
    syncSectionEndMonitor(currentVideoEl);

    if (outcome === 'ALLOW') {
      gateState.decision = 'allow';
      gateState.approvedVideoKey = expectedKey;
      removeGateOverlay();
      renderStudyModeIndicator();
      const scoreText =
        gateState.transcriptAnalysis?.status === 'ANALYZED'
          ? ` (${gateState.transcriptAnalysis.relevance_score}% relevant)`
          : '';
      showAllowedFeedbackToast(`${gateState.reason}${scoreText}`);
      resumeVideoIfGuarded(currentVideoEl);
      return;
    }

    if (outcome === 'BLOCK') {
      gateState.decision = 'block';
      gateState.approvedVideoKey = null;
      pauseVideoSafely(currentVideoEl);
      renderPlaybackGateOverlay();
      return;
    }

    // REVIEW (default safe fallback for partially relevant / uncaptioned / ambiguous videos)
    gateState.decision = 'review';
    gateState.approvedVideoKey = null;
    pauseVideoSafely(currentVideoEl);
    renderPlaybackGateOverlay();
  }

  /* ------------------------------------------------------------------------ */
  /* Non-intrusive Corner Study Mode Status Pill (Shadow DOM)                 */
  /* ------------------------------------------------------------------------ */

  function formatRemainingTime(endsAt) {
    if (!endsAt) return '00:00';
    const remainingMs = Math.max(0, endsAt - Date.now());
    const totalSeconds = Math.ceil(remainingMs / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  function ensureIndicatorMounted() {
    let host = document.getElementById(STATUS_HOST_ID);
    if (host && statusEls) {
      return statusEls;
    }

    host = document.createElement('div');
    host.id = STATUS_HOST_ID;

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host {
        all: initial;
      }
      .fg-pill {
        position: fixed;
        right: 16px;
        bottom: 16px;
        z-index: 2147483000;
        display: flex;
        align-items: center;
        gap: 10px;
        max-width: min(360px, calc(100vw - 32px));
        padding: 8px 12px;
        border-radius: 999px;
        background: rgba(20, 22, 30, 0.94);
        border: 1px solid rgba(139, 124, 246, 0.42);
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
        backdrop-filter: blur(10px);
        color: #f3f4f8;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 12px;
        line-height: 1.3;
        letter-spacing: 0.01em;
      }
      .fg-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
        background: linear-gradient(135deg, #8b7cf6, #4d8df7);
        box-shadow: 0 0 0 3px rgba(139, 124, 246, 0.22);
      }
      .fg-text {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .fg-brand {
        font-weight: 600;
        color: #d7d0ff;
        flex-shrink: 0;
      }
      .fg-topic {
        color: #cbd5e1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .fg-timer {
        font-variant-numeric: tabular-nums;
        font-weight: 600;
        color: #93c5fd;
        flex-shrink: 0;
      }
      .fg-dismiss {
        appearance: none;
        border: none;
        background: transparent;
        color: #94a3b8;
        cursor: pointer;
        padding: 2px 4px;
        border-radius: 6px;
        font-size: 14px;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .fg-analysis-pill-btn {
        appearance: none;
        border: 1px solid rgba(139, 124, 246, 0.45);
        background: rgba(139, 124, 246, 0.16);
        color: #e9d5ff;
        border-radius: 999px;
        padding: 3px 9px;
        font: inherit;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        flex-shrink: 0;
      }
      .fg-analysis-pill-btn[hidden] {
        display: none;
      }
      .fg-analysis-pill-btn:hover {
        background: rgba(139, 124, 246, 0.28);
      }
      .fg-analysis-pill-btn:focus-visible {
        outline: 2px solid #9d8cff;
        outline-offset: 2px;
      }
      .fg-dismiss:hover {
        color: #ffffff;
        background: rgba(255, 255, 255, 0.1);
      }
      .fg-dismiss:focus-visible {
        outline: 2px solid #9d8cff;
        outline-offset: 1px;
      }
    `;

    const pill = document.createElement('aside');
    pill.className = 'fg-pill';
    pill.setAttribute('aria-label', 'FocusGuard Study Mode active');

    const dot = document.createElement('span');
    dot.className = 'fg-dot';
    dot.setAttribute('aria-hidden', 'true');

    const textWrap = document.createElement('div');
    textWrap.className = 'fg-text';

    const brand = document.createElement('span');
    brand.className = 'fg-brand';
    brand.textContent = 'FocusGuard';

    const topicSpan = document.createElement('span');
    topicSpan.className = 'fg-topic';

    const timerSpan = document.createElement('span');
    timerSpan.className = 'fg-timer';

    textWrap.append(brand, topicSpan, timerSpan);

    const analysisBtn = document.createElement('button');
    analysisBtn.type = 'button';
    analysisBtn.className = 'fg-analysis-pill-btn';
    analysisBtn.textContent = 'Analysis';
    analysisBtn.setAttribute('aria-expanded', 'false');
    analysisBtn.hidden = true;
    analysisBtn.addEventListener('click', () => {
      pillAnalysisOpen = !pillAnalysisOpen;
      renderAnalysisDrawer();
    });

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'fg-dismiss';
    dismissBtn.setAttribute('aria-label', 'Hide FocusGuard status pill');
    dismissBtn.textContent = '×';
    dismissBtn.addEventListener('click', () => {
      pillDismissedForPage = true;
      removeAnalysisDrawer();
      removeIndicator();
    });

    pill.append(dot, textWrap, analysisBtn, dismissBtn);
    shadow.append(style, pill);

    const targetParent = document.body || document.documentElement;
    targetParent.appendChild(host);

    statusEls = { host, topicSpan, timerSpan, analysisBtn };
    return statusEls;
  }

  function removeIndicator() {
    if (countdownIntervalId) {
      clearInterval(countdownIntervalId);
      countdownIntervalId = null;
    }
    const existing = document.getElementById(STATUS_HOST_ID);
    if (existing) {
      existing.remove();
    }
    statusEls = null;
  }

  function renderStudyModeIndicator() {
    const gateVisible = ['checking', 'block', 'review', 'error'].includes(gateState.decision);

    if (!isStudyModeActive() || pillDismissedForPage || gateVisible) {
      if (gateVisible) removeAnalysisDrawer();
      removeIndicator();
      return;
    }

    requestAnimationFrame(() => {
      if (!isStudyModeActive() || pillDismissedForPage) return;
      const els = ensureIndicatorMounted();
      const providerPrefix = currentState.aiProvider === 'ollama' ? 'LOCAL AI · ' : '';
      const topicText = currentState.studyTopic ? `· ${providerPrefix}${currentState.studyTopic}` : `· ${providerPrefix}Study Mode`;
      els.topicSpan.textContent = topicText;
      els.timerSpan.textContent = formatRemainingTime(currentState.sessionEndsAt);

      const route = getEffectiveYouTubeRoute();
      const onVideoRoute = route.pageType !== 'browse';
      if (onVideoRoute && (gateState.transcriptAnalysis || gateState.transcriptStatus !== 'NONE')) {
        const score = gateState.transcriptAnalysis?.status === 'ANALYZED'
          ? ` (${Number(gateState.transcriptAnalysis.relevance_score) || 0}%)`
          : '';
        els.analysisBtn.textContent = `Analysis${score}`;
        els.analysisBtn.hidden = false;
        els.analysisBtn.setAttribute('aria-expanded', pillAnalysisOpen ? 'true' : 'false');
      } else {
        els.analysisBtn.hidden = true;
      }

      if (pillAnalysisOpen) {
        renderAnalysisDrawer();
      }
    });

    if (!countdownIntervalId) {
      countdownIntervalId = setInterval(() => {
        if (!isStudyModeActive() || !currentState.sessionEndsAt) {
          removeIndicator();
          return;
        }
        if (Date.now() >= currentState.sessionEndsAt) {
          void sendRuntimeMessage({ type: 'GET_STATE' });
          return;
        }
        if (statusEls) {
          statusEls.timerSpan.textContent = formatRemainingTime(currentState.sessionEndsAt);
        }
      }, 1000);
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Study Mode State Synchronization                                         */
  /* ------------------------------------------------------------------------ */

  function ensureMiniplayerObserverAttached() {
    const miniEl = document.querySelector('ytd-miniplayer');
    if (!miniEl) {
      if (miniplayerObserver) {
        miniplayerObserver.disconnect();
        miniplayerObserver = null;
      }
      observedMiniplayerEl = null;
      return;
    }

    if (observedMiniplayerEl === miniEl && miniplayerObserver) return;
    if (miniplayerObserver) {
      miniplayerObserver.disconnect();
    }

    observedMiniplayerEl = miniEl;
    miniplayerObserver = new MutationObserver(() => {
      if (!isStudyModeActive()) return;
      const miniSig = getMiniplayerSignature();
      if (miniSig !== lastMiniplayerSignature) {
        lastMiniplayerSignature = miniSig;
        void evaluateCurrentRoute({ trigger: 'miniplayer-observer' });
      }
    });
    miniplayerObserver.observe(miniEl, {
      attributes: true,
      attributeFilter: ['active', 'hidden', 'video-id', 'style'],
      childList: true,
      subtree: true
    });
  }

  function syncRouteWatcher() {
    if (isStudyModeActive()) {
      ensureMiniplayerObserverAttached();
    } else if (miniplayerObserver) {
      miniplayerObserver.disconnect();
      miniplayerObserver = null;
      observedMiniplayerEl = null;
    }

    if (isStudyModeActive() && !routeWatchIntervalId) {
      // Lightweight fallback check catches silent Shorts swipes, autoplay transitions, and miniplayer opens.
      routeWatchIntervalId = setInterval(() => {
        ensureMiniplayerObserverAttached();
        const miniSig = getMiniplayerSignature();
        if (window.location.href !== lastSeenUrl || miniSig !== lastMiniplayerSignature) {
          lastSeenUrl = window.location.href;
          lastMiniplayerSignature = miniSig;
          void evaluateCurrentRoute({ trigger: 'url-watcher' });
        }
      }, 500);
    } else if (!isStudyModeActive() && routeWatchIntervalId) {
      clearInterval(routeWatchIntervalId);
      routeWatchIntervalId = null;
    }
  }

  function applyState(nextState) {
    if (!nextState || typeof nextState !== 'object') return;

    const wasActive = isStudyModeActive();
    const prevTopic = currentState.studyTopic;
    const prevThresholds = JSON.stringify(currentState.transcriptThresholds || {});
    const prevProviderKey = `${currentState.aiProvider}:${JSON.stringify(currentState.ollamaConfig || {})}`;
    currentState = { ...currentState, ...nextState };
    const nowActive = isStudyModeActive();
    const nextThresholds = JSON.stringify(currentState.transcriptThresholds || {});
    const nextProviderKey = `${currentState.aiProvider}:${JSON.stringify(currentState.ollamaConfig || {})}`;

    syncRouteWatcher();

    if (!wasActive && nowActive) {
      pillDismissedForPage = false;
      void evaluateCurrentRoute({ forceReEvaluate: true, trigger: 'study-mode-enabled' });
    } else if (wasActive && !nowActive) {
      resetPlaybackGate({ resumeIfGuarded: true });
      renderStudyModeIndicator();
    } else if (
      nowActive &&
      (prevTopic !== currentState.studyTopic ||
        prevThresholds !== nextThresholds ||
        prevProviderKey !== nextProviderKey)
    ) {
      void evaluateCurrentRoute({ forceReEvaluate: true, trigger: 'settings-changed' });
    } else {
      renderStudyModeIndicator();
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Multi-Signal SPA & Media Event Listeners                                 */
  /* ------------------------------------------------------------------------ */

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;

    if (message.type === 'STUDY_STATE_UPDATED') {
      applyState(message.state);
      return false;
    } else if (message.type === 'YOUTUBE_NAVIGATION') {
      if (message.state) {
        applyState(message.state);
      }
      void evaluateCurrentRoute({ trigger: 'webNavigation' });
      return false;
    } else if (message.type === 'GET_PAGE_VIDEO_INFO') {
      const route = parseYouTubeRoute(window.location.href);
      const videoMeta = extractVideoMetadata(route);
      if (typeof sendResponse === 'function') {
        sendResponse({ ok: true, video: videoMeta });
      }
      return false;
    } else if (message.type === 'TOPIC_FINDER_UPDATED') {
      const route = parseYouTubeRoute(window.location.href);
      if (
        route.pageType !== 'browse' &&
        message.videoId &&
        route.videoId === message.videoId &&
        message.latestTopicFinder?.result
      ) {
        gateState.topicFinderReport = message.latestTopicFinder;
        if (drawerEls) {
          renderAnalysisDrawer();
        }
      }
      return false;
    } else if (message.type === 'TRANSCRIPT_ANALYSIS_UPDATED') {
      const route = parseYouTubeRoute(window.location.href);
      if (
        route.pageType !== 'browse' &&
        message.videoId &&
        route.videoId === message.videoId &&
        message.result &&
        isStudyModeActive()
      ) {
        applyClassificationOutcome({ ok: true, ...message.result }, route, getVideoKey(route));
      }
      return false;
    } else if (message.type === 'SEEK_VIDEO_TIMESTAMP') {
      const route = parseYouTubeRoute(window.location.href);
      const reply = typeof sendResponse === 'function' ? sendResponse : () => {};
      if (route.pageType !== 'browse' && (!message.videoId || route.videoId === message.videoId)) {
        void (async () => {
          const outcome = await jumpToVideoTimestamp(message.startSeconds, message.topic, true);
          reply(outcome);
        })();
        return typeof sendResponse === 'function';
      }
      reply({
        ok: false,
        error: 'The analyzed video is not currently open in this tab.'
      });
      return false;
    }
    return false;
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[STORAGE_KEY]?.newValue) return;
    applyState(changes[STORAGE_KEY].newValue);
  });

  document.addEventListener('yt-navigate-start', () => {
    if (!isStudyModeActive()) return;
    // If navigating away from an already-approved video, clear prior approval immediately.
    const route = parseYouTubeRoute(window.location.href);
    const key = getVideoKey(route);
    if (key !== gateState.activeVideoKey) {
      gateState.approvedVideoKey = null;
    }
  });

  document.addEventListener('yt-navigate-finish', () => {
    void evaluateCurrentRoute({ trigger: 'yt-navigate-finish' });
  });

  document.addEventListener('yt-page-data-updated', () => {
    void evaluateCurrentRoute({ trigger: 'yt-page-data-updated' });
  });

  window.addEventListener('popstate', () => {
    void evaluateCurrentRoute({ trigger: 'popstate' });
  });

  // Capture-phase media listeners intercept playback immediately across watch, Shorts,
  // autoplay, playlists, and new tabs before video continues playing.
  function handleMediaCaptureEvent(event) {
    if (!isStudyModeActive()) return;
    const target = event.target;
    if (!(target instanceof HTMLVideoElement) || isPreviewVideo(target)) return;

    if (window.location.href !== lastSeenUrl) {
      lastSeenUrl = window.location.href;
      void evaluateCurrentRoute({ trigger: `media-${event.type}` });
      return;
    }

    pendingMediaEventVideoEl = target;
    const clearPendingMediaEl = () => {
      if (pendingMediaEventVideoEl === target) {
        pendingMediaEventVideoEl = null;
      }
    };
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(clearPendingMediaEl);
    } else {
      setTimeout(clearPendingMediaEl, 0);
    }

    const route = getEffectiveYouTubeRoute(target);
    if (route.pageType === 'browse') return;

    const currentKey = getVideoKey(route);
    if (currentKey !== gateState.activeVideoKey) {
      void evaluateCurrentRoute({ trigger: `media-key-change-${event.type}` });
      return;
    }

    if (isAdPlaying(target)) {
      ensureAdObserverAttached(target);
      updateGateOverlayVisibilityForAd(true);
      return;
    }

    if (gateState.approvedVideoKey === currentKey || gateState.decision === 'allow') {
      return;
    }

    if (gateState.decision === 'none') {
      void evaluateCurrentRoute({ trigger: `media-unclassified-${event.type}` });
      return;
    }

    pauseVideoSafely(target);
    renderPlaybackGateOverlay();
  }

  document.addEventListener('play', handleMediaCaptureEvent, true);
  document.addEventListener('playing', handleMediaCaptureEvent, true);
  document.addEventListener('loadedmetadata', handleMediaCaptureEvent, true);

  // Observe <head> (<title> updates) as a low-overhead SPA navigation detector.
  if (document.head) {
    headTitleObserver = new MutationObserver(() => {
      if (!isStudyModeActive()) return;
      const miniSig = getMiniplayerSignature();
      if (window.location.href !== lastSeenUrl || miniSig !== lastMiniplayerSignature) {
        lastSeenUrl = window.location.href;
        lastMiniplayerSignature = miniSig;
        void evaluateCurrentRoute({ trigger: 'head-title-observer' });
      }
    });
    headTitleObserver.observe(document.head, { childList: true, subtree: true });
  }

  // Hydrate initial state from chrome.storage.local + background worker handshake.
  (async () => {
    try {
      const stored = await chrome.storage.local.get(STORAGE_KEY);
      if (stored[STORAGE_KEY]) {
        applyState(stored[STORAGE_KEY]);
      }
    } catch (_err) {
      // Fallback to CONTENT_READY below.
    }

    const response = await sendRuntimeMessage({ type: 'CONTENT_READY' });
    if (response?.ok && response.state) {
      applyState(response.state);
    }

    await evaluateCurrentRoute({ trigger: 'initial-load' });
  })();
})();
