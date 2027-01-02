import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import { createXiaojiangHost } from '../lib/xiaojiang-host.mjs'
import { buildGlobalOverlayClientScript } from '../lib/xiaojiang-overlay-client.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const RHYTHM_PATH = path.join(ROOT, 'assets', 'xiaojiang-rhythm.js')
const CORE_PATH = path.join(ROOT, 'assets', 'xiaojiang-widget-core.js')

function loadRhythmEngine() {
  const code = fs.readFileSync(RHYTHM_PATH, 'utf8')
  const ctx = {
    Math, Number, Array, Object, Float32Array, Float64Array, Uint16Array, Map, Set,
    Infinity, NaN, isFinite,
    performance: { now: () => 0 },
    setTimeout, clearTimeout,
  }
  ctx.globalThis = ctx
  ctx.window = ctx
  vm.runInNewContext(code, ctx, { filename: 'xiaojiang-rhythm.js' })
  return ctx
}

function makeBeatBins(phase, halfPhase, t = 0) {
  const floor = 0.02 + 0.008 * (0.5 + 0.5 * Math.sin(t * 0.037))
  const kick = phase < 0.14 ? Math.exp(-phase * 22) * 0.95 : floor
  const hat = Math.abs(halfPhase) < 0.08 ? 0.36 : floor
  const bins = new Float32Array(128)
  for (let k = 0; k < 6; k++) {
    bins[k] = kick
    bins[64 + k] = kick
  }
  for (let k = 32; k < 56; k++) {
    bins[k] = hat
    bins[64 + k] = hat
  }
  return bins
}

test('10 秒周期非阻塞重采样：96 BPM 无缝切换 132 BPM，零断档、gridId 不变、position 单调递增', () => {
  const rt = loadRhythmEngine()
  const switches = []
  const clock = rt.createXiaojiangTempo({
    resampleIntervalMs: 10000,
    onResample: (ev) => switches.push(ev),
  })

  const hopMs = 1000 / 30
  const phase1EndMs = 16000
  const totalEndMs = 30000
  const p96 = 60000 / 96
  const p132 = 60000 / 132

  let lockedAt = -1
  let lockedGridId = null
  let prevPos = -Infinity
  let dropoutAfterSwitch = 0
  let nonMonoSteps = 0
  let maxJump = 0
  let lastBpm = 0

  for (let t = 0; t <= totalEndMs; t += hopMs) {
    const inPhase2 = t >= phase1EndMs
    const period = inPhase2 ? p132 : p96
    const localT = inPhase2 ? (t - phase1EndMs) : t
    const phase = (localT % period) / period
    const bins = makeBeatBins(phase, phase - 0.5, t)
    clock.frame({ time: t, bins })
    const g = clock.read(t)
    if (!inPhase2 && g && lockedAt < 0) {
      lockedAt = t
      lockedGridId = g.gridId
    }
    if (inPhase2 && lockedAt >= 0) {
      if (!g) {
        dropoutAfterSwitch++
      } else {
        assert.equal(g.gridId, lockedGridId, `gridId 不应因切 BPM 而复位：${lockedGridId} -> ${g.gridId}`)
        if (Number.isFinite(prevPos)) {
          const dp = g.position - prevPos
          if (dp < 0) nonMonoSteps++
          if (dp > maxJump) maxJump = dp
        }
        prevPos = g.position
        lastBpm = g.bpm
      }
    } else if (g) {
      prevPos = g.position
      lastBpm = g.bpm
    }
  }

  assert.ok(lockedAt >= 0, '第一阶段 96 BPM 应先锁定')
  assert.equal(dropoutAfterSwitch, 0, `切换阶段不应出现 read(t) 断档，实际 ${dropoutAfterSwitch}`)
  assert.equal(nonMonoSteps, 0, `切换前后 position 应严格单调递增，实际倒退 ${nonMonoSteps} 次`)
  assert.ok(maxJump < 0.6, `切换前后 position 不应暴涨跳变，最大单步 ${maxJump.toFixed(4)}`)
  assert.ok(lastBpm >= 128 && lastBpm <= 136, `132 BPM 阶段最终应切到 128~136，实际 ${lastBpm.toFixed(2)}`)
  assert.ok(switches.length >= 1, '应至少触发 1 次 onResample 回调')
  assert.ok(clock.stats().resampleCount >= 1, 'stats().resampleCount 应 >= 1')
})

test('低信度噪声抗误切：112 BPM 锁定后注入 11 秒低信度非周期干扰不误切', () => {
  const rt = loadRhythmEngine()
  const switches = []
  const clock = rt.createXiaojiangTempo({
    resampleIntervalMs: 10000,
    onResample: (ev) => switches.push(ev),
  })

  const hopMs = 1000 / 30
  const p112 = 60000 / 112
  let seed = 1337
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 4294967296
  }

  let locked = false
  let lastBpm = 0
  for (let t = 0; t <= 12000; t += hopMs) {
    const phase = (t % p112) / p112
    clock.frame({ time: t, bins: makeBeatBins(phase, phase - 0.5, t) })
    const g = clock.read(t)
    if (g) {
      locked = true
      lastBpm = g.bpm
    }
  }
  assert.ok(locked && lastBpm >= 108 && lastBpm <= 116, `应先锁定 112 BPM，实际 ${lastBpm.toFixed(2)}`)

  for (let t = 12000 + hopMs; t <= 23000; t += hopMs) {
    const bins = new Float32Array(128)
    for (let k = 0; k < 64; k++) {
      const v = 0.04 + rand() * 0.055
      bins[k] = v
      bins[64 + k] = v
    }
    clock.frame({ time: t, bins })
    clock.read(t)
  }

  assert.equal(switches.length, 0, `低信度随机抖动不应触发重采样切 BPM，实际触发 ${switches.length} 次`)
  assert.equal(clock.stats().resampleCount, 0)
})

test('10 秒周期探测直达路径：120 BPM 切 127 BPM 触发 periodic_10s 且零断档单调', () => {
  const rt = loadRhythmEngine()
  const switches = []
  const clock = rt.createXiaojiangTempo({
    resampleIntervalMs: 10000,
    onResample: (ev) => switches.push(ev),
  })

  const hopMs = 1000 / 30
  const phase1EndMs = 12000
  const totalEndMs = 28000
  const p120 = 60000 / 120
  const p127 = 60000 / 127

  let lockedAt = -1
  let lockedGridId = null
  let prevPos = -Infinity
  let dropoutAfterSwitch = 0
  let nonMonoSteps = 0
  let maxJump = 0
  let lastBpm = 0

  for (let t = 0; t <= totalEndMs; t += hopMs) {
    const inPhase2 = t >= phase1EndMs
    const period = inPhase2 ? p127 : p120
    const localT = inPhase2 ? (t - phase1EndMs + 0.34 * p127) : t
    const phase = (localT % period) / period
    clock.frame({ time: t, bins: makeBeatBins(phase, phase - 0.5, t) })
    const g = clock.read(t)
    if (!inPhase2 && g && lockedAt < 0) {
      lockedAt = t
      lockedGridId = g.gridId
    }
    if (inPhase2 && lockedAt >= 0) {
      if (!g) {
        dropoutAfterSwitch++
      } else {
        assert.equal(g.gridId, lockedGridId, `gridId 不应因 periodic_10s 切 BPM 而复位：${lockedGridId} -> ${g.gridId}`)
        if (Number.isFinite(prevPos)) {
          const dp = g.position - prevPos
          if (dp < 0) nonMonoSteps++
          if (dp > maxJump) maxJump = dp
        }
        prevPos = g.position
        lastBpm = g.bpm
      }
    } else if (g) {
      prevPos = g.position
      lastBpm = g.bpm
    }
  }

  assert.ok(lockedAt >= 0, '第一阶段 120 BPM 应先锁定')
  assert.equal(dropoutAfterSwitch, 0, `切换阶段不应出现 read(t) 断档，实际 ${dropoutAfterSwitch}`)
  assert.equal(nonMonoSteps, 0, `切换前后 position 应严格单调递增，实际倒退 ${nonMonoSteps} 次`)
  assert.ok(maxJump < 0.6, `切换前后 position 不应暴涨跳变，最大单步 ${maxJump.toFixed(4)}`)
  assert.ok(lastBpm >= 124 && lastBpm <= 130, `127 BPM 阶段最终应切到 124~130，实际 ${lastBpm.toFixed(2)}`)
  assert.ok(switches.some((ev) => ev.source === 'periodic_10s'), `应触发 source=periodic_10s，实际：${JSON.stringify(switches)}`)
})

function extractBetween(src, start, end) {
  const s = src.indexOf(start)
  assert.ok(s >= 0, `missing start marker: ${start}`)
  const e = src.indexOf(end, s + start.length)
  assert.ok(e > s, `missing end marker: ${end}`)
  return src.slice(s, e)
}

test('独立平滑律动动画：.xj-rhythm-wrap 嵌套与无 CSS transition、无回弹及独立 transform 控制', () => {
  const core = fs.readFileSync(CORE_PATH, 'utf8')

  // CSS 与 DOM 嵌套守卫
  const cssLine = '.xj-rhythm-wrap{position:absolute;left:0;top:0;width:100%;height:100%;transform-origin:50% 100%;will-change:transform}'
  assert.ok(core.includes(cssLine), '应定义无 transition 的 .xj-rhythm-wrap 样式')
  assert.ok(core.includes('rhythmWrap.appendChild(body)\nstateWrap.appendChild(rhythmWrap)\nroot.appendChild(stateWrap)'), 'rhythmWrap 应嵌套在 stateWrap 与 body 之间')

  // 律动路径严禁 Q-bounce / xj-th-press / 弹性 body.animate
  const onLockSrc = extractBetween(core, 'function xjOnRhythmLock()', 'function xjOnStateMotion(')
  assert.ok(!onLockSrc.includes('body.animate'), 'xjOnRhythmLock 不应调用 body.animate 弹跳')
  assert.ok(onLockSrc.includes('xjSpawnLockNotes()'), 'xjOnRhythmLock 应保留音符粒子')

  const pressSrc = extractBetween(core, 'window.__xiaojiangRhythmPress = function (beat)', 'window.__xiaojiangApplyRhythmConfig = function (cfg)')
  const swayBranch = extractBetween(pressSrc, '} else {\n        try { if (typeof xjQbStop', 'return true')
  assert.ok(!swayBranch.includes('xjQbouncePressDown'), 'sway 分支不应触发 xjQbouncePressDown')
  assert.ok(swayBranch.includes('xjRhythmMotionBeat(beat)'), 'sway 分支应驱动独立律动动画')
  assert.ok(swayBranch.includes("body.style.transform = ''"), 'sway 分支应清空遗留 body.style.transform')
  const bounceBranch = extractBetween(pressSrc, "if (style === 'bounce') {", '} else {')
  assert.ok(bounceBranch.includes('xjRhythmMotionStop(true)'), 'bounce 分支应先停止 sway 动画')
  assert.ok(bounceBranch.includes('xjQbouncePressDown'), 'bounce 分支应还原原版 Q-bounce 下压')
  assert.ok(bounceBranch.includes('scaleY(') && bounceBranch.includes('scaleX('), 'bounce 分支无弹簧时应回退 scaleY/scaleX')

  const simSrc = extractBetween(core, "} else if (mode === 'bpm72') {", "} else if (mode === 'exhausted_1pct') {")
  assert.ok(!simSrc.includes('body.animate'), 'bpm72 模拟不应使用弹性 body.animate')
  assert.ok(simSrc.includes('xjRhythmMotionBeat('), 'bpm72 模拟应驱动 xjRhythmMotionBeat')

  // 沙盒实跑独立律动与清理
  const makeClassList = () => {
    const s = new Set()
    return {
      add: (c) => s.add(c),
      remove: (c) => s.delete(c),
      toggle: (c, v) => (v === undefined ? (s.has(c) ? (s.delete(c), false) : (s.add(c), true)) : (v ? s.add(c) : s.delete(c), Boolean(v))),
      contains: (c) => s.has(c),
    }
  }
  const rootEl = { classList: makeClassList(), appendChild() {}, querySelectorAll: () => [] }
  const rhythmWrapEl = { style: { transform: '' } }
  const bodyEl = { style: { transform: '' } }
  let fakeNow = 200000
  const FakeDate = function () { return new Date(fakeNow) }
  FakeDate.now = () => fakeNow
  const ctx = {
    Date: FakeDate,
    Math, Number, String, Boolean, isFinite,
    performance: { now: () => fakeNow },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    window: { __XJ_DESKTOP_MODE__: false, addEventListener() {}, removeEventListener() {} },
    document: null,
    root: rootEl,
    rhythmWrap: rhythmWrapEl,
    body: bodyEl,
    drag: { active: false },
    xjExpression: { running: false, base: 'idle', persistentGrin: false },
    xjDesktopIdleStage: '',
    xjRhythmPressActive: false,
    xjRhythmFrame: '',
    xjUserTypingUntil: 0,
    xjExpressionApply: () => true,
  }
  ctx.globalThis = ctx
  const sectionSrc = extractBetween(core, '// ---------- 桌面模式与音乐律动桥接接口 ----------', 'window.__xiaojiangRunDesktopLanding = function ()')
  vm.runInNewContext(sectionSrc, ctx, { filename: 'xj-rhythm-motion-sandbox.js' })

  ctx.xjRhythmMotionBeat({ beat: 0, period: 500, bpm: 120, strength: 1 })
  assert.equal(rhythmWrapEl.style.transformOrigin, '50% 88%', 'sway 应设置 transform-origin: 50% 88%')
  assert.match(rhythmWrapEl.style.transform, /translate3d\([^,]+,0,0\)/, 'sway 应仅做纯水平位移（零垂直 ty）')
  assert.match(rhythmWrapEl.style.transform, /rotate\(/, 'sway 应包含 rotate 平滑摆角')
  assert.equal(rhythmWrapEl.style.transform.includes('scale'), false, 'sway 不应包含 scale/scaleY 上下弹')
  assert.equal(bodyEl.style.transform, '', '独立律动不应写入 body.style.transform')

  ctx.xjRhythmMotionStop(true)
  assert.equal(rhythmWrapEl.style.transform, '', 'immediate stop 应清空 rhythmWrap.style.transform')
  assert.equal(rhythmWrapEl.style.transformOrigin, '', 'immediate stop 应清空 rhythmWrap.style.transformOrigin')
})

test('全局 60 秒打盹与 30 秒端茶摸鱼（非桌面模式生效，律动期间不误睡）', () => {
  const core = fs.readFileSync(CORE_PATH, 'utf8')
  const sectionSrc = extractBetween(core, '// ---------- 桌面模式与音乐律动桥接接口 ----------', 'window.__xiaojiangOnRhythmFrame = function (frame)')

  let fakeNow = 500000
  const FakeDate = function () { return new Date(fakeNow) }
  FakeDate.now = () => fakeNow
  let intervalMs = 0
  let intervalFn = null
  const classSet = new Set()
  const rootEl = {
    classList: {
      add: (c) => classSet.add(c),
      remove: (c) => classSet.delete(c),
      toggle: (c, v) => (v === undefined ? (classSet.has(c) ? (classSet.delete(c), false) : (classSet.add(c), true)) : (v ? classSet.add(c) : classSet.delete(c), Boolean(v))),
      contains: (c) => classSet.has(c),
    },
    appendChild() {},
    querySelectorAll: () => [],
  }
  const ctx = {
    Date: FakeDate,
    Math, Number, String, Boolean, isFinite,
    performance: { now: () => fakeNow },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: (fn, ms) => { intervalFn = fn; intervalMs = ms; return 99 },
    clearInterval: () => {},
    window: { __XJ_DESKTOP_MODE__: false, addEventListener() {}, removeEventListener() {} },
    document: null,
    root: rootEl,
    rhythmWrap: { style: { transform: '' } },
    body: { style: { transform: '' } },
    drag: { active: false },
    xjExpression: { running: false, base: 'idle', persistentGrin: false },
    xjDesktopIdleStage: '',
    xjRhythmPressActive: false,
    xjRhythmFrame: '',
    xjUserTypingUntil: 0,
    xjExpressionApply: () => true,
  }
  ctx.globalThis = ctx
  vm.runInNewContext(sectionSrc, ctx, { filename: 'xj-global-sleep-sandbox.js' })

  // 非桌面模式也必须能启动打盹监听
  ctx.xjStartIdleBreathWatcher()
  assert.equal(intervalMs, 2000, '全局空闲监听应以 2000ms 周期运行')
  assert.equal(typeof intervalFn, 'function')

  // 25s -> idle
  fakeNow = 500000 + 25000
  assert.equal(ctx.xjSyncDesktopIdleStage(), '')
  assert.equal(classSet.has('xj-idle-breath'), false)

  // 35s -> chill
  fakeNow = 500000 + 35000
  assert.equal(ctx.xjSyncDesktopIdleStage(), 'chill')
  assert.equal(classSet.has('xj-idle-breath'), false)

  // 60s -> sleep + xj-idle-breath
  fakeNow = 500000 + 60000
  assert.equal(ctx.xjSyncDesktopIdleStage(), 'sleep')
  assert.equal(classSet.has('xj-idle-breath'), true)

  // 交互立刻唤醒恢复 idle
  ctx.xjMarkInteraction()
  assert.equal(ctx.xjDesktopIdleStage, '')
  assert.equal(classSet.has('xj-idle-breath'), false)

  // 律动激活时 65s 不进入 sleep
  ctx.xjRhythmMotion.active = true
  fakeNow += 65000
  assert.equal(ctx.xjSyncDesktopIdleStage(), '')
  assert.equal(classSet.has('xj-idle-breath'), false)

  ctx.xjRhythmMotion.active = false
  ctx.xjRhythmFrame = 'music_l'
  assert.equal(ctx.xjSyncDesktopIdleStage(), '')
})

test('rhythmStyle 持久化（sway/bounce/非法值回落）及运行时状态接口同步', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-rhythm-style-'))
  try {
    const host = await createXiaojiangHost({ dataDir: tmp, appDataDir: tmp, panelDataDir: path.join(tmp, 'no-panel') })
    const defRes = JSON.parse((await host.invokeRoute({ method: 'GET', url: '/xiaojiang/rhythm-config.json' })).bodyText)
    assert.equal(defRes.ok, true)
    assert.equal(defRes.rhythm.rhythmStyle, 'sway')

    const bRes = JSON.parse((await host.invokeRoute({
      method: 'PUT',
      url: '/xiaojiang/rhythm-config.json',
      body: JSON.stringify({ rhythmStyle: 'bounce' }),
    })).bodyText)
    assert.equal(bRes.ok, true)
    assert.equal(bRes.rhythm.rhythmStyle, 'bounce')

    const swRes = JSON.parse((await host.invokeRoute({ method: 'GET', url: '/xiaojiang/state-wait.json?since=0&timeoutMs=10' })).bodyText)
    assert.equal(swRes.rhythm.rhythmStyle, 'bounce')

    const badRes = JSON.parse((await host.invokeRoute({
      method: 'PUT',
      url: '/xiaojiang/rhythm-config.json',
      body: JSON.stringify({ rhythmStyle: 'spin_wild' }),
    })).bodyText)
    assert.equal(badRes.ok, true)
    assert.equal(badRes.rhythm.rhythmStyle, 'sway')

    // 重载注入脚本应带上 initialRhythmConfig.rhythmStyle
    const script = buildGlobalOverlayClientScript({
      version: '1.3.0',
      initialRoleId: 'default',
      initialRhythmConfig: { audioBeat: true, typingHandsOnly: false, leadMs: 0, tempoScale: 1, rhythmStyle: 'bounce' },
      bridgeToken: 'tok-style',
    })
    assert.ok(script.includes('"rhythmStyle":"bounce"'))
    host.dispose?.()
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('rhythmStyle 运行时切换：sway 仅驱动 rhythmWrap，bounce 停止 sway 并驱动 body 上下弹与释放清理', () => {
  const core = fs.readFileSync(CORE_PATH, 'utf8')
  const sectionSrc = extractBetween(core, '// ---------- 桌面模式与音乐律动桥接接口 ----------', 'window.__xiaojiangOnRhythmFrame = function (frame)')
  let fakeNow = 800000
  const FakeDate = function () { return new Date(fakeNow) }
  FakeDate.now = () => fakeNow
  const classSet = new Set()
  const rootEl = {
    classList: {
      add: (c) => classSet.add(c),
      remove: (c) => classSet.delete(c),
      toggle: (c, v) => (v === undefined ? (classSet.has(c) ? (classSet.delete(c), false) : (classSet.add(c), true)) : (v ? classSet.add(c) : classSet.delete(c), Boolean(v))),
      contains: (c) => classSet.has(c),
    },
    appendChild() {},
    querySelectorAll: () => [],
  }
  const rhythmWrapEl = { style: { transform: '' } }
  const bodyEl = { style: { transform: '', transition: '' } }
  let qbDownCalls = 0
  let qbStopCalls = 0
  const ctx = {
    Date: FakeDate,
    Math, Number, String, Boolean, isFinite,
    performance: { now: () => fakeNow },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    window: { __XJ_DESKTOP_MODE__: false, __xjRhythmCfg: { audioBeat: true, typingHandsOnly: false, leadMs: 0, tempoScale: 1, rhythmStyle: 'sway' }, addEventListener() {}, removeEventListener() {} },
    document: null,
    root: rootEl,
    rhythmWrap: rhythmWrapEl,
    body: bodyEl,
    drag: { active: false },
    xjExpression: { running: false, base: 'idle', persistentGrin: false },
    xjDesktopIdleStage: '',
    xjRhythmPressActive: false,
    xjRhythmFrame: '',
    xjRhythmBeatParity: 0,
    xjRhythmFrameTimer: 0,
    xjUserTypingUntil: 0,
    xjTypingHandsCfg: { bodyPress: true },
    xjQbSpring: null,
    xjQbouncePressDown: () => { qbDownCalls++; return false },
    xjQbStop: () => { qbStopCalls++ },
    xjTriggerCatSway: () => {},
    xjRhythmCtrl: null,
    xjEnsureRhythmController: () => null,
    xjSupportsMusicAnimRole: () => true,
    xjPreloadMusicAnim: () => {},
    xjExpressionApply: () => true,
  }
  ctx.globalThis = ctx
  vm.runInNewContext(sectionSrc, ctx, { filename: 'xj-rhythm-style-sandbox.js' })

  // sway 模式：默认支持角色切换 music_anim 且仅施加纯左右钟摆摇曳（零 ty / 零 scale）
  ctx.xjExpressionFrame = () => ctx.xjRhythmFrame
  ctx.window.__xiaojiangRhythmPress({ beat: 0, period: 500, bpm: 120, strength: 1 })
  assert.equal(ctx.xjRhythmFrame, 'music_anim')
  assert.equal(rhythmWrapEl.style.transformOrigin, '50% 88%')
  assert.match(rhythmWrapEl.style.transform, /translate3d\([^,]+,0,0\) rotate\(/)
  assert.equal(rhythmWrapEl.style.transform.includes('scale'), false, 'sway music_anim 不应再叠加 scale 上下弹')
  assert.equal(bodyEl.style.transform, '')
  assert.equal(qbDownCalls, 0)
  assert.equal(classSet.has('xj-th-press'), false)

  // 切换至 bounce 模式：清空 sway
  assert.equal(ctx.window.__xiaojiangApplyRhythmConfig({ audioBeat: true, typingHandsOnly: false, leadMs: 0, tempoScale: 1, rhythmStyle: 'bounce' }), true)
  assert.equal(ctx.window.__xjRhythmCfg.rhythmStyle, 'bounce')
  assert.equal(rhythmWrapEl.style.transform, '')

  // bounce 触发垂直压扁并继续使用 music_l / music_r 静态帧
  ctx.window.__xiaojiangRhythmPress({ beat: 0, period: 500, bpm: 120, strength: 1 })
  assert.equal(ctx.xjRhythmFrame, 'music_l')
  assert.equal(rhythmWrapEl.style.transform, '')
  assert.equal(qbDownCalls, 1)
  assert.match(bodyEl.style.transform, /scaleY\(0\.905\) scaleX\(1\.055\)/)
  assert.equal(classSet.has('xj-th-press'), true)

  // cancel 释放清理全部状态
  ctx.window.__xiaojiangRhythmRelease(true)
  assert.equal(bodyEl.style.transform, '')
  assert.equal(rhythmWrapEl.style.transform, '')
  assert.equal(classSet.has('xj-th-press'), false)
  assert.ok(qbStopCalls >= 1)

  // 切回 sway 且不支持动图的自定义角色回退 music_r 并启用平滑 rotate
  ctx.xjSupportsMusicAnimRole = () => false
  ctx.window.__xiaojiangApplyRhythmConfig({ audioBeat: true, typingHandsOnly: false, leadMs: 0, tempoScale: 1, rhythmStyle: 'sway' })
  ctx.window.__xiaojiangRhythmPress({ beat: 1, period: 500, bpm: 120, strength: 0.9 })
  assert.equal(ctx.xjRhythmFrame, 'music_r')
  assert.match(rhythmWrapEl.style.transform, /rotate\(/)
  assert.equal(bodyEl.style.transform, '')
  assert.equal(classSet.has('xj-th-press'), false)
})
