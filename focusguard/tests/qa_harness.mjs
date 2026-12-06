/**
 * Shared MV3 Test Harness for FocusGuard QA Suites
 * Simulates Chrome MV3 Service Worker restarts, multi-tab YouTube DOM instances,
 * Shadow DOM UI overlays, HTML5 <video> media gating, and Storage error injection.
 */

import fs from 'node:fs';
import vm from 'node:vm';

export const BACKGROUND_PATH = '/Users/sharath/Projects/global-hackathon-/focusguard/extension/background.js';
export const CONTENT_PATH = '/Users/sharath/Projects/global-hackathon-/focusguard/extension/content.js';
export const POPUP_HTML_PATH = '/Users/sharath/Projects/global-hackathon-/focusguard/extension/popup.html';
export const POPUP_JS_PATH = '/Users/sharath/Projects/global-hackathon-/focusguard/extension/popup.js';

export function createDomNode(tag = 'div', ownerDoc = null) {
  const listeners = new Map();
  const attributes = new Map();
  const classes = new Set();
  let shadowRoot = null;

  const node = {
    tagName: String(tag).toUpperCase(),
    id: '',
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    get className() {
      return Array.from(classes).join(' ');
    },
    set className(val) {
      classes.clear();
      String(val || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
    },
    classList: {
      add(...items) { items.forEach((i) => classes.add(i)); },
      remove(...items) { items.forEach((i) => classes.delete(i)); },
      toggle(item, force) {
        if (force === true) classes.add(item);
        else if (force === false) classes.delete(item);
        else if (classes.has(item)) classes.delete(item);
        else classes.add(item);
      },
      contains(item) { return classes.has(item); }
    },
    setAttribute(k, v) {
      attributes.set(k, String(v));
      if (k === 'id') this.id = String(v);
    },
    getAttribute(k) {
      if (k === 'id' && this.id) return this.id;
      return attributes.has(k) ? attributes.get(k) : null;
    },
    hasAttribute(k) {
      return attributes.has(k);
    },
    removeAttribute(k) { attributes.delete(k); },
    append(...items) {
      for (const item of items) {
        if (item && typeof item === 'object') {
          item.parentNode = this;
          this.children.push(item);
        }
      }
    },
    appendChild(child) {
      if (child && typeof child === 'object') {
        child.parentNode = this;
        this.children.push(child);
      }
      return child;
    },
    replaceChildren(...items) {
      this.children = [];
      this.append(...items);
    },
    remove() {
      if (this.parentNode && Array.isArray(this.parentNode.children)) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx !== -1) this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
    },
    contains(other) {
      if (other === this) return true;
      return this.children.some((c) => typeof c.contains === 'function' && c.contains(other));
    },
    focus() {},
    blur() {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners.has(type)) return;
      listeners.set(type, listeners.get(type).filter((f) => f !== fn));
    },
    dispatchEvent(evt) {
      const eventObj = typeof evt === 'string' ? { type: evt, target: this } : { target: this, ...evt };
      eventObj.preventDefault = eventObj.preventDefault || (() => {});
      for (const fn of listeners.get(eventObj.type) || []) {
        fn(eventObj);
      }
      return true;
    },
    click() {
      this.dispatchEvent('click');
    },
    attachShadow() {
      shadowRoot = createDomNode('#shadow-root', ownerDoc);
      this.shadowRoot = shadowRoot;
      return shadowRoot;
    },
    get shadowRoot() { return shadowRoot; },
    set shadowRoot(val) { shadowRoot = val; },
    querySelector(sel) {
      return findNode(this, sel, false);
    },
    querySelectorAll(sel) {
      return findNode(this, sel, true);
    },
    closest() { return null; },
    getBoundingClientRect() {
      return { left: 0, top: 80, width: 800, height: 450, right: 800, bottom: 530 };
    }
  };
  return node;
}

function matchesSimpleSelector(node, sel) {
  if (!node || typeof node !== 'object') return false;
  const clean = sel.trim();
  if (clean.startsWith('#')) {
    return node.id === clean.slice(1);
  }
  if (clean.startsWith('.')) {
    return Boolean(node.classList?.contains(clean.slice(1)));
  }
  if (clean.includes('.')) {
    const [tag, cls] = clean.split('.');
    return (!tag || node.tagName === tag.toUpperCase()) && Boolean(node.classList?.contains(cls));
  }
  return node.tagName === clean.toUpperCase();
}

function findNode(root, sel, all) {
  const parts = String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
  const matches = [];
  function walk(node) {
    for (const child of node.children || []) {
      if (parts.some((p) => matchesSimpleSelector(child, p))) {
        matches.push(child);
        if (!all) return true;
      }
      if (walk(child) && !all) return true;
    }
    if (node.shadowRoot) {
      if (walk(node.shadowRoot) && !all) return true;
    }
    return false;
  }
  walk(root);
  return all ? matches : (matches[0] || null);
}

/**
 * Shared persistent browser simulation across SW restarts and multiple YouTube tabs.
 */
export function createBrowserSimulation({ fetchImpl }) {
  const localStore = {};
  const sessionStore = {};
  const alarms = new Map();
  const storageOnChanged = [];
  const registeredTabs = new Map();
  let storageFault = null;
  let nowOffsetMs = 0;
  const realDateNow = Date.now.bind(Date);

  class MockDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(realDateNow() + nowOffsetMs);
      else super(...args);
    }
    static now() {
      return realDateNow() + nowOffsetMs;
    }
  }

  let swInstance = null;

  function bootServiceWorker({ preserveSession = true } = {}) {
    if (!preserveSession) {
      for (const k of Object.keys(sessionStore)) delete sessionStore[k];
    }

    const messageListeners = [];
    const installedListeners = [];
    const startupListeners = [];
    const alarmListeners = [];
    const webNavHistoryListeners = [];
    const webNavCompletedListeners = [];
    const badgeState = { text: '', color: '' };

    const chrome = {
      runtime: {
        id: 'focusguard-test-ext',
        onMessage: { addListener(fn) { messageListeners.push(fn); } },
        onInstalled: { addListener(fn) { installedListeners.push(fn); } },
        onStartup: { addListener(fn) { startupListeners.push(fn); } }
      },
      storage: {
        local: {
          async get(keys) {
            if (storageFault?.getError) throw new Error(storageFault.getError);
            if (Array.isArray(keys)) {
              const out = {};
              for (const k of keys) out[k] = localStore[k];
              return out;
            }
            if (typeof keys === 'string') return { [keys]: localStore[keys] };
            return { ...localStore };
          },
          async set(obj) {
            if (storageFault?.setError) throw new Error(storageFault.setError);
            const changes = {};
            for (const [k, v] of Object.entries(obj)) {
              changes[k] = { oldValue: localStore[k], newValue: v };
              localStore[k] = structuredClone(v);
            }
            for (const fn of storageOnChanged) fn(changes, 'local');
            for (const tab of registeredTabs.values()) tab.notifyStorage(changes, 'local');
          }
        },
        session: {
          async get(keys) {
            if (typeof keys === 'string') return { [keys]: sessionStore[keys] };
            return { ...sessionStore };
          },
          async set(obj) {
            for (const [k, v] of Object.entries(obj)) {
              sessionStore[k] = structuredClone(v);
            }
          }
        },
        onChanged: { addListener(fn) { storageOnChanged.push(fn); } }
      },
      alarms: {
        async create(name, info) { alarms.set(name, { name, scheduledTime: info?.when }); },
        async clear(name) { alarms.delete(name); },
        async get(name) { return alarms.get(name) || null; },
        onAlarm: { addListener(fn) { alarmListeners.push(fn); } }
      },
      action: {
        async setBadgeText({ text }) { badgeState.text = text; },
        async setBadgeBackgroundColor({ color }) { badgeState.color = color; },
        async setBadgeTextColor() {}
      },
      tabs: {
        async query(filter = {}) {
          const all = Array.from(registeredTabs.values()).map((t) => ({
            id: t.tabId,
            url: t.getUrl(),
            active: t.active
          }));
          if (filter.active) return all.filter((t) => t.active);
          return all;
        },
        async sendMessage(tabId, msg) {
          const tab = registeredTabs.get(tabId);
          if (!tab) throw new Error('Tab missing');
          return await tab.receiveMessage(msg);
        }
      },
      scripting: {
        async executeScript() {}
      },
      webNavigation: {
        onHistoryStateUpdated: { addListener(fn) { webNavHistoryListeners.push(fn); } },
        onCompleted: { addListener(fn) { webNavCompletedListeners.push(fn); } }
      }
    };

    const ctx = {
      chrome,
      fetch: fetchImpl,
      console: { info() {}, warn() {}, error() {}, log() {} },
      setTimeout,
      clearTimeout,
      AbortController,
      Date: MockDate,
      Math,
      URL,
      JSON,
      Promise
    };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(BACKGROUND_PATH, 'utf8'), ctx);

    swInstance = {
      chrome,
      badgeState,
      async dispatch(msg, sender = { tab: { id: 1 } }) {
        return await new Promise((resolve) => {
          for (const fn of messageListeners) {
            if (fn(msg, sender, resolve)) return;
          }
          resolve(null);
        });
      },
      async triggerInstalled() {
        for (const fn of installedListeners) await fn({ reason: 'install' });
      },
      async triggerStartup() {
        for (const fn of startupListeners) await fn();
      },
      async triggerAlarm(name) {
        for (const fn of alarmListeners) await fn({ name });
      },
      async triggerWebNav(type, details) {
        const list = type === 'history' ? webNavHistoryListeners : webNavCompletedListeners;
        for (const fn of list) await fn(details);
      }
    };
    return swInstance;
  }

  function mountYouTubeTab({ tabId, initialUrl, title = '', channel = '', description = '', durationSeconds = 600, active = true }) {
    let currentUrl = initialUrl;
    let videoTitle = title;
    let videoChannel = channel;
    let videoDesc = description;
    let videoDuration = durationSeconds;
    let adShowing = false;
    let miniActive = false;
    let miniHidden = true;
    let miniVideoId = '';
    let miniTitle = '';
    let miniChannel = '';
    let miniUrl = '';
    const historyStack = [initialUrl];
    let historyIdx = 0;

    const docListeners = {};
    const winListeners = {};
    const runtimeListeners = [];
    const tabStorageListeners = [];
    const intervals = new Set();
    const timeouts = new Set();
    const registeredMutationObservers = [];

    const doc = createDomNode('document');
    const body = createDomNode('body', doc);
    const head = createDomNode('head', doc);
    doc.append(head, body);
    doc.body = body;
    doc.head = head;
    doc.documentElement = createDomNode('html', doc);
    doc.hidden = false;
    Object.defineProperty(doc, 'title', {
      get() { return videoTitle ? `${videoTitle} - YouTube` : 'YouTube'; }
    });

    class MockHTMLVideoElement {}
    const fakePlayer = createDomNode('div', doc);
    fakePlayer.id = 'movie_player';
    fakePlayer.classList = {
      contains(cls) { return adShowing && (cls === 'ad-showing' || cls === 'ad-interrupting'); },
      add() {},
      remove() {},
      toggle() {}
    };

    const fakeVideo = {
      paused: false,
      currentTime: 0,
      playCount: 0,
      pauseCount: 0,
      get duration() { return videoDuration; },
      readyState: 4,
      play() {
        this.playCount += 1;
        this.paused = false;
        return Promise.resolve();
      },
      pause() {
        this.pauseCount += 1;
        this.paused = true;
      },
      addEventListener() {},
      removeEventListener() {},
      closest(sel) {
        if (sel && sel.includes('movie_player')) return fakePlayer;
        return null;
      },
      getBoundingClientRect() {
        return { left: 0, top: 80, width: 800, height: 450, right: 800, bottom: 530 };
      },
      matches() { return true; }
    };
    Object.setPrototypeOf(fakeVideo, MockHTMLVideoElement.prototype);
    fakePlayer.querySelector = (sel) => (sel && sel.includes('video') ? fakeVideo : null);

    const miniPlayerNode = createDomNode('ytd-miniplayer', doc);
    miniPlayerNode.setAttribute('hidden', '');
    const miniPlayerBox = createDomNode('div', doc);
    miniPlayerBox.className = 'html5-video-player';
    miniPlayerBox.getBoundingClientRect = () => ({ left: 860, top: 475, width: 400, height: 225, right: 1260, bottom: 700 });
    miniPlayerNode.getBoundingClientRect = () => ({ left: 860, top: 475, width: 400, height: 225, right: 1260, bottom: 700 });

    const miniVideo = {
      paused: true,
      ended: false,
      currentTime: 0,
      playCount: 0,
      pauseCount: 0,
      duration: 240,
      readyState: 4,
      getAttribute(k) { return k === 'aria-label' ? miniTitle : null; },
      play() {
        this.playCount += 1;
        this.paused = false;
        return Promise.resolve();
      },
      pause() {
        this.pauseCount += 1;
        this.paused = true;
      },
      addEventListener() {},
      removeEventListener() {},
      closest(sel) {
        if (!sel) return null;
        if (sel.includes('ytd-miniplayer')) return miniPlayerNode;
        if (sel.includes('html5-video-player')) return miniPlayerBox;
        return null;
      },
      getBoundingClientRect() {
        return { left: 860, top: 475, width: 400, height: 225, right: 1260, bottom: 700 };
      },
      matches() { return true; }
    };
    Object.setPrototypeOf(miniVideo, MockHTMLVideoElement.prototype);

    const notifyMiniplayerObservers = () => {
      for (const obs of registeredMutationObservers) {
        if (obs.target === miniPlayerNode && typeof obs.cb === 'function') {
          obs.cb([]);
        }
      }
    };

    const miniCloseBtn = createDomNode('button', doc);
    miniCloseBtn.className = 'ytp-miniplayer-close-button';
    miniCloseBtn.addEventListener('click', () => {
      miniActive = false;
      miniHidden = true;
      miniPlayerNode.removeAttribute('active');
      miniPlayerNode.setAttribute('hidden', '');
      miniVideo.pause();
      notifyMiniplayerObservers();
    });

    const miniTitleEl = createDomNode('span', doc);
    miniTitleEl.className = 'miniplayer-title';
    const miniChannelEl = createDomNode('span', doc);
    miniChannelEl.className = 'miniplayer-subtitle';
    const miniLinkEl = createDomNode('a', doc);

    miniPlayerNode.querySelector = (sel) => {
      if (!sel) return null;
      if (sel === 'video') return miniVideo;
      if (sel.includes('html5-video-player')) return miniPlayerBox;
      if (sel.includes('miniplayer-close-button') || sel.includes('Close')) return miniCloseBtn;
      if (sel.includes('miniplayer-title') || sel.includes('.title') || sel.includes('ytp-title-link')) {
        miniTitleEl.textContent = miniTitle;
        return miniTitleEl;
      }
      if (sel.includes('miniplayer-subtitle') || sel.includes('owner-name') || sel.includes('channel')) {
        miniChannelEl.textContent = miniChannel;
        return miniChannelEl;
      }
      if (sel.includes('a[href')) {
        const href = miniUrl || (miniVideoId ? `https://www.youtube.com/watch?v=${miniVideoId}` : '');
        if (!href) return null;
        miniLinkEl.setAttribute('href', href);
        return miniLinkEl;
      }
      return null;
    };

    doc.createElement = (tag) => createDomNode(tag, doc);
    doc.getElementById = (id) => findNode(doc, `#${id}`, false);
    doc.querySelectorAll = (sel) => {
      if (sel === 'video') return miniActive && !miniHidden ? [fakeVideo, miniVideo] : [fakeVideo];
      return [];
    };
    doc.querySelector = (sel) => {
      if (sel === 'ytd-miniplayer') return miniPlayerNode;
      if (sel === 'ytd-miniplayer[active]') {
        return miniPlayerNode.hasAttribute('active') ? miniPlayerNode : null;
      }
      if (sel === 'video' || sel.includes('video.html5-main-video')) return fakeVideo;
      if (sel.includes('#movie_player')) return fakePlayer;
      if (sel === 'ytd-watch-flexy') {
        const u = new URL(currentUrl);
        const vId = u.searchParams.get('v') || '';
        const flexy = createDomNode('ytd-watch-flexy', doc);
        flexy.setAttribute('video-id', vId);
        flexy.querySelector = (inner) => {
          if (inner.includes('h1')) {
            const h1 = createDomNode('h1', doc);
            h1.textContent = videoTitle;
            return h1;
          }
          if (inner.includes('#channel-name') || inner.includes('#owner')) {
            const ch = createDomNode('a', doc);
            ch.textContent = videoChannel;
            return ch;
          }
          if (inner.includes('description') || inner.includes('#snippet')) {
            const d = createDomNode('div', doc);
            d.textContent = videoDesc;
            return d;
          }
          return null;
        };
        return flexy;
      }
      if (sel.includes('ytd-reel-video-renderer')) {
        const reel = createDomNode('ytd-reel-video-renderer', doc);
        reel.querySelector = (inner) => {
          if (inner.includes('h2') || inner.includes('title')) {
            const el = createDomNode('span', doc);
            el.textContent = videoTitle;
            return el;
          }
          if (inner.includes('channel')) {
            const el = createDomNode('a', doc);
            el.textContent = videoChannel;
            return el;
          }
          return null;
        };
        return reel;
      }
      if (sel.includes('title') || sel.includes('h1')) {
        const n = createDomNode('span', doc);
        n.textContent = videoTitle;
        return n;
      }
      if (sel.includes('channel')) {
        const n = createDomNode('a', doc);
        n.textContent = videoChannel;
        return n;
      }
      if (sel.includes('description')) {
        const n = createDomNode('span', doc);
        n.textContent = videoDesc;
        return n;
      }
      return null;
    };
    doc.addEventListener = (type, fn) => {
      if (!docListeners[type]) docListeners[type] = [];
      docListeners[type].push(fn);
    };
    doc.removeEventListener = () => {};

    const win = {
      innerWidth: 1280,
      innerHeight: 720,
      location: {
        get href() { return currentUrl; },
        assign(nextUrl) {
          currentUrl = nextUrl;
          historyStack.push(nextUrl);
          historyIdx = historyStack.length - 1;
        }
      },
      history: {
        get length() { return historyStack.length; },
        back() {
          if (historyIdx > 0) {
            historyIdx -= 1;
            currentUrl = historyStack[historyIdx];
          }
        },
        forward() {
          if (historyIdx < historyStack.length - 1) {
            historyIdx += 1;
            currentUrl = historyStack[historyIdx];
          }
        }
      },
      addEventListener(type, fn) {
        if (!winListeners[type]) winListeners[type] = [];
        winListeners[type].push(fn);
      },
      removeEventListener() {}
    };
    win.window = win;

    const trackedSetInterval = (fn, ms) => {
      const id = setInterval(fn, ms);
      intervals.add(id);
      return id;
    };
    const trackedClearInterval = (id) => {
      intervals.delete(id);
      clearInterval(id);
    };
    const trackedSetTimeout = (fn, ms) => {
      const id = setTimeout(fn, ms);
      timeouts.add(id);
      return id;
    };
    const trackedClearTimeout = (id) => {
      timeouts.delete(id);
      clearTimeout(id);
    };

    const ctx = {
      window: win,
      document: doc,
      HTMLVideoElement: MockHTMLVideoElement,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      ResizeObserver: class { observe() {} disconnect() {} },
      MutationObserver: class {
        constructor(cb) { this.cb = cb; this.target = null; }
        observe(target) {
          this.target = target;
          if (!registeredMutationObservers.includes(this)) {
            registeredMutationObservers.push(this);
          }
        }
        disconnect() {
          const idx = registeredMutationObservers.indexOf(this);
          if (idx !== -1) registeredMutationObservers.splice(idx, 1);
          this.target = null;
        }
      },
      requestAnimationFrame: (cb) => trackedSetTimeout(cb, 0),
      cancelAnimationFrame: (id) => trackedClearTimeout(id),
      queueMicrotask,
      DOMParser: class {},
      AbortController,
      URL,
      Set,
      Map,
      Array,
      Object,
      String,
      Number,
      Boolean,
      Date: MockDate,
      Math,
      JSON,
      Promise,
      setTimeout: trackedSetTimeout,
      clearTimeout: trackedClearTimeout,
      setInterval: trackedSetInterval,
      clearInterval: trackedClearInterval,
      console: { info() {}, warn() {}, error() {}, log() {} },
      fetch: async () => ({ ok: false, async text() { return ''; } }),
      chrome: {
        runtime: {
          id: 'focusguard-test-ext',
          onMessage: { addListener(fn) { runtimeListeners.push(fn); } },
          async sendMessage(msg) {
            return await swInstance.dispatch(msg, { tab: { id: tabId, url: currentUrl } });
          }
        },
        storage: {
          local: {
            async get(keys) {
              return await swInstance.chrome.storage.local.get(keys);
            }
          },
          onChanged: { addListener(fn) { tabStorageListeners.push(fn); } }
        }
      }
    };
    Object.defineProperty(ctx, 'location', { get() { return win.location; } });

    const tabHandle = {
      tabId,
      active,
      getUrl: () => currentUrl,
      doc,
      win,
      fakeVideo,
      fakePlayer,
      async receiveMessage(msg) {
        return await new Promise((resolve) => {
          for (const fn of runtimeListeners) {
            let sent = false;
            const keepOpen = fn(msg, { tab: { id: tabId } }, (res) => {
              sent = true;
              resolve(res);
            });
            if (sent || keepOpen) return;
          }
          resolve(null);
        });
      },
      notifyStorage(changes, area) {
        for (const fn of tabStorageListeners) fn(changes, area);
      },
      async navigateTo({ url, title: nextTitle = '', channel: nextChannel = '', description: nextDesc = '', durationSeconds: nextDur = 600, method = 'yt-navigate-finish' }) {
        for (const fn of docListeners['yt-navigate-start'] || []) fn();
        currentUrl = url;
        videoTitle = nextTitle;
        videoChannel = nextChannel;
        videoDesc = nextDesc;
        videoDuration = nextDur;
        if (historyStack[historyIdx] !== url) {
          historyStack.splice(historyIdx + 1);
          historyStack.push(url);
          historyIdx = historyStack.length - 1;
        }
        fakeVideo.currentTime = 0;
        fakeVideo.paused = false;
        if (method === 'popstate') {
          for (const fn of winListeners['popstate'] || []) fn();
        } else {
          for (const fn of docListeners[method] || []) fn();
        }
      },
      setAdPlaying(v) { adShowing = v; },
      miniVideo,
      miniPlayerNode,
      isMiniplayerActive() {
        return Boolean(miniActive && !miniHidden && miniPlayerNode.hasAttribute('active'));
      },
      openMiniplayer({ videoId: mId = '', title: mTitle = '', channel: mChannel = '', url: mUrl = '', playing = true, triggerPlayEvent = true } = {}) {
        miniActive = true;
        miniHidden = false;
        miniVideoId = mId;
        miniTitle = mTitle;
        miniChannel = mChannel;
        miniUrl = mUrl || (mId ? `https://www.youtube.com/watch?v=${mId}` : '');
        miniPlayerNode.removeAttribute('hidden');
        miniPlayerNode.setAttribute('active', '');
        if (mId) miniPlayerNode.setAttribute('video-id', mId);
        else miniPlayerNode.removeAttribute('video-id');
        miniVideo.paused = !playing;
        miniVideo.ended = false;
        notifyMiniplayerObservers();
        if (triggerPlayEvent) {
          for (const fn of docListeners['play'] || []) {
            fn({ target: miniVideo });
          }
        }
      },
      closeMiniplayer() {
        miniCloseBtn.click();
      },
      getGateHost() { return findNode(doc, '#focusguard-gate-host', false); },
      getAllGateHosts() { return findNode(doc, '#focusguard-gate-host', true); },
      getStatusHost() { return findNode(doc, '#focusguard-status-host', false); },
      getToastHost() { return findNode(doc, '#focusguard-toast-host', false); },
      getOverlayButtons() {
        const host = findNode(doc, '#focusguard-gate-host', false);
        if (!host?.shadowRoot) return {};
        const btns = findNode(host.shadowRoot, 'button', true);
        const byText = {};
        for (const b of btns) byText[b.textContent] = b;
        return byText;
      },
      getOverlayText() {
        const host = findNode(doc, '#focusguard-gate-host', false);
        if (!host?.shadowRoot) return '';
        const collect = (n) => [n.textContent || '', ...(n.children || []).map(collect)].join(' ');
        return collect(host.shadowRoot).replace(/\s+/g, ' ').trim();
      },
      cleanup() {
        for (const id of intervals) clearInterval(id);
        for (const id of timeouts) clearTimeout(id);
      }
    };

    registeredTabs.set(tabId, tabHandle);
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(CONTENT_PATH, 'utf8'), ctx);
    return tabHandle;
  }

  return {
    localStore,
    sessionStore,
    alarms,
    bootServiceWorker,
    mountYouTubeTab,
    getServiceWorker: () => swInstance,
    now: () => realDateNow() + nowOffsetMs,
    setTimeOffset(ms) { nowOffsetMs = ms; },
    advanceTime(ms) { nowOffsetMs += ms; },
    setStorageFault(fault) { storageFault = fault; },
    cleanupAll() {
      for (const t of registeredTabs.values()) t.cleanup();
      registeredTabs.clear();
    }
  };
}
