import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readOverlaySettings, writeOverlaySettings } from '../lib/antigravity-quota.mjs'
import { createXiaojiangHost, readConversationActiveModel } from '../lib/xiaojiang-host.mjs'
import { buildGlobalOverlayClientScript } from '../lib/xiaojiang-overlay-client.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CORE_PATH = path.join(ROOT, 'assets', 'xiaojiang-widget-core.js')
const HTML_PATH = path.join(ROOT, 'dist', 'xiaojiang-app.html')
const PRESETS_PATH = path.join(ROOT, 'assets', 'skin-prompt-presets.json')

function extractSection(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker)
  const e = src.indexOf(endMarker, s + 1)
  assert.ok(s >= 0 && e > s, `missing section: ${startMarker} .. ${endMarker}`)
  return src.slice(s, e)
}

function createCoreMiniSandbox({ nowStart = 100000 } = {}) {
  const core = fs.readFileSync(CORE_PATH, 'utf8')
  const exprSrc = extractSection(
    core,
    '// ===== AntigravityW_EXPRESSION_ENGINE BEGIN =====',
    '// ===== AntigravityW_EXPRESSION_ENGINE END =====',
  )
  const dbgStart = core.indexOf('// ---------- 可视化调试面板 ----------')
  const dbgEnd = core.indexOf('function xjEnhanceInit()', dbgStart)
  assert.ok(dbgStart >= 0 && dbgEnd > dbgStart, 'missing debug HUD block')
  const dbgSrc = core.slice(dbgStart, dbgEnd)

  const typingStart = core.indexOf('function xjEndUserTyping(')
  const typingEnd = core.indexOf('function xjThOnKeyUp()', typingStart)
  assert.ok(typingStart >= 0 && typingEnd > typingStart, 'missing typing block')
  const typingSrc = core.slice(typingStart, typingEnd)

  let fakeNow = nowStart
  const FakeDate = function () { return new Date(fakeNow) }
  FakeDate.now = () => fakeNow
  let liveState = null
  let waitEls = []
  let activeEl = null
  let timers = []
  let nextTimerId = 1
  const classSet = () => {
    const s = new Set()
    return {
      add: (c) => s.add(c),
      remove: (c) => s.delete(c),
      toggle: (c, v) => (v === undefined ? (s.has(c) ? (s.delete(c), false) : (s.add(c), true)) : (v ? s.add(c) : s.delete(c), Boolean(v))),
      contains: (c) => s.has(c),
    }
  }
  const makeEl = (tag) => ({
    tagName: tag.toUpperCase(),
    className: '',
    classList: classSet(),
    style: { setProperty() {} },
    attributes: {},
    setAttribute(k, v) { this.attributes[k] = String(v) },
    getAttribute(k) { return this.attributes[k] || null },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) },
    closest() { return null },
    appendChild(child) { child.parentNode = this; return child },
    removeChild(child) { child.parentNode = null; return child },
    querySelector() { return null },
    querySelectorAll() { return [] },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 } },
    isConnected: true,
    hidden: false,
    getClientRects: () => [{}],
  })
  const rootEl = makeEl('div')
  const bodyEl = makeEl('div')
  const stateWrapEl = makeEl('div')
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    __xiaojiangReadLiveState: () => liveState,
  }
  const doc = {
    body: bodyEl,
    activeElement: activeEl,
    createElement: makeEl,
    createTreeWalker: () => ({ nextNode: () => null }),
    querySelectorAll: (sel) => (waitEls.length && sel.includes('ask') ? waitEls : []),
  }
  const ctx = {
    Date: FakeDate,
    Object,
    Boolean,
    String,
    Number,
    Array,
    RegExp,
    Math,
    JSON,
    isFinite,
    NodeFilter: { SHOW_TEXT: 4 },
    setTimeout: (fn, ms) => {
      const id = nextTimerId++
      timers.push({ id, fn, at: fakeNow + (Number(ms) || 0) })
      return id
    },
    clearTimeout: (id) => { timers = timers.filter((t) => t.id !== id) },
    setInterval: () => nextTimerId++,
    clearInterval: () => {},
    window: win,
    document: doc,
    root: rootEl,
    body: bodyEl,
    stateWrap: stateWrapEl,
    state: { flip: false },
    currentRole: { id: 'default', name: '默认', url: '/xiaojiang/image.webp' },
    IMG_URL: '/xiaojiang/image.webp',
    xjPilotCatActive: false,
    xjHairpinLastIsOrch: false,
    xjHairpinSessionCid: '',
    xjHairpinSessionPhase: '',
    xjHairpinLastPhase: 'idle',
    xjTypingHandsCfg: { enabled: true, sound: false, bodyPress: true },
    xjComposingNow: () => false,
    xjPreloadTypingFrames: () => {},
    xjThSound: () => {},
    xjReadConversationId: () => 'conv-4todos',
    xjSetSprite: () => true,
    xjSyncSwarmCounter: () => {},
    xjUpdateAgyPill: () => {},
    xjSyncHairpin: () => {},
    xjSyncSpriteLayout: () => {},
    xjSyncDesktopIdleStage: () => {
      if (ctx.xjLastInteractAt && fakeNow - ctx.xjLastInteractAt >= 60000) ctx.xjDesktopIdleStage = 'sleep'
    },
    xjLastPillSubCount: -1,
    xjLastInteractAt: nowStart,
    xjAgyQuotaNums: () => ({ h5: 80, wk: 70, tok: '0toks' }),
    xjRoleCollisionBox: () => ({ enabled: true, left: 10, right: 10, top: 8, bottom: 0 }),
    viewport: () => ({ w: 1280, h: 800 }),
    fetch: () => Promise.resolve({ ok: true, json: async () => ({}) }),
  }
  ctx.globalThis = ctx
  vm.runInNewContext(exprSrc + '\n' + typingSrc + '\n' + dbgSrc, ctx, { filename: 'xj-4todos-sandbox.js' })
  ctx.xjExpressionInit()
  return {
    ctx,
    win,
    doc,
    rootEl,
    bodyEl,
    stateWrapEl,
    advance(ms) {
      fakeNow += ms
      const ready = timers.filter((t) => t.at <= fakeNow)
      timers = timers.filter((t) => t.at > fakeNow)
      for (const t of ready) t.fn()
    },
    setLiveState: (st) => { liveState = st },
    setWaitEls: (els) => { waitEls = els },
    setActiveEl: (el) => { activeEl = el; doc.activeElement = el },
  }
}

test('UI-P1-02: 耗尽帧低电图标内收且不压头发，下沉动效隔离到 .xj-state-wrap', () => {
  const py = `
from PIL import Image
import numpy as np, json, os, sys
base = sys.argv[1]
out = {}
for fn in ['default_exhausted.webp', 'heterochromia_exhausted.webp']:
    arr = np.array(Image.open(os.path.join(base, fn)).convert('RGBA'))
    roi = arr[:120, :180]
    r, g, b, a = roi[:,:,0].astype(int), roi[:,:,1].astype(int), roi[:,:,2].astype(int), roi[:,:,3]
    red = (a > 120) & (r > 160) & (g < 120) & (b < 120)
    ys, xs = np.where(red)
    out[fn] = {
        'w': int(arr.shape[1]),
        'h': int(arr.shape[0]),
        'min_x': int(xs.min()) if len(xs) else -1,
        'min_y': int(ys.min()) if len(ys) else -1,
        'max_x': int(xs.max()) if len(xs) else -1,
        'max_y': int(ys.max()) if len(ys) else -1,
        'corners': [int(arr[0,0,3]), int(arr[0,-1,3]), int(arr[-1,0,3]), int(arr[-1,-1,3])],
    }
print(json.dumps(out))
`
  const report = JSON.parse(execFileSync('python', ['-c', py, path.join(ROOT, 'assets', 'skins')], { encoding: 'utf8', windowsHide: true }).trim())
  for (const [fn, info] of Object.entries(report)) {
    assert.equal(info.w, 610, `${fn} width`)
    assert.equal(info.h, 610, `${fn} height`)
    assert.deepEqual(info.corners, [0, 0, 0, 0], `${fn} corners`)
    assert.ok(info.min_x >= 24 && info.min_y >= 18, `${fn} battery bbox must move inward, got (${info.min_x}, ${info.min_y})`)
  }

  const core = fs.readFileSync(CORE_PATH, 'utf8')
  assert.ok(core.includes('.xj-state-wrap.xj-state-sink{transform:scaleY(0.97)}'))
  assert.ok(core.includes('rhythmWrap.appendChild(body)') && core.includes('stateWrap.appendChild(rhythmWrap)'))
  assert.ok(core.includes('var sinkTarget = (typeof stateWrap !== \'undefined\' && stateWrap) ? stateWrap : body'))
})

test('TECH-P1-03: 中文输入法 input/compositionupdate 触发连击、900ms停手保留2.5s滑动窗且仅双手模式不累计连击', () => {
  const sb = createCoreMiniSandbox()
  const inputEl = {
    tagName: 'TEXTAREA',
    isContentEditable: false,
    getAttribute: () => null,
    hasAttribute: () => false,
    closest: () => null,
  }
  sb.setActiveEl(inputEl)

  // keydown 遇到 IME 组合态仍忽略（不发声也不误计）
  sb.ctx.xjThOnKeyDown({ isComposing: true, keyCode: 229, target: inputEl })
  assert.equal(sb.win.__xiaojiangDebug().typingCombo, 0)

  // compositionupdate / input 在 IME 期间推进打字与连击，45ms 内去重
  sb.ctx.xjThOnInputEvent({ type: 'compositionupdate', data: 'n', isComposing: true, target: inputEl })
  sb.ctx.xjThOnInputEvent({ type: 'input', inputType: 'insertCompositionText', isComposing: true, target: inputEl })
  assert.equal(sb.win.__xiaojiangDebug().typingCombo, 1)
  assert.match(sb.ctx.xjExpressionFrame(), /^typing/)

  // 停手超过 900ms 但仍在 2.5s 滑窗内：打字帧退出，连击计数保留
  sb.advance(950)
  assert.equal(sb.ctx.xjExpressionFrame(), 'idle')
  assert.equal(sb.win.__xiaojiangDebug().typingCombo, 1)

  // 节奏仅双手模式 countCombo:false 不累加连击
  sb.ctx.xjTriggerUserTypingStep(false, { countCombo: false })
  assert.equal(sb.win.__xiaojiangDebug().typingCombo, 1)

  // 2.5s 内继续输入达 15 次触发 typing_combo
  for (let i = 0; i < 14; i++) {
    sb.advance(60)
    sb.ctx.xjThOnInputEvent({ type: 'input', inputType: 'insertCompositionText', isComposing: true, target: inputEl })
  }
  assert.equal(sb.win.__xiaojiangDebug().typingCombo, 15)
  assert.equal(sb.ctx.xjExpressionFrame(), 'typing_combo')

  // 超过 2.5s 滑窗全部过期
  sb.advance(2600)
  assert.equal(sb.win.__xiaojiangDebug().typingCombo, 0)
})

test('TECH-P1-04: 结束态清理 pendingAskQuestion、terminalIdleNow 拦截残留等待并记录 waitSource', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-wait-'))
  try {
    const cid = 'conv-wait-fix-1'
    const logDir = path.join(tmp, 'brain', cid, '.system_generated', 'logs')
    fs.mkdirSync(logDir, { recursive: true })
    const f = path.join(logDir, 'transcript.jsonl')
    const nowIso = new Date().toISOString()

    // ask_question -> waiting
    fs.writeFileSync(f, JSON.stringify({
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [{ name: 'ask_question' }],
      created_at: nowIso,
    }) + '\n', 'utf8')
    let st = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(st.activity, 'waiting')
    assert.ok(typeof st.transcriptMtimeMs === 'number' && st.transcriptMtimeMs > 0)

    // 紧接着 CHECKPOINT / ERROR_MESSAGE / 新 PLANNER_RESPONSE(无 ask_question) 均应清空 waiting
    fs.appendFileSync(f, JSON.stringify({ type: 'CHECKPOINT', status: 'DONE', created_at: nowIso }) + '\n', 'utf8')
    st = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.notEqual(st.activity, 'waiting')

    fs.appendFileSync(f, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'ask_question' }], created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).activity, 'waiting')
    fs.appendFileSync(f, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [], content: 'done', created_at: nowIso }) + '\n', 'utf8')
    st = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(st.activity, 'idle')
    assert.equal(st.turnCompleted, true)

    // 非标准子串（如 PENDING_TASK）不应误判为 waiting
    fs.appendFileSync(f, JSON.stringify({ type: 'GENERIC', status: 'PENDING_TASK', created_at: nowIso }) + '\n', 'utf8')
    assert.notEqual(readConversationActiveModel({ cid, appDataDir: tmp }).activity, 'waiting')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }

  // overlay-client 门禁源码确认
  const clientSrc = buildGlobalOverlayClientScript({ version: '1.3.0', initialRoleId: 'default', bridgeToken: 'tok-wait' })
  assert.ok(clientSrc.includes('const isExplicitTerminal = Boolean('))
  assert.ok(clientSrc.includes('const waiting = Boolean(!isExplicitTerminal &&'))

  // widget core waitSource & terminalIdleNow 门禁
  const sb = createCoreMiniSandbox()
  sb.setLiveState({ status: 'running', waiting: true })
  sb.ctx.xjExpressionTick()
  assert.equal(sb.ctx.xjExpressionFrame(), 'wait')
  assert.equal(sb.win.__xiaojiangDebug().waitSource, 'live_waiting')

  sb.setLiveState({ status: 'idle', waiting: false, hasResponse: false, hasActiveTool: false, hasThinking: false })
  sb.setWaitEls([{ hidden: false, getClientRects: () => [{}], closest: () => null }])
  sb.ctx.xjExpressionTick()
  assert.equal(sb.ctx.xjExpression.base, 'idle')
  assert.notEqual(sb.ctx.xjExpressionFrame(), 'wait')
  assert.equal(sb.win.__xiaojiangDebug().waitSource, '')
  // 复位后再验证纯终态 idle（无前序运行）不会被残留等待 DOM 拉起 wait
  sb.ctx.xjExpressionReset()
  sb.ctx.xjExpressionTick()
  assert.equal(sb.ctx.xjExpressionFrame(), 'idle')
  assert.equal(sb.win.__xiaojiangDebug().waitSource, '')

  const core = fs.readFileSync(CORE_PATH, 'utf8')
  assert.ok(core.includes('if (txSig !== xjTranscriptLastSig)'))
})

test('UI-P2-02: 预设 JSON 为单一真源，22 帧通俗文案对齐设置页且零黑话', () => {
  const presets = JSON.parse(fs.readFileSync(PRESETS_PATH, 'utf8'))
  const html = fs.readFileSync(HTML_PATH, 'utf8')
  assert.equal(presets.states.length, 22)
  const banned = ['契约', '落盘', '链路', '解耦', '承载', '命中', '幂等', '事务', '口径', '兜底', '闭环', '对齐', '拉齐', '沉淀', '底座', '护栏', '侧车', 'Work', 'Plan', 'ms', '非仅双手模式']
  for (const s of presets.states) {
    assert.equal(s.id, s.key, `id/key mismatch: ${s.id}`)
    assert.ok(s.timing && s.timing.length <= 18, `timing too long (${s.timing?.length}): ${s.key} -> ${s.timing}`)
    for (const w of banned) assert.equal(s.timing.includes(w), false, `timing contains forbidden "${w}": ${s.timing}`)
  }
  const defMatch = /FRAME_SPECS_DEFAULT=\[([\s\S]*?)\];/.exec(html)
  const yoMatch = /FRAME_SPECS_YO=\[([\s\S]*?)\];/.exec(html)
  assert.ok(defMatch && yoMatch)
  const parsedDef = new Function(`return [${defMatch[1]}]`)()
  const parsedYo = new Function(`return [${yoMatch[1]}]`)()
  assert.deepEqual(
    parsedDef.map((x) => ({ key: x.key, name: x.name, desc: x.desc })),
    presets.states.map((s) => ({ key: s.key, name: s.name, desc: s.timing })),
  )
  assert.equal(parsedYo.length, 5)
  for (const y of parsedYo) {
    assert.ok(y.desc.length <= 18, `yo desc too long: ${y.desc}`)
    for (const w of banned) assert.equal(y.desc.includes(w), false, `yo desc contains forbidden "${w}": ${y.desc}`)
  }
  assert.ok(html.includes('/xiaojiang/skin-prompt-presets.json'))
})

test('调试面板: debugMode 持久化、debug-toggle 命令、锁帧与 5 项模拟及卸载清理', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-dbg-'))
  try {
    assert.equal(readOverlaySettings({ dataDir: tmp }).debugMode, false)
    writeOverlaySettings({ debugMode: true }, { dataDir: tmp })
    assert.equal(readOverlaySettings({ dataDir: tmp }).debugMode, true)

    const host = await createXiaojiangHost({ dataDir: tmp, appDataDir: tmp })
    const cmdRes = await host.invokeRoute({
      method: 'POST',
      url: '/xiaojiang/ui-command.json',
      body: JSON.stringify({ kind: 'debug-toggle' }),
    })
    assert.equal(cmdRes.status, 200)
    const cfgRes = await host.invokeRoute({ method: 'GET', url: '/xiaojiang/agy-config.json' })
    assert.equal(JSON.parse(cfgRes.bodyText).settings.debugMode, true)
    const balRes = await host.invokeRoute({ method: 'GET', url: '/xiaojiang/balance.json' })
    assert.equal(JSON.parse(balRes.bodyText).debugMode, true)
    host.dispose()
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }

  const html = fs.readFileSync(HTML_PATH, 'utf8')
  assert.ok(html.includes('id="agy-debug-btn"'))
  assert.ok(html.includes('Ctrl+Shift+Alt+D'))

  const sb = createCoreMiniSandbox()
  assert.equal(sb.win.__xiaojiangDebugLockFrame('compact'), 'compact')
  assert.equal(sb.ctx.xjExpressionFrame(), 'compact')
  assert.equal(sb.win.__xiaojiangDebug().lockedFrame, 'compact')
  assert.equal(sb.win.__xiaojiangDebugLockFrame('compact'), '')

  assert.equal(sb.win.__xiaojiangDebugSimulate('exhausted_1pct'), 'exhausted_1pct')
  assert.equal(sb.ctx.xjExpressionFrame(), 'exhausted')
  assert.equal(sb.win.__xiaojiangDebug().simActive, 'exhausted_1pct')

  assert.equal(sb.win.__xiaojiangDebugSimulate('wait_approval'), 'wait_approval')
  assert.equal(sb.ctx.xjExpressionFrame(), 'wait')
  assert.equal(sb.win.__xiaojiangDebug().waitSource, 'sim_wait')

  // wait_approval 直接切到 bpm72 应立即清掉 wait 并进入律动帧
  assert.equal(sb.win.__xiaojiangDebugSimulate('bpm72'), 'bpm72')
  assert.match(sb.ctx.xjExpressionFrame(), /^music_[lr]$/)

  assert.equal(sb.win.__xiaojiangDebugSimulate('typing_combo'), 'typing_combo')
  assert.equal(sb.ctx.xjExpressionFrame(), 'typing_combo')

  // typing_combo 直接切到 bpm72 应清掉连击态并进入律动帧
  assert.equal(sb.win.__xiaojiangDebugSimulate('bpm72'), 'bpm72')
  assert.match(sb.ctx.xjExpressionFrame(), /^music_[lr]$/)

  assert.equal(sb.win.__xiaojiangDebugSimulate('idle_sleep'), 'idle_sleep')
  assert.equal(sb.ctx.xjExpressionFrame(), 'sleep')

  assert.equal(sb.win.__xiaojiangDebugSimulate('reset'), '')
  assert.equal(sb.ctx.xjExpressionFrame(), 'idle')
  assert.equal(sb.ctx.xjSetDebugHudOpen(true, false), true)
  assert.equal(sb.win.__xiaojiangDebug().debugMode, true)
  sb.ctx.xjDebugDisposeHud()
  assert.equal(sb.ctx.xjSetDebugHudOpen(false, false), false)
})
