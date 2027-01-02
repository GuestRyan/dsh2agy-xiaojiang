import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createXiaojiangHost } from '../lib/xiaojiang-host.mjs'
import { createDesktopManager } from '../lib/xiaojiang-desktop-manager.mjs'
import { readOverlaySettings, writeOverlaySettings } from '../lib/antigravity-quota.mjs'
import { buildGlobalOverlayClientScript } from '../lib/xiaojiang-overlay-client.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function loadRhythmEngine() {
  const code = fs.readFileSync(path.join(ROOT, 'assets', 'xiaojiang-rhythm.js'), 'utf8')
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

test('音乐律动引擎：合成 120 BPM 鼓点 PLL 锁定与节拍回调（pickup=0.13）', () => {
  const rt = loadRhythmEngine()
  assert.equal(typeof rt.createXiaojiangTempo, 'function')
  assert.equal(typeof rt.createXiaojiangBeatOutput, 'function')
  assert.equal(typeof rt.createXiaojiangStreamBeat, 'function')
  assert.equal(typeof rt.createXiaojiangRhythmController, 'function')

  const clock = rt.createXiaojiangTempo()
  const beats = []
  let lockedCount = 0
  const update = rt.createXiaojiangBeatOutput(clock, {
    onLock: () => { lockedCount += 1 },
    onBeat: (b) => { beats.push(b) },
  })

  const hopMs = 1000 / 30
  const beatMs = 500 // 120 BPM
  let lastBpm = 0
  for (let i = 0; i < 420; i++) {
    const t = i * hopMs
    const phase = (t % beatMs) / beatMs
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
    clock.frame({ time: t, bins })
    const bpm = update(t, 0, t)
    if (bpm > 0) lastBpm = bpm
  }
  assert.ok(lastBpm >= 116 && lastBpm <= 124, `expected ~120 BPM lock, got ${lastBpm}`)
  assert.ok(beats.length >= 6, `expected >=6 emitted beat triggers, got ${beats.length}`)
  assert.ok(lockedCount >= 1, `expected lock edge callback, got ${lockedCount}`)
  for (const b of beats) {
    assert.ok(b.duration > 0 && b.strength > 0 && b.span > 0)
  }
})

test('桌面与律动配置路由、范围校验、脚本分发与 state-wait 快照', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-dt-'))
  try {
    const host = await createXiaojiangHost({ dataDir: tmp, appDataDir: tmp })
    const getJson = async (url) => JSON.parse((await host.invokeRoute({ method: 'GET', url })).bodyText)
    const putJson = async (url, obj) => host.invokeRoute({ method: 'PUT', url, body: JSON.stringify(obj) })

    // overlaySettings desktopMode default false
    assert.equal(readOverlaySettings({ dataDir: tmp }).desktopMode, false)
    assert.equal(writeOverlaySettings({ desktopMode: true }, { dataDir: tmp }).desktopMode, true)
    assert.equal(writeOverlaySettings({ desktopMode: false }, { dataDir: tmp }).desktopMode, false)

    // desktop-config persistence
    const dc0 = await getJson('/xiaojiang/desktop-config.json')
    assert.equal(dc0.desktop.x, null)
    await putJson('/xiaojiang/desktop-config.json', { x: 123.6, y: 456.2, scaleFactor: 1.5 })
    const dc1 = await getJson('/xiaojiang/desktop-config.json')
    assert.deepEqual(dc1.desktop, { x: 124, y: 456, scaleFactor: 1.5, guideSeen: false })
    await putJson('/xiaojiang/desktop-config.json', { guideSeen: true })
    assert.equal((await getJson('/xiaojiang/desktop-config.json')).desktop.guideSeen, true)

    // desktop-action enter / return / reset-pos
    const enterRes = JSON.parse((await host.invokeRoute({ method: 'POST', url: '/xiaojiang/desktop-action.json', body: JSON.stringify({ action: 'enter' }) })).bodyText)
    assert.equal(enterRes.settings.desktopMode, true)
    const retRes = JSON.parse((await host.invokeRoute({ method: 'POST', url: '/xiaojiang/desktop-action.json', body: JSON.stringify({ action: 'return' }) })).bodyText)
    assert.equal(retRes.settings.desktopMode, false)
    const rstRes = JSON.parse((await host.invokeRoute({ method: 'POST', url: '/xiaojiang/desktop-action.json', body: JSON.stringify({ action: 'reset-pos' }) })).bodyText)
    assert.equal(rstRes.desktop.x, null)

    // rhythm-config persistence + leadMs clamp [-100, +150] + tempoScale validation
    await putJson('/xiaojiang/rhythm-config.json', { audioBeat: true, typingHandsOnly: true, leadMs: 999 })
    const rc1 = await getJson('/xiaojiang/rhythm-config.json')
    assert.deepEqual(rc1.rhythm, { audioBeat: true, typingHandsOnly: true, leadMs: 150, tempoScale: 1, rhythmStyle: 'sway' })
    await putJson('/xiaojiang/rhythm-config.json', { leadMs: -500, tempoScale: 0.5 })
    const rc2 = await getJson('/xiaojiang/rhythm-config.json')
    assert.equal(rc2.rhythm.leadMs, -100)
    assert.equal(rc2.rhythm.tempoScale, 0.5)
    await putJson('/xiaojiang/rhythm-config.json', { tempoScale: 3.14 })
    const rc3 = await getJson('/xiaojiang/rhythm-config.json')
    assert.equal(rc3.rhythm.tempoScale, 1)
    await putJson('/xiaojiang/rhythm-config.json', { tempoScale: 2 })
    assert.equal((await getJson('/xiaojiang/rhythm-config.json')).rhythm.tempoScale, 2)

    // rhythm-frame validation + subscriber delivery
    const received = []
    const unsub = host.subscribeRhythm((f) => received.push(f))
    const bad = await host.invokeRoute({ method: 'POST', url: '/xiaojiang/rhythm-frame', body: JSON.stringify({ time: 1, bins: [1, 2, 3] }) })
    assert.equal(bad.status, 400)
    const good = await host.invokeRoute({
      method: 'POST',
      url: '/xiaojiang/rhythm-frame',
      body: JSON.stringify({ time: 1234.5, bins: Array.from({ length: 128 }, (_, i) => i * 0.01) }),
    })
    assert.equal(good.status, 204)
    assert.equal(received.length, 1)
    assert.equal(received[0].bins.length, 128)
    unsub()

    // rhythm-status update
    const rs = JSON.parse((await host.invokeRoute({ method: 'POST', url: '/xiaojiang/rhythm-status.json', body: JSON.stringify({ state: 'active', bpm: 122.4 }) })).bodyText)
    assert.equal(rs.status.state, 'active')
    assert.equal(rs.status.bpm, 122.4)

    // widget-core.js & rhythm-engine.js routes
    const wc = await host.invokeRoute({ method: 'GET', url: '/xiaojiang/widget-core.js' })
    assert.equal(wc.status, 200)
    assert.ok(wc.bodyText.includes('__xiaojiangDesktopHands'))
    assert.ok(wc.bodyText.includes('__xiaojiangRhythmPress'))
    assert.ok(wc.bodyText.includes('__xiaojiangDesktopHit'))
    const re = await host.invokeRoute({ method: 'GET', url: '/xiaojiang/rhythm-engine.js' })
    assert.equal(re.status, 200)
    assert.ok(re.bodyText.includes('createXiaojiangTempo'))

    // state-wait includes desktop and rhythm slices
    const snap = await getJson('/xiaojiang/state-wait.json?since=0&timeoutMs=50')
    assert.equal(snap.rhythm.audioBeat, true)
    assert.equal(snap.rhythm.typingHandsOnly, true)
    assert.equal(snap.rhythmStatus.bpm, 122.4)
    assert.ok(snap.desktop && typeof snap.desktop === 'object')

    host.dispose()
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('createDesktopManager 模式协调、环境变量传令牌（不走 CLI）与 XIAOJIANG_NO_DESKTOP 守卫', () => {
  const spawns = []
  const fakeSpawn = (bin, args, opts) => {
    const proc = {
      pid: 4200 + spawns.length,
      exitCode: null,
      killed: false,
      kill() { this.killed = true; this.exitCode = 0 },
      on() {},
      unref() {},
    }
    spawns.push({ bin, args, opts, proc })
    return proc
  }
  const mgr = createDesktopManager({
    pluginRoot: ROOT,
    endpointUrl: 'http://127.0.0.1:45678',
    token: 'secret-tok-xyz',
    env: {},
    spawnImpl: fakeSpawn,
    resolveBinary: () => 'C:\\fake\\xiaojiang-desktop.exe',
    parentPid: 9999,
  })
  assert.equal(mgr.reconcile({ desktopMode: false, audioBeat: false }).mode, 'stopped')
  assert.equal(spawns.length, 0)

  assert.equal(mgr.reconcile({ desktopMode: false, audioBeat: true }).mode, 'audio-only')
  assert.equal(spawns.length, 1)
  assert.ok(spawns[0].args.includes('audio-only'))
  assert.equal(spawns[0].args.join(' ').includes('secret-tok-xyz'), false)
  assert.equal(spawns[0].opts.env.XIAOJIANG_TOKEN, 'secret-tok-xyz')
  assert.equal(spawns[0].opts.windowsHide, true)

  assert.equal(mgr.reconcile({ desktopMode: true, audioBeat: true }).mode, 'desktop')
  assert.equal(spawns.length, 2)
  assert.equal(spawns[0].proc.killed, true)
  assert.ok(spawns[1].args.includes('desktop'))

  assert.equal(mgr.reconcile({ desktopMode: false, audioBeat: false }).mode, 'stopped')
  assert.equal(spawns[1].proc.killed, true)
  mgr.dispose()

  const guarded = createDesktopManager({
    pluginRoot: ROOT,
    endpointUrl: 'http://127.0.0.1:45678',
    token: 'secret-tok-xyz',
    env: { XIAOJIANG_NO_DESKTOP: '1' },
    spawnImpl: fakeSpawn,
    resolveBinary: () => 'C:\\fake\\xiaojiang-desktop.exe',
  })
  assert.equal(guarded.reconcile({ desktopMode: true, audioBeat: true }).mode, 'stopped')
  assert.equal(spawns.length, 2)
  guarded.dispose()
})

test('设置页新增桌面模式与律动控件，注入脚本包含律动引擎与清理', () => {
  const html = fs.readFileSync(path.join(ROOT, 'dist', 'xiaojiang-app.html'), 'utf8')
  for (const id of [
    'agy-desktop-btn', 'agy-desktop-return-btn',
    'agy-rhythm-btn', 'agy-rhythm-status',
    'agy-rhythm-hands-only', 'agy-rhythm-scale', 'agy-rhythm-lead', 'agy-rhythm-lead-val',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `missing new control: ${id}`)
  }
  const client = buildGlobalOverlayClientScript({ version: '1.3.0', bridgeToken: 'test-token' })
  assert.ok(client.includes('createXiaojiangTempo'))
  assert.ok(client.includes('delete globalThis.__xiaojiangOnRhythmFrame'))
  assert.ok(client.includes('delete globalThis.createXiaojiangTempo'))

  const hostSrc = fs.readFileSync(path.join(ROOT, 'lib', 'xiaojiang-overlay-host.mjs'), 'utf8')
  assert.ok(hostSrc.includes('settings.desktopMode === true'))
  assert.ok(hostSrc.includes('c.rhythmPending'))

  const mainSrc = fs.readFileSync(path.join(ROOT, 'sidecars', 'xiaojiang', 'main.mjs'), 'utf8')
  assert.ok(mainSrc.includes('/xiaojiang/rhythm-stream'))
  assert.ok(mainSrc.includes('createDesktopManager'))
  assert.ok(mainSrc.includes('tauri\\.localhost'))
  assert.ok(mainSrc.includes('tauri:\\/\\/localhost'))
})

test('SSE /xiaojiang/rhythm-stream 实时接收 POST /xiaojiang/rhythm-frame 广播帧', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-sse-'))
  let server
  try {
    const host = await createXiaojiangHost({ dataDir: tmp, appDataDir: tmp })
    server = http.createServer(async (req, res) => {
      const parsed = new URL(req.url || '/', 'http://127.0.0.1')
      if (parsed.pathname === '/xiaojiang/rhythm-stream' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
        res.write(': connected\n\n')
        const unsub = host.subscribeRhythm((frame) => {
          res.write(`event: frame\ndata: ${JSON.stringify(frame)}\n\n`)
        })
        req.on('close', unsub)
        return
      }
      const chunks = []
      for await (const ch of req) chunks.push(ch)
      const out = await host.invokeRoute({ method: req.method, url: parsed.pathname + parsed.search, body: Buffer.concat(chunks) })
      res.writeHead(out.status || 200, out.headers || {})
      res.end(out.bodyText || '')
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const port = server.address().port

    const got = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('SSE timeout')), 3000)
      const req = http.get(`http://127.0.0.1:${port}/xiaojiang/rhythm-stream`, (res) => {
        let buf = ''
        res.on('data', (chunk) => {
          buf += chunk.toString('utf8')
          if (buf.includes(': connected')) {
            const payload = JSON.stringify({ time: 88.5, bins: Array(128).fill(0.25) })
            const post = http.request({ hostname: '127.0.0.1', port, path: '/xiaojiang/rhythm-frame', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } }, (pRes) => { pRes.resume() })
            post.on('error', () => {})
            post.end(payload)
          }
          const m = /data:\s*(\{[^\n]+\})/.exec(buf)
          if (m) {
            clearTimeout(timer)
            req.destroy()
            resolve(JSON.parse(m[1]))
          }
        })
      })
      req.on('error', () => {})
    })
    assert.equal(got.time, 88.5)
    assert.equal(got.bins.length, 128)
    host.dispose()
  } finally {
    if (server) await new Promise((r) => server.close(r))
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('跨屏异形 DPI 防瞬移：Rust 使用目标屏真实 scale_factor 并下发逻辑视口，前端拖拽态屏蔽 resize 与旧屏指针回弹', () => {
  const monSrc = fs.readFileSync(path.join(ROOT, 'desktop-tauri', 'src', 'monitor.rs'), 'utf8')
  assert.ok(monSrc.includes('GetDpiForMonitor'), 'monitor.rs must query per-monitor DPI via GetDpiForMonitor')
  assert.ok(monSrc.includes('pub scale_factor: f64'), 'MonitorRect must expose per-monitor scale_factor')

  const libSrc = fs.readFileSync(path.join(ROOT, 'desktop-tauri', 'src', 'lib.rs'), 'utf8')
  assert.ok(libSrc.includes('struct CrossMonitorPayload'), 'lib.rs must emit CrossMonitorPayload with target viewport')
  assert.ok(libSrc.includes('target_m.scale_factor'), 'cross-monitor math must use target_m.scale_factor instead of stale window scale')
  assert.ok(libSrc.includes('WM_DPICHANGED'), 'apply_monitor_workarea must re-assert physical rect after cross-DPI move')

  const uiSrc = fs.readFileSync(path.join(ROOT, 'desktop-tauri', 'ui', 'index.html'), 'utf8')
  assert.ok(uiSrc.includes('__xiaojiangDesktopCrossMonitor(p.x, p.y, p.width, p.height)'), 'index.html must forward target viewport dimensions')

  const coreSrc = fs.readFileSync(path.join(ROOT, 'assets', 'xiaojiang-widget-core.js'), 'utf8')
  assert.ok(coreSrc.includes('window.__xiaojiangDesktopCrossMonitor = function (nx, ny, vw, vh)'), 'widget-core must accept target monitor viewport')
  assert.ok(coreSrc.includes('drag.crossGuardUntil'), 'widget-core must guard stale old-monitor pointermove jumps after cross')
  assert.ok(
    /window\.addEventListener\('resize',\s*function\s*\(\)\s*\{\s*if\s*\(drag\s*&&\s*drag\.active\)/.test(coreSrc),
    'resize handler must not call settle()/applyAnchorPos() while dragging'
  )
})

test('拖回 Antigravity 锚点：按进程名 antigravity.exe 识别宿主窗口（兼容截断标题）并在拖动开始即显示蓝点', () => {
  const monSrc = fs.readFileSync(path.join(ROOT, 'desktop-tauri', 'src', 'monitor.rs'), 'utf8')
  assert.ok(monSrc.includes('QueryFullProcessImageNameW'), 'monitor.rs must resolve process executable name')
  assert.ok(monSrc.includes('exe == "antigravity.exe"'), 'monitor.rs must match antigravity.exe directly')
  assert.ok(monSrc.includes('antigr...'), 'monitor.rs must also tolerate truncated Antigr... title')
  assert.ok(monSrc.includes('xiaojiang'), 'monitor.rs must exclude Xiaojiang window itself')

  const libSrc = fs.readFileSync(path.join(ROOT, 'desktop-tauri', 'src', 'lib.rs'), 'utf8')
  assert.ok(libSrc.includes('fn get_host_anchor'), 'lib.rs must expose get_host_anchor')
  assert.ok(libSrc.includes('mon_scale'), 'get_host_anchor must project using current monitor scale_factor')

  const uiSrc = fs.readFileSync(path.join(ROOT, 'desktop-tauri', 'ui', 'index.html'), 'utf8')
  assert.ok(uiSrc.includes('function renderReturnZone()'), 'index.html must render bottom return drop zone immediately after anchor resolves')
  assert.ok(uiSrc.includes('xj-return-zone'), 'index.html must expose bottom-half return drop zone element')
  assert.ok(uiSrc.includes('opacity 180ms linear'), 'return drop zone must use linear entrance/exit animation')
  assert.ok(uiSrc.includes('xj-drag-force-end'), 'index.html must force-hide return zone when mouse button is released')
  assert.ok(uiSrc.includes('restore_monitor_for_point'), 'index.html boot must restore saved monitor from desktop-config')
  assert.ok(uiSrc.includes('__XJ_FORCE_DRAG_END__'), 'index.html force-end must also terminate widget-core ghost drag')
  assert.ok(uiSrc.includes('uncloak_window'), 'index.html must uncloak window after cross-monitor rebase renders')
  assert.ok(uiSrc.includes("action: 'return'"), 'index.html must trigger return action after 500ms hold')
  assert.ok(monSrc.includes('fn is_left_button_down'), 'monitor.rs must poll VK_LBUTTON to prevent stuck return zone')
  assert.ok(monSrc.includes('DWMWA_EXTENDED_FRAME_BOUNDS'), 'monitor.rs must use DWM extended frame bounds to avoid -8px maximized border offset')
  assert.ok(monSrc.includes('DWMWA_CLOAK'), 'monitor.rs must support DWMWA_CLOAK to eliminate cross-monitor 1-frame flash')
  assert.ok(libSrc.includes('xj-drag-force-end'), 'lib.rs must emit xj-drag-force-end when left mouse button is released')
  assert.ok(libSrc.includes('fn restore_monitor_for_point'), 'lib.rs must expose restore_monitor_for_point')
  assert.ok(libSrc.includes('fn uncloak_window'), 'lib.rs must expose uncloak_window')

  const coreSrc = fs.readFileSync(path.join(ROOT, 'assets', 'xiaojiang-widget-core.js'), 'utf8')
  assert.ok(coreSrc.includes('function xjPostDesktopAction('), 'widget-core must retry and toast on desktop-action failure')
  assert.ok(coreSrc.includes('function alreadyApplied()'), 'xjPostDesktopAction must verify state before raising error toast')
  assert.ok(coreSrc.includes('window.__XJ_FORCE_DRAG_END__ = function'), 'widget-core must expose __XJ_FORCE_DRAG_END__ to prevent ghost drag')
  assert.ok(coreSrc.includes('function xjStartDesktopLongPress('), 'widget-core must support in-place 0.5s long-press to enter desktop mode')
  assert.ok(coreSrc.includes('xj-longpress-overlay'), 'long-press progress must overlay widget body directly')
  assert.ok(coreSrc.includes("blur(6px)"), 'long-press must apply linear blur animation on widget body')
  assert.ok(coreSrc.includes("easing: 'linear'"), 'long-press entrance, blur and progress bar must use linear easing')
  assert.ok(coreSrc.includes("trigger: 'longpress'"), 'long-press must dispatch desktop-action enter with trigger longpress')
  assert.ok(coreSrc.includes('xjCancelDesktopLongPress()'), 'dragging or releasing early must cancel desktop long-press timer')
  assert.ok(coreSrc.includes('width:78%;aspect-ratio:1026/700'), 'thought bubble .xj-pop must be scaled down to avoid covering sprite body')
})

test('打字动画 4 帧透明背景一致性校验（无白毛半透明杂边、四角全透明、尺寸一致）', () => {
  const pyCheck = `
from PIL import Image
import json, os, sys
base = sys.argv[1]
frames = ['default_typing.webp', 'default_typing_1.webp', 'default_typing_2.webp', 'default_typing_3.webp']
out = {}
for fn in frames:
    im = Image.open(os.path.join(base, fn)).convert('RGBA')
    w, h = im.size
    px = im.load()
    corners = [px[0,0][3], px[w-1,0][3], px[0,h-1][3], px[w-1,h-1][3]]
    semi_white = 0
    halo_light = 0
    outer_light = 0
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a == 0: continue
            lum = 0.299*r + 0.587*g + 0.114*b
            if a < 180 and r > 200 and g > 200 and b > 200:
                semi_white += 1
            if a < 250 and lum > 150:
                halo_light += 1
            if lum > 160:
                for dx, dy in ((-1,0),(1,0),(0,-1),(0,1)):
                    nx, ny = x+dx, y+dy
                    if 0 <= nx < w and 0 <= ny < h and px[nx, ny][3] == 0:
                        outer_light += 1
                        break
    out[fn] = {'w': w, 'h': h, 'corners': corners, 'semi_white': semi_white, 'halo_light': halo_light, 'outer_light': outer_light}
print(json.dumps(out))
`
  const skinDir = path.join(ROOT, 'assets', 'skins')
  const raw = execFileSync('python', ['-c', pyCheck, skinDir], { encoding: 'utf8', windowsHide: true })
  const report = JSON.parse(raw.trim())
  for (const [fn, info] of Object.entries(report)) {
    assert.equal(info.w, 610, `${fn} width must be 610`)
    assert.equal(info.h, 610, `${fn} height must be 610`)
    assert.deepEqual(info.corners, [0, 0, 0, 0], `${fn} corners must be fully transparent`)
    assert.ok(info.semi_white <= 120, `${fn} has white fringe regression: semi_white=${info.semi_white}`)
    assert.ok(info.halo_light <= 160, `${fn} has light halo regression: halo_light=${info.halo_light}`)
    assert.ok(info.outer_light <= 130, `${fn} has outer light edge regression: outer_light=${info.outer_light}`)
  }
})

test('慢歌 72 BPM 节拍锁定不误翻倍，且 tempoScale 0.5x/2x 输出缩放生效', () => {
  const sandbox = loadRhythmEngine()

  const clock = sandbox.createXiaojiangTempo()
  const beats1x = []
  const out = sandbox.createXiaojiangBeatOutput(clock, { onBeat: (b) => beats1x.push(b) })

  // 合成 72 BPM 慢歌（周期 833.33ms）：主拍低频鼓点 + 八分音符高频伴奏，验证不误锁 144 BPM
  const periodMs = 60000 / 72
  const stepMs = 1000 / 60
  let lockedBpm = 0
  let halfBpm = 0
  let doubleBpm = 0
  for (let i = 0; i < 660; i++) {
    const t = i * stepMs
    const phase = (t % periodMs) / periodMs
    const eighthPhase = ((t + periodMs * 0.5) % periodMs) / periodMs
    const kickEnv = Math.exp(-phase * 14)
    const hatEnv = Math.exp(-eighthPhase * 18) * 0.45 + Math.exp(-phase * 16) * 0.55
    const bins = new Float32Array(128)
    for (let b = 0; b < 64; b++) {
      let val = 0.04
      if (b <= 7) val += kickEnv * 1.9
      else if (b <= 20) val += kickEnv * 1.1 + hatEnv * 0.25
      else val += hatEnv * 0.7
      bins[b] = val
      bins[b + 64] = val
    }
    clock.frame({ time: t, bins })
    if (i > 420) {
      const b1 = out(t, 0, t, 1)
      if (b1 > 0) lockedBpm = b1
    }
  }
  assert.ok(lockedBpm >= 68 && lockedBpm <= 76, `72 BPM 慢歌应锁定在 68~76 BPM，实际 ${lockedBpm.toFixed(2)}`)
  assert.ok(beats1x.length >= 2, `慢歌锁定后应持续触发节拍，实际 ${beats1x.length}`)

  const tLast = 659 * stepMs
  halfBpm = out(tLast, 0, tLast, 0.5)
  doubleBpm = out(tLast, 0, tLast, 2)
  assert.ok(Math.abs(halfBpm - lockedBpm * 0.5) < 0.5, `0.5x 应输出约 ${(lockedBpm * 0.5).toFixed(1)} BPM，实际 ${halfBpm}`)
  assert.ok(Math.abs(doubleBpm - lockedBpm * 2) < 0.5, `2x 应输出约 ${(lockedBpm * 2).toFixed(1)} BPM，实际 ${doubleBpm}`)
})

test('微动效与物理反馈：强弱拍、onLock 音符、发夹滞后弹性、拖曳摆角、吸回预览、13 频段微倾、状态与空闲呼吸', () => {
  const core = fs.readFileSync(path.join(ROOT, 'assets', 'xiaojiang-widget-core.js'), 'utf8')
  const desk = fs.readFileSync(path.join(ROOT, 'desktop-tauri', 'ui', 'index.html'), 'utf8')

  // 1. 音乐律动 4/4 强弱拍、onLock 音符、发夹滞后弹性
  assert.ok(core.includes('beat.beat & 3'), '应解析 4/4 小节拍号')
  assert.ok(core.includes('xjOnRhythmLock'), '应接入 onLock 锁拍回调')
  assert.ok(core.includes('xjSpawnLockNotes') && core.includes('stroke-width="1.5"'), '锁拍应生成极简 SVG 音符粒子')
  assert.ok(core.includes('xjTriggerHairpinBounce'), '发夹应叠加 30ms 滞后微弹')
  assert.ok(core.includes('function xjTriggerCatSway(strength)'), '猫叠层晃动应接收 strength 参数')

  // 2. 独立桌面着陆、拖曳摆角、吸回预览
  assert.ok(core.includes('__xiaojiangRunDesktopLanding') && desk.includes('__xiaojiangRunDesktopLanding'), '桌面端首次挂载应触发着陆缓冲')
  assert.ok(core.includes('drag.pendAngle') && core.includes('Math.max(-8, Math.min(8,'), '拖曳应计算限幅 ±8deg 摆角')
  assert.ok(desk.includes('returnBodyAnim') && desk.includes('scale(0.88)'), '吸回区域停留 500ms 期间应轻微缩小')

  // 3. 13 频段打字微倾
  assert.ok(core.includes('xjTypingTiltAngle') && core.includes('Math.max(-1.5, Math.min(1.5,'), '13 频段打字应叠加 ±1.5deg 微倾')

  // 4. 状态切换、气泡轻弹与桌面空闲呼吸
  assert.ok(core.includes('xjOnStateMotion') && core.includes('xj-state-sink'), 'happy/exhausted 切换应有微动效')
  assert.ok(core.includes('scale(.92) translateY(4px)'), '.xj-pop 气泡应带原点轻弹出现')
  assert.ok(core.includes('xjIdleBreath') && core.includes('XJ_IDLE_SLEEP_MS = 60000') && core.includes('idleMs >= XJ_IDLE_SLEEP_MS'), '全局空闲满 60s 应叠加低频呼吸微动')
  assert.ok(!/function xjStartIdleBreathWatcher\(\)\s*\{\s*if\s*\(xjIdleBreathTimer\s*\|\|\s*!window\.__XJ_DESKTOP_MODE__\)/.test(core), '打盹监听不应局限桌面模式')

  // 5. 动效禁令守卫
  assert.ok(!/transition\s*:\s*all\b/.test(desk), 'desktop HTML 严禁 transition: all')
  assert.ok(!/\bease-in\b/.test(desk), 'desktop HTML 严禁 ease-in')
  assert.ok(!/prefers-reduced-motion/.test(desk), 'desktop HTML 严禁 OS prefers-reduced-motion 门控')
  assert.ok(core.includes(".xj-root.xj-dragging{cursor:grabbing;transition:none}"), '须保留 .xj-dragging transition:none 守卫')
})

test('8 张新默认帧与 24 张粉金异瞳帧像素与透明边回归（尺寸、四角全透明、零绿边、闭眼零误染、贴底对齐）', () => {
  const pyCheck = `
from PIL import Image
import numpy as np, json, os, sys
base = sys.argv[1]
new_def = ['default_dragged.webp','default_fall.webp','default_music_l.webp','default_music_r.webp','default_chill.webp','default_pat.webp','default_typing_combo.webp','default_sleep.webp']
stems = ['','_eat','_grin','_wait','_xd','_think','_chin','_sad','_typing','_typing_1','_typing_2','_typing_3','_retry','_exhausted','_compact','_swarm','_dragged','_fall','_music_l','_music_r','_chill','_pat','_typing_combo','_sleep']
closed = {'_sleep','_pat','_music_l','_music_r','_xd','_wait'}
out = {}
for fn in new_def + ['heterochromia' + s + '.webp' for s in stems]:
    arr = np.array(Image.open(os.path.join(base, fn)).convert('RGBA'))
    h, w = arr.shape[:2]
    r, g, b, a = arr[:,:,0].astype(int), arr[:,:,1].astype(int), arr[:,:,2].astype(int), arr[:,:,3]
    corners = [int(a[0,0]), int(a[0,w-1]), int(a[h-1,0]), int(a[h-1,w-1])]
    green_px = int(((a > 10) & (g > np.maximum(r, b) + 25) & (g > 80)).sum())
    semi_green = int(((a > 10) & (a < 250) & (g > np.maximum(r, b) + 15)).sum())
    ys, xs = np.where(a > 20)
    y_max = int(ys.max()) if len(ys) else -1
    diff_closed = None
    if fn.startswith('heterochromia'):
        stem = fn[len('heterochromia'):-5]
        if stem in closed:
            darr = np.array(Image.open(os.path.join(base, 'default' + stem + '.webp')).convert('RGBA'))
            diff_closed = int(((np.abs(arr[:,:,:3].astype(int) - darr[:,:,:3].astype(int)).max(axis=2) > 15) & (a > 20)).sum())
    out[fn] = {'w': w, 'h': h, 'corners': corners, 'green_px': green_px, 'semi_green': semi_green, 'y_max': y_max, 'diff_closed': diff_closed}
print(json.dumps(out))
`
  const skinDir = path.join(ROOT, 'assets', 'skins')
  const raw = execFileSync('python', ['-c', pyCheck, skinDir], { encoding: 'utf8', windowsHide: true })
  const report = JSON.parse(raw.trim())
  assert.equal(Object.keys(report).length, 32)
  for (const [fn, info] of Object.entries(report)) {
    assert.equal(info.w, 610, `${fn} width must be 610`)
    assert.equal(info.h, 610, `${fn} height must be 610`)
    assert.deepEqual(info.corners, [0, 0, 0, 0], `${fn} corners must be fully transparent`)
    assert.ok(info.green_px <= 2, `${fn} has green pixel regression: ${info.green_px}`)
    assert.ok(info.semi_green <= 10, `${fn} has semi-transparent green fringe: ${info.semi_green}`)
    if (fn === 'default_dragged.webp' || fn === 'default_fall.webp' || fn === 'default_music_r.webp') {
      assert.ok(info.y_max >= 606, `${fn} must align to bottom edge, got y_max=${info.y_max}`)
    }
    if (info.diff_closed !== null) {
      assert.equal(info.diff_closed, 0, `closed-eye ${fn} must not recolor vs default, diff=${info.diff_closed}`)
    }
  }
})

test('8 张新动作帧触发逻辑与粉金异瞳全量复用（dragged/fall/music/chill/sleep/pat/typing_combo）', () => {
  const core = fs.readFileSync(path.join(ROOT, 'assets', 'xiaojiang-widget-core.js'), 'utf8')
  const exprStart = core.indexOf('// ===== AntigravityW_EXPRESSION_ENGINE BEGIN =====')
  const exprEnd = core.indexOf('// ===== AntigravityW_EXPRESSION_ENGINE END =====')
  assert.ok(exprStart > 0 && exprEnd > exprStart)
  const exprSrc = core.slice(exprStart, exprEnd)

  let fakeNow = 100000
  const FakeDate = function () { return new Date(fakeNow) }
  FakeDate.now = () => fakeNow
  const timers = new Map()
  let tSeq = 0
  const ctx = {
    Date: FakeDate, Object, Boolean, String, Number, Array, RegExp, Math, isFinite,
    setTimeout: (fn, ms) => { const id = ++tSeq; timers.set(id, { fn, at: fakeNow + ms }); return id },
    clearTimeout: (id) => { timers.delete(id) },
    setInterval: () => 1,
    clearInterval: () => {},
    window: {},
    document: { body: null, querySelectorAll: () => [] },
    currentRole: { id: 'heterochromia', name: '粉金异瞳', url: '/xiaojiang/role-image.webp?id=heterochromia' },
    IMG_URL: '/xiaojiang/image.webp',
    xjPilotCatActive: true,
    xjReadConversationId: () => '',
    xjSetSprite: () => true,
    xjResolveSpriteUrl: () => '',
    xjSyncSwarmCounter: () => {},
    xjUpdateAgyPill: () => {},
    xjLastPillSubCount: -1,
    xjAgyQuotaNums: () => ({ h5: 90, wk: 90, tok: '0toks' }),
  }
  ctx.globalThis = ctx
  vm.runInNewContext(exprSrc, ctx, { filename: 'expr-new-frames.js' })

  // 1. heterochromia 角色全量支持与猫骑江叠层判定
  assert.equal(ctx.xjExpressionRoleSupported('heterochromia'), true)
  assert.equal(ctx.xjExpressionIsDefaultRole(), true)
  assert.equal(ctx.xjIsCatOverlayActive(), true)
  assert.equal(ctx.xjExpressionFrame(), 'idle')

  // 2. dragged 优先级
  ctx.xjDraggingFrameActive = true
  assert.equal(ctx.xjExpressionFrame(), 'dragged')
  ctx.xjDraggingFrameActive = false

  // 3. fall 闪现 240ms 自动回落
  ctx.xjExpressionFlash('fall', ctx.AntigravityW_EXPRESSION_FALL_MS)
  assert.equal(ctx.xjExpressionFrame(), 'fall')
  fakeNow += 250
  for (const [id, t] of Array.from(timers.entries())) {
    if (fakeNow >= t.at) { timers.delete(id); t.fn() }
  }
  assert.equal(ctx.xjExpressionFrame(), 'idle')

  // 4. typing_combo >= 15 连击切入，停手清空回落
  ctx.xjUserTypingUntil = fakeNow + 900
  ctx.xjUserTypingCombo = 14
  ctx.xjUserTypingIdx = 1
  assert.equal(ctx.xjExpressionFrame(), 'typing_1')
  ctx.xjUserTypingCombo = 15
  assert.equal(ctx.xjExpressionFrame(), 'typing_combo')
  ctx.xjUserTypingUntil = 0
  ctx.xjUserTypingCombo = 0
  assert.equal(ctx.xjExpressionFrame(), 'idle')

  // 5. music_l / music_r
  ctx.xjRhythmFrame = 'music_l'
  assert.equal(ctx.xjExpressionFrame(), 'music_l')
  ctx.xjRhythmFrame = 'music_r'
  assert.equal(ctx.xjExpressionFrame(), 'music_r')
  ctx.xjRhythmFrame = ''

  // 6. chill / sleep 桌面空闲阶梯
  ctx.xjDesktopIdleStage = 'chill'
  assert.equal(ctx.xjExpressionFrame(), 'chill')
  ctx.xjDesktopIdleStage = 'sleep'
  assert.equal(ctx.xjExpressionFrame(), 'sleep')
  ctx.xjDesktopIdleStage = ''

  // 7. 单击 xd / 双击及以上连戳 pat（严禁触发 grin！grin 仅在任务完成时触发）
  ctx.xjExpressionTap()
  assert.equal(ctx.xjExpressionFrame(), 'xd')
  ctx.xjExpressionTap()
  assert.equal(ctx.xjExpressionFrame(), 'pat')
  ctx.xjExpressionTap()
  assert.equal(ctx.xjExpressionFrame(), 'pat')
  ctx.xjExpressionTap()
  assert.equal(ctx.xjExpressionFrame(), 'pat')

  // 7b. yo 皮肤轻戳/连戳/摸头均只触发 xd，永不触发 grin
  ctx.currentRole = { id: 'yo', name: 'yo' }
  ctx.xjExpression.taps = []
  ctx.xjExpression.override = ''
  ctx.xjExpressionTap()
  assert.equal(ctx.xjExpressionFrame(), 'xd')
  ctx.xjExpressionTap()
  assert.equal(ctx.xjExpressionFrame(), 'xd')
  ctx.xjExpressionTap()
  assert.equal(ctx.xjExpressionFrame(), 'xd')
  ctx.xjExpressionPat()
  assert.equal(ctx.xjExpressionFrame(), 'xd')
  ctx.currentRole = { id: 'heterochromia', name: '异瞳' }

  // 8. 静态接线守卫：发夹锚点、异瞳不退回 default、90s/180s 阶梯、handsOnly 清空律动帧、15 连击常量、律动回填与异瞳换色
  assert.ok(core.includes('heterochromia: { left: 24, top: 22, rotate: -19, scale: 1.0 }'))
  assert.ok(core.includes("if (id === 'heterochromia') return 'heterochromia'"))
  assert.ok(core.includes("roleId === 'heterochromia' ? '/xiaojiang/role-image.webp?id=heterochromia'"))
  assert.ok(core.includes('XJ_IDLE_CHILL_MS = 30000') && core.includes('XJ_IDLE_SLEEP_MS = 60000') && core.includes('idleMs >= XJ_IDLE_CHILL_MS') && core.includes('idleMs >= XJ_IDLE_SLEEP_MS'))
  assert.ok(core.includes("nextFrame !== 'idle' && nextFrame !== 'chill' && nextFrame !== 'sleep'"))
  assert.ok(core.includes('xjUserTypingComboTimes.push(now)') && core.includes('xjPruneTypingCombo(now)'))
  assert.ok(core.includes("xjRhythmFrame = parity ? 'music_r' : 'music_l'"))
  assert.ok(core.includes('xjExpressionPat()'))
  assert.ok(core.includes('window.__XJ_INITIAL_RHYTHM_CFG__'))
  assert.ok(core.includes('loadRhythmCfg()'))
  assert.ok(core.includes('XJ_HET_DEF'))
  assert.ok(core.includes('xjHetRender'))
})
