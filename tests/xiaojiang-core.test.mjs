import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath } from 'node:url'
import { createXiaojiangHost, readConversationActiveModel } from '../lib/xiaojiang-host.mjs'
import { normalizeClickRefreshCooldownSec, normalizeQuotaPayload } from '../lib/antigravity-quota.mjs'
import { formatTokenCount, getTodayTokenUsage } from '../lib/antigravity-tokens.mjs'
import { createSnapshotCoordinator } from '../lib/snapshot-coordinator.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('58 张内置皮肤均为 WebP、音效库统一 00–04 双段 MP3 且旧冗余文件已移除', () => {
  const skinDir = path.join(ROOT, 'assets', 'skins')
  const files = fs.readdirSync(skinDir).sort()
  const webps = files.filter((f) => f.endsWith('.webp'))
  const pngs = files.filter((f) => f.endsWith('.png'))
  assert.equal(webps.length, 58)
  assert.equal(pngs.length, 0)
  for (const f of [
    'gemini_cat_overlay.webp',
    'gemini_cat_back.webp',
    'gemini_cat_front.webp',
    'default_think.webp',
    'default_chin.webp',
    'default_sad.webp',
    'default_typing.webp',
    'default_typing_1.webp',
    'default_typing_2.webp',
    'default_typing_3.webp',
    'default_retry.webp',
    'default_exhausted.webp',
    'default_compact.webp',
    'default_swarm.webp',
    'default_dragged.webp',
    'default_fall.webp',
    'default_music_l.webp',
    'default_music_r.webp',
    'default_music_anim.webp',
    'default_chill.webp',
    'default_pat.webp',
    'default_typing_combo.webp',
    'default_sleep.webp',
    'heterochromia.webp',
    'heterochromia_eat.webp',
    'heterochromia_grin.webp',
    'heterochromia_wait.webp',
    'heterochromia_xd.webp',
    'heterochromia_think.webp',
    'heterochromia_chin.webp',
    'heterochromia_sad.webp',
    'heterochromia_typing.webp',
    'heterochromia_typing_1.webp',
    'heterochromia_typing_2.webp',
    'heterochromia_typing_3.webp',
    'heterochromia_retry.webp',
    'heterochromia_exhausted.webp',
    'heterochromia_compact.webp',
    'heterochromia_swarm.webp',
    'heterochromia_dragged.webp',
    'heterochromia_fall.webp',
    'heterochromia_music_l.webp',
    'heterochromia_music_r.webp',
    'heterochromia_chill.webp',
    'heterochromia_pat.webp',
    'heterochromia_typing_combo.webp',
    'heterochromia_sleep.webp',
  ]) {
    assert.ok(webps.includes(f), `missing skin webp: ${f}`)
  }
  const totalBytes = webps.reduce((sum, f) => sum + fs.statSync(path.join(skinDir, f)).size, 0)
  assert.ok(totalBytes < 6.0 * 1024 * 1024, `WebP total too large: ${totalBytes}`)
  const animBuf = fs.readFileSync(path.join(skinDir, 'default_music_anim.webp'))
  assert.equal(animBuf.subarray(0, 4).toString('ascii'), 'RIFF')
  assert.equal(animBuf.subarray(8, 12).toString('ascii'), 'WEBP')
  assert.ok(animBuf.includes(Buffer.from('ANIM')), 'default_music_anim.webp must contain ANIM chunk')
  let anmfCount = 0
  let anmfPos = 0
  while ((anmfPos = animBuf.indexOf(Buffer.from('ANMF'), anmfPos)) >= 0) {
    anmfCount++
    anmfPos += 4
  }
  assert.equal(anmfCount, 8, `default_music_anim.webp must have 8 ANMF frames, got ${anmfCount}`)

  const mediaFiles = fs.readdirSync(path.join(ROOT, 'assets', 'media')).sort()
  assert.deepEqual(mediaFiles, [
    '00_default_press.mp3',
    '00_default_release.mp3',
    '01_kalimba_press.mp3',
    '01_kalimba_release.mp3',
    '02_pebble_press.mp3',
    '02_pebble_release.mp3',
    '03_snap_press.mp3',
    '03_snap_release.mp3',
    '04_marimba_press.mp3',
    '04_marimba_release.mp3',
  ])
  assert.equal(fs.existsSync(path.join(ROOT, 'assets', 'media', 'sfx_custom')), false)
  assert.equal(fs.existsSync(path.join(ROOT, 'assets', 'whale-widget-core.js')), false)
  assert.equal(fs.existsSync(path.join(ROOT, 'lib', 'whale-host.mjs')), false)
  assert.equal(fs.existsSync(path.join(ROOT, 'lib', 'whale-client-adapter.mjs')), false)
  assert.equal(fs.existsSync(path.join(ROOT, 'lib', 'global-window-host.mjs')), false)
  assert.equal(fs.existsSync(path.join(ROOT, 'lib', 'quota-auto-resume.mjs')), false)
  assert.equal(fs.existsSync(path.join(ROOT, 'lib', 'antigravity-pricing.mjs')), false)
  const license = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8')
  assert.ok(license.includes('MIT + NO CLAUDE License (MITNC-1.0)'))
  assert.ok(license.includes('LicenseRef-MITNC-1.0'))
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.license, 'LicenseRef-MITNC-1.0')
})

test('quota 冷却边界、词元格式化、Orchestrator 活动模型与无定价估算', () => {
  assert.equal(normalizeClickRefreshCooldownSec(undefined), 15)
  assert.equal(normalizeClickRefreshCooldownSec(0), 0)
  assert.equal(normalizeClickRefreshCooldownSec(-5), 0)
  assert.equal(normalizeClickRefreshCooldownSec(999), 300)
  assert.equal(formatTokenCount(0, 'zh'), '0词元')
  assert.equal(formatTokenCount(0, 'en'), '0toks')
  assert.equal(formatTokenCount(999, 'zh'), '999词元')
  assert.equal(formatTokenCount(1500, 'zh'), '1.5千词元')
  assert.equal(formatTokenCount(2500000, 'en'), '2.5Mtoks')
  assert.equal(formatTokenCount(3200000000, 'zh'), '3.2十亿词元')
  assert.equal(formatTokenCount(3200000000, 'en'), '3.2Btoks')

  const emptyQ = normalizeQuotaPayload({ groups: [] })
  assert.equal(emptyQ.ok, false)
  const critQ = normalizeQuotaPayload({
    groups: [{
      displayName: 'Gemini Models',
      buckets: [
        { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.03 },
        { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 1.0 },
      ],
    }],
  })
  assert.equal(critQ.ok, true)
  assert.equal(critQ.gemini.h5.remainingPct, 3)
  assert.equal(critQ.gemini.weekly.remainingPct, 100)

  const q = normalizeQuotaPayload({
    groups: [{
      displayName: 'Gemini Models',
      buckets: [
        { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.82 },
        { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.45 },
      ],
    }],
  })
  assert.equal(q.ok, true)
  assert.equal(q.gemini.h5.remainingPct, 82)
  assert.equal(q.gemini.weekly.remainingPct, 45)

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-model-'))
  try {
    const cid = 'conv-123456'
    const logDir = path.join(tmp, 'brain', cid, '.system_generated', 'logs')
    fs.mkdirSync(logDir, { recursive: true })
    const nowIso = new Date().toISOString()
    fs.writeFileSync(path.join(logDir, 'transcript.jsonl'), [
      JSON.stringify({ type: 'USER_INPUT', created_at: nowIso }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: nowIso, model: 'gemini-neon', input_tokens: 100, output_tokens: 50 }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: nowIso, model: 'gemini-carbon', input_tokens: 200, output_tokens: 100 }),
    ].join('\n') + '\n', 'utf8')
    const act = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(act.found, true)
    assert.equal(act.planModel, 'gemini-neon')
    assert.equal(act.workModel, 'gemini-carbon')
    assert.equal(act.phase, 'work')
    assert.equal(act.activity, 'idle')

    const transcriptFile = path.join(logDir, 'transcript.jsonl')
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'GENERIC', status: 'RUNNING', created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).activity, 'running')
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'GENERIC', status: 'WAITING', created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).activity, 'waiting')

    // Upstream enter_plan_mode / exit_plan_mode, ERROR_MESSAGE recovery, and background subagent detection
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'RUNNING', tool_calls: [{ name: 'enter_plan_mode' }], created_at: nowIso }) + '\n', 'utf8')
    const stPlan = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(stPlan.inPlanMode, true)
    assert.equal(stPlan.activity, 'running')

    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'exit_plan_mode' }, { name: 'invoke_subagent' }], created_at: nowIso }) + '\n', 'utf8')
    const stBg = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(stBg.inPlanMode, false)
    assert.equal(stBg.activity, 'idle')
    assert.equal(stBg.hasBackgroundWork, true)

    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'ERROR_MESSAGE', status: 'ERROR', error: 'rate limit', created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).hasError, true)

    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).hasError, false)

    // GENERIC|ERROR (normal tool error like file not found) must not trigger terminal hasError; GENERIC|DONE clears prior retry error
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'GENERIC', status: 'ERROR', content: 'file does not exist', created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).hasError, false)
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'ERROR_MESSAGE', status: 'DONE', content: 'API error (attempt 1): HTTP 503', created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).isRetrying, true)
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'GENERIC', status: 'DONE', created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).hasError, false)

    // swarm non-add actions (status/models) must not trigger hasBackgroundWork; swarm add does, and Task finished clears it
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'USER_INPUT', created_at: nowIso }) + '\n', 'utf8')
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'swarm', args: { action: 'status' } }], created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).hasBackgroundWork, false)

    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'swarm', args: { action: 'add' } }], created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).hasBackgroundWork, true)

    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'SYSTEM_MESSAGE', status: 'DONE', content: 'Task id "abc/task-1" finished with result: ok', created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).hasBackgroundWork, false)

    // activeModelCache must NOT freeze stale isFresh when file mtime ages past 120s
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'GENERIC', status: 'RUNNING', created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).activity, 'running')
    const oldTime = new Date(Date.now() - 180_000)
    fs.utimesSync(transcriptFile, oldTime, oldTime)
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).activity, 'idle')

    // Orchestrator exit_plan_mode switches phase immediately to 'work' even before work model writes a response;
    // SYSTEM_MESSAGE [plan review] / Plan mode is on switches back to 'plan'.
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'USER_INPUT', created_at: nowIso }) + '\n', 'utf8')
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-4-neon-high', tool_calls: [{ name: 'exit_plan_mode' }], created_at: nowIso }) + '\n', 'utf8')
    const stExitedPlan = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(stExitedPlan.inPlanMode, false)
    assert.equal(stExitedPlan.phase, 'work')

    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-helium-xhigh', created_at: nowIso }) + '\n', 'utf8')
    const stWorking = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(stWorking.inPlanMode, false)
    assert.equal(stWorking.phase, 'work')

    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'SYSTEM_MESSAGE', status: 'DONE', content: '[plan review] Plan mode is on: reviewing progress.', created_at: nowIso }) + '\n', 'utf8')
    const stPlanReview = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(stPlanReview.inPlanMode, true)
    assert.equal(stPlanReview.phase, 'plan')

    // swarm quoted args (n / tasks), manage_subagents kill / kill_all, pure-UUID sender vs /task-N wakeup
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'USER_INPUT', created_at: nowIso }) + '\n', 'utf8')
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'swarm', args: { action: '"add"', n: '"2"' } }], created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).activeSubagentCount, 2)
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'swarm', args: { action: '"add"', tasks: '["a","b","c"]' } }], created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).activeSubagentCount, 5)
    // Task wakeup sender=<uuid>/task-1 must NOT decrement subagent count when no Task finished line is present
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'SYSTEM_MESSAGE', status: 'DONE', content: 'sender=12345678-1234-1234-1234-123456789abc/task-1 heartbeat', created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).activeSubagentCount, 5)
    // Pure UUID sender=<uuid> decrements 1 subagent
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'SYSTEM_MESSAGE', status: 'DONE', content: 'sender=12345678-1234-1234-1234-123456789abc done', created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).activeSubagentCount, 4)
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'manage_subagents', args: { Action: '"kill"', ConversationIds: '["s1","s2"]' } }], created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).activeSubagentCount, 2)
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'manage_subagents', args: { Action: '"kill_all"' } }], created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).activeSubagentCount, 0)

    // Error classification, CHECKPOINT compacting, CANCELED, and streaming typing
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'ERROR_MESSAGE', status: 'ERROR', error: 'API error (attempt 2): HTTP 503 Unavailable: No capacity', created_at: nowIso }) + '\n', 'utf8')
    const stRetry = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(stRetry.hasError, true)
    assert.equal(stRetry.errorKind, 'retry')
    assert.equal(stRetry.isRetrying, true)
    assert.equal(stRetry.quotaExhausted, false)

    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'ERROR_MESSAGE', status: 'ERROR', error: 'RESOURCE_EXHAUSTED: quota exhausted', created_at: nowIso }) + '\n', 'utf8')
    const stExh = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(stExh.hasError, true)
    assert.equal(stExh.errorKind, 'quota_exhausted')
    assert.equal(stExh.quotaExhausted, true)

    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'ERROR_MESSAGE', status: 'ERROR', error: 'unexpected crash', created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).errorKind, 'fatal')

    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'CHECKPOINT', status: 'DONE', created_at: nowIso }) + '\n', 'utf8')
    const stCheckpoint = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(stCheckpoint.isCompacting, false)
    assert.equal(stCheckpoint.hasError, false)

    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'CANCELED', created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).isCanceled, true)

    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'USER_INPUT', created_at: nowIso }) + '\n', 'utf8')
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'SYSTEM_MESSAGE', status: 'DONE', content: 'Plan mode is off.', created_at: nowIso }) + '\n', 'utf8')
    fs.appendFileSync(transcriptFile, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'RUNNING', content: '正在输出正文...', created_at: nowIso }) + '\n', 'utf8')
    const stTyping = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(stTyping.isTyping, true)
    assert.equal(stTyping.activity, 'running')

    const usage = getTodayTokenUsage({ appDataDir: tmp, force: true, unit: 'zh' })
    assert.equal(usage.todayTokens, 450)
    assert.ok(usage.turns >= 9)
    assert.equal(usage.todayEstimatedCostUsd, 0)

    assert.equal(readConversationActiveModel({ cid: '../escape', appDataDir: tmp }).found, false)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('xiaojiang-host 提供 /xiaojiang/* 全路由、00–04 音效库、设置双向持久化、事件总线与安全校验', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-host-'))
  const dataDir = path.join(tmp, 'data')
  const panelDataDir = path.join(tmp, 'panel-data')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(panelDataDir, { recursive: true })

  // Legacy soundSet value 'fx1' in existing size.json must fall back cleanly to '00'
  fs.writeFileSync(path.join(dataDir, 'size.json'), JSON.stringify({ scale: 1.15, soundSet: 'fx1', scrollGapOn: true, scrollGapPx: 14, menuBtnHide: false }), 'utf8')

  const token = 'e'.repeat(32)
  const server = http.createServer((req, res) => {
    if (req.url === '/api/events/onPilotDispatch' && req.headers.authorization === `Bearer ${token}`) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, event: { hook: 'onPilotDispatch', payload: { active: true, activeCount: 1 }, updatedAtMs: Date.now() } }))
      return
    }
    res.writeHead(401)
    res.end()
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  fs.writeFileSync(path.join(panelDataDir, 'event-bridge.json'), JSON.stringify({ url: `http://127.0.0.1:${port}`, token }), 'utf8')

  try {
    const host = await createXiaojiangHost({
      dataDir,
      appDataDir: tmp,
      env: { ...process.env, AGY_NATIVE_PANELS_DATA_DIR: panelDataDir },
    })

    // Legacy soundSet falls back cleanly to '00' while keeping user's scale & scrollGap
    const sizeRes = JSON.parse((await host.invokeRoute({ method: 'GET', url: '/xiaojiang/size.json' })).bodyText)
    assert.equal(sizeRes.scale, 1.15)
    assert.equal(sizeRes.soundSet, '00')
    assert.equal(sizeRes.scrollGapOn, true)
    assert.equal(sizeRes.scrollGapPx, 14)

    // Old /dsh-whale/* and /agy-whale/* prefixes return 404
    assert.equal((await host.invokeRoute({ method: 'GET', url: '/dsh-whale/size.json' })).status, 404)
    assert.equal((await host.invokeRoute({ method: 'GET', url: '/agy-whale/size.json' })).status, 404)

    // Event bus drives cat_ride_jiang with /xiaojiang/ URL
    await host.invokeRoute({ method: 'POST', url: '/xiaojiang/role-select.json', body: JSON.stringify({ id: 'default' }) })
    const ps = await host.getPilotDispatchStatus()
    assert.equal(ps.via, 'panel-event-bus')
    assert.equal(ps.active, true)
    assert.equal(ps.overrideRoleId, 'cat_ride_jiang')
    assert.equal(ps.overrideUrl, '/xiaojiang/role-image.webp?id=cat_ride_jiang')
    assert.equal(ps.catOverlayActive, true)
    assert.equal(ps.catOverlayUrl, '/xiaojiang/cat-overlay.webp')
    assert.equal(ps.catBackUrl, '/xiaojiang/cat-back.webp')
    assert.equal(ps.catFrontUrl, '/xiaojiang/cat-front.webp')

    // Built-in 00–04 audio library: 5 preset groups & 10 preset press/release MP3 fragments
    const audio = JSON.parse((await host.invokeRoute({ method: 'GET', url: '/xiaojiang/audio.json' })).bodyText)
    assert.deepEqual(audio.groups.map((g) => g.name), ['00 默认', '01 卡林巴', '02 卵石', '03 轻扣', '04 马林巴'])
    assert.equal(audio.fragments.length, 10)
    for (const frag of audio.fragments) {
      const r = await host.invokeRoute({ method: 'GET', url: `/xiaojiang/audio-fragment?id=${encodeURIComponent(frag.id)}` })
      assert.equal(r.status, 200, `fragment ${frag.id} should return 200`)
      assert.equal(r.isBinary, true)
      assert.ok(r.bodyBase64.length > 100)
    }

    // Slot routing: all 00-04 presets serve MP3 for both press & release; unknown set falls back to '00'
    for (const sid of ['00', '01', '02', '03', '04']) {
      const pr = await host.invokeRoute({ method: 'GET', url: `/xiaojiang/sound/press.mp3?set=${sid}` })
      assert.equal(pr.status, 200, `press ${sid}`)
      assert.equal(pr.headers['content-type'], 'audio/mpeg')
      assert.ok(pr.bodyBase64.length > 100)
      const rl = await host.invokeRoute({ method: 'GET', url: `/xiaojiang/sound/release.mp3?set=${sid}` })
      assert.equal(rl.status, 200, `release ${sid}`)
      assert.equal(rl.headers['content-type'], 'audio/mpeg')
      assert.ok(rl.bodyBase64.length > 100)
    }
    const fallbackPress = await host.invokeRoute({ method: 'GET', url: '/xiaojiang/sound/press.mp3?set=fx1' })
    assert.equal(fallbackPress.status, 200)
    assert.equal(fallbackPress.headers['content-type'], 'audio/mpeg')

    // All 58 bundled WebP assets served cleanly (default 21+3+music_anim frames, heterochromia 24+music_anim fallback, yo 5 frames, cat_ride_jiang + cat-overlay)
    const allFrames = ['', 'eat', 'grin', 'wait', 'xd', 'think', 'chin', 'sad', 'typing', 'typing_1', 'typing_2', 'typing_3', 'retry', 'exhausted', 'compact', 'swarm', 'dragged', 'fall', 'music_l', 'music_r', 'music_anim', 'chill', 'pat', 'typing_combo', 'sleep']
    for (const frame of allFrames) {
      const qs = frame ? `?id=default&frame=${frame}` : '?id=default'
      const fr = await host.invokeRoute({ method: 'GET', url: `/xiaojiang/role-image.webp${qs}` })
      assert.equal(fr.status, 200, `role default frame=${frame || 'idle'}`)
      assert.equal(fr.headers['content-type'], 'image/webp')
      const hqs = frame ? `?id=heterochromia&frame=${frame}` : '?id=heterochromia'
      const hfr = await host.invokeRoute({ method: 'GET', url: `/xiaojiang/role-image.webp${hqs}` })
      assert.equal(hfr.status, 200, `role heterochromia frame=${frame || 'idle'}`)
      assert.equal(hfr.headers['content-type'], 'image/webp')
    }
    const animDiskBuf = fs.readFileSync(path.join(ROOT, 'assets', 'skins', 'default_music_anim.webp'))
    for (const animUrl of [
      '/xiaojiang/image.webp?frame=music_anim',
      '/xiaojiang/role-image.webp?id=default&frame=music_anim',
      '/xiaojiang/role-image.webp?id=heterochromia&frame=music_anim',
    ]) {
      const ar = await host.invokeRoute({ method: 'GET', url: animUrl })
      assert.equal(ar.status, 200, animUrl)
      assert.equal(ar.headers['content-type'], 'image/webp', animUrl)
      const ab = Buffer.from(ar.bodyBase64, 'base64')
      assert.equal(ab.equals(animDiskBuf), true, `${animUrl} must preserve raw animated WebP bytes`)
    }
    const delHet = await host.invokeRoute({ method: 'DELETE', url: '/xiaojiang/roles?id=heterochromia' })
    assert.ok(delHet.status === 400 || delHet.status === 404, `bundled heterochromia must not be deletable, got ${delHet.status}`)
    const catOv = await host.invokeRoute({ method: 'GET', url: '/xiaojiang/cat-overlay.webp' })
    assert.equal(catOv.status, 200)
    assert.equal(catOv.headers['content-type'], 'image/webp')
    assert.ok(catOv.bodyBase64.length > 1000)
    for (const ep of ['/xiaojiang/cat-back.webp', '/xiaojiang/cat-back.png', '/xiaojiang/cat-front.webp', '/xiaojiang/cat-front.png']) {
      const r = await host.invokeRoute({ method: 'GET', url: ep })
      assert.equal(r.status, 200, ep)
      assert.equal(r.headers['content-type'], 'image/webp', ep)
      assert.ok(r.bodyBase64.length > 1000, ep)
    }
    for (const frame of ['', 'eat', 'grin', 'wait', 'xd']) {
      const qs = frame ? `?id=yo&frame=${frame}` : '?id=yo'
      const fr = await host.invokeRoute({ method: 'GET', url: `/xiaojiang/role-image.webp${qs}` })
      assert.equal(fr.status, 200, `role yo frame=${frame || 'idle'}`)
      assert.equal(fr.headers['content-type'], 'image/webp')
    }
    const catImg = await host.invokeRoute({ method: 'GET', url: '/xiaojiang/role-image.webp?id=cat_ride_jiang' })
    assert.equal(catImg.status, 200)
    assert.equal(catImg.headers['content-type'], 'image/webp')

    // Full size.json & agy-config.json round-trip (strict panel <-> widget sync persistence)
    const putSize = JSON.parse((await host.invokeRoute({
      method: 'PUT',
      url: '/xiaojiang/size.json',
      body: JSON.stringify({
        scale: 1.35,
        sound: false,
        pressOn: false,
        vol: 0.65,
        soundSet: '03',
        bubbleOn: false,
        turnCostOn: true,
        scrollGapOn: true,
        scrollGapPx: 22,
        menuBtnHide: true,
      }),
    })).bodyText)
    assert.equal(putSize.ok, true)
    const getSize = JSON.parse((await host.invokeRoute({ method: 'GET', url: '/xiaojiang/size.json' })).bodyText)
    assert.equal(getSize.scale, 1.35)
    assert.equal(getSize.sound, false)
    assert.equal(getSize.pressOn, false)
    assert.equal(getSize.vol, 0.65)
    assert.equal(getSize.soundSet, '03')
    assert.equal(getSize.bubbleOn, false)
    assert.equal(getSize.turnCostOn, true)
    assert.equal(getSize.scrollGapOn, true)
    assert.equal(getSize.scrollGapPx, 22)
    assert.equal(getSize.menuBtnHide, true)

    const putCfg = JSON.parse((await host.invokeRoute({
      method: 'PUT',
      url: '/xiaojiang/agy-config.json',
      body: JSON.stringify({
        globalOverlay: false,
        linkedSkinAutoSwitch: false,
        modelHairpin: false,
        clickRefreshCooldownSec: 45,
        tokenUnit: 'en',
      }),
    })).bodyText)
    assert.equal(putCfg.ok, true)
    assert.equal(putCfg.settings.globalOverlay, false)
    assert.equal(putCfg.settings.linkedSkinAutoSwitch, false)
    assert.equal(putCfg.settings.modelHairpin, false)
    assert.equal(putCfg.settings.clickRefreshCooldownSec, 45)
    assert.equal(putCfg.settings.tokenUnit, 'en')

    // Quota push immediately reflected in balance.json
    const pushRes = JSON.parse((await host.invokeRoute({
      method: 'POST',
      url: '/xiaojiang/agy-quota-push.json',
      body: JSON.stringify({
        groups: [{
          displayName: 'Gemini Models',
          buckets: [
            { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.77 },
            { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.52 },
          ],
        }],
      }),
    })).bodyText)
    assert.equal(pushRes.ok, true)
    const balRes = JSON.parse((await host.invokeRoute({ method: 'GET', url: '/xiaojiang/balance.json' })).bodyText)
    assert.equal(balRes.ok, true)
    assert.equal(balRes.antigravityQuota.gemini.h5.remainingPct, 77)
    assert.equal(balRes.antigravityQuota.gemini.weekly.remainingPct, 52)
    assert.equal(balRes.tokenUnit, 'en')

    // Custom audio fragment upload -> group save -> delete lifecycle
    const wavHeader = Buffer.alloc(64, 0)
    wavHeader.write('RIFF', 0)
    wavHeader.write('WAVE', 8)
    const upAudio = JSON.parse((await host.invokeRoute({
      method: 'POST',
      url: '/xiaojiang/audio.json',
      body: JSON.stringify({ action: 'upload-fragment', name: '测试自定义音', audio: `data:audio/wav;base64,${wavHeader.toString('base64')}` }),
    })).bodyText)
    assert.equal(upAudio.ok, true)
    assert.ok(upAudio.id)
    const saveGrp = JSON.parse((await host.invokeRoute({
      method: 'POST',
      url: '/xiaojiang/audio.json',
      body: JSON.stringify({ action: 'save-group', name: '自定义组', press: upAudio.id, release: '' }),
    })).bodyText)
    assert.equal(saveGrp.ok, true)
    const createdGrp = saveGrp.groups.find((g) => g.name === '自定义组')
    assert.ok(createdGrp && createdGrp.id)
    const delGrp = JSON.parse((await host.invokeRoute({
      method: 'POST',
      url: '/xiaojiang/audio.json',
      body: JSON.stringify({ action: 'delete-group', id: createdGrp.id }),
    })).bodyText)
    assert.equal(delGrp.ok, true)
    const delFrag = JSON.parse((await host.invokeRoute({
      method: 'POST',
      url: '/xiaojiang/audio.json',
      body: JSON.stringify({ action: 'delete-fragment', id: upAudio.id }),
    })).bodyText)
    assert.equal(delFrag.ok, true)

    // about.json & update-check.json respond cleanly
    const aboutRes = JSON.parse((await host.invokeRoute({ method: 'GET', url: '/xiaojiang/about.json' })).bodyText)
    assert.equal(aboutRes.ok, true)
    assert.equal(aboutRes.versionLabel, 'V1.3.0')
    const updRes = JSON.parse((await host.invokeRoute({ method: 'GET', url: '/xiaojiang/update-check.json' })).bodyText)
    assert.equal(updRes.ok, true)

    // Security regression: reject traversal IDs & raw non-data-URL uploads & deleting preset audio
    assert.equal((await host.invokeRoute({ method: 'POST', url: '/xiaojiang/role-delete.json', body: JSON.stringify({ id: '../../evil' }) })).status, 400)
    assert.equal((await host.invokeRoute({ method: 'POST', url: '/xiaojiang/audio.json', body: JSON.stringify({ action: 'delete-fragment', id: '../../evil' }) })).status, 400)
    assert.equal((await host.invokeRoute({ method: 'POST', url: '/xiaojiang/audio.json', body: JSON.stringify({ action: 'delete-fragment', id: '01_press' }) })).status, 400)
    assert.equal((await host.invokeRoute({ method: 'POST', url: '/xiaojiang/audio.json', body: JSON.stringify({ action: 'delete-group', id: '00' }) })).status, 400)
    assert.equal((await host.invokeRoute({ method: 'POST', url: '/xiaojiang/bubble-img-upload.json', body: JSON.stringify({ action: 'delete', id: '../../evil' }) })).status, 400)
    assert.equal((await host.invokeRoute({ method: 'POST', url: '/xiaojiang/bubble-img-upload.json', body: JSON.stringify({ action: 'upload', data: Buffer.from('raw').toString('base64') }) })).status, 400)

    // writeUsageSettings normalizes invalid event selectors immediately on write
    const badUs = JSON.parse((await host.invokeRoute({ method: 'PUT', url: '/xiaojiang/usage-settings.json', body: JSON.stringify({ taskEnd: { sel: 'preset:legacy:press' }, events: { question: { sel: 'frag:missing' } } }) })).bodyText)
    assert.equal(badUs.settings.taskEnd.sel, 'preset:00:press')
    assert.equal(badUs.settings.events.question.sel, 'preset:00:press')
    const rawUsOnDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'usage-settings.json'), 'utf8'))
    assert.equal(rawUsOnDisk.taskEnd.sel, 'preset:00:press')
    assert.equal(rawUsOnDisk.events.question.sel, 'preset:00:press')

    // Single-owner real-time state-wait long-poll & synchronous onStateChange hook
    const events = []
    host.setOverlayHooks({
      onStateChange: async (evt) => { events.push(evt) },
    })
    const initWait = JSON.parse((await host.invokeRoute({ method: 'GET', url: '/xiaojiang/state-wait.json?since=0&timeoutMs=200' })).bodyText)
    assert.equal(initWait.ok, true)
    assert.equal(initWait.changed, true)
    const pendingWait = host.invokeRoute({ method: 'GET', url: `/xiaojiang/state-wait.json?since=${initWait.version}&timeoutMs=2000` })
    await host.invokeRoute({ method: 'PUT', url: '/xiaojiang/size.json', body: JSON.stringify({ scale: 1.5, soundSet: '04' }) })
    const woken = JSON.parse((await pendingWait).bodyText)
    assert.equal(woken.ok, true)
    assert.equal(woken.changed, true)
    assert.equal(woken.size.scale, 1.5)
    assert.equal(woken.size.soundSet, '04')
    assert.ok(events.some((e) => e.type === 'size'))
    // buildFullStateSnapshot returns sorted roles with url & pinned fields
    assert.ok(Array.isArray(woken.roles) && woken.roles.length >= 3)
    assert.equal(woken.roles[0].id, 'default')
    assert.equal(woken.roles[0].pinned, true)
    assert.ok(typeof woken.roles[0].url === 'string' && woken.roles[0].url.startsWith('/xiaojiang/'))

    // role-pin & audio mutations also wake state-wait listeners
    const waitPin = host.invokeRoute({ method: 'GET', url: `/xiaojiang/state-wait.json?since=${woken.version}&timeoutMs=2000` })
    await host.invokeRoute({ method: 'POST', url: '/xiaojiang/role-pin.json', body: JSON.stringify({ id: 'yo', pinned: true }) })
    const wokenPin = JSON.parse((await waitPin).bodyText)
    assert.equal(wokenPin.changed, true)
    assert.equal(wokenPin.roles[0].id, 'yo')

    const waitAudio = host.invokeRoute({ method: 'GET', url: `/xiaojiang/state-wait.json?since=${wokenPin.version}&timeoutMs=2000` })
    await host.invokeRoute({ method: 'POST', url: '/xiaojiang/audio.json', body: JSON.stringify({ action: 'save-group', name: '通知组', press: '01_press', release: '01_release' }) })
    const wokenAudio = JSON.parse((await waitAudio).bodyText)
    assert.equal(wokenAudio.changed, true)
    assert.ok(wokenAudio.audioGroups.some((g) => g.name === '通知组'))

    // Bridge auth must fail-closed on missing/empty token (no `req.token &&` bypass) + Single-Owner direct push (no fs.watch)
    const ovHostSrc = fs.readFileSync(path.join(ROOT, 'lib', 'xiaojiang-overlay-host.mjs'), 'utf8')
    assert.ok(ovHostSrc.includes('timingSafeEqual'))
    assert.equal(ovHostSrc.includes('if (req.token && req.token !== bridgeToken)'), false)
    assert.equal(ovHostSrc.includes('fs.watch('), false)
    assert.ok(ovHostSrc.includes('onStateChange'))
    assert.ok(ovHostSrc.includes('__xiaojiangResyncAll'))
  } finally {
    server.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('snapshot-coordinator 并发单飞去重、TTL 缓存与写操作串行失效', async () => {
  let clock = 1000
  let buildCalls = 0
  let seq = 0
  const coord = createSnapshotCoordinator({
    ttlMs: 500,
    now: () => clock,
    build: async ({ refresh }) => {
      buildCalls += 1
      await new Promise((r) => setTimeout(r, 15))
      seq += 1
      return { seq, refresh }
    },
  })
  const [a, b] = await Promise.all([coord.handle(), coord.handle()])
  assert.equal(buildCalls, 1)
  assert.equal(a.seq, b.seq)

  const cached = await coord.handle()
  assert.equal(buildCalls, 1)
  assert.equal(cached.seq, a.seq)

  const forced = await coord.handle({ refresh: true })
  assert.equal(buildCalls, 2)
  assert.equal(forced.refresh, true)

  const mutRes = await coord.runMutation(async () => 'mutated')
  assert.equal(mutRes, 'mutated')
  const afterMut = await coord.handle()
  assert.equal(buildCalls, 3)
  assert.ok(afterMut.seq > forced.seq)
})

test('仓库源码零 DSH/whale/DeepSeek/小鲸鱼/音效1 残留（豁免插件包名与旧窗口DOM清理语句）', () => {
  const legacyRe = /dsh-whale|agy-whale|dshwv|dshw|DSHW_|whale|Whale|小鲸鱼|DeepSeek|deepseek|cordis|Codex|小黄鸭|音效1|ya1|ya2/
  const textExts = new Set(['.js', '.mjs', '.json', '.html', '.md'])
  const hits = []
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === 'node_modules' || ent.name === '.mcp-trash' || ent.name === 'target') continue
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) { walk(full); continue }
      if (!textExts.has(path.extname(ent.name))) continue
      const rel = path.relative(ROOT, full).replace(/\\/g, '/')
      if (rel === 'tests/xiaojiang-core.test.mjs' || rel === 'tests/xiaojiang-overlay.test.mjs') continue
      const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (line.includes('data:font/woff2;base64,')) continue
        // Intentional cleanup of previously mounted legacy overlay DOM in existing Antigravity window
        if (rel === 'lib/xiaojiang-overlay-client.mjs' && (line.includes("'__dsh' + 'WhaleOverlay'") || line.includes('dshwv-'))) continue
        if (legacyRe.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`)
      }
    }
  }
  walk(ROOT)
  assert.deepEqual(hits, [], `Unexpected legacy traces:\n${hits.join('\n')}`)
})

test('v1.2.0 增强：新配置字段持久化、核心增强符号与 app 设置控件', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-enh-'))
  const dataDir = path.join(tmp, 'data')
  const panelDataDir = path.join(tmp, 'panel-data')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(panelDataDir, { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'size.json'), JSON.stringify({ scale: 1.1 }), 'utf8')
  try {
    const host = await createXiaojiangHost({ dataDir, appDataDir: tmp, env: { ...process.env, AGY_NATIVE_PANELS_DATA_DIR: panelDataDir } })
    const getJson = async (url) => JSON.parse((await host.invokeRoute({ method: 'GET', url })).bodyText)
    const s0 = await getJson('/xiaojiang/size.json')
    assert.equal(s0.scale, 1.1)
    assert.equal(s0.opacity, 1)
    assert.equal(s0.hoverOpaque, true)
    assert.equal(s0.snap.avoidSidebar, false)
    assert.equal(s0.typingHands.enabled, true)
    assert.equal(s0.typingHands.preset, 'default')
    assert.equal(s0.typingHands.position, 50)
    assert.equal(s0.typingHands.spacing, 24)
    const putSize = await host.invokeRoute({ method: 'PUT', url: '/xiaojiang/size.json', body: JSON.stringify({ scale: 1.1, opacity: 0.4, hoverOpaque: false, snap: { avoidSidebar: true }, typingHands: { enabled: true, preset: 'brisk', position: 80, spacing: 40, color: '#ffffff', stroke: '#111111', afterimage: false, bodyPress: false, sound: true } }) })
    assert.equal(putSize.status, 200)
    const s1 = await getJson('/xiaojiang/size.json')
    assert.equal(s1.opacity, 0.4)
    assert.equal(s1.hoverOpaque, false)
    assert.equal(s1.snap.avoidSidebar, true)
    assert.deepEqual(s1.typingHands, { enabled: true, preset: 'brisk', position: 80, spacing: 40, color: '#ffffff', stroke: '#111111', afterimage: false, bodyPress: false, sound: true })
    const sizeDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'size.json'), 'utf8'))
    assert.equal(sizeDisk.opacity, 0.4)
    assert.equal(sizeDisk.typingHands.preset, 'brisk')
    const u0 = await getJson('/xiaojiang/usage-settings.json')
    assert.equal(u0.settings.notifyOnlyWhenBlurred, true)
    assert.equal(u0.settings.taskEnd.systemNotify, false)
    assert.equal(u0.settings.events.question.systemNotify, false)
    assert.equal(u0.settings.events.approval.systemNotify, false)
    assert.equal(u0.settings.events.recovery.systemNotify, false)
    await host.invokeRoute({ method: 'PUT', url: '/xiaojiang/usage-settings.json', body: JSON.stringify({ notifyOnlyWhenBlurred: false, taskEnd: { systemNotify: true }, events: { question: { systemNotify: true }, approval: { systemNotify: true }, recovery: { systemNotify: true } } }) })
    const u1 = await getJson('/xiaojiang/usage-settings.json')
    assert.equal(u1.settings.notifyOnlyWhenBlurred, false)
    assert.equal(u1.settings.taskEnd.systemNotify, true)
    assert.equal(u1.settings.events.question.systemNotify, true)
    assert.equal(u1.settings.events.approval.systemNotify, true)
    assert.equal(u1.settings.events.recovery.systemNotify, true)
    const usageDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'usage-settings.json'), 'utf8'))
    assert.equal(usageDisk.events.recovery.systemNotify, true)
    const roles0 = await getJson('/xiaojiang/roles.json')
    assert.ok(Array.isArray(roles0.roles) && roles0.roles.length > 0)
    const target = roles0.roles.find((r) => r.id === 'default') || roles0.roles[0]
    const rc = await host.invokeRoute({ method: 'PUT', url: '/xiaojiang/role-config.json', body: JSON.stringify({ id: target.id, collisionBox: { enabled: true, left: 10, right: 5, top: 8, bottom: 12 }, qBounce: { mode: 'jelly', level: 75 }, entryEffect: 'float' }) })
    assert.equal(rc.status, 200)
    const roles1 = await getJson('/xiaojiang/roles.json')
    const r1 = roles1.roles.find((r) => r.id === target.id)
    assert.deepEqual(r1.collisionBox, { enabled: true, left: 10, right: 5, top: 8, bottom: 12 })
    assert.deepEqual(r1.qBounce, { mode: 'jelly', level: 75 })
    assert.equal(r1.entryEffect, 'float')
    // 行为断言：usage-settings 部分 patch 不得清空 systemNotify
    await host.invokeRoute({ method: 'PUT', url: '/xiaojiang/usage-settings.json', body: JSON.stringify({ taskEnd: { sel: '00:press' } }) })
    const u2 = await getJson('/xiaojiang/usage-settings.json')
    assert.equal(u2.settings.taskEnd.systemNotify, true)
    assert.equal(u2.settings.events.recovery.systemNotify, true)
    // 行为断言：role-config 部分 patch 对 collisionBox 与 qBounce 深合并
    await host.invokeRoute({ method: 'PUT', url: '/xiaojiang/role-config.json', body: JSON.stringify({ id: target.id, collisionBox: { top: 3 }, qBounce: { level: 35 } }) })
    const r2 = (await getJson('/xiaojiang/roles.json')).roles.find((r) => r.id === target.id)
    assert.deepEqual(r2.collisionBox, { enabled: true, left: 10, right: 5, top: 3, bottom: 12 })
    assert.deepEqual(r2.qBounce, { mode: 'jelly', level: 35 })
    assert.equal(r2.entryEffect, 'float')
    // 行为断言：默认 bubble.json 走 normal 三行且不含 {balance} / 旧残缺标题
    const defBub = await getJson('/xiaojiang/bubble.json')
    const defBubCfg = defBub.config || defBub
    assert.deepEqual(defBubCfg.items, [{ kind: 'normal' }])
    assert.ok(!JSON.stringify(defBubCfg).includes('{balance}'))
    assert.ok(!JSON.stringify(defBubCfg).includes('Gemini 5h / 周额度'))
    // 行为断言：bubble.json 同时保留顶层 kind=columns 与模块层 type=columns 的 modules 与小权重 ratio
    const bubPut = await host.invokeRoute({
      method: 'PUT',
      url: '/xiaojiang/bubble.json',
      body: JSON.stringify({
        v: 1,
        lib: [],
        items: [
          { kind: 'columns', columns: [{ ratio: 1, modules: [{ type: 'agy5h', size: 6 }] }, { ratio: 1.5, modules: [{ type: 'agymodel', size: 5 }] }] },
          { kind: 'custom', modules: [{ type: 'columns', columns: [{ ratio: 1, modules: [{ type: 'agysubagents', size: 5 }] }, { ratio: 2, modules: [{ type: 'agytokens', size: 5 }] }] }] },
        ],
      }),
    })
    assert.equal(bubPut.status, 200)
    const bubGet = await getJson('/xiaojiang/bubble.json')
    const bubCfg = bubGet.config || bubGet
    assert.equal(bubCfg.items[0].columns[0].ratio, 1)
    assert.equal(bubCfg.items[0].columns[0].modules[0].type, 'agy5h')
    assert.equal(bubCfg.items[0].columns[1].ratio, 1.5)
    assert.equal(bubCfg.items[1].modules[0].columns[0].ratio, 1)
    assert.equal(bubCfg.items[1].modules[0].columns[0].modules[0].type, 'agysubagents')
    assert.equal(bubCfg.items[1].modules[0].columns[1].ratio, 2)
    // 行为断言：default 打字多帧（typing/typing_1..3）各不相同且均为 WebP，yo 无打字帧时回落至基础图
    const typingHashes = new Set()
    for (const f of ['typing', 'typing_1', 'typing_2', 'typing_3']) {
      const fr = await host.invokeRoute({ method: 'GET', url: `/xiaojiang/role-image.webp?id=default&frame=${f}` })
      assert.equal(fr.status, 200, `missing default ${f}`)
      assert.equal(fr.headers['content-type'], 'image/webp')
      typingHashes.add(Buffer.from(fr.bodyBase64 || '', 'base64').toString('hex').slice(0, 64) + ':' + (fr.bodyBase64 || '').length)
    }
    assert.equal(typingHashes.size, 4, 'default typing frames must be 4 distinct WebPs')
    const yoFallback = await host.invokeRoute({ method: 'GET', url: '/xiaojiang/role-image.webp?id=yo&frame=typing_1' })
    const yoIdle = await host.invokeRoute({ method: 'GET', url: '/xiaojiang/role-image.webp?id=yo' })
    assert.equal(yoFallback.status, 200)
    assert.equal(yoFallback.bodyBase64, yoIdle.bodyBase64, 'yo typing_1 must fall back to yo idle webp')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  const coreSrc = fs.readFileSync(path.join(ROOT, 'assets', 'xiaojiang-widget-core.js'), 'utf8')
  const initIdx = coreSrc.indexOf('function xjInit() {')
  const enhIdx = coreSrc.indexOf('// ===== v1.2.0 增强层')
  const enhCallIdx = coreSrc.indexOf('xjEnhanceInit()\n}')
  const tryStartIdx = coreSrc.indexOf('try { xjTryStart(true) }')
  assert.ok(initIdx > 0 && enhIdx > initIdx && enhCallIdx > enhIdx && tryStartIdx > enhCallIdx, 'enhance layer must stay inside xjInit closure')
  assert.ok(!coreSrc.includes('setInterval(function () { pollLastTurn(); pollWaitState(); try { xjEnhanceTick() } catch (err) {} }, 1000)\n}'), 'xjInit must not close before enhance layer')
  for (const sym of ['xjProbeSidebar', 'xjEnhanceAvoidSidebar', 'bubbleExpiresAt', 'xjSystemNotify', 'xjEnsureNotifyIcon', 'xjPlayEntryEffect', 'xjQbounceRelease', 'xjSettleDesktopPress', 'xjTriggerCatSway', 'xjSyncRoleExtras', 'xjIsAgyModType', 'agy5h', 'agytokens', 'XJ_TYPING_FRAMES', 'xjPreloadTypingFrames', 'xjTriggerUserTypingStep', 'xjEndUserTyping', 'xjIsComposerTypingOrFocused', 'xjHasExplicitPostRunIdle', '--xj-opacity', 'xjRenderColumnsInto', 'xjEditorPreviewHooks', 'xjCollisionLimits', 'RIFF', 'WEBP', 'ANIM']) {
    assert.ok(coreSrc.includes(sym), 'missing core symbol ' + sym)
  }
  assert.ok(!coreSrc.includes('@media (prefers-reduced-motion:reduce){.xj-root,.xj-body,.xj-cat-overlay'), 'must not kill widget bounce under Windows MinAnimate=0')
  assert.ok(!coreSrc.includes('.xj-root.xj-dragging .xj-body{transition:none}'), 'must not kill .xj-body press transition on pointerdown')
  assert.equal(coreSrc.includes('xjDrawHand'), false, 'standalone Canvas typing hands must be removed')
  assert.equal(coreSrc.includes('xjTraceSuperellipse'), false, 'standalone Canvas typing hands must be removed')
  assert.ok(coreSrc.includes('xjQbouncePressDown'), 'must use 240Hz spring press')
  assert.ok(coreSrc.includes("map['balance'] = v") && coreSrc.includes("map['today'] = v"), 'must alias {balance} and {today} for builtin modules')
  assert.ok(coreSrc.includes('var nonNormalScene ='), 'render() must guard non-normal bubble scenes')
  const appBuf = fs.readFileSync(path.join(ROOT, 'dist', 'xiaojiang-app.html'))
  const appHtml = appBuf.toString('utf8')
  for (const rel of ['assets/xiaojiang-widget-core.js', 'lib/xiaojiang-host.mjs', 'dist/xiaojiang-app.html', 'tests/xiaojiang-core.test.mjs']) {
    const raw = fs.readFileSync(path.join(ROOT, rel))
    assert.ok(!(raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf), rel + ' must not have UTF-8 BOM')
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const plg = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8'))
  assert.equal(pkg.version, '1.3.0')
  assert.equal(plg.version, '1.3.0')
  for (const ctl of ['id=oi', 'id=ov', 'id=ho', 'id=av', 'id=te', 'id=tb', 'id=tu', 'id=nperm', 'id=nblur', 'id=nt', 'id=nq', 'id=na', 'id=nl', 'id=rm', 'id=rl', 'id=re', 'id=ce', 'id=cl', 'id=cr', 'id=ct', 'id=cb', 'id="agy-fp-dlg"', 'id="fp-img"', 'id="fp-prev"', 'id="fp-next"', 'id="fp-close"']) {
    assert.ok(appHtml.includes(ctl), 'missing app control ' + ctl)
  }
  for (const gone of ['id=tp', 'id=tpo', 'id=ts', 'id=tc', 'id=tk', 'id=ta']) {
    assert.equal(appHtml.includes(gone), false, 'removed Canvas typing hand control must be absent: ' + gone)
  }
})

test('TCB Style S19 弹窗主题升级：层叠顺序、明暗双色、自定义复选框与清理内联 #203170', () => {
  const coreSrc = fs.readFileSync(path.join(ROOT, 'assets', 'xiaojiang-widget-core.js'), 'utf8')
  const legacyDarkIdx = coreSrc.indexOf('html[data-xj-theme="dark"] .xj-audiowin')
  const v120StyleIdx = coreSrc.indexOf('/* ===== v1.2.0 增强样式 ===== */')
  const s19Idx = coreSrc.indexOf('/* ===== TCB Style S19 弹窗主题升级 ===== */')
  const styleEndIdx = coreSrc.indexOf("].join('\\n')", s19Idx)
  assert.ok(legacyDarkIdx > 0 && v120StyleIdx > legacyDarkIdx && s19Idx > v120StyleIdx && styleEndIdx > s19Idx, 'S19 弹窗样式块必须位于全部历史浅色/暗色规则之后')

  const s19Block = coreSrc.slice(s19Idx, styleEndIdx)
  for (const cls of ['.xj-bubcard', '.xj-audiowin', '.xj-cropwin', '.xj-gifwin', '.xj-confirmwin', '.xj-snapwin', '.xj-framecard', '.xj-usage-card', '.xj-rescard']) {
    assert.ok(s19Block.includes(cls), `S19 弹窗块缺少 ${cls}`)
  }
  assert.ok(s19Block.includes('rgba(20,26,36,.90)') && s19Block.includes('rgba(255,255,255,.92)'), 'S19 应提供明暗双主题 Tier-3 玻璃面板底色')
  assert.ok(s19Block.includes('backdrop-filter:blur(18px)'), 'S19 弹窗应启用 18px 模糊')
  assert.ok(s19Block.includes('Google Sans Flex') && s19Block.includes('tabular-nums'), 'S19 弹窗应使用指定字体与等宽数字')
  assert.ok(s19Block.includes('height:30px') && s19Block.includes('border-radius:8px') && s19Block.includes('transform:scale(0.96)'), 'S19 按钮应为 30px/8px/scale(0.96)')
  assert.ok(s19Block.includes('linear-gradient(180deg,#3b82f6,#2563eb)'), 'S19 主按钮应为蓝色渐变白字')
  assert.equal(s19Block.includes('#203170'), false, 'S19 弹窗主题块禁止出现 #203170')
  assert.ok(s19Block.includes('html[data-xj-theme="dark"] .xj-bubbtn-no') && s19Block.includes('color:#e6edf3'), '暗色次按钮应使用高对比 #e6edf3')
  assert.ok(s19Block.includes('.xj-fold-sum') && s19Block.includes('color:#94a3b8'), '暗色折叠摘要应使用高对比 #94a3b8')
  assert.ok(s19Block.includes('.xj-check{-webkit-appearance:none;appearance:none;'), '复选框 .xj-check 应使用 appearance:none 自定义 S19 方框')
  assert.ok(s19Block.includes('.xj-check:checked::after'), '自定义 .xj-check 应渲染对勾')

  const foldFnStart = coreSrc.indexOf('function xjFoldEntry(')
  const foldFnEnd = coreSrc.indexOf('host.appendChild(body)', foldFnStart)
  const foldFn = coreSrc.slice(foldFnStart, foldFnEnd)
  assert.equal(foldFn.includes('#203170'), false, 'xjFoldEntry 不应再内联硬编码 #203170')
  assert.ok(foldFn.includes('xj-fold-row') && foldFn.includes('xj-fold-sum'), 'xjFoldEntry 应使用主题 CSS 类')

  const soundPanelStart = coreSrc.indexOf('function openSoundSettingsPanel()')
  const soundPanelEnd = coreSrc.indexOf('function openBubbleEditor()', soundPanelStart)
  const soundPanel = coreSrc.slice(soundPanelStart, soundPanelEnd)
  assert.equal(soundPanel.includes("style.color = '#203170'"), false, 'openSoundSettingsPanel 不应再内联硬编码 #203170')
})
