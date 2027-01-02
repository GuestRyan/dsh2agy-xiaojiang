import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { buildEmbeddedXiaojiangScript, buildGlobalOverlayClientScript, computeOverlayBuildSig } from '../lib/xiaojiang-overlay-client.mjs'

test('完整挂件引擎保留菜单/泡泡/发夹锚点/5帧表情/穿透/回弹/00-04音效库、双向同步与精简关于面板', () => {
  const sig = computeOverlayBuildSig({ version: '1.2.0' })
  assert.match(sig, /^[0-9a-f]{16}$/)

  const script = buildGlobalOverlayClientScript({
    version: '1.2.0',
    initialRoleId: 'default',
    bridgeToken: 'tok-test',
  })
  assert.doesNotThrow(() => new Function(script))

  // Restored full menu & editors
  assert.ok(script.includes("menuLabel('挂件大小')"))
  assert.ok(script.includes("menuLabel('不透明度')"))
  assert.ok(script.includes('xj-menu-grid'))
  assert.ok(script.includes('音效/提示泡泡设置'))
  assert.ok(script.includes('按压泡泡设置'))
  assert.ok(script.includes('避让滚动条'))
  assert.ok(script.includes('吸附与翻转'))
  assert.ok(script.includes('资源管理'))
  assert.ok(script.includes('隐藏菜单按钮'))

  // Classic thinking bubble SVG & press-rebound physics
  assert.ok(script.includes('.xj-pop'))
  assert.ok(script.includes('scaleY(0.88) scaleX(1.05)'))
  assert.ok(script.includes('cubic-bezier(.34,1.56,.64,1)'))
  assert.ok(script.includes('RELEASE_LEAD_MS'))
  assert.ok(script.includes('clip-path'))

  // Exact original hairpin anchors, 96x44 BB SVG, center positioning, inner element + outer effort signal bars
  assert.ok(script.includes('cat_ride_jiang: { left: 37, top: 20, rotate: -14, scale: 0.96 }'))
  assert.ok(script.includes('translate(-50%,-50%) rotate('))
  assert.ok(script.includes('viewBox="0 0 96 44"'))
  assert.ok(script.includes('xj-hairpin-signal'))
  assert.ok(script.includes('.xj-root.xj-left .xj-hairpin-text,.xj-root.xj-left .xj-hairpin-signal'))
  assert.ok(script.includes("isOrchestrator ? '#ffd700' : el.fg"))
  assert.ok(script.includes('min-width:max-content'))
  assert.ok(script.includes('完整设置'))
  assert.equal(script.includes('menuBox.appendChild(row9)'), false)
  assert.equal(script.includes('menuBox.appendChild(rowSnap)'), false)
  assert.equal(script.includes('menuBox.appendChild(rowLinkedSkin)'), false)
  assert.equal(script.includes('menuBox.appendChild(rowHairpin)'), false)
  assert.equal(script.includes('menuBox.appendChild(rowCooldown)'), false)
  assert.equal(script.includes('menuBox.appendChild(rowRes)'), false)
  assert.ok(script.includes('function xjResolveThinkingEffort('))
  assert.ok(script.includes('modelEffortTiers'))

  // 13-frame automatic expression detection, decoupled cat overlay, swarm counter & centering
  assert.ok(script.includes('function xjExpressionDetect()'))
  assert.ok(script.includes('xjTranscriptActivity'))
  assert.ok(script.includes("xjExpression.base === 'think'"))
  assert.ok(script.includes('.xj-cat-overlay'))
  assert.ok(script.includes('.xj-cat-back{z-index:0}'))
  assert.ok(script.includes('.xj-cat-front{z-index:2}'))
  assert.ok(script.includes('z-index:1'))
  assert.ok(script.includes('z-index:6;--xj-u:calc(var(--xj-base) * 0.78 / 1026)'))
  assert.ok(script.includes('.xj-root.xj-cat-riding .xj-pop{top:calc(var(--xj-base) * -0.50) !important;left:calc(var(--xj-base) * -0.06) !important}'))
  assert.ok(script.includes('.xj-root.xj-role-cat .xj-pop{top:calc(var(--xj-base) * -0.50) !important;left:calc(var(--xj-base) * -0.06) !important}'))
  assert.ok(script.includes('.xj-root.xj-cat-riding .xj-cat-overlay{opacity:1;pointer-events:auto}'))
  assert.ok(script.includes('setupCatHitTests'))
  assert.ok(script.includes('isCatLayerHit'))
  assert.ok(script.includes('AntigravityW_CAT_BACK_URL'))
  assert.ok(script.includes('AntigravityW_CAT_FRONT_URL'))
  assert.ok(script.includes('.xj-swarm-count'))
  assert.ok(script.includes('.xj-swarm-count-text'))
  assert.ok(script.includes('--xj-sprite-right'))
  assert.ok(script.includes('__xiaojiangReadLiveState'))
  assert.ok(script.includes('xjIsCatOverlayActive'))
  assert.ok(script.includes('xjSyncSpriteCenter'))
  assert.ok(script.includes('xjSyncSwarmCounter'))
  assert.ok(script.includes("return 'exhausted'"))
  assert.ok(script.includes("return 'retry'"))
  assert.ok(script.includes("return 'compact'"))
  assert.ok(script.includes("return 'swarm'"))
  assert.ok(script.includes("return 'chin'"))
  assert.ok(script.includes("'typing_1'"))
  assert.ok(script.includes("'typing_2'"))
  assert.ok(script.includes("'typing_3'"))
  assert.ok(script.includes('XJ_TYPING_FRAMES'))
  assert.ok(script.includes('xjTriggerUserTypingStep'))
  assert.ok(script.includes('xjIsComposerTypingOrFocused'))
  assert.ok(script.includes('xjHasExplicitPostRunIdle'))
  assert.ok(script.includes('background-task'))
  assert.ok(script.includes('hasSessionPhase'))
  assert.ok(script.includes('xjHairpinRunLock'))
  assert.ok(script.includes('lockedSelector'))
  assert.ok(script.includes('hasTurnSession'))
  assert.equal(script.includes("'.inline-card'"), false)
  assert.ok(script.includes("return 'wait'"))
  assert.ok(script.includes("return 'eat'"))
  assert.ok(script.includes("? 'think' : (isStreaming ? 'chin' : 'eat')"))
  assert.ok(script.includes("return 'chin'"))
  assert.ok(script.includes("return 'sad'"))
  assert.ok(script.includes('persistentGrin'))

  // Unified 00-04 audio library, Google Sans Flex, 5h bold 800, theme sync, dsnp:event
  assert.ok(script.includes('Google Sans Flex'))
  assert.ok(script.includes('data:font/woff2;base64,'))
  assert.ok(script.includes('font-weight:800'))
  assert.ok(script.includes('xjAgyRefreshFlash'))
  assert.ok(script.includes('ease-in-out infinite'))
  assert.ok(script.includes('filter:blur(3px)'))
  assert.ok(script.includes('xj-agy-refreshing'))
  assert.ok(script.includes('xjFlashAgyPill'))
  assert.ok(script.includes('xjEndAgyPillRefresh'))
  assert.ok(script.includes('__xiaojiangResyncAll'))
  assert.ok(script.includes('var soundSetChanged = d.soundSet !== soundSet'))
  assert.ok(script.includes('xjExpression.persistentGrin = false'))
  assert.ok(script.includes('data-xj-theme'))
  assert.ok(script.includes('dsnp:event'))
  assert.ok(script.includes('onPilotDispatch'))
  assert.ok(script.includes('__xiaojiangBodyNodes'))
  assert.ok(script.includes('__xiaojiangOverlay'))
  assert.ok(script.includes("audioGroupBtnLabel.textContent = '00 默认'"))
  assert.ok(script.includes("'preset:00:press'"))
  for (const idx of ['01_press', '01_release', '02_press', '02_release', '03_press', '03_release', '04_press', '04_release']) {
    assert.ok(script.includes(`'frag:${idx}'`), `missing frag:${idx}`)
  }

  for (const removed of ['aboutDiagText', 'aboutSelfCheck', 'aboutRefreshUptimeRow', '宿主含开发机路径', '复制以上全部信息', '点任意一行复制该行']) {
    assert.equal(script.includes(removed), false, `unexpected removed diagnostic trace: ${removed}`)
  }
  for (const legacyComment of ['第三方分析报告', '本项目栽过', '用户实测', '离线自检']) {
    assert.equal(script.includes(legacyComment), false, `unexpected legacy comment: ${legacyComment}`)
  }

  // Zero legacy traces in non-font, non-cleanup code lines
  const codeLines = script.split('\n').filter((l) => {
    const t = l.trim()
    if (t.startsWith('//')) return false
    if (l.includes('data:font/woff2;base64,')) return false
    if (l.includes("'__dsh' + 'WhaleOverlay'") || l.includes('dshwv-')) return false
    return true
  }).join('\n')
  for (const forbidden of ['小黄鸭', '音效1', '小鲸鱼', 'DeepSeek', 'dsh-whale', 'dshwv', 'autoResumeOnWeeklyReset']) {
    assert.equal(codeLines.includes(forbidden), false, `unexpected trace: ${forbidden}`)
  }

  const embedded = buildEmbeddedXiaojiangScript()
  assert.doesNotThrow(() => new Function(embedded))
})

test('运行期发夹模型锁定：任务进行时切换选择器不影响发夹，任务结束后解锁切换', () => {
  const script = buildGlobalOverlayClientScript({ version: '1.2.0', initialRoleId: 'default', bridgeToken: 'tok-test' })
  const start = script.indexOf('// ===== AntigravityW_HAIRPIN_ENGINE BEGIN =====')
  const end = script.indexOf('function xjParseEffortToken(')
  assert.ok(start >= 0 && end > start, 'hairpin engine markers not found')
  const snippet = script.slice(start, end)

  let triggerText = 'Gemini Neon 高'
  let working = false
  const ctx = {
    window: { location: { pathname: '/c/conv-lock-1' } },
    location: { pathname: '/c/conv-lock-1' },
    document: {
      querySelectorAll: (sel) => {
        if (sel === '[data-testid="model-selector-trigger"]') {
          return [{ textContent: triggerText, offsetWidth: 100, offsetHeight: 24 }]
        }
        return []
      },
      querySelector: () => null,
    },
    xjExpression: { base: 'idle', persistentGrin: false, lastTurnKey: '' },
    xjExpressionMatches: () => working,
    xjExpressionTick: () => {},
    xjSyncHairpin: () => {},
    AntigravityW_EXPRESSION_EAT_SELECTORS: ['[data-testid*="stop"]'],
    xjTranscriptActivity: 'idle',
    xjTranscriptActivityAt: 0,
    xjTranscriptInPlanMode: false,
    xjTranscriptHasError: false,
    xjTranscriptHasBgWork: false,
    xjTranscriptTurnKey: 't1',
    fetch: undefined,
    Date,
    Object,
    Boolean,
    String,
    RegExp,
    Array,
    encodeURIComponent,
  }
  vm.runInNewContext(snippet, ctx)

  // 1. 待机选 Gemini Neon 高
  let r = ctx.xjResolveEffectiveModel()
  assert.equal(ctx.xjResolveGeminiElement(r.rawModel).key, 'neon')
  assert.equal(r.isWorking, false)

  // 2. 开始工作 -> 锁定 Neon，中途切到 Hydrogen / Claude 均不改变发夹
  working = true
  ctx.xjExpression.base = 'eat'
  r = ctx.xjResolveEffectiveModel()
  assert.equal(ctx.xjResolveGeminiElement(r.rawModel).key, 'neon')
  assert.equal(r.isWorking, true)

  triggerText = 'Gemini Hydrogen 低'
  r = ctx.xjResolveEffectiveModel()
  assert.equal(ctx.xjResolveGeminiElement(r.rawModel).key, 'neon')

  triggerText = 'Claude Sonnet'
  r = ctx.xjResolveEffectiveModel()
  assert.equal(ctx.xjResolveGeminiElement(r.rawModel).key, 'neon')

  // 3. 任务结束 -> 解锁并切换至新选模型（Claude -> null，随后切换 Gemini Hydrogen -> hydrogen）
  working = false
  ctx.xjExpression.base = 'idle'
  r = ctx.xjResolveEffectiveModel()
  assert.equal(ctx.xjResolveGeminiElement(r.rawModel), null)

  triggerText = 'Gemini Hydrogen 低'
  r = ctx.xjResolveEffectiveModel()
  assert.equal(ctx.xjResolveGeminiElement(r.rawModel).key, 'hydrogen')

  // 4. Orchestrator 启动工作 -> 中途改为普通 Gemini / Claude，isOrchestrator 与 rawModel 仍保持锁定
  triggerText = 'Orchestrator Gemini Neon 高'
  r = ctx.xjResolveEffectiveModel()
  assert.equal(r.isOrchestrator, true)
  assert.equal(ctx.xjResolveGeminiElement(r.rawModel).key, 'neon')

  working = true
  ctx.xjExpression.base = 'think'
  r = ctx.xjResolveEffectiveModel()
  assert.equal(r.isOrchestrator, true)
  assert.equal(ctx.xjResolveGeminiElement(r.rawModel).key, 'neon')

  triggerText = 'Claude Sonnet'
  r = ctx.xjResolveEffectiveModel()
  assert.equal(r.isOrchestrator, true)
  assert.equal(ctx.xjResolveGeminiElement(r.rawModel).key, 'neon')

  // 结束后解锁
  working = false
  ctx.xjExpression.base = 'idle'
  r = ctx.xjResolveEffectiveModel()
  assert.equal(r.isOrchestrator, false)
  assert.equal(ctx.xjResolveGeminiElement(r.rawModel), null)

  // 5. swarm 等待子代理但主回合空闲时，不锁定选择器
  triggerText = 'Gemini Neon 高'
  ctx.xjExpression.base = 'swarm'
  r = ctx.xjResolveEffectiveModel()
  assert.equal(r.isWorking, false)
  triggerText = 'Gemini Hydrogen 低'
  r = ctx.xjResolveEffectiveModel()
  assert.equal(ctx.xjResolveGeminiElement(r.rawModel).key, 'hydrogen')
})

test('解耦猫骑江叠层复用 13 帧表情、子代理计数、取消不开心', () => {
  const script = buildGlobalOverlayClientScript({ version: '1.2.0', initialRoleId: 'default', bridgeToken: 'tok-test' })
  const exprStart = script.indexOf('// ===== AntigravityW_EXPRESSION_ENGINE BEGIN =====')
  const exprEnd = script.indexOf('// ===== AntigravityW_EXPRESSION_ENGINE END =====')
  const spriteStart = script.indexOf('var AntigravityW_CAT_RIDE_URL =')
  const spriteEnd = script.indexOf('function xjNormalizeSpriteUrl(')
  assert.ok(exprStart >= 0 && exprEnd > exprStart)
  assert.ok(spriteStart >= 0 && spriteEnd > spriteStart)
  const combined = script.slice(exprStart, exprEnd) + '\n' + script.slice(spriteStart, spriteEnd)

  let liveState = null
  const synced = []
  const ctx = {
    IMG_URL: '/xiaojiang/image.webp',
    currentRole: { id: 'default', name: '默认', url: '/xiaojiang/image.webp' },
    xjPilotCatActive: true,
    xjHairpinLastIsOrch: false,
    xjHairpinSessionCid: '',
    xjHairpinSessionPhase: '',
    xjHairpinLastPhase: 'idle',
    xjReadConversationId: () => 'conv-expr-1',
    xjSetSprite: () => true,
    xjSyncSwarmCounter: (cnt, frame) => synced.push({ cnt, frame }),
    xjUpdateAgyPill: () => {},
    xjLastPillSubCount: -1,
    window: { __xiaojiangReadLiveState: () => liveState },
    document: { querySelectorAll: () => [] },
    Date, Object, Boolean, String, Number, Array, RegExp, Math, isFinite,
  }
  vm.runInNewContext(combined, ctx)
  ctx.xjPilotCatActive = true
  assert.equal(ctx.xjIsCatOverlayActive(), true)
  assert.equal(ctx.xjExpressionActive(), true)

  // 猫骑江叠层下仍切换到 think 并复用 default 底层 URL
  liveState = { hasThinking: true, subagentCount: 0 }
  ctx.xjExpressionTick()
  assert.equal(ctx.xjExpressionFrame(), 'think')
  assert.equal(ctx.xjResolveSpriteUrl('default', '/xiaojiang/image.webp'), '/xiaojiang/image.webp?frame=think')

  // 蜂群计数优先于 think/typing/eat
  liveState = { hasThinking: true, subagentCount: 3 }
  ctx.xjExpressionTick()
  assert.equal(ctx.xjExpressionFrame(), 'swarm')
  assert.equal(synced[synced.length - 1].cnt, 3)
  assert.equal(ctx.xjResolveSpriteUrl('default', '/xiaojiang/image.webp'), '/xiaojiang/image.webp?frame=swarm')

  // 额度耗尽最高优先级
  liveState = { quotaExhausted: true, subagentCount: 3 }
  ctx.xjExpressionTick()
  assert.equal(ctx.xjExpressionFrame(), 'exhausted')

  // 取消中断不触发 persistentGrin（流式输出映射为 chin）
  liveState = { hasResponse: true, hasActiveTool: false, hasThinking: false, subagentCount: 0 }
  ctx.xjExpressionTick()
  assert.equal(ctx.xjExpressionFrame(), 'chin')
  liveState = { isCanceled: true, subagentCount: 0 }
  ctx.xjExpressionTick()
  assert.equal(ctx.xjExpressionFrame(), 'idle')
  assert.equal(ctx.xjExpressionState().persistentGrin, false)

  // 正常完成触发 persistentGrin（流式 chin -> idle）
  liveState = { hasResponse: true, hasActiveTool: false, hasThinking: false, subagentCount: 0 }
  ctx.xjExpressionTick()
  assert.equal(ctx.xjExpressionFrame(), 'chin')
  liveState = { subagentCount: 0 }
  ctx.xjExpressionTick()
  assert.equal(ctx.xjExpressionState().persistentGrin, true)
  assert.equal(ctx.xjExpressionFrame(), 'grin')

  // 空闲后台 chin -> idle 不触发 persistentGrin
  ctx.xjExpressionReset()
  liveState = null
  ctx.xjTranscriptActivityAt = Date.now()
  ctx.xjTranscriptActivity = 'idle'
  ctx.xjTranscriptHasBgWork = true
  ctx.xjExpressionTick()
  assert.equal(ctx.xjExpressionFrame(), 'chin')
  assert.equal(ctx.xjExpression.running, false)
  ctx.xjTranscriptHasBgWork = false
  ctx.xjExpressionTick()
  assert.equal(ctx.xjExpressionState().persistentGrin, false)
  assert.equal(ctx.xjExpressionFrame(), 'idle')
})

test('运行期输入框聚焦或打字：不解锁发夹、不误跳 happy/resting，显式空闲后才解锁并触发开心', () => {
  const script = buildGlobalOverlayClientScript({ version: '1.2.0', initialRoleId: 'default', bridgeToken: 'tok-test' })
  const exprStart = script.indexOf('// ===== AntigravityW_EXPRESSION_ENGINE BEGIN =====')
  const exprEnd = script.indexOf('// ===== AntigravityW_EXPRESSION_ENGINE END =====')
  const hpStart = script.indexOf('// ===== AntigravityW_HAIRPIN_ENGINE BEGIN =====')
  const hpEnd = script.indexOf('function xjParseEffortToken(')
  const combined = script.slice(exprStart, exprEnd) + '\n' + script.slice(hpStart, hpEnd)

  let fakeNow = 10000
  const FakeDate = function () { return new Date(fakeNow) }
  FakeDate.now = () => fakeNow
  let triggerText = 'Gemini Neon 高'
  let liveState = null
  let activeEl = { tagName: 'DIV', isContentEditable: false }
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
    encodeURIComponent,
    setTimeout: () => 0,
    clearTimeout: () => {},
    fetch: undefined,
    IMG_URL: '/xiaojiang/image.webp',
    currentRole: { id: 'default', name: '默认', url: '/xiaojiang/image.webp' },
    xjSetSprite: () => true,
    xjSyncHairpin: () => {},
    xjSyncSwarmCounter: () => {},
    xjUpdateAgyPill: () => {},
    xjLastPillSubCount: -1,
    location: { pathname: '/c/conv-focus-1' },
    window: {
      location: { pathname: '/c/conv-focus-1' },
      __xiaojiangReadLiveState: () => liveState,
    },
    document: {
      get activeElement() { return activeEl },
      querySelectorAll: (sel) => {
        if (sel === '[data-testid="model-selector-trigger"]') {
          return [{ textContent: triggerText, offsetWidth: 100, offsetHeight: 24 }]
        }
        return []
      },
      querySelector: () => null,
    },
  }
  vm.runInNewContext(combined, ctx)

  // 1. 启动运行任务，锁定 Gemini Neon 高
  liveState = { hasActiveTool: true, status: 'running', subagentCount: 0 }
  ctx.xjExpressionTick()
  let r = ctx.xjResolveEffectiveModel()
  assert.equal(ctx.xjExpression.base, 'eat')
  assert.equal(ctx.xjExpression.running, true)
  assert.equal(r.isWorking, true)
  assert.equal(ctx.xjResolveGeminiElement(r.rawModel).key, 'neon')

  // 2. 用户聚焦输入框打字且中途状态短暂空缺（非显式 idle），同时切换下拉框到 Claude Sonnet
  activeEl = { tagName: 'TEXTAREA', isContentEditable: false }
  triggerText = 'Claude Sonnet'
  ctx.xjUserTypingUntil = fakeNow + 900
  ctx.xjUserTypingIdx = 1
  liveState = {}
  ctx.xjExpressionTick()
  r = ctx.xjResolveEffectiveModel()
  assert.equal(ctx.xjExpression.base, 'eat', 'must NOT jump to idle/grin/background chin while typing in active task')
  assert.equal(ctx.xjExpression.running, true)
  assert.equal(ctx.xjExpressionState().persistentGrin, false)
  assert.equal(ctx.xjExpressionFrame(), 'typing_1', 'visual frame cycles user typing animation')
  assert.equal(r.isWorking, true, 'hairpin lock must stay engaged')
  assert.equal(ctx.xjResolveGeminiElement(r.rawModel).key, 'neon', 'hairpin must NOT fall back to dropdown selector')

  // 3. 停手超过 900ms 但任务仍未显式空闲 -> 回到 eat，仍锁定 Neon
  fakeNow += 1000
  assert.equal(ctx.xjExpressionFrame(), 'eat')
  assert.equal(ctx.xjResolveGeminiElement(ctx.xjResolveEffectiveModel().rawModel).key, 'neon')

  // 4. 上游显式返回 idle（即使输入框仍聚焦）-> 立即解锁并触发开心
  liveState = { status: 'idle', subagentCount: 0 }
  ctx.xjExpressionTick()
  r = ctx.xjResolveEffectiveModel()
  assert.equal(ctx.xjExpression.base, 'idle')
  assert.equal(ctx.xjExpression.running, false)
  assert.equal(ctx.xjExpressionState().persistentGrin, true)
  assert.equal(ctx.xjExpressionFrame(), 'grin')
  assert.equal(r.isWorking, false)
  assert.equal(ctx.xjResolveGeminiElement(r.rawModel), null)
})
