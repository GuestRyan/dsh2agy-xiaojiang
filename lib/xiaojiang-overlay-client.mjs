import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))
const CORE_SCRIPT_PATH = path.resolve(MODULE_DIR, '..', 'assets', 'xiaojiang-widget-core.js')
const RHYTHM_SCRIPT_PATH = path.resolve(MODULE_DIR, '..', 'assets', 'xiaojiang-rhythm.js')
const OVERLAY_SIG_PLACEHOLDER = '__XJ_OVERLAY_BUILD_SIG__'

let cachedCoreBody = null
let cachedRhythmBody = null
function readCoreBody() {
  if (cachedCoreBody !== null) return cachedCoreBody
  cachedCoreBody = fs.readFileSync(CORE_SCRIPT_PATH, 'utf8')
  return cachedCoreBody
}
function readRhythmBody() {
  if (cachedRhythmBody !== null) return cachedRhythmBody
  cachedRhythmBody = fs.existsSync(RHYTHM_SCRIPT_PATH) ? fs.readFileSync(RHYTHM_SCRIPT_PATH, 'utf8') : ''
  return cachedRhythmBody
}

function hashOverlayClientTemplate(template) {
  return crypto.createHash('sha256').update(String(template || ''), 'utf8').digest('hex').slice(0, 16)
}

function renderGlobalOverlayClientScript({ version = '1.3.0', initialRoleId = '', initialRhythmConfig = null, bridgeToken = '', buildSig = OVERLAY_SIG_PLACEHOLDER } = {}) {
  const safeInitRhythm = initialRhythmConfig && typeof initialRhythmConfig === 'object'
    ? {
        audioBeat: initialRhythmConfig.audioBeat === true,
        typingHandsOnly: initialRhythmConfig.typingHandsOnly === true,
        leadMs: Math.max(-100, Math.min(150, Math.round(Number(initialRhythmConfig.leadMs) || 0))),
        tempoScale: Number(initialRhythmConfig.tempoScale) === 0.5 || Number(initialRhythmConfig.tempoScale) === 2 ? Number(initialRhythmConfig.tempoScale) : 1,
        rhythmStyle: initialRhythmConfig.rhythmStyle === 'bounce' ? 'bounce' : 'sway',
      }
    : null
  const coreBody = readCoreBody()
  const rhythmBody = readRhythmBody()
  return `(() => {
  const VERSION = ${JSON.stringify(String(version || ''))};
  const BUILD_SIG = ${JSON.stringify(buildSig)};
  const BRIDGE_TOKEN = ${JSON.stringify(String(bridgeToken || ''))};
  const OVERLAY_CLEANUP_SELECTOR = '.xj-root, .xj-menu, .xj-bubmask, .xj-audiomask, .xj-cropmask, .xj-gifmask, .xj-confirmmask, .xj-snapmask, .xj-framemask, .xj-usage-mask, .xj-resmask, .xj-role-mask, .xj-remind-mask, .xj-about-mask, .xj-toast, .xj-debug-hud, .xj-pop, .xj-about, .xj-usagepanel, .xj-qedit, .xj-audiolist, .xj-rolelist, .xj-slotlist, .xj-rgbmenu, .xj-custmenu, .xj-fontmenu, .xj-qcolmenu, .xj-colpop, .xj-minipop, .xj-tplhelp, #xj-desktop-guide, [data-xj-overlay-node], style[data-xj-style]';
  if (globalThis.__xiaojiangOverlay?.version === VERSION && globalThis.__xiaojiangOverlay?.sig === BUILD_SIG && globalThis.__xiaojiangOverlay?.bridgeToken === BRIDGE_TOKEN && globalThis.__xiaojiangOverlay?.healthy) {
    return { status: 'already-active' };
  }
  try { globalThis.__xiaojiangOverlay?.dispose?.(); } catch {}
  try {
    for (const staleEl of globalThis.document?.querySelectorAll?.(OVERLAY_CLEANUP_SELECTOR) || []) {
      staleEl.remove();
    }
  } catch {}
  // Remove superseded legacy widget DOM if a prior build left it mounted in the same window.
  try {
    const legacyOv = globalThis['__dsh' + 'WhaleOverlay'];
    if (legacyOv && typeof legacyOv.dispose === 'function') legacyOv.dispose();
    delete globalThis['__dsh' + 'WhaleOverlay'];
    for (const el of globalThis.document?.querySelectorAll?.('[class^="dshwv-"], style[data-dshwv-style]') || []) {
      el.remove();
    }
  } catch {}

  const nativeDoc = globalThis.document;
  if (!nativeDoc?.body) return { status: 'waiting-body' };

  const pendingBridge = new Map();
  let reqSeq = 0;
  let disposed = false;
  const mediaCache = new Map();
  const mediaInFlight = new Map();
  const timers = new Map();
  const observers = new Set();

  function makeDisposedError() {
    const err = new Error('Disposed');
    err.xjDisposed = true;
    return err;
  }

  function trackSetInterval(fn, ms, ...args) {
    if (disposed) return 0;
    const id = globalThis.setInterval(fn, ms, ...args);
    timers.set(id, 'interval');
    return id;
  }
  function trackClearInterval(id) {
    if (id && timers.get(id) === 'interval') timers.delete(id);
    globalThis.clearInterval(id);
  }
  function trackSetTimeout(fn, ms, ...args) {
    if (disposed) return 0;
    let id = 0;
    id = globalThis.setTimeout(function () {
      timers.delete(id);
      if (disposed) return;
      if (typeof fn === 'function') fn(...args);
    }, ms);
    timers.set(id, 'timeout');
    return id;
  }
  function trackClearTimeout(id) {
    if (id && timers.get(id) === 'timeout') timers.delete(id);
    globalThis.clearTimeout(id);
  }

  function callHostBridge(kind, payload) {
    return new Promise((resolve, reject) => {
      if (disposed) {
        reject(makeDisposedError());
        return;
      }
      if (typeof globalThis.__xiaojiangHostBridge !== 'function') {
        reject(new Error('__xiaojiangHostBridge unavailable'));
        return;
      }
      const id = ++reqSeq;
      const timer = globalThis.setTimeout(() => {
        pendingBridge.delete(id);
        reject(new Error('Xiaojiang host bridge timeout'));
      }, 26000);
      pendingBridge.set(id, { resolve, reject, timer });
      try {
        globalThis.__xiaojiangHostBridge(JSON.stringify({ id, kind, token: BRIDGE_TOKEN, ...payload }));
      } catch (err) {
        globalThis.clearTimeout(timer);
        pendingBridge.delete(id);
        reject(err);
      }
    });
  }

  globalThis.__xiaojiangBridgeRecv = (id, reply, token) => {
    if (!BRIDGE_TOKEN || token !== BRIDGE_TOKEN) return;
    const entry = pendingBridge.get(id);
    if (!entry) return;
    globalThis.clearTimeout(entry.timer);
    pendingBridge.delete(id);
    if (reply && reply.bridgeError) entry.reject(new Error(reply.bridgeError));
    else entry.resolve(reply);
  };

  function parseXjRel(raw) {
    const s = String(raw || '');
    const idx = s.indexOf('/xiaojiang/');
    return idx >= 0 ? s.slice(idx) : null;
  }

  function b64ToUint8(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function resolveXjMedia(rawUrl) {
    const rel = parseXjRel(rawUrl);
    if (!rel) return null;
    if (mediaCache.has(rel)) return mediaCache.get(rel);
    if (mediaInFlight.has(rel)) return mediaInFlight.get(rel);
    const p = (async () => {
      try {
        const res = await callHostBridge('http', { method: 'GET', url: rel, body: '' });
        if (!res || res.status >= 400 || !res.bodyBase64) return null;
        const ct = (res.headers && res.headers['content-type']) || 'application/octet-stream';
        const mime = String(ct).split(';')[0].trim() || 'application/octet-stream';
        const resolved = res.bodyBase64.length > 1500000
          ? URL.createObjectURL(new Blob([b64ToUint8(res.bodyBase64)], { type: mime }))
          : ('data:' + mime + ';base64,' + res.bodyBase64);
        mediaCache.set(rel, resolved);
        return resolved;
      } catch {
        return null;
      } finally {
        mediaInFlight.delete(rel);
      }
    })();
    mediaInFlight.set(rel, p);
    return p;
  }

  let cachedQuotaSvc = null;
  let cachedQuotaStore = null;
  function findQuotaHandles() {
    if (cachedQuotaSvc && typeof cachedQuotaSvc.retrieveUserQuotaSummary === 'function') {
      return { svc: cachedQuotaSvc, store: cachedQuotaStore };
    }
    const inspectFiber = (rootFiber, maxNodes) => {
      let svc = null;
      let store = null;
      const visited = new Set();
      const stack = rootFiber ? [rootFiber] : [];
      while (stack.length && visited.size < maxNodes) {
        const n = stack.pop();
        if (!n || visited.has(n)) continue;
        visited.add(n);
        if (n.tag === 10 && n.memoizedProps && n.memoizedProps.value !== undefined) {
          const v = n.memoizedProps.value;
          if (v && typeof v === 'object') {
            if (!svc && v.core && v.core.cloudCodeService && typeof v.core.cloudCodeService.retrieveUserQuotaSummary === 'function') {
              svc = v.core.cloudCodeService;
            } else if (!svc && typeof v.retrieveUserQuotaSummary === 'function') {
              svc = v;
            }
            if (!store && v.store && typeof v.store.getState === 'function') store = v.store;
          }
          if (svc && store) break;
        }
        if (n.child) stack.push(n.child);
        if (n.sibling) stack.push(n.sibling);
      }
      return { svc, store };
    };
    const els = [
      nativeDoc.querySelector('[aria-label="Message input"]'),
      nativeDoc.querySelector('a[href="/customizations"]'),
      nativeDoc.getElementById('root')?.firstElementChild,
      nativeDoc.body?.firstElementChild,
    ].filter(Boolean);
    for (const el of els) {
      const fk = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
      if (!fk) continue;
      for (let n = el[fk]; n; n = n.return) {
        if (n.tag === 10 && n.memoizedProps?.value !== undefined) {
          const v = n.memoizedProps.value;
          if (v && typeof v === 'object') {
            if (!cachedQuotaSvc && v.core && v.core.cloudCodeService && typeof v.core.cloudCodeService.retrieveUserQuotaSummary === 'function') {
              cachedQuotaSvc = v.core.cloudCodeService;
            } else if (!cachedQuotaSvc && typeof v.retrieveUserQuotaSummary === 'function') {
              cachedQuotaSvc = v;
            }
            if (!cachedQuotaStore && typeof v?.store?.getState === 'function') cachedQuotaStore = v.store;
          }
        }
        if (cachedQuotaSvc && cachedQuotaStore) break;
      }
      if (cachedQuotaSvc && cachedQuotaStore) break;
    }
    if (!cachedQuotaSvc || !cachedQuotaStore) {
      const rootEl = nativeDoc.getElementById('root');
      const rootKey = rootEl && Object.keys(rootEl).find((k) => k.startsWith('__reactContainer$') || k.startsWith('__reactFiber$'));
      if (rootKey) {
        const found = inspectFiber(rootEl[rootKey], 15000);
        if (!cachedQuotaSvc && found.svc) cachedQuotaSvc = found.svc;
        if (!cachedQuotaStore && found.store) cachedQuotaStore = found.store;
      }
    }
    return { svc: cachedQuotaSvc, store: cachedQuotaStore };
  }

  async function syncRendererQuota(options = {}) {
    const forceRefresh = Boolean(options && options.forceRefresh);
    try {
      const { svc, store } = findQuotaHandles();
      if (!svc) return false;
      const q = await svc.retrieveUserQuotaSummary(forceRefresh);
      const groups = q?.response?.groups;
      if (!Array.isArray(groups) || !groups.length) return false;
      const st = store ? store.getState() : null;
      await callHostBridge('http', {
        method: 'POST',
        url: '/xiaojiang/agy-quota-push.json',
        body: JSON.stringify({
          groups,
          planStatus: st?.userStatus?.planStatus || null,
          userTier: st?.userStatus?.userTier || null,
        }),
      });
      return true;
    } catch {
      cachedQuotaSvc = null;
      return false;
    }
  }

  function countSubagentsFromStore(store, cid) {
    try {
      const st = store && typeof store.getState === 'function' ? store.getState() : null
      const raw = st?.trajectorySummaries?.summaries
      if (!raw || typeof raw !== 'object') return null
      const entries = raw instanceof Map ? Array.from(raw.entries()) : Object.entries(raw)
      if (!entries.length) return 0
      const byId = new Map()
      for (const [k, v] of entries) {
        if (v && typeof v === 'object') byId.set(String(v.conversationId || v.id || k), v)
      }
      const isDescendant = (id, item) => {
        if (!cid || id === cid) return false
        let cur = item
        const seen = new Set()
        for (let hop = 0; hop < 6 && cur; hop++) {
          const parentId = String(cur.parentConversationId || cur.parentId || cur.rootConversationId || '')
          if (!parentId || seen.has(parentId)) return false
          if (parentId === cid) return true
          seen.add(parentId)
          cur = byId.get(parentId) || null
        }
        return false
      }
      let active = 0
      for (const [id, item] of byId.entries()) {
        if (!isDescendant(id, item)) continue
        if (item.isSideQuestion || item.sideQuestion || item.killed) continue
        const stStr = String(item.status || item.state || item.runState || '').toLowerCase()
        if (!stStr) continue
        if (/kill|cancel|done|complet|finish|error|fail|stop|idle|archived/.test(stStr)) continue
        if (/run|active|work|stream|wait|progress|pend/.test(stStr)) active += 1
      }
      return active
    } catch {
      return null
    }
  }

  let cachedAgentStateCid = ''
  let cachedAgentStateObj = null
  function readAgentStateFromFiber(cid) {
    try {
      if (cachedAgentStateObj && cachedAgentStateCid === cid) {
        const snap = typeof cachedAgentStateObj.getState === 'function' ? cachedAgentStateObj.getState() : cachedAgentStateObj
        if (snap && typeof snap === 'object') return snap
      }
      const roots = [
        nativeDoc.querySelector('[data-testid="agent-input-box"]'),
        nativeDoc.querySelector('[aria-label="Message input"]'),
        nativeDoc.querySelector('[data-testid="chat-panel"]'),
      ].filter(Boolean)
      for (const el of roots) {
        const fk = Object.keys(el).find((k) => k.startsWith('__reactFiber$'))
        if (!fk) continue
        for (let n = el[fk], steps = 0; n && steps < 180; n = n.return, steps++) {
          const v = n.memoizedProps?.value
          if (v && typeof v === 'object') {
            const candidate = v.agentStateProvider || v.agentState || (v.status !== undefined && ('terminationReason' in v || 'lastCase' in v || 'hasThinking' in v) ? v : null)
            if (candidate && typeof candidate === 'object') {
              cachedAgentStateCid = cid
              cachedAgentStateObj = candidate
              return typeof candidate.getState === 'function' ? candidate.getState() : candidate
            }
          }
        }
      }
    } catch {
      cachedAgentStateObj = null
    }
    return null
  }

  function readAntigravityLiveState(cid) {
    try {
      const safeCid = String(cid || '').trim()
      const { store } = findQuotaHandles()
      const subagentCount = safeCid ? countSubagentsFromStore(store, safeCid) : null
      const ag = safeCid ? readAgentStateFromFiber(safeCid) : null
      if (subagentCount === null && !ag) return null
      const statusStr = String(ag?.status || ag?.runState || ag?.state || '').toLowerCase()
      const termStr = String(ag?.terminationReason || ag?.endReason || '').toLowerCase()
      const lastCaseStr = String(ag?.lastCase || ag?.currentStepType || '').toLowerCase()
      const errStr = String(ag?.error || ag?.errorMessage || ag?.lastError || '').toLowerCase()
      const hasRetryError = Boolean(ag?.hasRetryError || ag?.isRetrying || /retry|attempt|503|unavailable|no capacity|timeout|eof/.test(errStr))
      const quotaExhausted = Boolean(ag?.quotaExhausted || /quota|exhausted|resource_exhausted|insufficient/.test(errStr + ' ' + termStr))
      const hasTerminalError = Boolean(ag?.hasTerminalError || (!hasRetryError && !quotaExhausted && (/error|fail/.test(statusStr) || /error|fail/.test(termStr))))
      const isCanceled = Boolean(ag?.isCanceled || /cancel|abort/.test(statusStr) || /cancel|abort/.test(termStr))
      const isCompacting = Boolean(ag?.isCompacting || /compact|checkpoint/.test(lastCaseStr) || /compact/.test(statusStr))
      const isExplicitTerminal = Boolean(
        isCanceled ||
        hasTerminalError ||
        /^(?:idle|done|completed|complete|stopped|finished)$/.test(statusStr) ||
        /^(?:complete|completed|done|end_turn|stop|stopped|cancel|canceled|cancelled|error|failed)$/.test(termStr)
      )
      const waiting = Boolean(!isExplicitTerminal && (ag?.waiting || /\b(?:waiting|wait_for_user|awaiting_user|approval|pending_approval|requires_action)\b/.test(statusStr)))
      const hasThinking = Boolean(ag?.hasThinking || /think|reason/.test(lastCaseStr))
      const hasResponse = Boolean(ag?.hasResponse || ag?.isTyping)
      const hasActiveTool = Boolean(ag?.hasActiveTool || /tool|exec|command/.test(lastCaseStr))
      return {
        ok: true,
        cid: safeCid,
        status: statusStr,
        terminationReason: termStr,
        waiting,
        lastCase: lastCaseStr,
        hasThinking,
        hasResponse,
        hasActiveTool,
        isCompacting,
        quotaExhausted,
        hasRetryError,
        hasTerminalError,
        isCanceled,
        subagentCount,
      }
    } catch {
      return null
    }
  }

  let lastQuotaPushAt = 0;

  async function scopedFetch(input, init = {}) {
    const rawUrl = typeof input === 'string' ? input : (input && input.url) || '';
    let rel = parseXjRel(rawUrl);
    if (!rel) return globalThis.fetch(input, init);

    if (rel.split('?')[0] === '/xiaojiang/balance.json') {
      const now = Date.now();
      const isClickRefresh = rel.includes('trigger=click') || rel.includes('forceRefresh=1');
      if (isClickRefresh) {
        lastQuotaPushAt = now;
        const pushed = await syncRendererQuota({ forceRefresh: true }).catch(() => false);
        if (pushed && !rel.includes('rendererSynced=')) {
          rel = rel + (rel.includes('?') ? '&' : '?') + 'rendererSynced=1';
        }
      } else if (rel.includes('refresh=1') || now - lastQuotaPushAt > 25000) {
        lastQuotaPushAt = now;
        await syncRendererQuota({ forceRefresh: false }).catch(() => {});
      }
    }

    const method = String(init?.method || (input && typeof input === 'object' && input.method) || 'GET').toUpperCase();
    let bodyText = '';
    const rawBody = init?.body;
    if (typeof rawBody === 'string') bodyText = rawBody;
    else if (rawBody instanceof ArrayBuffer) bodyText = new TextDecoder().decode(rawBody);
    else if (ArrayBuffer.isView(rawBody)) bodyText = new TextDecoder().decode(rawBody);

    const payload = await callHostBridge('http', { method, url: rel, body: bodyText });
    const status = Number(payload?.status) || 200;
    const headers = payload?.headers && typeof payload.headers === 'object' ? payload.headers : {};
    if (status === 204 || status === 304) return new Response(null, { status, headers });
    if (payload?.isBinary && typeof payload.bodyBase64 === 'string') {
      const bytes = payload.bodyBase64 ? b64ToUint8(payload.bodyBase64) : new Uint8Array(0);
      return new Response(bytes, { status, headers });
    }
    return new Response(String(payload?.bodyText ?? ''), { status, headers });
  }

  const NativeAudio = globalThis.Audio;
  function wrapImgElement(el) {
    if (!el || el._xjPatchedImg) return el;
    el._xjPatchedImg = true;
    const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    if (desc && desc.configurable) {
      Object.defineProperty(el, 'src', {
        configurable: true,
        enumerable: true,
        get() { return this._xjRawSrc ?? desc.get.call(this); },
        set(val) {
          const s = String(val ?? '');
          const rel = parseXjRel(s);
          if (!rel) {
            this._xjRawSrc = null;
            desc.set.call(this, s);
            return;
          }
          this._xjRawSrc = rel;
          const cached = mediaCache.get(rel);
          if (cached) { desc.set.call(this, cached); return; }
          resolveXjMedia(rel).then((resolved) => {
            if (this._xjRawSrc !== rel) return;
            if (resolved) desc.set.call(this, resolved);
            else { try { this.dispatchEvent(new Event('error')); } catch {} }
          });
        },
      });
    }
    const origSetAttr = el.setAttribute.bind(el);
    el.setAttribute = function (name, val) {
      if (String(name || '').toLowerCase() === 'src' && String(val || '').includes('/xiaojiang/')) {
        el.src = val;
        return;
      }
      return origSetAttr(name, val);
    };
    return el;
  }

  function resolveSubtreeAssets(node) {
    if (!node || !(node instanceof Element)) return;
    if (node.tagName.toLowerCase() === 'image') {
      const href = node.getAttribute('href') || node.getAttribute('xlink:href');
      if (href && href.includes('/xiaojiang/')) {
        const rel = parseXjRel(href);
        if (rel) {
          resolveXjMedia(rel).then((resolved) => {
            if (resolved) node.setAttribute('href', resolved);
          });
        }
      }
    } else if (node instanceof HTMLImageElement) {
      const s = node.getAttribute('src');
      if (s && s.includes('/xiaojiang/')) {
        wrapImgElement(node);
        node.src = s;
      }
    }
    const children = node.querySelectorAll('img, image');
    for (const ch of children) resolveSubtreeAssets(ch);
  }

  function observeXjSubtree(node) {
    if (!node || !(node instanceof Element) || node._xjObserved) return;
    node._xjObserved = true;
    resolveSubtreeAssets(node);
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === 'attributes') resolveSubtreeAssets(m.target);
        else {
          for (const n of m.addedNodes) resolveSubtreeAssets(n);
        }
      }
    });
    mo.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'href', 'xlink:href'] });
    observers.add(mo);
  }

  function ScopedAudio(src) {
    const a = new NativeAudio();
    const desc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
    if (desc && desc.configurable) {
      Object.defineProperty(a, 'src', {
        configurable: true,
        enumerable: true,
        get() { return this._xjRawSrc ?? desc.get.call(this); },
        set(val) {
          const s = String(val ?? '');
          const rel = parseXjRel(s);
          if (!rel) {
            this._xjRawSrc = null;
            desc.set.call(this, s);
            return;
          }
          this._xjRawSrc = rel;
          const cached = mediaCache.get(rel);
          if (cached) { desc.set.call(this, cached); return; }
          resolveXjMedia(rel).then((resolved) => {
            if (this._xjRawSrc === rel && resolved) desc.set.call(this, resolved);
          });
        },
      });
    }
    if (src !== undefined) a.src = src;
    return a;
  }
  ScopedAudio.prototype = NativeAudio.prototype;

  const NativeImage = globalThis.Image;
  function ScopedImage(w, h) {
    const imgEl = arguments.length >= 2 ? new NativeImage(w, h) : (arguments.length === 1 ? new NativeImage(w) : new NativeImage());
    return wrapImgElement(imgEl);
  }
  ScopedImage.prototype = NativeImage.prototype;

  const scopedDocument = new Proxy(nativeDoc, {
    get(target, prop) {
      if (prop === 'createElement') {
        return function (tag, options) {
          const el = target.createElement(tag, options);
          if (typeof tag === 'string' && tag.toLowerCase() === 'img') {
            return wrapImgElement(el);
          }
          if (typeof tag === 'string' && tag.toLowerCase() === 'div') {
            queueMicrotask(() => {
              if (el.className && typeof el.className === 'string' && el.className.includes('xj-')) {
                observeXjSubtree(el);
              }
            });
          }
          return el;
        };
      }
      const val = Reflect.get(target, prop, target);
      return typeof val === 'function' ? val.bind(target) : val;
    },
  });

  syncRendererQuota().catch(() => {});

  globalThis.__xiaojiangReadLiveState = readAntigravityLiveState;
  globalThis.__XJ_MOUNT_ANYWHERE__ = true;
  globalThis.__XJ_INITIAL_ROLE_ID__ = ${JSON.stringify(String(initialRoleId || ''))};
  globalThis.__XJ_INITIAL_RHYTHM_CFG__ = ${JSON.stringify(safeInitRhythm)};
  if (globalThis.__XJ_INITIAL_RHYTHM_CFG__) {
    globalThis.__xjRhythmCfg = Object.assign({}, globalThis.__XJ_INITIAL_RHYTHM_CFG__);
    globalThis.__xjRhythmHandsOnly = Boolean(globalThis.__XJ_INITIAL_RHYTHM_CFG__.typingHandsOnly);
  }
  ${rhythmBody}
  (function (fetch, Audio, Image, document, setInterval, clearInterval, setTimeout, clearTimeout) {
    ${coreBody}
  })(scopedFetch, ScopedAudio, ScopedImage, scopedDocument, trackSetInterval, trackClearInterval, trackSetTimeout, trackClearTimeout);

  if (globalThis.__xiaojiangRoot) observeXjSubtree(globalThis.__xiaojiangRoot);
  if (Array.isArray(globalThis.__xiaojiangBodyNodes)) {
    for (const n of globalThis.__xiaojiangBodyNodes) observeXjSubtree(n);
  }

  globalThis.__xiaojiangOverlay = {
    version: VERSION,
    sig: BUILD_SIG,
    bridgeToken: BRIDGE_TOKEN,
    get healthy() {
      return Boolean(globalThis.__xiaojiangRoot && globalThis.__xiaojiangRoot.isConnected);
    },
    refresh() {
      syncRendererQuota().then(() => {
        try { globalThis.__xiaojiangRefresh?.(true); } catch {}
      }).catch(() => {});
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (Array.isArray(globalThis.__xjDisposeHooks)) {
        const hooks = globalThis.__xjDisposeHooks.slice();
        globalThis.__xjDisposeHooks = [];
        for (const fn of hooks) { try { fn(); } catch {} }
      }
      for (const mo of observers) { try { mo.disconnect(); } catch {} }
      observers.clear();
      for (const [id, type] of timers.entries()) {
        try {
          if (type === 'interval') globalThis.clearInterval(id);
          else globalThis.clearTimeout(id);
        } catch {}
      }
      timers.clear();
      if (Array.isArray(globalThis.__xiaojiangBodyNodes)) {
        for (const el of globalThis.__xiaojiangBodyNodes) {
          try { if (el && el.parentNode) el.parentNode.removeChild(el); } catch {}
        }
      }
      for (const orphan of nativeDoc.querySelectorAll(OVERLAY_CLEANUP_SELECTOR)) {
        try { orphan.remove(); } catch {}
      }
      for (const entry of pendingBridge.values()) {
        globalThis.clearTimeout(entry.timer);
        entry.reject(makeDisposedError());
      }
      pendingBridge.clear();
      delete globalThis.__xiaojiangBridgeRecv;
      delete globalThis.__xiaojiangWidget;
      delete globalThis.__xiaojiangInit;
      delete globalThis.__xiaojiangRoot;
      delete globalThis.__xiaojiangBodyNodes;
      delete globalThis.__xiaojiangRefresh;
      delete globalThis.__xiaojiangSetHairpinModel;
      delete globalThis.__xiaojiangSetHairpinEnabled;
      delete globalThis.__xiaojiangHairpinState;
      delete globalThis.__xiaojiangToast;
      delete globalThis.__xiaojiangBubbleNotice;
      delete globalThis.__xiaojiangReadLiveState;
      delete globalThis.__xiaojiangOnRhythmFrame;
      delete globalThis.__xiaojiangApplyRhythmConfig;
      delete globalThis.__xiaojiangRhythmPress;
      delete globalThis.__xiaojiangRhythmRelease;
      delete globalThis.__xiaojiangDesktopHands;
      delete globalThis.__xiaojiangDesktopHit;
      delete globalThis.__xiaojiangDebug;
      delete globalThis.createXiaojiangTempo;
      delete globalThis.createXiaojiangBeatOutput;
      delete globalThis.createXiaojiangStreamBeat;
      delete globalThis.createXiaojiangRhythmController;
      delete globalThis.__XJ_MOUNT_ANYWHERE__;
      delete globalThis.__XJ_INITIAL_ROLE_ID__;
      delete globalThis.__XJ_INITIAL_RHYTHM_CFG__;
      delete globalThis.__xjRhythmCfg;
      delete globalThis.__xjRhythmHandsOnly;
      delete globalThis.__xiaojiangOverlay;
    },
  };
  return { status: 'mounted', version: VERSION };
})();`;
}

export function computeOverlayBuildSig({ version = '1.3.0' } = {}) {
  const template = renderGlobalOverlayClientScript({ version, initialRoleId: '', initialRhythmConfig: null, bridgeToken: '', buildSig: OVERLAY_SIG_PLACEHOLDER })
  return hashOverlayClientTemplate(template)
}

export function buildEmbeddedXiaojiangScript() {
  return 'window.__XJ_MOUNT_ANYWHERE__ = true;\n' + readCoreBody()
}

export function buildGlobalOverlayClientScript({ version = '1.3.0', initialRoleId = '', initialRhythmConfig = null, bridgeToken = '' } = {}) {
  const buildSig = computeOverlayBuildSig({ version })
  return renderGlobalOverlayClientScript({ version, initialRoleId, initialRhythmConfig, bridgeToken, buildSig })
}
