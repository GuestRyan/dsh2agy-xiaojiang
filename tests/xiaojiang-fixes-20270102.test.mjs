import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { createXiaojiangHost, readConversationActiveModel } from '../lib/xiaojiang-host.mjs'
import { buildGlobalOverlayClientScript, computeOverlayBuildSig } from '../lib/xiaojiang-overlay-client.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('律动与设置跨更新持久化：注入脚本预设 initialRhythmConfig 且不改变构建签名', () => {
  const sigA = computeOverlayBuildSig({ version: '1.3.0' })
  const srcOff = buildGlobalOverlayClientScript({
    version: '1.3.0',
    initialRoleId: 'default',
    initialRhythmConfig: { audioBeat: false, typingHandsOnly: false, leadMs: 0, tempoScale: 1 },
    bridgeToken: 'tok-1',
  })
  const srcOn = buildGlobalOverlayClientScript({
    version: '1.3.0',
    initialRoleId: 'default',
    initialRhythmConfig: { audioBeat: true, typingHandsOnly: true, leadMs: -15, tempoScale: 0.5 },
    bridgeToken: 'tok-1',
  })
  assert.equal(computeOverlayBuildSig({ version: '1.3.0' }), sigA)
  assert.ok(srcOn.includes(sigA))
  assert.ok(srcOff.includes(sigA))
  assert.ok(srcOn.includes('"audioBeat":true'))
  assert.ok(srcOn.includes('"typingHandsOnly":true'))
  assert.ok(srcOn.includes('"leadMs":-15'))
  assert.ok(srcOn.includes('"tempoScale":0.5'))
  assert.ok(srcOn.includes('globalThis.__xjRhythmCfg = Object.assign'))
  assert.ok(srcOn.includes('delete globalThis.__XJ_INITIAL_RHYTHM_CFG__'))
  assert.ok(srcOn.includes('delete globalThis.__xjRhythmCfg'))

  const core = fs.readFileSync(path.join(ROOT, 'assets', 'xiaojiang-widget-core.js'), 'utf8')
  assert.ok(core.includes("fetch('/xiaojiang/rhythm-config.json', { cache: 'no-store' })"))
  assert.ok(core.includes('if (rhCfg && typeof window.__xiaojiangApplyRhythmConfig'))
  assert.ok(core.includes('if (sc.rhythm||sc.rhythmStatus)') === false)
  const appHtml = fs.readFileSync(path.join(ROOT, 'dist', 'xiaojiang-app.html'), 'utf8')
  assert.ok(appHtml.includes('if(sc.rhythm||sc.rhythmStatus)aRh(sc.rhythm,sc.rhythmStatus)'))
})

test('readConversationActiveModel：工作期 GENERIC|DONE / USER_INPUT|DONE / 同步工具调用不误报完成，仅干净收尾置 turnCompleted', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-turn-'))
  try {
    const cid = 'conv-turn-complete-1'
    const logDir = path.join(tmp, 'brain', cid, '.system_generated', 'logs')
    fs.mkdirSync(logDir, { recursive: true })
    const f = path.join(logDir, 'transcript.jsonl')
    const nowIso = new Date().toISOString()

    // 1. USER_INPUT|DONE -> running, turnCompleted=false
    fs.writeFileSync(f, JSON.stringify({ type: 'USER_INPUT', status: 'DONE', created_at: nowIso }) + '\n', 'utf8')
    let st = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(st.activity, 'running')
    assert.equal(st.turnCompleted, false)

    // 2. PLANNER_RESPONSE|DONE with synchronous tool_calls -> running, turnCompleted=false
    fs.appendFileSync(f, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-neon', tool_calls: [{ name: 'read_file' }], created_at: nowIso }) + '\n', 'utf8')
    st = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(st.activity, 'running')
    assert.equal(st.turnCompleted, false)

    // 3. GENERIC|DONE (waiting for next model response) -> running, turnCompleted=false
    fs.appendFileSync(f, JSON.stringify({ type: 'GENERIC', status: 'DONE', content: 'file content', created_at: nowIso }) + '\n', 'utf8')
    st = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(st.activity, 'running')
    assert.equal(st.turnCompleted, false)

    // 4. Clean PLANNER_RESPONSE|DONE with empty tool_calls -> idle, turnCompleted=true
    fs.appendFileSync(f, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-neon', tool_calls: [], content: 'done', created_at: nowIso }) + '\n', 'utf8')
    st = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(st.activity, 'idle')
    assert.equal(st.turnCompleted, true)

    // 5. Large tool output (>90KB) keeps USER_INPUT turnKey and Plan mode visible inside 256KB tail
    fs.appendFileSync(f, JSON.stringify({ type: 'USER_INPUT', status: 'DONE', step_index: 99, created_at: nowIso }) + '\n', 'utf8')
    fs.appendFileSync(f, JSON.stringify({ type: 'SYSTEM_MESSAGE', status: 'DONE', content: 'Plan mode is on', created_at: nowIso }) + '\n', 'utf8')
    fs.appendFileSync(f, JSON.stringify({ type: 'GENERIC', status: 'DONE', content: 'x'.repeat(95000), created_at: nowIso }) + '\n', 'utf8')
    st = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(st.inPlanMode, true)
    assert.equal(st.activity, 'running')
    assert.equal(st.turnCompleted, false)
    assert.ok(st.turnKey.startsWith('99:'))

    // 6. Background subagent keeps activity=idle, hasBackgroundWork=true, turnCompleted=false
    fs.appendFileSync(f, JSON.stringify({ type: 'SYSTEM_MESSAGE', status: 'DONE', content: 'Plan mode is off', created_at: nowIso }) + '\n', 'utf8')
    fs.appendFileSync(f, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'invoke_subagent' }], created_at: nowIso }) + '\n', 'utf8')
    st = readConversationActiveModel({ cid, appDataDir: tmp })
    assert.equal(st.activity, 'idle')
    assert.equal(st.hasBackgroundWork, true)
    assert.equal(st.turnCompleted, false)

    // 7. Aging file past 120s clears turnCompleted on cache hit
    fs.appendFileSync(f, JSON.stringify({ type: 'USER_INPUT', status: 'DONE', step_index: 101, created_at: nowIso }) + '\n', 'utf8')
    fs.appendFileSync(f, JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [], content: 'ok', created_at: nowIso }) + '\n', 'utf8')
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).turnCompleted, true)
    const oldTime = new Date(Date.now() - 180_000)
    fs.utimesSync(f, oldTime, oldTime)
    assert.equal(readConversationActiveModel({ cid, appDataDir: tmp }).turnCompleted, false)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('异瞳更名迁移、默认紫蓝 eyeColors 持久化、掩膜路由与四列方格/文档规范守卫', async () => {
  const bundled = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'skins', 'roles.json'), 'utf8'))
  const hetBundled = bundled.roles.find((r) => r.id === 'heterochromia')
  assert.ok(hetBundled)
  assert.equal(hetBundled.name, '异瞳')

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-het-'))
  try {
    // Seed legacy roles.json with "粉金异瞳" to verify auto-migration
    const rolesDir = path.join(tmp, 'roles')
    fs.mkdirSync(rolesDir, { recursive: true })
    fs.writeFileSync(path.join(rolesDir, 'roles.json'), JSON.stringify({
      version: 1,
      roles: [
        { id: 'default', name: '默认', format: 'webp', frames: ['eat'], pinnedAt: 1, createdAt: 0 },
        { id: 'heterochromia', name: '粉金异瞳', format: 'webp', frames: ['eat'], pinnedAt: null, createdAt: 1 },
      ],
    }), 'utf8')

    const host = await createXiaojiangHost({ dataDir: tmp, appDataDir: tmp })
    const rlRes = await host.invokeRoute({ method: 'GET', url: '/xiaojiang/roles.json' })
    const rl = JSON.parse(rlRes.bodyText)
    const het = rl.roles.find((r) => r.id === 'heterochromia')
    assert.ok(het)
    assert.equal(het.name, '异瞳')
    assert.deepEqual(het.eyeColors, { left: '#8B5CF6', right: '#3B82F6' })

    const maskRes = await host.invokeRoute({ method: 'GET', url: '/xiaojiang/heterochromia-masks.png' })
    assert.equal(maskRes.status, 200)
    assert.equal(maskRes.headers['content-type'], 'image/png')
    const maskBuf = Buffer.from(maskRes.bodyBase64, 'base64')
    assert.deepEqual(Array.from(maskBuf.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    assert.ok(maskBuf.length < 60 * 1024, `mask atlas should stay < 60 KB, got ${maskBuf.length}`)

    const saveRes = await host.invokeRoute({
      method: 'PUT',
      url: '/xiaojiang/role-config.json',
      body: JSON.stringify({ id: 'heterochromia', eyeColors: { left: '#f43f5e', right: '#10b981' } }),
    })
    assert.equal(saveRes.status, 200)
    const saved = JSON.parse(saveRes.bodyText).roles.find((r) => r.id === 'heterochromia')
    assert.deepEqual(saved.eyeColors, { left: '#F43F5E', right: '#10B981' })

    // Recreate host to verify persistence
    host.dispose()
    const host2 = await createXiaojiangHost({ dataDir: tmp, appDataDir: tmp })
    const het2 = JSON.parse((await host2.invokeRoute({ method: 'GET', url: '/xiaojiang/roles.json' })).bodyText).roles.find((r) => r.id === 'heterochromia')
    assert.equal(het2.name, '异瞳')
    assert.deepEqual(het2.eyeColors, { left: '#F43F5E', right: '#10B981' })
    host2.dispose()
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }

  // Presets & docs hygiene
  const presets = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'skin-prompt-presets.json'), 'utf8'))
  assert.equal('crossCheckedBy' in presets, false)
  for (const st of presets.states) {
    assert.ok(fs.existsSync(path.join(ROOT, 'assets', 'skins', st.file)), `missing preset webp: ${st.file}`)
  }
  const banned = ['契约', '落盘', '链路', '解耦', '承载', '命中', '幂等', '事务', '口径', '兜底', '闭环', '对齐', '拉齐', '沉淀', '底座', '护栏', '侧车']
  for (const rel of ['README.md', 'docs/RELEASE_NOTES.md', 'assets/skin-prompt-presets.json']) {
    const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    for (const w of banned) assert.equal(txt.includes(w), false, `${rel} contains banned term: ${w}`)
  }
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
  assert.deepEqual(readme.match(/^## .+/gm), ['## 核心功能', '## 安装方式', '## 开发者对接'])
  assert.equal(readme.includes('TCB'), false)

  // App HTML 4-col square showcase & custom eye color controls
  const html = fs.readFileSync(path.join(ROOT, 'dist', 'xiaojiang-app.html'), 'utf8')
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html)
  assert.ok(scriptMatch, 'dist/xiaojiang-app.html must contain inline <script>')
  new vm.Script(scriptMatch[1])
  assert.ok(html.includes('grid-template-columns:repeat(4,minmax(0,1fr))'))
  assert.ok(html.includes('width:80px;height:80px'))
  assert.ok(html.includes('id=eyl') && html.includes('id=eyr') && html.includes('id=eyrst'))
  assert.equal(html.includes('粉金异瞳'), false)
  assert.ok(html.includes('>异瞳<'))
})
