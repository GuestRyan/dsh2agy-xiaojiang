import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HTML_PATH = path.join(ROOT, 'dist', 'xiaojiang-app.html')

function createMiniDom() {
  const byId = new Map()
  const makeClassList = (el) => {
    const set = new Set()
    const sync = () => { el.className = [...set].join(' ') }
    return {
      _set: set,
      add(...cs) { cs.forEach((c) => c && set.add(c)); sync() },
      remove(...cs) { cs.forEach((c) => set.delete(c)); sync() },
      toggle(c, force) {
        const on = force === undefined ? !set.has(c) : Boolean(force)
        if (on) set.add(c)
        else set.delete(c)
        sync()
        return on
      },
      contains(c) { return set.has(c) },
    }
  }
  const makeEl = (tag, id = '') => {
    const listeners = new Map()
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      id,
      className: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      textContent: '',
      innerHTML: '',
      title: '',
      tabIndex: 0,
      open: false,
      style: {
        display: '',
        colorScheme: '',
        setProperty() {},
      },
      attributes: {},
      children: [],
      parentNode: null,
      parentElement: null,
      classList: null,
      setAttribute(k, v) { this.attributes[k] = String(v) },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null },
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) },
      removeAttribute(k) { delete this.attributes[k] },
      appendChild(child) {
        child.parentNode = this
        child.parentElement = this
        this.children.push(child)
        return child
      },
      get childElementCount() { return this.children.length },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, [])
        listeners.get(ev).push(fn)
      },
      removeEventListener() {},
      dispatch(ev, payload = {}) {
        const list = listeners.get(ev) || []
        for (const fn of list) fn({ target: this, preventDefault() {}, ...payload })
      },
      querySelector() { return null },
      querySelectorAll() { return [] },
      closest() { return null },
      showModal() { this.open = true },
      close() { this.open = false },
    }
    el.classList = makeClassList(el)
    if (id) byId.set(id, el)
    return el
  }

  const allIds = [
    'agy-status-pill', 'agy-unit-panel-btn', 'agy-global-switch', 'agy-refresh-btn', 'agy-about-btn',
    'agy-send-btn', 'agy-role-list', 'agy-role-hint', 'agy-sound-btn', 'agy-press-btn',
    'agy-soundset-select', 'agy-sound-preview-btn', 'agy-vol-input', 'agy-vol-val',
    'agy-bubble-btn', 'agy-turncost-btn', 'agy-scrollgap-btn', 'agy-scrollgap-px',
    'agy-menuhide-btn', 'agy-linked-skin-btn', 'agy-linked-skin-note', 'agy-hairpin-btn',
    'agy-debug-btn', 'agy-click-cooldown-input', 'agy-desktop-btn', 'agy-desktop-return-btn',
    'agy-desktop-reset-btn', 'agy-rhythm-btn', 'agy-rhythm-status', 'agy-rhythm-hands-only',
    'agy-rhythm-style', 'agy-rhythm-scale', 'agy-rhythm-lead', 'agy-rhythm-lead-val',
    'agy-scale-input', 'agy-scale-val', 'agy-frame-skin-tabs', 'agy-frame-grid',
    'agy-cat-overlay-img', 'agy-toast', 'agy-settings-panel', 'agy-editor-cmds',
    'agy-eye-row', 'eyl', 'eyr', 'eyrst', 'oi', 'ov', 'ho', 'av',
    'nperm', 'nperm-status', 'nblur', 'nt', 'nq', 'na', 'nl',
    'te', 'tb', 'tu', 'ce', 'cl', 'cr', 'ct', 'cb', 'rm', 'rl', 're',
    'agy-fp-dlg', 'fp-title', 'fp-idx', 'fp-img', 'fp-desc', 'fp-close', 'fp-prev', 'fp-next',
    'agy-sp-dlg', 'sp-close', 'sp-char', 'sp-all', 'sp-none', 'sp-copy-all', 'sp-styles', 'sp-fmts', 'sp-states', 'sp-out', 'sp-cnt',
    'agy-skin-custom-btn',
  ]
  for (const id of allIds) makeEl('div', id)

  const toastEl = byId.get('agy-toast')
  const toastSrcEl = makeEl('span'), toastMsgEl = makeEl('div'), toastCloseEl = makeEl('button')
  toastEl.appendChild(toastSrcEl); toastEl.appendChild(toastMsgEl); toastEl.appendChild(toastCloseEl)
  toastEl.querySelector = (sel) => (sel === '.agy-toast-src' ? toastSrcEl : sel === '.agy-toast-msg' ? toastMsgEl : sel === '.agy-toast-close' ? toastCloseEl : null)

  const catStage = makeEl('div')
  catStage.appendChild(byId.get('agy-cat-overlay-img'))
  const fpStage = makeEl('div')
  fpStage.appendChild(byId.get('fp-img'))
  const v5 = makeEl('span'), vw = makeEl('span'), vt = makeEl('span')
  const pill = byId.get('agy-status-pill')
  pill.querySelector = (sel) => (sel === '.agy-v5h' ? v5 : sel === '.agy-vwk' ? vw : sel === '.agy-vtok' ? vt : null)

  const rStyleEl = byId.get('agy-rhythm-style')
  const swayBtn = makeEl('button')
  swayBtn.setAttribute('data-rhythm-style', 'sway')
  const bounceBtn = makeEl('button')
  bounceBtn.setAttribute('data-rhythm-style', 'bounce')
  rStyleEl.querySelectorAll = () => [swayBtn, bounceBtn]

  const ssEl = byId.get('agy-soundset-select')
  let ssInnerAssignCount = 0
  let ssInnerVal = ''
  Object.defineProperty(ssEl, 'innerHTML', {
    get() { return ssInnerVal },
    set(v) { ssInnerAssignCount += 1; ssInnerVal = String(v); ssEl.children = [] },
  })

  const doc = {
    hidden: true,
    activeElement: null,
    documentElement: makeEl('html'),
    body: makeEl('body'),
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => makeEl(tag),
    addEventListener() {},
  }
  return { byId, doc, swayBtn, bounceBtn, getSsRebuildCount: () => ssInnerAssignCount }
}

function loadAppRuntime({ fetchImpl, NotificationImpl, nativeHost }) {
  const html = fs.readFileSync(HTML_PATH, 'utf8')
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html)
  assert.ok(scriptMatch, 'missing inline <script>')
  const dom = createMiniDom()
  const win = {
    parent: null,
    addEventListener() {},
    fetch: fetchImpl,
    Notification: NotificationImpl,
    __DSH_NATIVE_PANELS_HOST__: nativeHost,
  }
  win.parent = win
  const ctx = {
    window: win,
    document: dom.doc,
    fetch: fetchImpl,
    Headers: globalThis.Headers,
    Response: globalThis.Response,
    TextEncoder: globalThis.TextEncoder,
    URL: globalThis.URL,
    Promise,
    Map,
    Set,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Date,
    RegExp,
    Error,
    encodeURIComponent,
    atob: globalThis.atob,
    requestAnimationFrame: (fn) => fn(),
    setTimeout: (fn) => { if (typeof fn === 'function' && fn.name !== '') return 1; return 1 },
    clearTimeout() {},
    setInterval() { return 1 },
    Notification: NotificationImpl,
  }
  // Never spin background state-wait loop during deterministic unit tests
  const patched = scriptMatch[1].replace('setInterval(syncBalanceFast,20000);startStateWaitLoop()', '/*disabled-in-test*/')
  vm.runInNewContext(patched, ctx)
  return { dom, win, ctx }
}

test('dist/xiaojiang-app.html Bento 2 列网格、S19 约束与右键菜单 100% 覆盖', () => {
  const buf = fs.readFileSync(HTML_PATH)
  assert.equal(buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false, '不得含 UTF-8 BOM')
  const html = buf.toString('utf8')
  assert.equal(html.includes('\r'), false, '必须使用 LF 换行')

  const style = /<style>([\s\S]*?)<\/style>/.exec(html)
  assert.ok(style)
  const css = style[1]
  // 2-column Bento grid with <640px single-column fallback
  assert.match(css, /\.agy-bento-grid\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/)
  assert.match(css, /@media\(max-width:639px\)\{\.agy-bento-grid\{grid-template-columns:1fr\}\}/)
  assert.match(css, /\.agy-bento-split\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/)
  assert.match(css, /\.agy-slider-pair\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/)
  // Stationary Bento/note cards without scrolling backdrop-filter
  assert.match(css, /\.agy-bento-card,\.agy-note-card\{[^}]*backdrop-filter:none/)
  // Structural spacing & control-height unification
  assert.equal(html.includes('justify-content:space-evenly'), false, '卡片正文严禁用 space-evenly 拉散行距')
  assert.match(css, /\.agy-card-body\{display:flex;flex-direction:column;gap:8px;/)
  assert.match(css, /\.agy-split-col\{display:flex;flex-direction:column;gap:8px;/)
  assert.match(css, /\.agy-bento-card \.agy-btn,\.agy-bento-card \.agy-btn-sm\{height:28px;/)
  assert.match(css, /\.agy-number\{[^}]*height:28px;/)
  assert.match(css, /\.agy-showcase-col\{display:flex;flex-direction:column;gap:12px;/)
  assert.match(css, /\.agy-frame-head\{[^}]*border-bottom:1px solid var\(--gb\)/)
  assert.ok(css.includes('.agy-subgroup{margin-top:4px;padding-top:8px;border-top:1px solid var(--gb);'))
  assert.ok(html.includes('class="agy-inset-grid"'))
  assert.equal(html.includes('50% – 200%'), false, '冗余滑块范围灰字应移除')
  assert.equal(html.includes('20% – 100%'), false, '冗余滑块范围灰字应移除')
  assert.equal(html.includes('style="margin-top:4px;padding-top:8px;border-top:1px solid var(--gb)"'), false, '调试模式行不得残留内联样式')
  for (const id of ['rm', 'rl', 'ce', 'cl', 'cr', 'ct', 'cb', 'oi', 'ov', 'nperm', 'agy-debug-btn']) {
    assert.ok(html.includes(`id=${id}`) || html.includes(`id="${id}"`), `missing required control id: ${id}`)
  }
  // Author display rules must not override native hidden attribute
  assert.ok(css.includes('.ar[hidden],.agy-btn[hidden],.agy-role-hint[hidden]'))
  // Detecting equalizer GPU-composited animation
  assert.match(css, /@keyframes agyEqBar\{0%,100%\{transform:scaleY\(\.35\)\}50%\{transform:scaleY\(1\)\}\}/)
  assert.ok(css.includes('.agy-rhythm-pill[data-state="detecting"]'))
  assert.ok(css.includes('scrollbar-gutter:stable'))
  assert.ok(css.includes('html[data-theme="light"]'))
  // No decorative emoji in UI copy
  assert.doesNotMatch(html, /[\u{1F300}-\u{1FAFF}]/u)
  // Unslop: redundant gray subtitles removed; keycap & hard constraints preserved
  for (const slop of ['跟随系统音频节拍', '钟摆晃动或压扁弹跳', '脱离窗口透明置顶', '仅 Gemini 模型生效', '同步宿主主窗口权限状态', '透明度交互与停靠避让', '，默认隐藏']) {
    assert.equal(html.includes(slop), false, `redundant UI slop remains: ${slop}`)
  }
  assert.ok(css.includes('.agy-toast{position:fixed;left:16px;bottom:16px;'))
  assert.equal(css.includes('.agy-toast{position:fixed;right:16px;bottom:16px;'), false)
  assert.match(css, /\.agy-switch-track::after\{[^}]*transition:transform 180ms var\(--e\)/, 'switch knob must not use bouncy overshoot curve')
  assert.ok(html.includes('<kbd class="agy-kbd">Ctrl+Shift+Alt+D</kbd>'))
  assert.ok(html.includes('仅「默认」皮肤生效'))
  assert.ok(html.includes('__DSH_NATIVE_PANELS_HOST__'))
  assert.ok(html.includes('class="agy-toast-src">小江挂件</span>'))
  assert.ok(html.includes('class="agy-toast-close"'))

  // Verify 6 Bento card headings
  for (const title of ['皮肤与外观', '音乐律动', '独立桌面与显示', '声音与气泡', '系统通知与授权', '角色微调与高级工具']) {
    assert.ok(html.includes(`<span class="agy-card-title">${title}</span>`), `missing Bento card: ${title}`)
  }
  assert.equal((html.match(/class="agy-bento-card\b/g) || []).length, 6)
  assert.equal((html.match(/class="agy-bento-card agy-span-2"/g) || []).length, 2)

  // Full right-click menu + new parity controls
  for (const id of [
    'agy-about-btn', 'agy-desktop-reset-btn', 'nperm-status', 'agy-role-list',
    'agy-scale-input', 'agy-rhythm-btn', 'agy-rhythm-status', 'agy-rhythm-style',
    'agy-rhythm-scale', 'agy-rhythm-hands-only', 'agy-rhythm-lead',
    'agy-desktop-btn', 'agy-desktop-return-btn', 'agy-unit-panel-btn',
    'agy-menuhide-btn', 'agy-hairpin-btn', 'agy-linked-skin-btn',
    'agy-click-cooldown-input', 'agy-scrollgap-btn', 'agy-scrollgap-px',
    'agy-sound-btn', 'agy-press-btn', 'agy-soundset-select', 'agy-sound-preview-btn',
    'agy-vol-input', 'agy-bubble-btn', 'agy-turncost-btn', 'agy-debug-btn',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `missing required control id="${id}"`)
  }
  for (const cmd of ['role-import', 'sound', 'bubble', 'snap', 'res', 'about']) {
    assert.ok(html.includes(`data-editor-cmd="${cmd}"`), `missing editor cmd: ${cmd}`)
  }
  assert.ok(html.includes('id=nperm'))
  assert.ok(html.includes('rhythmBusy'))
})

test('通知权限四态联动、测拍中动画、防重入锁、关于与重置位置行为实跑', async () => {
  const calls = []
  let mockHostPerm = 'default'
  let mockRhythmState = { audioBeat: true, rhythmStyle: 'sway', tempoScale: 1, leadMs: 0, typingHandsOnly: false }
  let mockRhythmStatus = { state: 'detecting', bpm: 0, hasAudio: true, error: '' }
  let holdRhythmPut = null

  const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })

  const fetchImpl = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase()
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ method, url: String(url), body })
    if (url.includes('/xiaojiang/usage-settings.json')) {
      return jsonRes({ ok: true, settings: { notifyOnlyWhenBlurred: true }, notificationPermission: mockHostPerm })
    }
    if (url.includes('/xiaojiang/rhythm-config.json')) {
      if (method === 'PUT') {
        if (holdRhythmPut) return holdRhythmPut(body)
        mockRhythmState = { ...mockRhythmState, ...body }
        if (!mockRhythmState.audioBeat) mockRhythmStatus = { state: 'stopped', bpm: 0, hasAudio: false, error: '' }
      }
      return jsonRes({ ok: true, rhythm: mockRhythmState, status: mockRhythmStatus })
    }
    if (url.includes('/xiaojiang/ui-command.json')) {
      if (body && body.kind === 'request-notify-permission') mockHostPerm = 'granted'
      return jsonRes({ ok: true, kind: body && body.kind })
    }
    if (url.includes('/xiaojiang/desktop-action.json')) {
      return jsonRes({ ok: true, action: body && body.action, settings: { desktopMode: false } })
    }
    if (url.includes('/xiaojiang/audio.json')) {
      return jsonRes({ ok: true, groups: [{ id: '00', name: '00 默认' }, { id: '01', name: '01 卡林巴' }] })
    }
    if (url.includes('/xiaojiang/roles.json')) {
      return jsonRes({ ok: true, selectedRole: 'default', roles: [{ id: 'default', name: '默认' }] })
    }
    if (url.includes('/xiaojiang/agy-config.json')) {
      return jsonRes({ ok: true, settings: { globalOverlay: true, desktopMode: false }, overlay: { connectedCount: 1 } })
    }
    if (url.includes('/xiaojiang/size.json')) return jsonRes({ ok: true, scale: 1 })
    if (url.includes('/xiaojiang/pilot-status.json')) return jsonRes({ ok: true, active: false })
    if (url.includes('/xiaojiang/balance.json')) return jsonRes({ ok: true, tokenUnit: 'zh', todayTokensFormatted: '0词元' })
    if (url.includes('/xiaojiang/skin-prompt-presets.json')) return jsonRes({ ok: false })
    return jsonRes({ ok: true })
  }

  let localReqCount = 0
  const localNotifications = []
  function FakeNotification(title, opts) { localNotifications.push({ title, opts }) }
  FakeNotification.permission = 'granted' // intentionally differs from host 'default' to confirm host wins
  FakeNotification.requestPermission = async () => { localReqCount += 1; return 'granted' }

  const { dom } = loadAppRuntime({ fetchImpl, NotificationImpl: FakeNotification })
  await new Promise((r) => setTimeout(r, 40))

  // 1. Host permission ('default') takes priority over local Notification.permission ('granted')
  const npermBtn = dom.byId.get('nperm')
  const npermSt = dom.byId.get('nperm-status')
  assert.equal(npermSt.textContent, '未授权')
  assert.equal(npermSt.getAttribute('data-perm'), 'default')
  assert.equal(npermBtn.textContent, '请求通知授权')
  assert.equal(npermBtn.classList.contains('is-on'), false)

  // 2. Detecting state with 3-bar equalizer markup
  const rSt = dom.byId.get('agy-rhythm-status')
  assert.equal(rSt.getAttribute('data-state'), 'detecting')
  assert.ok(rSt.innerHTML.includes('agy-eq'))
  assert.ok(rSt.innerHTML.includes('正在识别节拍'))
  assert.equal(dom.getSsRebuildCount(), 1)

  // 3. Clicking #nperm in 'default' triggers both local requestPermission + host ui-command, then updates to 'granted'
  await npermBtn.onclick()
  assert.equal(localReqCount, 1)
  assert.ok(calls.some((c) => c.url.includes('/xiaojiang/ui-command.json') && c.body?.kind === 'request-notify-permission'))
  assert.equal(npermSt.textContent, '已授权')
  assert.equal(npermBtn.textContent, '已授权 · 测试通知')
  assert.equal(npermBtn.classList.contains('is-on'), true)

  // 4. Clicking #nperm in 'granted' triggers test-notify ui-command
  await npermBtn.onclick()
  assert.ok(calls.some((c) => c.url.includes('/xiaojiang/ui-command.json') && c.body?.kind === 'test-notify'))

  // 5. About button & desktop reset-pos button
  await dom.byId.get('agy-about-btn').onclick()
  assert.ok(calls.some((c) => c.url.includes('/xiaojiang/ui-command.json') && c.body?.kind === 'about'))
  await dom.byId.get('agy-desktop-reset-btn').onclick()
  assert.ok(calls.some((c) => c.url.includes('/xiaojiang/desktop-action.json') && c.body?.action === 'reset-pos'))

  // 6. Anti-reentry lock on rhythm toggle & failure rollback keeps real state
  const rBtn = dom.byId.get('agy-rhythm-btn')
  let putCount = 0
  let releasePut
  holdRhythmPut = () => {
    putCount += 1
    return new Promise((resolve) => { releasePut = () => resolve(jsonRes({ ok: false, error: 'bridge busy' }, 500)) })
  }
  const p1 = rBtn.onclick()
  const p2 = rBtn.onclick()
  assert.equal(putCount, 1, 'rhythm toggle must block concurrent re-entrant click')
  assert.equal(rBtn.disabled, true)
  releasePut()
  await Promise.all([p1, p2])
  assert.equal(rBtn.disabled, false)
  assert.equal(rBtn.textContent, '已开启', 'failed PUT must keep real state')
  const toastEl = dom.byId.get('agy-toast')
  assert.equal(toastEl.getAttribute('data-kind'), 'err')
  assert.equal(toastEl.querySelector('.agy-toast-src').textContent, '小江挂件')
  assert.ok(toastEl.querySelector('.agy-toast-msg').textContent.includes('切换律动失败'))

  // 7. Sound group select does not rebuild options when signature is unchanged
  holdRhythmPut = null
  const rebuildBefore = dom.getSsRebuildCount()
  await dom.byId.get('agy-refresh-btn').onclick()
  assert.equal(dom.getSsRebuildCount(), rebuildBefore, 'unchanged audioGroups must not rebuild <select>')
})

test('通知权限 denied 与 unsupported 分支状态准确', async () => {
  const jsonRes = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json' } })
  const makeFetch = (perm) => async (url) => {
    if (url.includes('/xiaojiang/usage-settings.json')) return jsonRes({ ok: true, settings: {}, notificationPermission: perm })
    if (url.includes('/xiaojiang/rhythm-config.json')) return jsonRes({ ok: true, rhythm: { audioBeat: true }, status: { state: 'active', bpm: 128, hasAudio: true, error: '' } })
    return jsonRes({ ok: true })
  }

  const denied = loadAppRuntime({ fetchImpl: makeFetch('denied'), NotificationImpl: undefined })
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(denied.dom.byId.get('nperm-status').textContent, '已被拒绝')
  assert.equal(denied.dom.byId.get('nperm').textContent, '权限已拒绝（重检）')
  assert.equal(denied.dom.byId.get('nperm').disabled, false)
  assert.equal(denied.dom.byId.get('agy-rhythm-status').textContent, '128 BPM')

  const unsupported = loadAppRuntime({ fetchImpl: makeFetch('unsupported'), NotificationImpl: undefined })
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(unsupported.dom.byId.get('nperm-status').textContent, '不支持')
  assert.equal(unsupported.dom.byId.get('nperm').textContent, '当前环境不支持')
  assert.equal(unsupported.dom.byId.get('nperm').disabled, true)

  // Error rhythm status + granted local Notification fallback when bridge command fails
  const localFired = []
  function LocalNotif(title, opts) { localFired.push({ title, opts }) }
  LocalNotif.permission = 'granted'
  const fallback = loadAppRuntime({
    fetchImpl: async (url) => {
      if (url.includes('/xiaojiang/usage-settings.json')) return jsonRes({ ok: true, settings: {}, notificationPermission: 'granted' })
      if (url.includes('/xiaojiang/rhythm-config.json')) return jsonRes({ ok: true, rhythm: { audioBeat: true }, status: { state: 'error', bpm: 0, hasAudio: false, error: '音频设备不可用' } })
      if (url.includes('/xiaojiang/ui-command.json')) return jsonRes({ ok: false, error: 'offline' }, 503)
      return jsonRes({ ok: true })
    },
    NotificationImpl: LocalNotif,
  })
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(fallback.dom.byId.get('agy-rhythm-status').getAttribute('data-state'), 'error')
  assert.ok(fallback.dom.byId.get('agy-rhythm-status').textContent.includes('音频设备不可用'))
  await fallback.dom.byId.get('nperm').onclick()
  assert.equal(localFired.length, 1)
  assert.equal(localFired[0].title, '小江挂件')
})

test('面板 toast 优先委托宿主 showToast，返回 false/无宿主时回退本地左下角', async () => {
  const hostCalls = []
  let hostReturn = true
  const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } })
  const makeFetch = () => async (url) => {
    if (url.includes('/xiaojiang/ui-command.json')) return jsonRes({ ok: false, error: 'boom' }, 500)
    if (url.includes('/xiaojiang/usage-settings.json')) return jsonRes({ ok: true, settings: {}, notificationPermission: 'default' })
    return jsonRes({ ok: true })
  }
  const rt = loadAppRuntime({
    fetchImpl: makeFetch(),
    NotificationImpl: undefined,
    nativeHost: {
      showToast(msg, opts) { hostCalls.push({ msg, opts }); return hostReturn },
    },
  })
  await new Promise((r) => setTimeout(r, 30))
  await rt.dom.byId.get('agy-about-btn').onclick()
  assert.equal(hostCalls.length, 1)
  assert.equal(hostCalls[0].opts.source, '小江挂件')
  assert.equal(hostCalls[0].opts.kind, 'err')
  assert.ok(hostCalls[0].opts.durationMs >= 7000)
  assert.equal(rt.dom.byId.get('agy-toast').classList.contains('is-show'), false)

  // Host returning false must fall back to local bottom-left toast
  hostReturn = false
  await rt.dom.byId.get('agy-about-btn').onclick()
  assert.equal(hostCalls.length, 2)
  assert.equal(rt.dom.byId.get('agy-toast').classList.contains('is-show'), true)
  assert.equal(rt.dom.byId.get('agy-toast').getAttribute('data-kind'), 'err')
  assert.equal(rt.dom.byId.get('agy-toast').querySelector('.agy-toast-src').textContent, '小江挂件')
  assert.ok(rt.dom.byId.get('agy-toast').querySelector('.agy-toast-msg').textContent.includes('boom'))
})

test('widget-core xjToast 左下角动态锚定、溯源头、悬停暂停、委托 __dshNativeToast 与无装饰 emoji', () => {
  const corePath = path.join(ROOT, 'assets', 'xiaojiang-widget-core.js')
  const coreBuf = fs.readFileSync(corePath)
  assert.equal(coreBuf[0] === 0xef && coreBuf[1] === 0xbb && coreBuf[2] === 0xbf, false, 'widget-core 不得含 UTF-8 BOM')
  const core = coreBuf.toString('utf8')
  assert.equal(core.includes('\r'), false, 'widget-core 必须使用 LF')
  assert.equal(core.includes('prefers-reduced-motion'), false, 'widget-core 严禁出现 prefers-reduced-motion')
  const nonComment = core.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n')
  assert.equal(nonComment.includes('⚠'), false, 'widget-core 非注释代码不得含 ⚠')
  assert.equal(/\balert\(/.test(nonComment), false, 'widget-core 非注释代码不得含 alert(')
  assert.ok(core.includes('function xjToast(msg, kind, ms, source)'))
  assert.equal(core.includes("left:50%;bottom:28px;transform:translateX(-50%)"), false, 'xjToast 严禁居中弹在聊天输入框上方')

  const start = core.indexOf('var xjToastEl = null')
  const end = core.indexOf('function configPayload()', start)
  assert.ok(start > 0 && end > start)
  const block = core.slice(start, end)

  const makeEl = (tag) => {
    const listeners = new Map()
    const attrs = {}
    const cls = new Set()
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      style: {},
      children: [],
      parentNode: null,
      attributes: attrs,
      classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) },
      setAttribute: (k, v) => { attrs[k] = String(v) },
      getAttribute: (k) => attrs[k] ?? null,
      appendChild: (c) => { c.parentNode = el; el.children.push(c); return c },
      addEventListener: (ev, fn) => { listeners.set(ev, fn) },
      trigger: (ev) => { const fn = listeners.get(ev); if (fn) fn({ stopPropagation() {} }) },
    }
    return el
  }

  let settingsBtn = {
    getAttribute: (k) => (k === 'data-testid' ? 'sidebar-settings-btn' : ''),
    textContent: '设置',
    getBoundingClientRect: () => ({ left: 14, top: 750, bottom: 786, width: 120, height: 36 }),
  }
  const appended = []
  const timers = []
  let nativeCalls = []
  let nowMs = 1000
  const FakeDate = function () { return new Date(nowMs) }
  FakeDate.now = () => nowMs
  const ctx = {
    Date: FakeDate,
    Math,
    Number,
    String,
    Boolean,
    RegExp,
    isFinite,
    console: { error() {} },
    setTimeout: (fn, ms) => { const id = timers.length + 1; timers.push({ id, fn, ms, cleared: false }); return id },
    clearTimeout: (id) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true },
    xjBodyAppend: (el) => { el.parentNode = {}; appended.push(el) },
    xjBodyDetach: (el) => { el.parentNode = null },
    window: { innerHeight: 800, __dshNativeToast: null },
    document: {
      documentElement: { clientHeight: 800 },
      createElement: makeEl,
      querySelectorAll: () => (settingsBtn ? [settingsBtn] : []),
    },
  }
  vm.runInNewContext(block, ctx)

  // 1. Local fallback anchored above bottom-left settings button
  ctx.configSaveFailNotice('Disposed')
  assert.equal(appended.length, 1)
  const toastEl = appended[0]
  assert.equal(toastEl.style.left, '14px')
  assert.equal(toastEl.style.bottom, '58px')
  assert.equal(toastEl.style.transform, '')
  assert.equal(toastEl.getAttribute('data-kind'), 'err')
  assert.equal(toastEl._xjSrcEl.textContent, '小江挂件')
  assert.ok(toastEl._xjMsgEl.textContent.includes('设置保存失败：Disposed'))
  assert.equal(toastEl._xjMsgEl.textContent.includes('⚠'), false)
  assert.equal(timers[0].ms, 7000)

  // 2. Hover pauses err timer; mouseleave resumes remaining duration
  nowMs += 2000
  toastEl.trigger('mouseenter')
  assert.equal(timers[0].cleared, true)
  toastEl.trigger('mouseleave')
  assert.equal(timers.length, 2)
  assert.equal(timers[1].ms, 5000)

  // 3. Close button dismisses toast
  toastEl.children[0].children[2].trigger('click')
  assert.equal(toastEl.parentNode, null)

  // 4. Missing settings button falls back to left:12px bottom:52px
  settingsBtn = null
  ctx.xjToast('提示信息', 'info')
  assert.equal(appended[1].style.left, '12px')
  assert.equal(appended[1].style.bottom, '52px')

  // 5. Host __dshNativeToast delegation
  ctx.window.__dshNativeToast = (payload) => { nativeCalls.push(payload); return true }
  ctx.xjToast('网络超时', 'warn', undefined, '自定义来源')
  assert.equal(nativeCalls.length, 1)
  assert.deepEqual({ ...nativeCalls[0] }, { source: '自定义来源', message: '网络超时', kind: 'warn', durationMs: 7000 })
  assert.equal(appended.length, 2)
})
