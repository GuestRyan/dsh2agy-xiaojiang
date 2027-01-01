import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CORE_SRC = fs.readFileSync(path.join(ROOT, 'assets', 'xiaojiang-widget-core.js'), 'utf8')

function extractBetween(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker)
  assert.ok(s >= 0, 'start marker not found: ' + startMarker)
  const e = src.indexOf(endMarker, s)
  assert.ok(e > s, 'end marker not found: ' + endMarker)
  return src.slice(s, e)
}

function createFakeEl(tag) {
  const classes = new Set()
  const attrs = new Map()
  const children = []
  const el = {
    tagName: String(tag || 'DIV').toUpperCase(),
    className: '',
    textContent: '',
    title: '',
    style: {},
    children,
    parentNode: null,
    clientWidth: 160,
    clientHeight: 170,
    width: 0,
    height: 0,
    get offsetWidth() { return 160 },
    classList: {
      add: (...ks) => ks.forEach((k) => classes.add(k)),
      remove: (...ks) => ks.forEach((k) => classes.delete(k)),
      toggle: (k, force) => {
        if (force === undefined) {
          if (classes.has(k)) { classes.delete(k); return false }
          classes.add(k); return true
        }
        if (force) { classes.add(k); return true }
        classes.delete(k); return false
      },
      contains: (k) => classes.has(k),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    hasAttribute: (k) => attrs.has(k),
    appendChild(child) {
      if (child.parentNode && child.parentNode.removeChild) child.parentNode.removeChild(child)
      child.parentNode = this
      children.push(child)
      return child
    },
    removeChild(child) {
      const idx = children.indexOf(child)
      if (idx >= 0) children.splice(idx, 1)
      if (child.parentNode === this) child.parentNode = null
      return child
    },
    querySelectorAll: () => [],
    addEventListener: () => {},
  }
  return el
}

test('项1 sizeChanged：补上 sz.snap 与 sz.typingHands 的 JSON.stringify 变更对比，配置应用时记录快照', () => {
  const i = CORE_SRC.indexOf('var sizeChanged =')
  assert.ok(i >= 0)
  const end = CORE_SRC.indexOf('if (sizeChanged || force) sizeCfgApply(sz)', i)
  assert.ok(end > i)
  const block = CORE_SRC.slice(i, end)
  assert.ok(block.includes('JSON.stringify(sz.snap'), 'sizeChanged must compare sz.snap via JSON.stringify')
  assert.ok(block.includes('JSON.stringify(sz.typingHands'), 'sizeChanged must compare sz.typingHands via JSON.stringify')
  assert.ok(block.includes('xjLastSnapCfg'), 'sizeChanged must compare against last applied snap snapshot')
  assert.ok(block.includes('xjTypingHandsCfg'), 'sizeChanged must compare against applied typingHands config')

  const applySnippet = extractBetween(CORE_SRC, 'function xjEnhanceApplySizeCfg(d) {', '\nfunction xjEnhanceQuotaTick() {')
  let syncCount = 0
  const ctx = {
    xjSnapAvoidSidebar: false,
    xjSidebarManual: true,
    xjLastSnapCfg: null,
    xjOpacityVal: 1,
    xjHoverOpaqueVal: false,
    root: {},
    xjEnhanceApplyOpacity: () => {},
    xjProbeSidebar: () => {},
    xjBindSidebarRo: () => {},
    express: () => {},
    xjTypingHandsCfg: null,
    xjTypingHandsSync: () => { syncCount += 1 },
  }
  vm.runInNewContext(applySnippet, ctx)
  const snap = { avoidSidebar: true }
  const th = { enabled: true, position: 50 }
  ctx.xjEnhanceApplySizeCfg({ snap, typingHands: th, opacity: 0.8 })
  assert.equal(ctx.xjSnapAvoidSidebar, true)
  assert.deepEqual(ctx.xjLastSnapCfg, snap)
  assert.deepEqual(ctx.xjTypingHandsCfg, th)
  assert.equal(syncCount, 1)
})

test('项2 xjThOnKeyUp：未收录键位不直接 return，两侧 pressT 归零；已收录键仍只清对应侧', () => {
  const posLine = CORE_SRC.split('\n').find((l) => l.startsWith('var XJ_TH_POS = '))
  assert.ok(posLine, 'XJ_TH_POS line not found')
  const snippet = extractBetween(CORE_SRC, 'function xjThOnKeyUp(e) {', '\nfunction xjThSound() {')
  const ctx = {
    Math,
    Number,
    xjTypingHandsCfg: { enabled: true },
    xjTh: { pressT: [0, 0], lastSide: 1 },
    xjThActiveUntil: 0,
    performance: { now: () => 5000 },
  }
  vm.runInNewContext(posLine + '\n' + snippet, ctx)
  assert.equal('SpriteKey' in ctx.XJ_TH_POS, false, 'test key must not be in XJ_TH_POS')
  assert.equal('KeyA' in ctx.XJ_TH_POS, true, 'KeyA must be mapped')

  ctx.xjTh.pressT = [1, 1]
  ctx.xjThOnKeyUp({ code: 'SpriteKey' })
  assert.equal(ctx.xjTh.pressT[0], 0)
  assert.equal(ctx.xjTh.pressT[1], 0)
  assert.equal(ctx.xjThActiveUntil, 5650)

  ctx.xjTh.pressT = [1, 1]
  ctx.xjThOnKeyUp({ code: 'KeyA' })
  assert.equal(ctx.xjTh.pressT[0], 0)
  assert.equal(ctx.xjTh.pressT[1], 1)
  assert.equal(ctx.xjThActiveUntil, 5650)
})

test('项3 xjEnhanceAvoidSidebar：gap 叠加 rightGap()（Math.max(8, rightGap())）', () => {
  const snippet = extractBetween(CORE_SRC, 'function xjEnhanceAvoidSidebar(', '\n// ---------- 2. 角色碰撞盒 ----------')
  const ctx = {
    Math, Number, isFinite,
    xjEnhanceActive: true,
    xjSnapAvoidSidebar: true,
    xjSidebarManual: false,
    xjSidebarRect: { left: 960, right: 1280, width: 320, side: 'right' },
  }
  vm.runInNewContext(snippet, ctx)
  const vp = { w: 1280, h: 720 }
  // 无 rightGap 时回落 8
  assert.equal(ctx.xjEnhanceAvoidSidebar(900, 200, vp), 752)
  ctx.rightGap = () => 20
  assert.equal(ctx.xjEnhanceAvoidSidebar(900, 200, vp), 740)
  ctx.rightGap = () => 30
  assert.equal(ctx.xjEnhanceAvoidSidebar(930, 200, vp), 730)
  ctx.rightGap = () => 3
  assert.equal(ctx.xjEnhanceAvoidSidebar(900, 200, vp), 752)
  assert.equal(ctx.xjEnhanceAvoidSidebar(500, 200, vp), 500)
})

test('项4 xjCollisionLimits：topMin>0（猫叠层/发夹上凸）时 minY 以 topMin 为下限；catOverlayImg 纳入上凸测量', () => {
  const snippet = extractBetween(CORE_SRC, 'function xjRoleCollisionBox() {', '\n// ---------- 侧栏/可拖拽弹簧 ----------')
  const mkRect = (top) => ({ left: 800, right: 1000, top, bottom: 600, width: 200, height: 200 })
  const root = {
    children: [],
    getBoundingClientRect: () => mkRect(400),
    querySelector: () => null,
  }
  const ctx = {
    Math, Number, isFinite,
    window: { getComputedStyle: (el) => (el && el._cs) || { display: 'block', visibility: 'visible' } },
    root,
    body: {},
    state: { flip: false },
    currentRole: { id: 'default', collisionBox: { enabled: true, left: 10, right: 20, top: 20, bottom: 15 } },
  }
  vm.runInNewContext(snippet, ctx)
  const vp = { w: 1280, h: 720 }

  // prot=0：保持旧行为 minY = topMin - tPx = -40
  let lim = ctx.xjCollisionLimits(200, 200, vp)
  assert.equal(lim.minY, -40)
  assert.equal(lim.minX, -20)

  // 发夹/子节点上凸 10px -> +2 => prot 12，topMin=12；旧逻辑 12-40=-28 会裁掉，新逻辑以 topMin=12 为下限
  root.children = [{ _cs: { display: 'block', visibility: 'visible' }, getBoundingClientRect: () => mkRect(390) }]
  lim = ctx.xjCollisionLimits(200, 200, vp)
  assert.equal(lim.minY, 12)

  // 猫叠层 catOverlayImg 挂在 root 之外（body），也要纳入上凸测量
  root.children = []
  ctx.catOverlayImg = { _cs: { display: 'block', visibility: 'visible' }, getBoundingClientRect: () => mkRect(385) }
  lim = ctx.xjCollisionLimits(200, 200, vp)
  assert.equal(lim.minY, 17)
})

function makeHudSandbox() {
  const hudSnippet = extractBetween(CORE_SRC, '// ---------- HUD 脏值缓存包装 ----------', '// ---------- AGY 数据模块 ----------')
  const rawSnippet = extractBetween(CORE_SRC, 'function xjUpdateAgyPillRaw() {', '\nroot.appendChild(agyPillEl)')

  let nowMs = 1000000
  function mkValEl() {
    let tc = ''
    let cls = ''
    const o = {
      _wr: { text: 0, cls: 0, attr: 0 },
      _attrs: new Map(),
      get textContent() { return tc },
      set textContent(v) { tc = String(v); o._wr.text += 1 },
      get className() { return cls },
      set className(v) { cls = String(v); o._wr.cls += 1 },
      getAttribute(k) { return o._attrs.has(k) ? o._attrs.get(k) : null },
      setAttribute(k, v) { o._attrs.set(k, String(v)); o._wr.attr += 1 },
    }
    return o
  }
  const v5h = mkValEl(), vwk = mkValEl(), vtok = mkValEl()
  const rf5 = mkValEl(), rt5 = mkValEl(), rfw = mkValEl(), rtw = mkValEl()
  const map = {
    '.xj-agy-v5h': v5h, '.xj-agy-vwk': vwk, '.xj-agy-vtok': vtok,
    '.xj-agy-rf5h': rf5, '.xj-agy-rt5h': rt5, '.xj-agy-rfwk': rfw, '.xj-agy-rtwk': rtw,
  }
  const pillWr = { attr: 0, title: 0 }
  const agyPillEl = {
    _attrs: new Map(),
    querySelector: (s) => map[s] || null,
    setAttribute(k, v) { this._attrs.set(k, String(v)); pillWr.attr += 1 },
    getAttribute(k) { return this._attrs.get(k) ?? null },
  }
  let titleVal = ''
  Object.defineProperty(agyPillEl, 'title', {
    get() { return titleVal },
    set(v) { titleVal = String(v); pillWr.title += 1 },
  })
  const timers = new Map()
  let timerSeq = 0
  const delays = []
  const nums = { h5: 70.9, wk: 65.4, tok: '22.74百万词元' }
  let spriteSync = 0
  const state = {
    tokenUnit: 'zh',
    todayTokensFormatted: '22.74百万词元',
    balance: 10,
    bonusBalance: 0,
    currency: 'CNY',
    antigravityMode: false,
    isPeak: false,
    todayEstimatedCostUsd: 0.12,
    antigravityQuota: {
      tone: 'ok',
      todayEstimatedCostUsd: 0.12,
      gemini: {
        h5: { remainingPct: 70.9, countdown: '2时15分', resetTimeMs: nowMs + 2 * 3600000 },
        weekly: { remainingPct: 65.4, countdown: '4天', resetTimeMs: nowMs + 4 * 86400000 },
      },
    },
  }
  const ctx = {
    Math, Number, String, Array,
    Date: { now: () => nowMs },
    isFinite,
    setTimeout: (fn, delay) => {
      const id = ++timerSeq
      timers.set(id, { fn, delay })
      delays.push(delay)
      return id
    },
    clearTimeout: (id) => { timers.delete(id) },
    xjAgyLines: () => ({ nums }),
    xjQuotaColor: (p) => (p > 75 ? '#34d399' : '#60a5fa'),
    xjQuotaPctClass: (p) => (p > 75 ? 'xj-agy-pct-green' : (p > 50 ? 'xj-agy-pct-blue' : (p > 25 ? 'xj-agy-pct-yellow' : 'xj-agy-pct-red'))),
    xjSyncSpriteCenter: () => { spriteSync += 1 },
    xjLastPillSubCount: -1,
    xjPillSig: '',
    xjPillNextAt: 0,
    xjLastHudSig: '',
    xjLastCountdownText: '',
    xjLastTone: '',
    xjHudTimer: 0,
    state,
    agyPillEl,
    nums,
    pillWr,
    delays,
    timers,
  }
  vm.runInNewContext(hudSnippet + '\n' + rawSnippet, ctx)
  return {
    ctx, state, nums, v5h, vwk, vtok, rf5, rt5, rfw, rtw, agyPillEl, pillWr, delays, timers,
    advance: (ms) => { nowMs += ms },
    now: () => nowMs,
    getSpriteSync: () => spriteSync,
    fireTimers: () => {
      const batch = Array.from(timers.entries())
      timers.clear()
      for (const [, t] of batch) t.fn()
    },
  }
}

test('项5 HUD 脏值快照 + 自适应倒计时节拍：30s/10s/1s，数值色调未变跳过 DOM 写入', () => {
  const s = makeHudSandbox()
  const { ctx, state, v5h, vwk, vtok, rf5, rfw, agyPillEl, pillWr, delays, timers } = s

  ctx.xjUpdateAgyPill()
  assert.equal(v5h.textContent, '70.9%')
  assert.equal(vwk.textContent, '65.4%')
  assert.equal(vtok.textContent, '22.74百万词元')
  assert.equal(agyPillEl.getAttribute('data-tone'), 'ok')
  assert.equal(pillWr.title, 1, 'title written once on first render')
  assert.ok(pillWr.title > 0 && v5h._wr.text === 1 && vwk._wr.text === 1 && vtok._wr.text === 1)
  assert.equal(delays[delays.length - 1], 30000, 'remaining >1h must schedule 30s tick')
  assert.equal(timers.size, 1)

  const snapA = {
    t5: v5h._wr.text, c5: v5h._wr.cls, tw: vwk._wr.text, cw: vwk._wr.cls, tk: vtok._wr.text,
    a5: rf5._wr.attr, aw: rfw._wr.attr, pill: pillWr.attr, title: pillWr.title,
  }

  // 立即重复调用：sig 未变且未到点 -> 直接跳过
  ctx.xjUpdateAgyPill()
  assert.deepEqual({ t5: v5h._wr.text, c5: v5h._wr.cls, tw: vwk._wr.text, cw: vwk._wr.cls, tk: vtok._wr.text, a5: rf5._wr.attr, aw: rfw._wr.attr, pill: pillWr.attr, title: pillWr.title }, snapA)

  // 到点（30s 后）：重新走 Raw，但数值/色调/标题文本均未变 -> 仍不做任何 DOM 写入
  s.advance(31000)
  ctx.xjUpdateAgyPill()
  assert.deepEqual({ t5: v5h._wr.text, c5: v5h._wr.cls, tw: vwk._wr.text, cw: vwk._wr.cls, tk: vtok._wr.text, a5: rf5._wr.attr, aw: rfw._wr.attr, pill: pillWr.attr, title: pillWr.title }, snapA)

  // 自调度链：节拍到点后 timer 回调会再次调度下一个 30s
  s.advance(30000)
  s.fireTimers()
  assert.equal(timers.size, 1)
  assert.equal(delays[delays.length - 1], 30000)

  // 数据变化：立刻刷新（无需等到点），剩余 30 分钟 -> 10s 节拍
  state.antigravityQuota.gemini.h5.remainingPct = 40
  s.nums.h5 = 40
  state.antigravityQuota.gemini.h5.countdown = '30分'
  state.antigravityQuota.gemini.h5.resetTimeMs = s.now() + 30 * 60000
  ctx.xjUpdateAgyPill()
  assert.equal(v5h.textContent, '40%')
  assert.equal(delays[delays.length - 1], 10000, '1m-1h remaining must schedule 10s tick')
  assert.ok(v5h._wr.cls > snapA.c5, 'className updated when pct bucket changes')

  // 剩余 <1 分钟 -> 1s 节拍
  state.antigravityQuota.gemini.h5.remainingPct = 41
  s.nums.h5 = 41
  state.antigravityQuota.gemini.h5.resetTimeMs = s.now() + 30000
  ctx.xjUpdateAgyPill()
  assert.equal(v5h.textContent, '41%')
  assert.equal(delays[delays.length - 1], 1000, '<1m remaining must schedule 1s tick')

  // 色调变化：tone 由 ok -> warning 必须写入 data-tone
  state.antigravityQuota.tone = 'warning'
  ctx.xjUpdateAgyPill()
  assert.equal(agyPillEl.getAttribute('data-tone'), 'warning')

  // Raw 直接重复调用：值未变 -> 零写入
  const before = { t5: v5h._wr.text, a5: rf5._wr.attr, pill: pillWr.attr, title: pillWr.title }
  ctx.xjUpdateAgyPillRaw()
  assert.deepEqual({ t5: v5h._wr.text, a5: rf5._wr.attr, pill: pillWr.attr, title: pillWr.title }, before)
})

test('项6 移除 prefers-reduced-motion 静态门控；xjTriggerCatSway 改为 60ms 相位延迟的 rAF 弹簧且结束零漂移', () => {
  assert.equal(CORE_SRC.includes('prefers-reduced-motion'), false, 'core must not keep OS prefers-reduced-motion static gate')

  const snippet = extractBetween(CORE_SRC, 'var xjCatSwayRaf = 0', '\nfunction xjCurrentPos() {')
  let nowMs = 1000
  let rafSeq = 0
  const rafs = new Map()
  const catOverlay = { style: { transform: '' } }
  const root = { classList: { contains: (k) => k === 'xj-cat-riding' } }
  const body = { style: { transform: 'scaleY(0.88) scaleX(1.05)' } }
  const ctx = {
    Math, Number, isFinite, parseFloat, String,
    performance: { now: () => nowMs },
    Date: { now: () => nowMs },
    requestAnimationFrame: (cb) => { const id = ++rafSeq; rafs.set(id, cb); return id },
    cancelAnimationFrame: (id) => { rafs.delete(id) },
    root, catOverlayImg: catOverlay, body,
  }
  vm.runInNewContext(snippet, ctx)
  const rafCount = () => rafs.size
  const step = (dt) => {
    nowMs += dt
    const batch = Array.from(rafs.entries())
    rafs.clear()
    for (const [, cb] of batch) cb(nowMs)
  }

  ctx.xjTriggerCatSway()
  assert.equal(rafCount(), 1)
  // 重新触发会取消旧 rAF，不叠加
  ctx.xjTriggerCatSway()
  assert.equal(rafCount(), 1)

  // 16ms：仍在 60ms 相位延迟内，不写 transform
  step(16)
  assert.equal(catOverlay.style.transform, '')
  assert.equal(rafCount(), 1)

  // 越过 60ms 相位延迟：开始二次跟随写入 rotate
  step(64)
  assert.ok(/^rotate\(-?\d/.test(catOverlay.style.transform), 'expected rotate transform after 60ms delay, got ' + catOverlay.style.transform)
  assert.ok(catOverlay.style.transform.indexOf('NaN') < 0)

  // 弹簧自然衰减并停止：rAF 归零且 transform 清空（零漂移）
  let guard = 0
  while (rafCount() > 0 && guard++ < 600) step(16.67)
  assert.equal(rafCount(), 0, 'spring must stop rAF after settling')
  assert.equal(catOverlay.style.transform, '', 'must clear inline transform on settle (zero drift)')
  assert.equal(ctx.xjCatSwayAngle, 0)
  assert.equal(ctx.xjCatSwayVel, 0)

  // 未骑猫时不启动
  const ctx2Root = { classList: { contains: () => false } }
  ctx.root = ctx2Root
  ctx.xjTriggerCatSway()
  assert.equal(rafCount(), 0)
})

function makeTypingSandbox() {
  const posLine = CORE_SRC.split('\n').find((l) => l.startsWith('var XJ_TH_POS = '))
  const thVarLine = CORE_SRC.slice(CORE_SRC.indexOf('var xjTh = '), CORE_SRC.indexOf('\nfunction xjDprSnap'))
  const thSnippet = extractBetween(CORE_SRC, '// ---------- 7. 打字双手', 'function xjStartThLoop() {')

  let nowMs = 2000
  let frame = 'idle'
  const root = createFakeEl('div')
  const body = createFakeEl('div')
  root.appendChild(body)
  const fake2d = {
    save: () => {}, restore: () => {}, setTransform: () => {}, clearRect: () => {},
    translate: () => {}, rotate: () => {}, scale: () => {}, beginPath: () => {},
    closePath: () => {}, moveTo: () => {}, lineTo: () => {}, ellipse: () => {},
    fill: () => {}, stroke: () => {}, globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1,
  }
  let activeEl = { tagName: 'TEXTAREA', isContentEditable: false }
  let loopStarted = 0
  const ctx = {
    Math, Number, String, isFinite,
    root, body,
    window: { devicePixelRatio: 2 },
    document: {
      get activeElement() { return activeEl },
      createElement: (tag) => {
        const el = createFakeEl(tag)
        if (String(tag).toLowerCase() === 'canvas') el.getContext = () => fake2d
        return el
      },
    },
    performance: { now: () => nowMs },
    xjThCanvas: null,
    xjThCtx: null,
    xjThActiveUntil: 0,
    xjThAudioCtx: null,
    xjThLastSoundAt: 0,
    xjTypingHandsCfg: { enabled: true, preset: 'default', position: 50, spacing: 24, color: '#FFEDE6', stroke: '#4C2326', afterimage: true, bodyPress: true, sound: false },
    xjComposingNow: () => false,
    xjExpressionFrame: () => frame,
    xjStartThLoop: () => { loopStarted += 1 },
  }
  vm.runInNewContext(posLine + '\n' + thVarLine + '\n' + thSnippet, ctx)
  return {
    ctx, root, body, setFrame: (f) => { frame = f },
    getLoopStarts: () => loopStarted,
    setActiveEl: (el) => { activeEl = el },
  }
}

test('项7 typing 帧（default_typing 原画自带手部）且启用手手打字时隐藏画布防重影，非 typing 帧恢复正常', () => {
  const { ctx, root, setFrame, getLoopStarts } = makeTypingSandbox()
  ctx.xjTypingHandsSync()
  assert.ok(ctx.xjThCanvas, 'canvas created')

  // 模拟正处于打字窗口：activeUntil 未到
  ctx.xjThActiveUntil = ctx.performance.now() + 5000

  // typing 帧：sync 隐藏画布
  setFrame('typing')
  ctx.xjTypingHandsSync()
  assert.equal(ctx.xjThCanvas.style.display, 'none')

  // typing 帧按键：不显示画布、不加 xj-th-press（原画负责手部动作）
  ctx.xjThOnKeyDown({ code: 'KeyA' })
  assert.equal(ctx.xjThCanvas.style.display, 'none', 'typing frame must keep the typing-hands canvas hidden')
  assert.equal(root.classList.contains('xj-th-press'), false)
  assert.equal(ctx.xjTh.pressT[0], 1)
  assert.ok(getLoopStarts() >= 1)

  // 回到 idle 帧：正常显示画布并加 bodyPress
  setFrame('idle')
  ctx.xjThOnKeyDown({ code: 'KeyD' })
  assert.equal(ctx.xjThCanvas.style.display, 'block')
  assert.equal(root.classList.contains('xj-th-press'), true)

  // idle 激活态下切入 typing 帧再 sync -> 隐藏
  setFrame('typing')
  ctx.xjTypingHandsSync()
  assert.equal(ctx.xjThCanvas.style.display, 'none')
})
