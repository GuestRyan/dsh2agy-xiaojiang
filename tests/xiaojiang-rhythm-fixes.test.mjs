import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { createXiaojiangHost } from '../lib/xiaojiang-host.mjs'
import { createDesktopManager } from '../lib/xiaojiang-desktop-manager.mjs'
import { buildGlobalOverlayClientScript } from '../lib/xiaojiang-overlay-client.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const CORE_PATH = path.join(ROOT, 'assets', 'xiaojiang-widget-core.js')
const RHYTHM_PATH = path.join(ROOT, 'assets', 'xiaojiang-rhythm.js')
const CLIENT_PATH = path.join(ROOT, 'lib', 'xiaojiang-overlay-client.mjs')
const HOST_PATH = path.join(ROOT, 'lib', 'xiaojiang-host.mjs')
const MCP_PATH = path.join(ROOT, 'dist', 'mcp-server.mjs')

function extractBetween(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker)
  assert.ok(s >= 0, `missing start marker: ${startMarker}`)
  const e = src.indexOf(endMarker, s)
  assert.ok(e > s, `missing end marker: ${endMarker}`)
  return src.slice(s, e)
}

function loadRhythmModule() {
  const src = fs.readFileSync(RHYTHM_PATH, 'utf8')
  const ctx = { Math, Number, String, Boolean, Array, Object, Set, Map, Float32Array, Float64Array, Uint16Array, isFinite, console }
  ctx.globalThis = ctx
  ctx.window = ctx
  ctx.performance = { now: () => 0 }
  ctx.setTimeout = () => 1
  ctx.clearTimeout = () => {}
  vm.runInNewContext(src, ctx, { filename: 'xiaojiang-rhythm.js' })
  return ctx
}

function makeFakeBins(amplitude) {
  const bins = new Float32Array(128)
  for (let i = 0; i < 64; i++) {
    bins[i] = amplitude
    bins[64 + i] = amplitude
  }
  return bins
}

function makeBeatBins(tMs, beatMs = 500) {
  const phase = (tMs % beatMs) / beatMs
  const kick = phase < 0.14 ? Math.exp(-phase * 22) * 0.9 : 0.02
  const hat = Math.abs(phase - 0.5) < 0.08 ? 0.35 : 0.02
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

test('(a) overlay-client Disposed 错误打标、定时器防泄漏与 dispose 顺序/DOM 清理', async () => {
  const clientSrc = fs.readFileSync(CLIENT_PATH, 'utf8')
  assert.ok(clientSrc.includes('let disposed = false;'), 'IIFE 内应声明 disposed 标志')
  assert.ok(clientSrc.includes('err.xjDisposed = true;'), 'Disposed 错误应打标 xjDisposed')
  for (const cls of ['.xj-bubmask', '.xj-audiomask', '.xj-role-mask', '.xj-remind-mask', '.xj-about-mask', '.xj-toast', '[data-xj-overlay-node]']) {
    assert.ok(clientSrc.includes(cls), `OVERLAY_CLEANUP_SELECTOR 应包含 ${cls}`)
  }

  // 直接运行生成的 overlay IIFE 的核心清理语义
  const removed = []
  const callOrder = []
  const clearedIds = []
  let nextTid = 1
  const scheduled = new Map()
  const doc = {
    body: { appendChild() {}, firstElementChild: null },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: (sel) => {
      assert.ok(sel.includes('.xj-bubmask') && sel.includes('[data-xj-overlay-node]'))
      return [{ remove: () => removed.push('orphan') }]
    },
    createElement: () => ({ tagName: 'DIV', style: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, setAttribute() {}, getAttribute: () => '', appendChild() {}, querySelectorAll: () => [] }),
  }
  const script = buildGlobalOverlayClientScript({ version: '1.3.0', initialRoleId: 'default', bridgeToken: 'tok-disp' })
  // 提取 dispose 与定时器机制并检验代码顺序
  const disposeIdx = script.indexOf('dispose() {')
  const hooksIdx = script.indexOf('__xjDisposeHooks.slice()', disposeIdx)
  const timersClearIdx = script.indexOf('timers.clear()', disposeIdx)
  const pendingRejectIdx = script.indexOf('entry.reject(makeDisposedError())', disposeIdx)
  assert.ok(disposeIdx > 0 && hooksIdx > disposeIdx, 'dispose 应先执行 __xjDisposeHooks')
  assert.ok(hooksIdx < timersClearIdx, '__xjDisposeHooks 应早于 timers.clear()')
  assert.ok(timersClearIdx < pendingRejectIdx, 'timers.clear() 应早于 reject pendingBridge')

  // 运行一个轻量沙盒验证 trackSetTimeout/trackClearTimeout/disposed/callHostBridge
  const snippet = extractBetween(script, 'const pendingBridge = new Map();', 'globalThis.__xiaojiangBridgeRecv =')
  const sandbox = {
    BRIDGE_TOKEN: 'tok-disp',
    Error, Promise, Map, Set, JSON,
    setTimeout: (fn) => { const id = nextTid++; scheduled.set(id, fn); return id },
    clearTimeout: (id) => { clearedIds.push(id); scheduled.delete(id) },
    setInterval: (fn) => { const id = nextTid++; scheduled.set(id, fn); return id },
    clearInterval: (id) => { clearedIds.push(id); scheduled.delete(id) },
    __xiaojiangHostBridge: () => { callOrder.push('bridge') },
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(`${snippet}\nthis.api = { trackSetTimeout, trackClearTimeout, trackSetInterval, trackClearInterval, callHostBridge, timers, pendingBridge, setDisposed: (v) => { disposed = v; } };`, sandbox)
  const api = sandbox.api
  const t1 = api.trackSetTimeout(() => {}, 100)
  assert.equal(api.timers.size, 1)
  api.trackClearTimeout(t1)
  assert.equal(api.timers.size, 0, 'trackClearTimeout 应从 timers 删除记录')
  const i1 = api.trackSetInterval(() => {}, 100)
  assert.equal(api.timers.size, 1)
  api.trackClearInterval(i1)
  assert.equal(api.timers.size, 0, 'trackClearInterval 应从 timers 删除记录')

  api.setDisposed(true)
  assert.equal(api.trackSetTimeout(() => {}, 50), 0, 'disposed 后 trackSetTimeout 应直接返回 0')
  assert.equal(api.trackSetInterval(() => {}, 50), 0, 'disposed 后 trackSetInterval 应直接返回 0')
  await assert.rejects(() => api.callHostBridge('http', { method: 'GET', url: '/xiaojiang/size.json' }), (err) => {
    assert.equal(err.message, 'Disposed')
    assert.equal(err.xjDisposed, true)
    return true
  })

  // 验证 widget-core 中 configPut / usageSettingsPut 遇到 Disposed 不重试、不弹红 toast
  const core = fs.readFileSync(CORE_PATH, 'utf8')
  const configSnippet = extractBetween(core, 'function xjIsDisposedError(err)', 'function saveConfig()')
  const usageSnippet = extractBetween(core, 'function usageSettingsPut(patch, retried)', 'function saveUsageSettings(')
  let fetchCalls = 0
  let retryTimers = 0
  let toastCalls = 0
  const wcSandbox = {
    SIZE_URL: '/xiaojiang/size.json',
    USAGE_SET_URL: '/xiaojiang/usage-settings.json',
    usageSet: null,
    console: { error() {} },
    Promise, Error, String, JSON, Boolean,
    setTimeout: () => { retryTimers++; return 1 },
    xjToast: () => { toastCalls++ },
    fetch: () => {
      fetchCalls++
      const err = new Error('Disposed')
      err.xjDisposed = true
      return Promise.reject(err)
    },
  }
  vm.runInNewContext(`${configSnippet}\n${usageSnippet}`, wcSandbox)
  assert.equal(await wcSandbox.configPut('{}', false), false)
  assert.equal(await wcSandbox.usageSettingsPut({ notifyOnlyWhenBlurred: false }, false), false)
  assert.equal(fetchCalls, 2, 'Disposed 不应触发重试 fetch')
  assert.equal(retryTimers, 0, 'Disposed 不应排期重试定时器')
  assert.equal(toastCalls, 0, 'Disposed 不应弹出红色保存失败通知')

  // 验证 xjEnsureRhythmController 把 dispose() 注册进 __xjDisposeHooks
  const ensureSrc = extractBetween(core, 'function xjEnsureRhythmController()', 'window.__xiaojiangDesktopHands =')
  assert.ok(ensureSrc.includes('__xjDisposeHooks.push(') && ensureSrc.includes('createdCtrl.dispose()'), 'xjEnsureRhythmController 应注册 dispose 钩子')
  assert.ok(core.includes("rhCfg.rhythmStyle === 'bounce' ? 'bounce' : 'sway'"), '__xiaojiangResyncAll 签名应包含 rhythmStyle')
  const resyncSigBlock = extractBetween(core, 'var sig = JSON.stringify([', 'if (!force && sig === xjLastSyncSig)')
  assert.ok(resyncSigBlock.includes('rhythmStyle'), 'resync sig 必须纳入 rhythmStyle')
  // dist/mcp-server.mjs 重试逻辑
  const mcpSrc = fs.readFileSync(MCP_PATH, 'utf8')
  assert.ok(mcpSrc.includes('freshEp.url !== firstEp.url || freshEp.token !== firstEp.token'), 'mcp-server 应在端口/token 变更时重读重试')
})

test('(b) audioBeat true -> false 彻底重置宿主/挂件状态并杀死 desktop audio-only 子进程', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-rhythm-off-'))
  let killed = 0
  let spawnedArgs = null
  const fakeMgr = createDesktopManager({
    pluginRoot: tmp,
    endpointUrl: 'http://127.0.0.1:12345',
    token: 'tok-desktop-test-123456',
    env: {},
    resolveBinary: () => path.join(tmp, 'xiaojiang-desktop.exe'),
    checkBinaryDeps: () => ({ ok: true }),
    spawnImpl: (bin, args) => {
      spawnedArgs = args
      return {
        pid: 9876,
        exitCode: null,
        killed: false,
        stderr: { on() {}, removeAllListeners() {} },
        on() {},
        unref() {},
        kill() { killed++; this.killed = true; this.exitCode = 0 },
      }
    },
  })
  try {
    const host = await createXiaojiangHost({ dataDir: tmp, appDataDir: tmp, panelDataDir: path.join(tmp, 'no-panel') })
    host.setDesktopManager(fakeMgr)
    // 开启 audioBeat + bounce 样式
    const onRes = JSON.parse((await host.invokeRoute({
      method: 'PUT',
      url: '/xiaojiang/rhythm-config.json',
      body: JSON.stringify({ audioBeat: true, rhythmStyle: 'bounce' }),
    })).bodyText)
    assert.equal(onRes.rhythm.audioBeat, true)
    assert.equal(onRes.rhythm.rhythmStyle, 'bounce')
    assert.deepEqual(spawnedArgs.slice(0, 2), ['--mode', 'audio-only'])
    assert.equal(fakeMgr.getStatus().running, true)

    await host.invokeRoute({
      method: 'POST',
      url: '/xiaojiang/rhythm-status.json',
      body: JSON.stringify({ state: 'active', bpm: 124, hasAudio: true }),
    })
    assert.equal(host.getRhythmStatus().hasAudio, true)
    assert.equal(host.getRhythmStatus().bpm, 124)

    // 关闭 audioBeat：必须保留 rhythmStyle、重置 rhythmStatus 且 kill audio-only 进程
    const offRes = JSON.parse((await host.invokeRoute({
      method: 'PUT',
      url: '/xiaojiang/rhythm-config.json',
      body: JSON.stringify({ audioBeat: false }),
    })).bodyText)
    assert.equal(offRes.rhythm.audioBeat, false)
    assert.equal(offRes.rhythm.rhythmStyle, 'bounce', '关闭 audioBeat 时应保留 rhythmStyle')
    assert.equal(offRes.status.state, 'stopped')
    assert.equal(offRes.status.bpm, 0)
    assert.equal(offRes.status.hasAudio, false)
    assert.equal(offRes.status.error, '')
    assert.equal(killed, 1, '关闭 audioBeat 应杀死 audio-only 伴侣进程')
    assert.equal(fakeMgr.getStatus().running, false)
    assert.equal(fakeMgr.getStatus().mode, 'stopped')

    // 验证挂件侧 __xiaojiangApplyRhythmConfig({ audioBeat: false }) 彻底复位
    const core = fs.readFileSync(CORE_PATH, 'utf8')
    const sectionSrc = extractBetween(core, '// ---------- 桌面模式与音乐律动桥接接口 ----------', 'window.__xiaojiangOnRhythmFrame = function (frame)')
    let tickCalls = 0
    let applyCalls = 0
    let pillSyncCalls = 0
    let ctrlStopCalls = 0
    let motionCleared = 0
    let clearedTimer = 0
    const rhythmWrapEl = { style: { transform: 'translate3d(3px,0,0) rotate(5deg)', transformOrigin: '50% 88%' } }
    const ctx = {
      Date, Math, Number, String, Boolean, isFinite,
      performance: { now: () => 1000 },
      setTimeout: () => 1,
      clearTimeout: (id) => { clearedTimer = id },
      setInterval: () => 1,
      clearInterval: () => {},
      window: {
        __XJ_DESKTOP_MODE__: false,
        __xjRhythmMusic: true,
        __xjRhythmCfg: { audioBeat: true, typingHandsOnly: false, leadMs: 0, tempoScale: 1, rhythmStyle: 'sway' },
        __xjRhythmLastStatus: { state: 'active', bpm: 124, hasAudio: true, error: '' },
        addEventListener() {},
        removeEventListener() {},
      },
      document: null,
      root: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, appendChild() {}, querySelectorAll: () => [] },
      rhythmWrap: rhythmWrapEl,
      body: { style: { transform: 'scaleY(0.9)' } },
      drag: { active: false },
      xjExpression: { running: false, base: 'idle', persistentGrin: false },
      xjDesktopIdleStage: '',
      xjRhythmPressActive: true,
      xjRhythmFrame: 'music_anim',
      xjRhythmFrameTimer: 77,
      xjRhythmLastPostedKey: 'active:124:1:',
      xjUserTypingUntil: 0,
      xjRhythmCtrl: {
        applyConfig: () => { ctrlStopCalls++ },
        getStatus: () => ({ state: 'stopped', bpm: 0, hasAudio: false, error: '' }),
        dispose: () => { motionCleared++ },
      },
      xjEnsureRhythmController: () => null,
      xjExpressionTick: () => { tickCalls++ },
      xjExpressionApply: () => { applyCalls++ },
      xjSyncMenuPills: () => { pillSyncCalls++ },
      xjQbStop: () => {},
    }
    ctx.globalThis = ctx
    vm.runInNewContext(sectionSrc, ctx)
    assert.equal(ctx.window.__xiaojiangApplyRhythmConfig({ audioBeat: false, rhythmStyle: 'sway' }), true)
    assert.equal(ctrlStopCalls, 1)
    assert.equal(clearedTimer, 77)
    assert.equal(ctx.xjRhythmFrame, '')
    assert.equal(ctx.window.__xjRhythmMusic, false)
    assert.deepEqual({ ...ctx.window.__xjRhythmLastStatus }, { state: 'stopped', bpm: 0, hasAudio: false, error: '' })
    assert.equal(rhythmWrapEl.style.transform, '')
    assert.equal(rhythmWrapEl.style.transformOrigin, '')
    assert.equal(tickCalls, 1)
    assert.equal(applyCalls, 1)
    assert.equal(pillSyncCalls, 1)
    assert.equal(motionCleared, 0)

    host.dispose()
  } finally {
    fakeMgr.dispose()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('(c) sway 模式零垂直 ty/scaleY，isPlayingAnim 与非动图帧均纯左右钟摆且振幅区分', () => {
  const core = fs.readFileSync(CORE_PATH, 'utf8')
  const sectionSrc = extractBetween(core, '// ---------- 桌面模式与音乐律动桥接接口 ----------', 'window.__xiaojiangOnRhythmFrame = function (frame)')
  const rhythmWrapEl = { style: { transform: '', transformOrigin: '' } }
  let activeDisplayFrame = 'music_anim'
  let curRole = { id: 'default' }
  const ctx = {
    Date, Math, Number, String, Boolean, isFinite,
    performance: { now: () => 5000 },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    window: { __XJ_DESKTOP_MODE__: false, addEventListener() {}, removeEventListener() {} },
    document: null,
    root: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, appendChild() {}, querySelectorAll: () => [] },
    rhythmWrap: rhythmWrapEl,
    body: { style: { transform: '' } },
    drag: { active: false },
    currentRole: curRole,
    XJ_HET_DEF: { left: '#8B5CF6', right: '#3B82F6' },
    XJ_HET_FRAMES: ['idle', 'think', 'eat', 'chin'],
    xjGetHetEyeColors: () => ({ left: '#8B5CF6', right: '#3B82F6' }),
    xjExpressionFrame: () => activeDisplayFrame,
    xjExpression: { running: false, base: 'idle', persistentGrin: false },
    xjDesktopIdleStage: '',
    xjRhythmPressActive: false,
    xjRhythmFrame: 'music_anim',
    xjUserTypingUntil: 0,
    xjExpressionApply: () => true,
  }
  ctx.globalThis = ctx
  vm.runInNewContext(sectionSrc, ctx)

  const parseTransform = (str) => {
    const m = /^translate3d\((-?\d+(?:\.\d+)?)px,0,0\) rotate\((-?\d+(?:\.\d+)?)deg\)$/.exec(str)
    assert.ok(m, `期望纯水平 translate3d(tx,0,0) rotate(rot)，实际: ${str}`)
    return { tx: Number(m[1]), rot: Number(m[2]) }
  }

  // 1) isPlayingAnim = true（默认角色正在播放 music_anim）
  ctx.xjRhythmMotion.amp = 1
  ctx.xjRhythmMotion.beatWeight = 1
  ctx.xjRhythmMotion.phase = 0.5 // sin(pi*0.5) = 1
  ctx.xjRhythmMotionApply()
  assert.equal(rhythmWrapEl.style.transformOrigin, '50% 88%')
  const animT = parseTransform(rhythmWrapEl.style.transform)
  assert.equal(animT.tx, 1.8)
  assert.equal(animT.rot, 2.4)

  // 2) 非动图帧（如 think / eat / chin），即使 xjRhythmFrame 仍为 'music_anim' 也必须切到清晰摆幅
  activeDisplayFrame = 'think'
  ctx.xjRhythmMotionApply()
  assert.equal(rhythmWrapEl.style.transformOrigin, '50% 88%')
  const staticT = parseTransform(rhythmWrapEl.style.transform)
  assert.equal(staticT.tx, 4.2)
  assert.equal(staticT.rot, 6.0)

  // 3) 反向半拍验证纯左右摆（负 tx / 负 rot）
  ctx.xjRhythmMotion.phase = 1.5 // sin(pi*1.5) = -1
  ctx.xjRhythmMotionApply()
  const negT = parseTransform(rhythmWrapEl.style.transform)
  assert.equal(negT.tx, -4.2)
  assert.equal(negT.rot, -6.0)

  // 4) 异瞳自定义眼色若处于重绘帧列表中（如 think），不得误判为 isPlayingAnim
  curRole.id = 'heterochromia'
  ctx.xjGetHetEyeColors = () => ({ left: '#FF0000', right: '#00FF00' })
  activeDisplayFrame = 'eat'
  ctx.xjRhythmMotion.phase = 0.5
  ctx.xjRhythmMotionApply()
  const hetStatic = parseTransform(rhythmWrapEl.style.transform)
  assert.equal(hetStatic.rot, 6.0)
})

test('(d) rhythm 引擎 listening -> detecting -> active -> listening -> stopped 状态迁移及宿主不覆写', async () => {
  const rt = loadRhythmModule()
  let fakeNow = 0
  let rafCb = null
  rt.performance = { now: () => fakeNow }
  rt.requestAnimationFrame = (cb) => { rafCb = cb; return 1 }
  rt.cancelAnimationFrame = () => { rafCb = null }

  const statuses = []
  const stream = rt.createXiaojiangStreamBeat({
    onStatus: (s) => statuses.push({ ...s }),
  })
  stream.start()
  assert.deepEqual(statuses[0], { state: 'listening', bpm: 0, hasAudio: false, error: '' })

  // 静音帧保持 listening
  for (let i = 0; i < 10; i++) {
    fakeNow = i * (1000 / 30)
    stream.pushFrame({ time: fakeNow, bins: makeFakeBins(0.0005) })
    if (rafCb) rafCb(fakeNow)
  }
  assert.equal(stream.state().state, 'listening')
  assert.equal(stream.state().hasAudio, false)

  // 持续非周期音频 >= 200ms -> detecting（bpm=0, hasAudio=true）
  const baseT = fakeNow + 33
  for (let i = 0; i < 12; i++) {
    fakeNow = baseT + i * (1000 / 30)
    stream.pushFrame({ time: fakeNow, bins: makeFakeBins(0.18) })
    if (rafCb) rafCb(fakeNow)
  }
  assert.ok(statuses.some((s) => s.state === 'detecting' && s.bpm === 0 && s.hasAudio === true), `应进入 detecting，实际: ${JSON.stringify(statuses)}`)

  // 注入 120 BPM 鼓点锁定 -> active（bpm > 0, hasAudio=true）
  const beatStart = fakeNow + 100
  for (let i = 0; i < 360; i++) {
    fakeNow = beatStart + i * (1000 / 30)
    stream.pushFrame({ time: fakeNow, bins: makeBeatBins(i * (1000 / 30), 500) })
    if (rafCb) rafCb(fakeNow)
  }
  const activeEv = statuses.find((s) => s.state === 'active' && s.bpm > 110 && s.hasAudio === true)
  assert.ok(activeEv, `应进入 active 并锁定 BPM，实际: ${JSON.stringify(statuses)}`)

  // 持续静音 >= 1800ms -> 回落 listening
  const silStart = fakeNow + 33
  for (let i = 0; i < 75; i++) {
    fakeNow = silStart + i * (1000 / 30)
    stream.pushFrame({ time: fakeNow, bins: makeFakeBins(0.0) })
    if (rafCb) rafCb(fakeNow)
  }
  assert.equal(stream.state().state, 'listening', `静音滞回后应回落 listening，实际: ${JSON.stringify(stream.state())}`)
  assert.equal(stream.state().hasAudio, false)

  stream.stop()
  assert.deepEqual(statuses.at(-1), { state: 'stopped', bpm: 0, hasAudio: false, error: '' })

  // 宿主侧：listening/detecting 白名单与 /xiaojiang/rhythm-frame 不覆写状态
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-rhythm-state-'))
  try {
    const host = await createXiaojiangHost({ dataDir: tmp, appDataDir: tmp, panelDataDir: path.join(tmp, 'no-panel') })
    await host.invokeRoute({ method: 'PUT', url: '/xiaojiang/rhythm-config.json', body: JSON.stringify({ audioBeat: true }) })
    const st1 = JSON.parse((await host.invokeRoute({
      method: 'POST',
      url: '/xiaojiang/rhythm-status.json',
      body: JSON.stringify({ state: 'detecting', bpm: 0, hasAudio: true }),
    })).bodyText)
    assert.equal(st1.status.state, 'detecting')
    assert.equal(st1.status.hasAudio, true)

    const frameRes = await host.invokeRoute({
      method: 'POST',
      url: '/xiaojiang/rhythm-frame',
      body: JSON.stringify({ time: 100, bins: Array.from({ length: 128 }, () => 0.1) }),
    })
    assert.equal(frameRes.status, 204)
    assert.equal(host.getRhythmStatus().state, 'detecting', 'rhythm-frame 不应在 bpm=0 时把 detecting 粗暴覆写成 active')
    assert.equal(host.getRhythmStatus().frameCount, 1)
    host.dispose()
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('(e) pillRhythm .is-detecting CSS、文案切换及防双击重入与错误 toast', async () => {
  const core = fs.readFileSync(CORE_PATH, 'utf8')
  assert.ok(core.includes('.xj-menu-pill.is-detecting'), '应定义 .xj-menu-pill.is-detecting 样式')
  assert.ok(core.includes('@keyframes xjEqPulse') && core.includes('scaleY('), '应定义 GPU 合成 scaleY 等化器动画')
  assert.ok(core.includes('@keyframes xjPillScan'), '应定义轻量流光扫描动画')
  assert.ok(core.includes('[data-motion="off"] .xj-menu-pill.is-detecting'), '应支持 data-motion="off" 降级静态')

  const pillBlock = extractBetween(core, 'var xjRhythmToggleInFlight = false', 'rowTogglesGrid.appendChild(pillSound)')
  let resolvePut = null
  let putCount = 0
  const toasts = []
  const makeBtn = (lblText) => {
    const classes = new Set()
    const btn = {
      disabled: false,
      _lbl: { textContent: lblText },
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, v) => (v ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      insertBefore() {},
    }
    return btn
  }
  const pillRhythm = makeBtn('音乐律动')
  let savedHandler = null
  const sandbox = {
    window: {
      __xjRhythmCfg: { audioBeat: true, rhythmStyle: 'sway' },
      __xjRhythmLastStatus: { state: 'detecting', bpm: 0, hasAudio: true, error: '' },
      __xiaojiangApplyRhythmConfig: (cfg) => { sandbox.window.__xjRhythmCfg = cfg },
    },
    document: { createElement: () => ({ className: '', setAttribute() {}, innerHTML: '' }) },
    pillSound: makeBtn('音效'),
    pillBubble: makeBtn('思考气泡'),
    pillHideBtn: makeBtn('隐藏按钮'),
    scaleValEl: { textContent: '' },
    scaleToDisplay: (v) => Math.round(v * 100),
    state: { scale: 1 },
    soundOn: true,
    bubbleOn: true,
    menuBtnHide: false,
    xjSyncOpacityMenuUI: () => {},
    xjIsDisposedError: (e) => Boolean(e && e.xjDisposed),
    xjToast: (msg, kind) => toasts.push({ msg, kind }),
    xjMakeMenuPill: (t, s, fn) => { savedHandler = fn; return pillRhythm },
    fetch: () => {
      putCount++
      return new Promise((res) => { resolvePut = res })
    },
    Boolean, Number, Math, String, Object, JSON, Error,
  }
  vm.runInNewContext(pillBlock, sandbox)

  // detecting 文案与类
  sandbox.xjSyncMenuPills()
  assert.equal(pillRhythm.classList.contains('is-on'), true)
  assert.equal(pillRhythm.classList.contains('is-detecting'), true)
  assert.equal(pillRhythm._lbl.textContent, '测拍中')

  // BPM 锁定 -> 移除 is-detecting，显示 '律动 128'
  sandbox.window.__xjRhythmLastStatus = { state: 'active', bpm: 128.2, hasAudio: true, error: '' }
  sandbox.xjSyncMenuPills()
  assert.equal(pillRhythm.classList.contains('is-on'), true)
  assert.equal(pillRhythm.classList.contains('is-detecting'), false)
  assert.equal(pillRhythm._lbl.textContent, '律动 128')

  // 双击防重入
  savedHandler()
  savedHandler()
  assert.equal(putCount, 1, '请求飞行中应阻止双击重入')
  assert.equal(pillRhythm.disabled, true)

  // 失败弹 toast
  resolvePut({ ok: false, status: 500, json: () => Promise.resolve({ ok: false, error: 'boom' }) })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(pillRhythm.disabled, false)
  assert.ok(toasts.some((t) => t.kind === 'err' && t.msg.includes('boom')), '失败时应弹出错误 toast')
})

test('(f) notify-status.json 权限上报与 ui-command 三个新 kind（含主窗桥接）', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-notify-ui-'))
  try {
    const host = await createXiaojiangHost({ dataDir: tmp, appDataDir: tmp, panelDataDir: path.join(tmp, 'no-panel') })
    const commands = []
    host.setOverlayHooks({
      onStateChange: async (evt) => {
        if (evt.type === 'ui-command') commands.push(evt.payload.kind)
      },
    })

    // 默认 notificationPermission === 'default'
    assert.equal(host.getSnapshot().notificationPermission, 'default')
    const us0 = JSON.parse((await host.invokeRoute({ method: 'GET', url: '/xiaojiang/usage-settings.json' })).bodyText)
    assert.equal(us0.notificationPermission, 'default')
    const sw0 = JSON.parse((await host.invokeRoute({ method: 'GET', url: '/xiaojiang/state-wait.json?since=0&timeoutMs=20' })).bodyText)
    assert.equal(sw0.notificationPermission, 'default')
    const v0 = sw0.version

    // 非法权限值返回 400
    const bad = await host.invokeRoute({ method: 'POST', url: '/xiaojiang/notify-status.json', body: JSON.stringify({ permission: 'hacked' }) })
    assert.equal(bad.status, 400)

    // 合法权限值更新并递增 stateVersion
    const ok = JSON.parse((await host.invokeRoute({ method: 'POST', url: '/xiaojiang/notify-status.json', body: JSON.stringify({ permission: 'granted' }) })).bodyText)
    assert.equal(ok.ok, true)
    assert.equal(ok.notificationPermission, 'granted')
    assert.equal(host.getSnapshot().notificationPermission, 'granted')
    const sw1 = JSON.parse((await host.invokeRoute({ method: 'GET', url: '/xiaojiang/state-wait.json?since=0&timeoutMs=20' })).bodyText)
    assert.equal(sw1.notificationPermission, 'granted')
    assert.ok(sw1.version > v0, 'notify-status 应递增 stateVersion')

    // 三个新 ui-command
    for (const kind of ['request-notify-permission', 'test-notify', 'about']) {
      const res = JSON.parse((await host.invokeRoute({ method: 'POST', url: '/xiaojiang/ui-command.json', body: JSON.stringify({ kind }) })).bodyText)
      assert.equal(res.ok, true)
      assert.equal(res.kind, kind)
    }
    assert.deepEqual(commands, ['request-notify-permission', 'test-notify', 'about'])

    // 验证主窗 __xiaojiangOpenEditor 与通知辅助函数行为
    const core = fs.readFileSync(CORE_PATH, 'utf8')
    const notifySrc = extractBetween(core, '// ---------- 5. 系统通知 ----------', 'function xjEnsureNotifyIcon(cb)')
    const openEdSrc = extractBetween(core, 'window.__xiaojiangOpenEditor = function (kind) {', 'window.__xiaojiangDisablePilotOverride =')
    const postedPerms = []
    const shownNotifs = []
    const toasts = []
    let aboutOpened = 0
    let menuOpen = false
    const menuBox = { classList: { add() {} } }
    const menuBtn = { classList: { add() {} } }
    class FakeNotification {
      static permission = 'default'
      static requestPermission() {
        FakeNotification.permission = 'granted'
        return Promise.resolve('granted')
      }
      constructor(title, opts) {
        shownNotifs.push({ title, opts })
      }
      close() {}
    }
    const edCtx = {
      window: { focus() {} },
      document: { hidden: false, addEventListener() {}, removeEventListener() {} },
      navigator: {},
      Notification: FakeNotification,
      Promise, JSON, String, Boolean, setTimeout: () => 1,
      fetch: (url, init) => {
        if (url === '/xiaojiang/notify-status.json') postedPerms.push(JSON.parse(init.body).permission)
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) })
      },
      xjToast: (msg, kind) => toasts.push({ msg, kind }),
      menuOpen, menuBox, menuBtn, menuBtnHide: false, aboutPanelOpen: false,
      positionMenu: () => {},
      showAboutSub: () => { aboutOpened++ },
    }
    vm.runInNewContext(`${notifySrc}\n${openEdSrc}`, edCtx)

    assert.equal(edCtx.window.__xiaojiangOpenEditor('request-notify-permission'), true)
    await new Promise((r) => setTimeout(r, 20))
    assert.ok(postedPerms.includes('granted'), 'request-notify-permission 应上报 granted')

    assert.equal(edCtx.window.__xiaojiangOpenEditor('test-notify'), true)
    assert.equal(shownNotifs.length, 1)
    assert.equal(shownNotifs[0].title, '小江挂件')
    assert.equal(shownNotifs[0].opts.body, '系统通知已正常启用')

    assert.equal(edCtx.window.__xiaojiangOpenEditor('about'), true)
    assert.equal(aboutOpened, 1)
    assert.ok(toasts.length >= 2)

    host.dispose()
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
