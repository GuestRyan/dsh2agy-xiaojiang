import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import {
  peImportsDll,
  checkDesktopBinaryDeps,
  createDesktopManager,
} from '../lib/xiaojiang-desktop-manager.mjs'
import { readConversationActiveModel } from '../lib/xiaojiang-host.mjs'
import { buildGlobalOverlayClientScript } from '../lib/xiaojiang-overlay-client.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function buildMinimalPe32Plus(importDllNames = []) {
  const buf = Buffer.alloc(0x600, 0)
  // DOS header
  buf.writeUInt16LE(0x5a4d, 0) // MZ
  const peOff = 0x80
  buf.writeUInt32LE(peOff, 0x3c)
  // PE signature + COFF header
  buf.writeUInt32LE(0x00004550, peOff)
  buf.writeUInt16LE(0x8664, peOff + 4) // AMD64
  buf.writeUInt16LE(1, peOff + 6) // 1 section
  const sizeOfOptionalHeader = 0xf0
  buf.writeUInt16LE(sizeOfOptionalHeader, peOff + 20)
  // Optional header PE32+
  const optOff = peOff + 24
  buf.writeUInt16LE(0x20b, optOff)
  // Section table: .rdata maps RVA 0x1000..0x1400 -> raw 0x200..0x600
  const secOff = optOff + sizeOfOptionalHeader
  buf.write('.rdata\0\0', secOff, 'ascii')
  buf.writeUInt32LE(0x400, secOff + 8) // VirtualSize
  buf.writeUInt32LE(0x1000, secOff + 12) // VirtualAddress
  buf.writeUInt32LE(0x400, secOff + 16) // SizeOfRawData
  buf.writeUInt32LE(0x200, secOff + 20) // PointerToRawData

  if (importDllNames.length > 0) {
    const descTableRva = 0x1000
    const descTableRaw = 0x200
    const descCount = importDllNames.length + 1
    buf.writeUInt32LE(descTableRva, optOff + 120) // Import Directory RVA
    buf.writeUInt32LE(descCount * 20, optOff + 124) // Import Directory Size

    let strOff = descTableRaw + descCount * 20
    for (let i = 0; i < importDllNames.length; i++) {
      const name = String(importDllNames[i])
      const nameRva = 0x1000 + (strOff - 0x200)
      const desc = descTableRaw + i * 20
      buf.writeUInt32LE(0x1300 + i * 8, desc) // OriginalFirstThunk (nonzero)
      buf.writeUInt32LE(nameRva, desc + 12) // Name RVA
      buf.writeUInt32LE(0x1380 + i * 8, desc + 16) // FirstThunk (nonzero)
      buf.write(name + '\0', strOff, 'ascii')
      strOff += name.length + 1
    }
  }
  return buf
}

function createExpressionSandbox({
  quota = { h5: 80, wk: 70 },
  initialRole = { id: 'default', name: '默认' },
  textNodes = [],
  nowStart = 100000,
} = {}) {
  const script = buildGlobalOverlayClientScript({ version: '1.2.0', initialRoleId: initialRole.id, bridgeToken: 'tok-test' })
  const exprStart = script.indexOf('// ===== AntigravityW_EXPRESSION_ENGINE BEGIN =====')
  const exprEnd = script.indexOf('// ===== AntigravityW_EXPRESSION_ENGINE END =====')
  assert.ok(exprStart >= 0 && exprEnd > exprStart)
  const exprSrc = script.slice(exprStart, exprEnd)

  let fakeNow = nowStart
  const FakeDate = function () { return new Date(fakeNow) }
  FakeDate.now = () => fakeNow

  let currentQuota = { ...quota }
  let currentTextNodes = textNodes
  let liveState = null
  let waitMatch = false
  const win = {
    innerHeight: 900,
    getComputedStyle: (el) => el._style || { display: 'block', visibility: 'visible', opacity: '1' },
    __xiaojiangReadLiveState: () => liveState,
  }
  const doc = {
    body: { _tag: 'body' },
    createTreeWalker: (rootEl) => {
      assert.equal(rootEl, doc.body, 'xjFindDomCompactingHit must scan document.body directly')
      let idx = 0
      return {
        nextNode() {
          if (idx >= currentTextNodes.length) return null
          return currentTextNodes[idx++]
        },
      }
    },
    querySelector: () => { throw new Error('xjFindDomCompactingHit must not call document.querySelector') },
    querySelectorAll: () => (waitMatch ? [{ hidden: false, getClientRects: () => [{}], closest: () => null }] : []),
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
    isFinite,
    NodeFilter: { SHOW_TEXT: 4 },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    window: win,
    document: doc,
    currentRole: initialRole,
    IMG_URL: '/xiaojiang/image.webp',
    xjPilotCatActive: false,
    xjHairpinLastIsOrch: false,
    xjHairpinSessionCid: '',
    xjHairpinSessionPhase: '',
    xjHairpinLastPhase: 'idle',
    xjReadConversationId: () => 'conv-todo-1',
    xjSetSprite: () => true,
    xjSyncSwarmCounter: () => {},
    xjUpdateAgyPill: () => {},
    xjLastPillSubCount: -1,
    xjAgyQuotaNums: () => ({ h5: currentQuota.h5, wk: currentQuota.wk, tok: '0toks' }),
  }
  ctx.globalThis = ctx
  vm.runInNewContext(exprSrc, ctx, { filename: 'expression-engine.js' })
  ctx.xjExpressionInit()
  return {
    ctx,
    win,
    advance: (ms) => { fakeNow += ms },
    setQuota: (q) => { currentQuota = { ...q } },
    setTextNodes: (nodes) => { currentTextNodes = nodes },
    setLiveState: (st) => { liveState = st },
    setWaitMatch: (v) => { waitMatch = Boolean(v) },
  }
}

function makeTextNode(text, {
  tag = 'span',
  className = 'status-label',
  closestMatch = '',
  isContentEditable = false,
  rect = { left: 100, top: 200, width: 120, height: 20, bottom: 220 },
  style = { display: 'block', visibility: 'visible', opacity: '1' },
} = {}) {
  const el = {
    tagName: tag.toUpperCase(),
    className,
    isContentEditable,
    _style: style,
    closest(selector) {
      if (!closestMatch) return null
      const tokens = selector.split(',').map((s) => s.trim())
      return tokens.includes(closestMatch) ? {} : null
    },
    getBoundingClientRect: () => rect,
  }
  return { nodeValue: text, parentElement: el }
}

test('TECH-P1-01: PE 导入表检测、缺 DLL 拦截启动及运行库静态检查', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-pe-'))
  try {
    const dynExe = path.join(tmp, 'dyn.exe')
    const staticExe = path.join(tmp, 'static.exe')
    const badFile = path.join(tmp, 'bad.exe')
    fs.writeFileSync(dynExe, buildMinimalPe32Plus(['KERNEL32.dll', 'WebView2Loader.dll']))
    fs.writeFileSync(staticExe, buildMinimalPe32Plus(['KERNEL32.dll', 'USER32.dll']))
    fs.writeFileSync(badFile, Buffer.from('not a pe binary'))

    assert.equal(peImportsDll(dynExe, 'WebView2Loader.dll'), true)
    assert.equal(peImportsDll(dynExe, 'webview2loader.dll'), true)
    assert.equal(peImportsDll(staticExe, 'WebView2Loader.dll'), false)
    assert.equal(peImportsDll(badFile, 'WebView2Loader.dll'), false)

    // 动态版缺同目录 DLL -> 拦截启动
    const miss = checkDesktopBinaryDeps(dynExe)
    assert.equal(miss.ok, false)
    assert.equal(miss.dynamicWebView2, true)
    assert.ok(miss.error.includes('WebView2Loader.dll'))

    let spawnCount = 0
    const mgr = createDesktopManager({
      pluginRoot: tmp,
      endpointUrl: 'http://127.0.0.1:45678',
      token: 'tok-test',
      env: {},
      resolveBinary: () => dynExe,
      spawnImpl: () => { spawnCount += 1; return { pid: 1, exitCode: null, killed: false, on() {}, unref() {} } },
    })
    const stMiss = mgr.reconcile({ desktopMode: true })
    assert.equal(spawnCount, 0)
    assert.equal(stMiss.running, false)
    assert.ok(stMiss.error && stMiss.error.includes('WebView2Loader.dll'))

    // 补齐同目录 DLL -> 放行启动
    fs.writeFileSync(path.join(tmp, 'WebView2Loader.dll'), Buffer.alloc(16))
    const okDyn = checkDesktopBinaryDeps(dynExe)
    assert.equal(okDyn.ok, true)
    assert.equal(okDyn.dynamicWebView2, true)
    const stOk = mgr.reconcile({ desktopMode: true })
    assert.equal(spawnCount, 1)
    assert.equal(stOk.running, true)
    mgr.dispose()

    // 静态单文件版无 DLL 也放行
    fs.rmSync(path.join(tmp, 'WebView2Loader.dll'), { force: true })
    const okStatic = checkDesktopBinaryDeps(staticExe)
    assert.equal(okStatic.ok, true)
    assert.equal(okStatic.dynamicWebView2, false)

    // 若仓库 bin/xiaojiang-desktop.exe 已生成，断言其不动态依赖 WebView2Loader.dll
    const repoExe = path.join(ROOT, 'bin', 'xiaojiang-desktop.exe')
    if (fs.existsSync(repoExe)) {
      assert.equal(peImportsDll(repoExe, 'WebView2Loader.dll'), false, 'bin/xiaojiang-desktop.exe must be statically linked')
      assert.equal(checkDesktopBinaryDeps(repoExe).ok, true)
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('TECH-P1-02: CHECKPOINT 不再滞后置 compacting，DOM 精准扫描 document.body 并在结束后触发开心', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-ckpt-'))
  try {
    const cid = 'conv-ckpt-01'
    const logDir = path.join(tmp, 'brain', cid, '.system_generated', 'logs')
    fs.mkdirSync(logDir, { recursive: true })
    const logPath = path.join(logDir, 'transcript.jsonl')
    const nowIso = new Date().toISOString()
    fs.writeFileSync(logPath, [
      JSON.stringify({ type: 'USER_INPUT', created_at: nowIso }),
      JSON.stringify({ type: 'ERROR_MESSAGE', status: 'ERROR', error: 'temporary failure', created_at: nowIso }),
      JSON.stringify({ type: 'CHECKPOINT', status: 'DONE', created_at: nowIso }),
    ].join('\n') + '\n', 'utf8')
    const st = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(st.isCompacting, false)
    assert.equal(st.hasError, false)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }

  const sb = createExpressionSandbox()
  // 排除 aside、挂件自身、输入框、超长文本与不可见节点
  sb.setTextNodes([
    makeTextNode('Compacting...', { closestMatch: 'aside' }),
    makeTextNode('Compacting...', { closestMatch: '.xj-root' }),
    makeTextNode('Compacting...', { closestMatch: '.xj-menu' }),
    makeTextNode('Compacting...', { closestMatch: '.xj-pop' }),
    makeTextNode('Compacting...', { closestMatch: '[contenteditable]' }),
    makeTextNode('Compacting...', { closestMatch: 'textarea' }),
    makeTextNode('Compacting...', { closestMatch: 'input' }),
    makeTextNode('Compacting...'.padEnd(60, 'x')),
    makeTextNode('Compacting...', { rect: { left: 0, top: 0, width: 0, height: 0, bottom: 0 } }),
    makeTextNode('Compacting...', { style: { display: 'none', visibility: 'visible', opacity: '1' } }),
  ])
  assert.equal(sb.ctx.xjDomIsCompacting(), false)
  assert.equal(sb.ctx.xjFindDomCompactingHit(), null)

  // 命中可见的 Compacting... / 正在压缩上下文...
  sb.setTextNodes([makeTextNode('正在压缩上下文...', { tag: 'div', className: 'compact-banner' })])
  const hit = sb.ctx.xjFindDomCompactingHit()
  assert.ok(hit)
  assert.equal(hit.text, '正在压缩上下文...')
  assert.equal(hit.tag, 'div')
  assert.equal(hit.className, 'compact-banner')
  sb.ctx.xjExpressionTick()
  assert.equal(sb.ctx.xjExpressionFrame(), 'compact')

  // 压缩结束后 DOM 消失 -> 自然进入 idle 并触发 persistentGrin
  sb.setTextNodes([])
  sb.ctx.xjExpressionTick()
  assert.equal(sb.ctx.xjExpressionState().persistentGrin, true)
  assert.equal(sb.ctx.xjExpressionFrame(), 'grin')
})

test('UI-P1-01: 实时额度 <= 1% 自动切入 exhausted，不抢占 wait，恢复 > 1% 后自动解除', () => {
  const sb = createExpressionSandbox({ quota: { h5: 0.2, wk: 80 } })
  sb.ctx.xjExpressionTick()
  assert.equal(sb.ctx.xjExpressionFrame(), 'exhausted')
  assert.equal(sb.win.__xiaojiangDebug().signals.quotaLowExhausted, true)

  // wait 优先级高于低额度 exhausted
  sb.setWaitMatch(true)
  sb.ctx.xjExpressionTick()
  assert.equal(sb.ctx.xjExpressionFrame(), 'wait')

  // wait 结束仍低额度 -> 回到 exhausted
  sb.setWaitMatch(false)
  sb.ctx.xjExpressionTick()
  assert.equal(sb.ctx.xjExpressionFrame(), 'exhausted')

  // wk == 1% 也触发低额度 exhausted
  sb.setQuota({ h5: 50, wk: 1 })
  sb.ctx.xjExpressionTick()
  assert.equal(sb.ctx.xjExpressionFrame(), 'exhausted')

  // 恢复 > 1% 自动解除
  sb.setQuota({ h5: 1.1, wk: 50 })
  sb.ctx.xjExpressionTick()
  assert.equal(sb.ctx.xjExpressionFrame(), 'idle')
  assert.equal(sb.win.__xiaojiangDebug().signals.quotaLowExhausted, false)

  // 硬耗尽依然高于 wait
  sb.setWaitMatch(true)
  sb.setLiveState({ quotaExhausted: true })
  sb.ctx.xjExpressionTick()
  assert.equal(sb.ctx.xjExpressionFrame(), 'exhausted')
})

test('OPS-P2-12: window.__xiaojiangDebug() 只读快照、完整信号字段与 15 条历史上限', () => {
  const sb = createExpressionSandbox({ quota: { h5: 42.5, wk: 61.2 } })
  sb.setTextNodes([makeTextNode('Compacting…', { tag: 'p', className: 'msg-tip' })])
  sb.ctx.xjExpressionTick()

  const snap = sb.win.__xiaojiangDebug()
  assert.equal(snap.frame, 'compact')
  assert.equal(snap.persistentGrin, false)
  assert.equal(snap.role.id, 'default')
  assert.equal(snap.role.name, '默认')
  assert.equal(snap.quota.h5, 42.5)
  assert.equal(snap.quota.wk, 61.2)
  for (const key of [
    'isExhausted', 'quotaLowExhausted', 'isCompacting', 'domCompactingHit',
    'isWaiting', 'isRetrying', 'isFatalErr', 'subCount',
    'rawRunning', 'isStreaming', 'inPlanMode',
  ]) {
    assert.ok(Object.prototype.hasOwnProperty.call(snap.signals, key), `missing signal: ${key}`)
  }
  assert.equal(snap.signals.isCompacting, true)
  assert.equal(snap.signals.domCompactingHit.text, 'Compacting…')

  // 连续制造 >18 次状态跃迁，history 上限 15 条且字段完整
  sb.setTextNodes([])
  for (let i = 0; i < 20; i++) {
    sb.advance(100)
    if (i % 2 === 0) sb.setLiveState({ hasThinking: true })
    else sb.setLiveState({ hasRetryError: true })
    sb.ctx.xjExpressionTick()
  }
  const dbg = sb.win.__xiaojiangDebug()
  assert.equal(dbg.history.length, 15)
  for (const h of dbg.history) {
    assert.equal(typeof h.ts, 'number')
    assert.equal(typeof h.from, 'string')
    assert.equal(typeof h.to, 'string')
    assert.equal(typeof h.reason, 'string')
    assert.notEqual(h.from, h.to)
  }

  // 外部篡改返回副本不会污染内部历史
  dbg.history.push({ ts: 0, from: 'x', to: 'y', reason: 'fake' })
  dbg.signals.isExhausted = true
  const dbg2 = sb.win.__xiaojiangDebug()
  assert.equal(dbg2.history.length, 15)
  assert.equal(dbg2.signals.isExhausted, false)
})
