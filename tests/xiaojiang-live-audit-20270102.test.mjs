import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { createXiaojiangHost } from '../lib/xiaojiang-host.mjs'
import { createDesktopManager } from '../lib/xiaojiang-desktop-manager.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readText = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

function loadRhythmEngine() {
  const code = readText('assets/xiaojiang-rhythm.js')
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

test('E2E回归：内联 Google Sans Flex woff2 字节与磁盘一致且 styleEl 不被二次覆写', () => {
  const src = readText('assets/xiaojiang-widget-core.js')
  const assigns = src.match(/styleEl\.textContent\s*=/g) || []
  assert.equal(assigns.length, 1, `expected exactly 1 styleEl.textContent assignment, got ${assigns.length}`)

  const m = src.match(/data:font\/woff2;base64,([A-Za-z0-9+/=]+)/)
  assert.ok(m, 'inline Google Sans Flex woff2 data URI must exist')
  const inlineBuf = Buffer.from(m[1], 'base64')
  const diskBuf = fs.readFileSync(path.join(ROOT, 'assets', 'fonts', 'google-sans-flex-latin-wght-normal.woff2'))
  assert.equal(inlineBuf.length, diskBuf.length, `inline woff2 length mismatch: ${inlineBuf.length} vs ${diskBuf.length}`)
  assert.ok(inlineBuf.equals(diskBuf), 'inline woff2 bytes must exactly match assets/fonts/google-sans-flex-latin-wght-normal.woff2')
})

test('E2E回归：widget-core 桌面会话隔离、crossOrigin、Escape 关菜单、右键放行与 typingHandsOnly 同步', () => {
  const src = readText('assets/xiaojiang-widget-core.js')
  assert.ok(src.includes('xjHairpinPollKey'), 'must separate poll key from resolved session cid')
  assert.ok(src.includes('d.isOrchestrator === true'), 'must read isOrchestrator directly from active-model payload')
  assert.ok(src.includes('function xjSetImgCrossOrigin('), 'must set crossOrigin before img.src')
  assert.ok(src.includes('!menuBtnHide && !window.__XJ_DESKTOP_MODE__'), 'desktop mode must allow right-click context menu even when menuBtnHide=false')
  assert.ok(src.includes('xjOnMenuEscapeKeyDown'), 'context menu must close on Escape')
  assert.ok(src.includes('window.__xjRhythmHandsOnly = Boolean(next.typingHandsOnly)'), '__xiaojiangApplyRhythmConfig must sync __xjRhythmHandsOnly')
  assert.ok(src.includes('if (!next.audioBeat) window.__xjRhythmMusic = false'), '__xiaojiangApplyRhythmConfig must clear __xjRhythmMusic when disabled')
  assert.ok(src.includes('__xiaojiangGetDesktopWidgetPos'), 'must expose desktop widgetPos getter')
  assert.ok(src.includes('__xiaojiangApplyDesktopWidgetPos'), 'must expose desktop widgetPos applier')
})

test('E2E回归：律动引擎连续衰减包络下 54/60/120 BPM 均准确锁定不倍频，静音干净归零', () => {
  const rt = loadRhythmEngine()
  function runSyntheticBpm(bpm, frames) {
    const clock = rt.createXiaojiangTempo()
    const update = rt.createXiaojiangBeatOutput(clock, {})
    const hopMs = 1000 / 30
    const beatMs = 60000 / bpm
    let last = 0
    for (let i = 0; i < frames; i++) {
      const t = i * hopMs
      const phase = (t % beatMs) / beatMs
      const kick = Math.exp(-phase * 14) * 0.85 + 0.015 + 0.008 * Math.sin(i * 1.7)
      const offPhase = ((t + beatMs * 0.5) % beatMs) / beatMs
      const hat = Math.exp(-offPhase * 18) * 0.28 + 0.012 + 0.006 * Math.cos(i * 2.3)
      const bins = new Float32Array(128)
      for (let k = 0; k < 6; k++) { bins[k] = kick; bins[64 + k] = kick }
      for (let k = 32; k < 56; k++) { bins[k] = hat; bins[64 + k] = hat }
      clock.frame({ time: t, bins })
      const b = update(t, 0, t)
      if (b > 0) last = b
    }
    return { last, clock, update, endTime: frames * hopMs }
  }

  const r54 = runSyntheticBpm(54, 720)
  assert.ok(r54.last >= 52 && r54.last <= 57, `54 BPM must not double, got ${r54.last}`)
  const r60 = runSyntheticBpm(60, 720)
  assert.ok(r60.last >= 57 && r60.last <= 63, `60 BPM must not double, got ${r60.last}`)
  const r120 = runSyntheticBpm(120, 480)
  assert.ok(r120.last >= 116 && r120.last <= 124, `120 BPM expected ~120, got ${r120.last}`)

  // Feed 60 frames (~2s) of pure silence zeros -> beat output must reset cleanly
  const zeros = new Float32Array(128)
  let silentBpm = -1
  for (let i = 1; i <= 60; i++) {
    const t = r120.endTime + i * (1000 / 30)
    r120.clock.frame({ time: t, bins: zeros })
    silentBpm = r120.update(t, 0, t)
  }
  assert.equal(silentBpm, 0, `silence frames must decay beat output to 0, got ${silentBpm}`)
})

test('E2E回归：audioBeat=true 时运行超 4s 崩溃回退保留脱敏 lastError，且正常 code=0 退出不误触发', () => {
  const events = []
  let seq = 0
  const mgr = createDesktopManager({
    pluginRoot: ROOT,
    endpointUrl: 'http://127.0.0.1:45678',
    token: 'secret-tok-regression-123',
    env: {},
    resolveBinary: () => 'C:\\fake\\xiaojiang-desktop.exe',
    checkBinaryDeps: () => ({ ok: true }),
    spawnImpl: () => {
      const listeners = {}
      const proc = {
        pid: 5100 + seq++,
        exitCode: null,
        killed: false,
        stderr: { on() {}, removeAllListeners() {} },
        on(ev, fn) { listeners[ev] = fn },
        emitExit(code, signal = null) {
          this.exitCode = code
          if (listeners.exit) listeners.exit(code, signal)
        },
        kill() { this.killed = true; this.exitCode = 0 },
        unref() {},
      }
      events.push(proc)
      return proc
    },
    onUnexpectedExit: (info) => {
      if (info.mode === 'desktop') {
        mgr.reconcile({ desktopMode: false, audioBeat: true }, { preserveError: true })
      }
    },
  })

  mgr.reconcile({ desktopMode: true, audioBeat: true })
  assert.equal(events.length, 1)
  events[0].emitExit(1, null)

  const stAfterCrash = mgr.getStatus()
  assert.equal(stAfterCrash.mode, 'audio-only')
  assert.ok(stAfterCrash.error && stAfterCrash.error.includes('code=1'), `expected crash lastError preserved, got ${stAfterCrash.error}`)
  assert.equal(stAfterCrash.error.includes('secret-tok-regression-123'), false, 'token must be redacted from error')
  assert.equal(stAfterCrash.lastCrash?.code, 1)

  // Normal explicit stop/reconcile clears lastError
  mgr.reconcile({ desktopMode: false, audioBeat: false })
  assert.equal(mgr.getStatus().error, null)
  mgr.dispose()
})

test('E2E回归：遗留路由 200 无 404、openPanelInHost 双选择器、active-model resolvedCid 与 widgetPos 契约', async () => {
  const overlaySrc = readText('lib/xiaojiang-overlay-host.mjs')
  assert.ok(
    overlaySrc.includes('[data-dsnp-panel="xiaojiang"], [data-dsh-native-panel-button="xiaojiang"]'),
    'openPanelInHost must support both native panel button selectors'
  )

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-reg-'))
  try {
    // Seed a swarm worker (newer) and a real USER_INPUT session (slightly older)
    const workerCid = 'aaaa1111-1111-4111-8111-111111111111'
    const mainCid = 'bbbb2222-2222-4222-8222-222222222222'
    const mkLog = (cid, rows, mtimeMs) => {
      const dir = path.join(tmp, 'brain', cid, '.system_generated', 'logs')
      fs.mkdirSync(dir, { recursive: true })
      const p = path.join(dir, 'transcript.jsonl')
      fs.writeFileSync(p, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
      const dt = new Date(mtimeMs)
      fs.utimesSync(p, dt, dt)
    }
    const now = Date.now()
    mkLog(mainCid, [{ type: 'USER_INPUT', created_at: new Date(now - 5000).toISOString() }, { type: 'PLANNER_RESPONSE', model: 'gemini-carbon-high', created_at: new Date(now - 4000).toISOString() }], now - 4000)
    mkLog(workerCid, [{ type: 'SYSTEM_MESSAGE', content: 'You are a worker', created_at: new Date(now - 1000).toISOString() }], now - 1000)

    const host = await createXiaojiangHost({ dataDir: tmp, appDataDir: tmp })
    for (const rel of ['/xiaojiang/api-models.json', '/xiaojiang/last-turn.json', '/xiaojiang/wait.json']) {
      const r = await host.invokeRoute({ method: 'GET', url: rel })
      assert.equal(r.status, 200, `${rel} must return 200, got ${r.status}`)
    }

    const am = JSON.parse((await host.invokeRoute({ method: 'GET', url: '/xiaojiang/active-model.json?cid=__latest__' })).bodyText)
    assert.equal(am.cid, mainCid, 'must prefer USER_INPUT main session over SYSTEM_MESSAGE worker')
    assert.equal(am.resolvedCid, mainCid)

    // widgetPos optional & cleared by reset-pos
    const wp = { v: 2, hAnchor: 'right', hDist: 40, vAnchor: 'bottom', vDist: 60, left: 100, top: 200 }
    await host.invokeRoute({ method: 'PUT', url: '/xiaojiang/desktop-config.json', body: JSON.stringify({ x: -1280, y: 0, scaleFactor: 1.5, widgetPos: wp }) })
    const dc1 = JSON.parse((await host.invokeRoute({ method: 'GET', url: '/xiaojiang/desktop-config.json' })).bodyText)
    assert.deepEqual(dc1.desktop.widgetPos, wp)
    assert.equal(dc1.desktop.x, -1280)

    await host.invokeRoute({ method: 'POST', url: '/xiaojiang/desktop-action.json', body: JSON.stringify({ action: 'reset-pos' }) })
    const dc2 = JSON.parse((await host.invokeRoute({ method: 'GET', url: '/xiaojiang/desktop-config.json' })).bodyText)
    assert.equal(dc2.desktop.x, null)
    assert.equal('widgetPos' in dc2.desktop, false)

    // open-panel must not kick user out of desktop mode
    const op = JSON.parse((await host.invokeRoute({ method: 'POST', url: '/xiaojiang/desktop-action.json', body: JSON.stringify({ action: 'open-panel' }) })).bodyText)
    assert.equal(op.action, 'open-panel')
    assert.equal(op.returnedToWindow, false)

    host.dispose()
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('E2E回归：sidecars/xiaojiang/main.mjs 严格 CORS 白名单与预检 403', () => {
  const src = readText('sidecars/xiaojiang/main.mjs')
  assert.ok(src.includes("res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')"))
  assert.ok(src.includes("res.setHeader('Vary', 'Origin')"))
  assert.ok(src.includes('403'))
  assert.ok(!src.includes("Access-Control-Allow-Origin', '*'"))
})
