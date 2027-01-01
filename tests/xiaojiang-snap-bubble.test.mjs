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

test('碰撞盒边界与翻转镜像、右侧边栏避让、DPR 像素对齐与阻尼弹簧收敛', () => {
  const dprSnippet = extractBetween(CORE_SRC, 'function xjDprSnap(v) {', 'function xjSyncRoleExtras(roleObj) {')
  const sidebarSnippet = extractBetween(CORE_SRC, 'function xjEnhanceAvoidSidebar(', '// ---------- 4. 按压弹簧 / 入场动效 ----------')

  let nowMs = 100
  let rafId = 0
  const rafs = new Map()
  let expressCalls = 0
  const root = {
    style: { left: '800px', top: '400px', right: 'auto', bottom: 'auto', transition: 'left .16s ease' },
    children: [],
    getBoundingClientRect: () => ({ left: 800, top: 400, width: 200, height: 200 }),
    querySelector: () => null,
  }

  const ctx = {
    Math,
    Number,
    isFinite,
    window: { devicePixelRatio: 1.5, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) },
    performance: { now: () => nowMs },
    requestAnimationFrame: (cb) => { const id = ++rafId; rafs.set(id, cb); return id },
    cancelAnimationFrame: (id) => { rafs.delete(id) },
    root,
    body: {},
    state: { flip: false },
    currentRole: { id: 'default', collisionBox: { enabled: true, left: 10, right: 20, top: 5, bottom: 15 } },
    xjEnhanceActive: true,
    xjSnapAvoidSidebar: true,
    xjSidebarManual: false,
    xjSidebarRect: { left: 960, right: 1280, width: 320, side: 'right' },
    xjSpringRaf: 0,
    xjSidebarTimer: 0,
    express: () => { expressCalls += 1 },
    xjCurrentPos: () => ({ left: parseFloat(root.style.left), top: parseFloat(root.style.top) }),
    xjProbeSidebar: () => {},
    xjBindSidebarRo: () => {},
  }
  vm.runInNewContext(`${dprSnippet}\n${sidebarSnippet}`, ctx)

  // 1) DPR 对齐（1.5x 与 2x）
  assert.equal(ctx.xjDprSnap(10.33), 10)
  assert.equal(ctx.xjDprSnap(10.6), 32 / 3)
  ctx.window.devicePixelRatio = 2
  assert.equal(ctx.xjDprSnap(10.26), 10.5)

  // 2) 碰撞盒正向与翻转镜像（left=10% -> -20, right=20% -> +40；翻转后互换）
  const vp = { w: 1280, h: 720 }
  const limNormal = ctx.xjCollisionLimits(200, 200, vp)
  assert.equal(limNormal.minX, -20)
  assert.equal(limNormal.maxX, 1280 - 200 + 40)
  assert.equal(limNormal.minY, -10)
  assert.equal(limNormal.maxY, 720 - 200 + 30)

  ctx.state.flip = true
  const limFlip = ctx.xjCollisionLimits(200, 200, vp)
  assert.equal(limFlip.minX, -40)
  assert.equal(limFlip.maxX, 1280 - 200 + 20)

  // 3) 右侧边栏避让：与 [960, 1280] 重叠时左移至 960 - 8 - 200 = 752
  assert.equal(ctx.xjEnhanceAvoidSidebar(900, 200, vp), 752)
  assert.equal(ctx.xjEnhanceAvoidSidebar(500, 200, vp), 500)
  ctx.xjSidebarManual = true
  assert.equal(ctx.xjEnhanceAvoidSidebar(900, 200, vp), 900)

  // 4) 阻尼弹簧 xjSpringTo 平滑收敛并归零 rAF
  ctx.xjSpringTo(900, 400, 752, 400)
  assert.ok(rafs.size > 0)
  for (let i = 0; i < 120 && rafs.size > 0; i++) {
    nowMs += 16.67
    const list = Array.from(rafs.values())
    rafs.clear()
    list.forEach((cb) => cb(nowMs))
  }
  assert.equal(rafs.size, 0)
  assert.equal(ctx.xjSpringRaf, 0)
  assert.equal(root.style.left, '752px')
  assert.ok(expressCalls >= 1)
})

test('多栏 columns 网格分配与 5 个 AGY 数据模块文案渲染', () => {
  const agySnippet = extractBetween(CORE_SRC, '// ---------- AGY 数据模块 ----------', '// ---------- 编辑器预览偏移/缩放 ----------')

  function mkDiv(tag) {
    return {
      tagName: tag,
      className: '',
      title: '',
      style: {},
      children: [],
      addEventListener: () => {},
      appendChild(c) { this.children.push(c); return c },
      querySelectorAll: () => [],
    }
  }
  const renderedMods = []
  const ctx = {
    Math,
    Number,
    String,
    Array,
    Date,
    isFinite,
    document: { createElement: (t) => mkDiv(t) },
    textBox: mkDiv('div'),
    state: {
      tokenUnit: 'zh',
      todayTokensFormatted: '22.74百万词元',
      antigravityQuota: {
        gemini: {
          h5: { remainingPct: 70.9, countdown: '2时15分' },
          weekly: { remainingPct: 65.4, countdown: '4天' },
        },
      },
    },
    xjHairpinLastRawModel: 'Gemini Neon',
    xjHairpinLastEffort: { label: '高' },
    xjActiveSubagentCount: 2,
    xjActiveModel: null,
    xjPilot: { activeCount: 1 },
    xjAgyDefaultTok: () => '0词元',
    bubbleRowsTo: (pane, mods) => { renderedMods.push({ pane, mods }) },
  }
  vm.runInNewContext(agySnippet, ctx)

  assert.equal(ctx.xjAgyModuleText({ type: 'agy5h' }), '5小时 70.9% · 2时15分后重置')
  assert.equal(ctx.xjAgyModuleText({ type: 'agyweek' }), '本周 65.4% · 4天后重置')
  assert.equal(ctx.xjAgyModuleText({ type: 'agytokens' }), '今日 22.74百万词元')
  assert.equal(ctx.xjAgyModuleText({ type: 'agymodel' }), '模型 Gemini Neon · 思考 高')
  assert.equal(ctx.xjAgyModuleText({ type: 'agysubagents' }), '子代理 2 运行中')

  const parent = mkDiv('div')
  ctx.xjRenderColumnsInto(parent, [
    { ratio: 1, modules: [{ type: 'agy5h' }] },
    { ratio: 2, modules: [{ type: 'agyweek' }] },
    { ratio: 1.5, modules: [{ type: 'agytokens' }] },
    { ratio: 9, modules: [{ type: 'agymodel' }] }, // 超过 3 栏应截断
  ])
  const wrap = parent.children[0]
  assert.equal(wrap.className, 'xj-colwrap')
  assert.equal(wrap.style.gridTemplateColumns, '1.000fr 8px 2.000fr 8px 1.500fr')
  assert.equal(renderedMods.length, 3)
})

test('WebP 动图二进制检测：准确识别 ANIM/ANMF 块并拒绝静态图与坏头', () => {
  const webpSnippet = extractBetween(CORE_SRC, '// ---------- WebP 动图检测 ----------', '// ---------- 7. 打字多帧动画 ----------')
  const ctx = { String, Uint8Array }
  vm.runInNewContext(webpSnippet, ctx)

  function buildWebp(chunkFourCC) {
    const b = new Uint8Array(24)
    const write4 = (off, s) => { for (let i = 0; i < 4; i++) b[off + i] = s.charCodeAt(i) }
    write4(0, 'RIFF')
    b[4] = 16
    write4(8, 'WEBP')
    write4(12, chunkFourCC)
    b[16] = 4
    return b
  }

  assert.equal(ctx.xjIsAnimatedWebp(buildWebp('ANIM')), true)
  assert.equal(ctx.xjIsAnimatedWebp(buildWebp('ANMF')), true)
  assert.equal(ctx.xjIsAnimatedWebp(buildWebp('VP8 ')), false)
  assert.equal(ctx.xjIsAnimatedWebp(new Uint8Array([1, 2, 3])), false)
})

test('系统通知门控：前台聚焦静默、失焦且授权+开关启用时触发通知', () => {
  const notifySnippet = extractBetween(CORE_SRC, '// ---------- 5. 系统通知 ----------', '// ---------- HUD 脏值缓存包装 ----------')

  const fired = []
  let docFocused = true
  let docHidden = false
  function FakeNotification(title, opts) {
    fired.push({ title, opts })
    this.close = () => {}
  }
  FakeNotification.permission = 'granted'

  const ctx = {
    Notification: FakeNotification,
    document: {
      get hidden() { return docHidden },
      hasFocus: () => docFocused,
    },
    window: { focus: () => {} },
    setTimeout: () => 0,
    xjEnhanceActive: true,
    xjNotifyIconCache: 'data:image/png;base64,AA==',
    usageSet: {
      notifyOnlyWhenBlurred: true,
      taskEnd: { systemNotify: true },
      events: { recovery: { systemNotify: false }, approval: { systemNotify: true } },
    },
  }
  vm.runInNewContext(notifySnippet, ctx)

  // 前台聚焦 -> 静默
  ctx.xjSystemNotify('taskEnd', '小江 · 任务完成', '本轮完成')
  assert.equal(fired.length, 0)

  // 失焦 + 开关开启 -> 触发
  docFocused = false
  ctx.xjSystemNotify('taskEnd', '小江 · 任务完成', '本轮完成')
  assert.equal(fired.length, 1)
  assert.equal(fired[0].title, '小江 · 任务完成')

  // 开关关闭 -> 不触发
  ctx.xjSystemNotify('recovery', '小江 · 恢复', '已恢复')
  assert.equal(fired.length, 1)

  // 权限未授予 -> 不触发
  FakeNotification.permission = 'denied'
  ctx.xjSystemNotify('approval', '小江 · 审批', '等待授权')
  assert.equal(fired.length, 1)
})
