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
  assert.ok(s >= 0, `start marker not found: ${startMarker}`)
  const e = src.indexOf(endMarker, s)
  assert.ok(e > s, `end marker not found: ${endMarker}`)
  return src.slice(s, e)
}

function createFakeEl(tag) {
  const classes = new Set()
  const attrs = new Map()
  const children = []
  const el = {
    tagName: String(tag || 'DIV').toUpperCase(),
    className: '',
    style: {},
    children,
    parentNode: null,
    clientWidth: 160,
    clientHeight: 170,
    width: 0,
    height: 0,
    _offsetReads: 0,
    get offsetWidth() {
      this._offsetReads += 1
      return 160
    },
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
  }
  return el
}

function makeBounceSandbox() {
  const pressSnippet = extractBetween(CORE_SRC, 'function pressDown() {', '  if (pressOn === false) {\n    try { releasePlayed = true }') + '\n}'
  const bounceSnippet = extractBetween(CORE_SRC, '// ---------- 4. 按压弹簧 / 入场动效 ----------', 'function xjPlayEntryEffect() {')

  let nowMs = 1000
  let rafSeq = 0
  const rafQueue = new Map()
  const body = createFakeEl('div')
  body.style.transition = ''
  body.style.transform = 'scaleY(1) scaleX(1)'

  const ctx = {
    Math,
    Number,
    isFinite,
    body,
    SQUISH: 'scaleY(0.88) scaleX(1.05)',
    PRESS_VISUAL_TAP_MS: 32,
    pressVisualStartedAt: 0,
    pressing: false,
    pressOn: false,
    playPress: () => {},
    xjTriggerCatSway: () => {},
    currentRole: { id: 'default' },
    xjQbRaf: 0,
    xjQbSpring: null,
    xjQbStartSx: 1,
    xjQbStartSy: 1,
    performance: { now: () => nowMs },
    requestAnimationFrame: (cb) => {
      const id = ++rafSeq
      rafQueue.set(id, cb)
      return id
    },
    cancelAnimationFrame: (id) => {
      rafQueue.delete(id)
    },
  }
  vm.runInNewContext(`${bounceSnippet}\n${pressSnippet}`, ctx)

  function stepFrame(dtMs = 16.67) {
    nowMs += dtMs
    const batch = Array.from(rafQueue.entries())
    rafQueue.clear()
    for (const [, cb] of batch) cb(nowMs)
  }

  function advanceMs(ms) {
    nowMs += ms
  }

  return { ctx, body, stepFrame, advanceMs, getRafCount: () => rafQueue.size }
}

function parseScale(transform) {
  const s = String(transform || '')
  let m = /scale\(([-\d.]+),([-\d.]+)\)/.exec(s)
  if (m) return { sx: Number(m[1]), sy: Number(m[2]) }
  const my = /scaleY\(([-\d.]+)\)/.exec(s)
  const mx = /scaleX\(([-\d.]+)\)/.exec(s)
  if (my && mx) return { sx: Number(mx[1]), sy: Number(my[1]) }
  return null
}

test('CSS 守卫：.xj-body 保留 0.22s 弹簧曲线且 .xj-dragging 绝不清空其 transition', () => {
  assert.ok(
    CORE_SRC.includes('.xj-body{position:absolute;left:0;top:0;width:100%;height:100%;transform-origin:50% 100%;transition:transform .22s cubic-bezier(.34,1.56,.64,1)}'),
    '.xj-body must keep native cubic-bezier spring transition'
  )
  assert.equal(
    CORE_SRC.includes('.xj-root.xj-dragging .xj-body{transition:none}'),
    false,
    '.xj-root.xj-dragging must NOT disable .xj-body transition'
  )
  assert.equal(
    CORE_SRC.includes('.xj-typing-hands'),
    false,
    'standalone Canvas .xj-typing-hands CSS must be removed'
  )
})

test('按压与回弹 classic 模式：默认启用、按下不杀过渡、<32ms 极短轻点补压扁帧后再回弹', () => {
  const { ctx, body, advanceMs, getRafCount } = makeBounceSandbox()

  assert.deepEqual({ ...ctx.xjRoleBounce() }, { mode: 'classic', level: 50 })

  // 1) 极短轻点（10ms < 32ms）：松手时必须触发同步重排补帧，再回到 scale(1,1)
  const readsBefore = body._offsetReads
  ctx.pressDown()
  assert.equal(body.style.transform, 'scaleY(0.88) scaleX(1.05)')
  assert.equal(body.style.transition, '')
  assert.equal(getRafCount(), 0)

  advanceMs(10)
  ctx.pressUp()
  assert.equal(body._offsetReads, readsBefore + 1, 'short tap must force reflow to commit squish frame')
  assert.equal(body.style.transition, '')
  assert.equal(body.style.transform, 'scaleY(1) scaleX(1)')

  // 2) 长按（120ms >= 32ms）：松手直接回弹，无需冗余重排
  const readsBeforeLong = body._offsetReads
  ctx.pressDown()
  advanceMs(120)
  ctx.pressUp()
  assert.equal(body._offsetReads, readsBeforeLong)
  assert.equal(body.style.transform, 'scaleY(1) scaleX(1)')
})

test('按压与回弹 240Hz 弹簧模式：soft/bouncy/jelly 体积守恒、横向允许过冲且按能量渐隐收敛', () => {
  const peaks = {}
  for (const mode of ['soft', 'bouncy', 'jelly']) {
    const { ctx, body, stepFrame, getRafCount } = makeBounceSandbox()
    ctx.currentRole = { id: 'default', qBounce: { mode, level: 70 } }

    ctx.pressDown()
    assert.ok(getRafCount() > 0, `${mode} pressDown must schedule rAF`)
    for (let i = 0; i < 6; i++) stepFrame(16.67)
    const downScale = parseScale(body.style.transform)
    assert.ok(downScale && downScale.sx > 1.01 && downScale.sy < 0.98, `${mode} must visibly squish on pressDown`)

    ctx.pressUp()
    let minSx = 1
    let maxSy = 1
    for (let i = 0; i < 90; i++) {
      stepFrame(16.67)
      const sc = parseScale(body.style.transform)
      if (sc) {
        if (sc.sx < minSx) minSx = sc.sx
        if (sc.sy > maxSy) maxSy = sc.sy
      }
      if (getRafCount() === 0) break
    }
    assert.ok(minSx < 0.998, `${mode} horizontal scaleX must overshoot below 1.0 (got ${minSx})`)
    assert.ok(maxSy > 1.005, `${mode} vertical scaleY must overshoot above 1.0 (got ${maxSy})`)
    assert.equal(getRafCount(), 0, `${mode} spring must cleanly stop rAF after settling`)
    assert.equal(body.style.transform, 'scaleY(1) scaleX(1)')
    assert.equal(body.style.transition, '')
    peaks[mode] = maxSy
  }
  assert.ok(peaks.jelly > peaks.bouncy && peaks.bouncy > peaks.soft, `expected jelly > bouncy > soft, got ${JSON.stringify(peaks)}`)

  // 单独验证 xjSettleDesktopPress：高能量不截断，极低能量渐隐至 0
  const { ctx } = makeBounceSandbox()
  assert.equal(ctx.xjSettleDesktopPress(-0.08, -1.2, true), -0.08)
  assert.equal(ctx.xjSettleDesktopPress(0.001, 0.01, true), 0)
  assert.equal(ctx.xjSettleDesktopPress(0.0005, 0.005, false), 0)
})

test('按压与回弹 none 模式：按下和松手均零形变且不启动 rAF', () => {
  const { ctx, body, getRafCount } = makeBounceSandbox()
  ctx.currentRole = { id: 'default', qBounce: { mode: 'none', level: 100 } }
  ctx.pressDown()
  assert.equal(body.style.transform, 'scaleY(1) scaleX(1)')
  assert.equal(getRafCount(), 0)
  ctx.pressUp()
  assert.equal(body.style.transform, 'scaleY(1) scaleX(1)')
  assert.equal(getRafCount(), 0)
})

function makeTypingMultiFrameSandbox() {
  const exprStart = CORE_SRC.indexOf('var XJ_TYPING_FRAMES = ')
  const exprEnd = CORE_SRC.indexOf('function xjExpressionActive()')
  const thSnippet = extractBetween(CORE_SRC, '// ---------- 7. 打字多帧动画 ----------', '// ---------- 配置应用与 tick ----------')

  let nowMs = 2000
  const FakeDate = function () { return new Date(nowMs) }
  FakeDate.now = () => nowMs
  const timers = new Map()
  let timerSeq = 0
  const root = createFakeEl('div')
  const body = createFakeEl('div')
  root.appendChild(body)
  let activeEl = { tagName: 'TEXTAREA', isContentEditable: false }
  let applyCount = 0
  const preloaded = []
  function FakeImage() {
    this._src = ''
    Object.defineProperty(this, 'src', {
      get() { return this._src },
      set(v) { this._src = v; preloaded.push(v) },
    })
  }
  const ctx = {
    Date: FakeDate,
    Math,
    Number,
    String,
    isFinite,
    root,
    body,
    IMG_URL: '/xiaojiang/image.webp',
    currentRole: { id: 'default', name: '默认', url: '/xiaojiang/image.webp' },
    xjExpressionIsDefaultRole: () => true,
    xjExpressionApply: () => { applyCount += 1; return true },
    xjComposingNow: () => false,
    xjTypingHandsCfg: { enabled: true, bodyPress: true, sound: false },
    xjThAudioCtx: null,
    xjThLastSoundAt: 0,
    Image: FakeImage,
    window: {},
    document: {
      get activeElement() { return activeEl },
    },
    performance: { now: () => nowMs },
    setTimeout: (fn, ms) => { const id = ++timerSeq; timers.set(id, { fn, at: nowMs + ms }); return id },
    clearTimeout: (id) => { timers.delete(id) },
  }
  vm.runInNewContext(`${CORE_SRC.slice(exprStart, exprEnd)}\n${thSnippet}`, ctx)
  return {
    ctx,
    root,
    preloaded,
    setActiveEl: (el) => { activeEl = el },
    getApplyCount: () => applyCount,
    advanceMs: (ms) => {
      nowMs += ms
      for (const [id, t] of Array.from(timers.entries())) {
        if (nowMs >= t.at) { timers.delete(id); t.fn() }
      }
    },
  }
}

test('打字多帧动画：循环 4 帧、预加载、0.9 秒自动恢复及禁用清理', () => {
  const { ctx, root, preloaded, advanceMs } = makeTypingMultiFrameSandbox()
  ctx.xjTypingHandsSync()
  assert.equal(preloaded.length, 4, 'must preload typing + typing_1..3 frames')
  assert.deepEqual(preloaded.map((s) => s.split('frame=')[1]), ['typing', 'typing_1', 'typing_2', 'typing_3'])

  ctx.xjThOnKeyDown({ code: 'KeyA' })
  assert.equal(ctx.XJ_TYPING_FRAMES[ctx.xjUserTypingIdx], 'typing_1')
  assert.equal(root.classList.contains('xj-th-press'), true)
  ctx.xjThOnKeyDown({ code: 'KeyS' })
  assert.equal(ctx.XJ_TYPING_FRAMES[ctx.xjUserTypingIdx], 'typing_2')
  ctx.xjThOnKeyDown({ code: 'KeyD' })
  assert.equal(ctx.XJ_TYPING_FRAMES[ctx.xjUserTypingIdx], 'typing_3')
  ctx.xjThOnKeyDown({ code: 'KeyF' })
  assert.equal(ctx.XJ_TYPING_FRAMES[ctx.xjUserTypingIdx], 'typing')

  // 松键移除按压类，停手 920ms 后自动结束打字窗口
  ctx.xjThOnKeyUp()
  assert.equal(root.classList.contains('xj-th-press'), false)
  advanceMs(500)
  assert.ok(ctx.xjUserTypingUntil > 2000)
  advanceMs(450)
  assert.equal(ctx.xjUserTypingUntil, 0)

  // 禁用立即清理状态
  ctx.xjThOnKeyDown({ code: 'KeyG' })
  assert.ok(ctx.xjUserTypingUntil > 0)
  ctx.xjTypingHandsCfg.enabled = false
  ctx.xjTypingHandsSync()
  assert.equal(ctx.xjUserTypingUntil, 0)
  assert.equal(root.classList.contains('xj-th-press'), false)
})

test('打字多帧动画：聚焦输入框/输入法/快捷键/重复键过滤及 input type 白名单', () => {
  const { ctx, setActiveEl, getApplyCount } = makeTypingMultiFrameSandbox()
  ctx.xjThOnKeyDown({ code: 'KeyA', ctrlKey: true })
  ctx.xjThOnKeyDown({ code: 'KeyA', metaKey: true })
  ctx.xjThOnKeyDown({ code: 'KeyA', altKey: true })
  ctx.xjThOnKeyDown({ code: 'KeyA', repeat: true })
  ctx.xjThOnKeyDown({ code: 'KeyA', isComposing: true })
  ctx.xjThOnKeyDown({ code: 'KeyA', keyCode: 229 })
  setActiveEl({ tagName: 'DIV', isContentEditable: false })
  ctx.xjThOnKeyDown({ code: 'KeyA' })
  setActiveEl({ tagName: 'INPUT', type: 'password', isContentEditable: false })
  ctx.xjThOnKeyDown({ code: 'KeyA' })
  setActiveEl({ tagName: 'INPUT', type: 'number', isContentEditable: false })
  ctx.xjThOnKeyDown({ code: 'KeyA' })
  assert.equal(getApplyCount(), 0)

  for (const tp of ['text', 'search', 'url', 'email']) {
    setActiveEl({ tagName: 'INPUT', type: tp, isContentEditable: false })
    ctx.xjThOnKeyDown({ code: 'KeyA' })
  }
  setActiveEl({ tagName: 'DIV', isContentEditable: true })
  ctx.xjThOnKeyDown({ code: 'KeyB' })
  assert.equal(getApplyCount(), 5)
})
