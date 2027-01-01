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
  assert.ok(
    CORE_SRC.includes('.xj-typing-hands{position:absolute;right:var(--xj-sprite-right,0px);bottom:-11.89%;width:59.45%;height:71.34%'),
    '.xj-typing-hands must align with .xj-img sprite box'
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

function makeTypingHandsSandbox() {
  const thVarLine = CORE_SRC.slice(CORE_SRC.indexOf('var xjTh = '), CORE_SRC.indexOf('\nfunction xjDprSnap'))
  const thSnippet = extractBetween(CORE_SRC, '// ---------- 7. 打字双手', 'function xjStartThLoop() {')

  let nowMs = 2000
  const root = createFakeEl('div')
  const body = createFakeEl('div')
  root.appendChild(body)

  const drawLog = { ellipses: 0, paths: 0, fills: 0, strokes: 0, fillStyles: [], strokeStyles: [] }
  const fake2d = {
    save: () => {},
    restore: () => {},
    setTransform: () => {},
    clearRect: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    beginPath: () => { drawLog.paths += 1 },
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    ellipse: () => { drawLog.ellipses += 1 },
    fill: function () { drawLog.fills += 1; drawLog.fillStyles.push(this.fillStyle) },
    stroke: function () { drawLog.strokes += 1; drawLog.strokeStyles.push(this.strokeStyle) },
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
  }

  let activeEl = { tagName: 'TEXTAREA', isContentEditable: false }
  let loopStarted = 0

  const ctx = {
    Math,
    Number,
    String,
    isFinite,
    root,
    body,
    window: { devicePixelRatio: 2 },
    document: {
      get activeElement() { return activeEl },
      createElement: (tag) => {
        const el = createFakeEl(tag)
        if (String(tag).toLowerCase() === 'canvas') {
          el.getContext = () => fake2d
        }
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
    xjExpressionFrame: () => 'idle',
    xjStartThLoop: () => { loopStarted += 1 },
  }
  vm.runInNewContext(`${thVarLine}\n${thSnippet}`, ctx)

  return {
    ctx,
    root,
    body,
    drawLog,
    setActiveEl: (el) => { activeEl = el },
    getLoopStarts: () => loopStarted,
    advanceMs: (ms) => { nowMs += ms },
    now: () => nowMs,
  }
}

test('打字双手：挂载在 .xj-body 内、默认轴线严格左右对称、spacing 增减单调且禁用清理状态', () => {
  const { ctx, root, body } = makeTypingHandsSandbox()
  ctx.xjTypingHandsSync()

  assert.ok(ctx.xjThCanvas, 'canvas should be created')
  assert.equal(ctx.xjThCanvas.parentNode, body, 'typing hands canvas must mount inside .xj-body, not .xj-root')
  assert.ok(Math.abs((ctx.xjTh.x[0] + ctx.xjTh.x[1]) - 1.0) < 1e-6, 'hands must be symmetric around position=50')
  assert.ok(ctx.xjTh.x[0] < 0.5 && ctx.xjTh.x[1] > 0.5)

  const spread24 = ctx.xjTh.x[1] - ctx.xjTh.x[0]
  ctx.xjTypingHandsCfg.spacing = 60
  ctx.xjTypingHandsSync()
  const spread60 = ctx.xjTh.x[1] - ctx.xjTh.x[0]
  assert.ok(spread60 > spread24, 'larger spacing must increase hand spread')

  root.classList.add('xj-th-press')
  ctx.xjTypingHandsCfg.enabled = false
  ctx.xjTypingHandsSync()
  assert.equal(ctx.xjThCanvas.style.display, 'none')
  assert.equal(root.classList.contains('xj-th-press'), false)
})

test('打字双手：键位左右分工、输入法/快捷键过滤、240Hz 触底压扁弹簧与超椭圆小手绘制', () => {
  const { ctx, root, drawLog, setActiveEl, getLoopStarts, now } = makeTypingHandsSandbox()
  ctx.xjTypingHandsSync()

  // 修饰键 / 重复键 / 输入法合成 / 非编辑框均不触发
  ctx.xjThOnKeyDown({ code: 'KeyA', ctrlKey: true })
  ctx.xjThOnKeyDown({ code: 'KeyA', repeat: true })
  ctx.xjThOnKeyDown({ code: 'KeyA', isComposing: true })
  setActiveEl({ tagName: 'DIV', isContentEditable: false })
  ctx.xjThOnKeyDown({ code: 'KeyA' })
  assert.equal(getLoopStarts(), 0)

  // 恢复可编辑框：左手 KeyA、右手 KeyL、中间 Space 交替
  setActiveEl({ tagName: 'TEXTAREA', isContentEditable: false })
  ctx.xjThOnKeyDown({ code: 'KeyA' })
  assert.equal(ctx.xjTh.pressT[0], 1)
  assert.equal(ctx.xjTh.pressT[1], 0)
  assert.equal(root.classList.contains('xj-th-press'), true)

  ctx.xjThOnKeyDown({ code: 'KeyL' })
  assert.equal(ctx.xjTh.pressT[1], 1)

  // 240Hz 子步推进，左手应触底并激发压扁弹簧 squash > 0
  for (let i = 0; i < 40; i++) ctx.xjStepTh(1 / 240)
  assert.equal(ctx.xjTh.hit[0], true, 'left hand must hit desk bottom and trigger squash')
  assert.ok(ctx.xjTh.y[0] > 0.85, `expected left hand y > 0.85, got ${ctx.xjTh.y[0]}`)
  assert.ok(ctx.xjTh.squash[0] > 0.05, `expected squash > 0.05, got ${ctx.xjTh.squash[0]}`)

  // 绘制检查：关闭残影时每只手仅 1 个超椭圆主轮廓 + 1 个顶部高光，绝无五指/拇指多椭圆
  ctx.xjTypingHandsCfg.afterimage = false
  ctx.xjStepTh(1 / 240)
  assert.equal(ctx.xjTh.trail.length, 0)
  drawLog.ellipses = 0
  drawLog.strokes = 0
  drawLog.fillStyles.length = 0
  drawLog.strokeStyles.length = 0
  ctx.xjDrawTh(now())
  assert.equal(drawLog.strokes, 4, '2 superellipse hand outlines + 2 (+/-) symbols should be stroked')
  assert.equal(drawLog.ellipses, 2, 'only 2 subtle top highlight ellipses (1 per hand), no 5-finger mittens')
  assert.ok(drawLog.fillStyles.includes('#FFEDE6'))
  assert.ok(drawLog.strokeStyles.includes('#4C2326'))

  // 松手后复位
  ctx.xjThOnKeyUp({ code: 'KeyA' })
  assert.equal(ctx.xjTh.pressT[0], 0)
  for (let i = 0; i < 120; i++) ctx.xjStepTh(1 / 240)
  assert.ok(Math.abs(ctx.xjTh.y[0]) < 0.05, 'left hand must return near rest after keyup')
})
