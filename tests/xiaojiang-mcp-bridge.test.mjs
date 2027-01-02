import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('dist/xiaojiang-app.html 符合 TCB_Style_S1、设置默认展开且与挂件严格同步', () => {
  const html = fs.readFileSync(path.join(ROOT, 'dist', 'xiaojiang-app.html'), 'utf8')
  assert.ok(html.includes('小江挂件 v1.3.0'))
  const style = /<style>([\s\S]*?)<\/style>/.exec(html)
  assert.ok(style)
  assert.doesNotMatch(style[1], /transition\s*:\s*all\b/i)
  assert.doesNotMatch(style[1], /scale\(\s*0\s*\)/i)
  assert.doesNotMatch(style[1], /ease-in\b/i)
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html)
  assert.ok(scriptMatch)
  assert.doesNotThrow(() => new Function(scriptMatch[1]))
  assert.ok(html.includes('html[data-theme="light"]'))
  assert.ok(html.includes('ui/initialize'))
  assert.ok(html.includes('xiaojiang_http_bridge'))
  // Removed redundant controls & guide
  assert.equal(html.includes('id="agy-menu-btn"'), false)
  assert.equal(html.includes('id="agy-settings-close"'), false)
  assert.equal(html.includes('id="agy-unit-btn"'), false)
  assert.equal(html.includes('id="agy-global-btn"'), false)
  assert.equal(html.includes('__xiaojiangBootWidget'), false)
  assert.equal(html.includes('class="agy-guide"'), false)
  assert.ok(html.includes('id="agy-global-switch"'))
  assert.ok(html.includes('挂件开关'))
  assert.equal(html.includes('id="agy-settings-panel" class="agy-settings-panel" hidden'), false)
  // Full right-click menu parity controls & synced quota pill colors & per-frame showcase
  for (const id of [
    'agy-sound-btn', 'agy-press-btn', 'agy-soundset-select', 'agy-vol-input',
    'agy-bubble-btn', 'agy-turncost-btn', 'agy-scrollgap-btn', 'agy-scrollgap-px',
    'agy-menuhide-btn', 'agy-unit-panel-btn', 'agy-linked-skin-btn',
    'agy-hairpin-btn', 'agy-click-cooldown-input', 'agy-scale-input', 'agy-frame-grid',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `missing panel control: ${id}`)
  }
  for (const cls of ['agy-pct-green', 'agy-pct-blue', 'agy-pct-yellow', 'agy-pct-red', 'agy-pct-crit', 'agy-v5h', 'agy-vwk', 'agy-vtok']) {
    assert.ok(html.includes(cls), `missing synced quota pill class: ${cls}`)
  }
  for (const frame of ['idle', 'think', 'typing', 'eat', 'wait', 'chin', 'swarm', 'compact', 'retry', 'exhausted', 'grin', 'sad', 'xd', 'dragged', 'fall', 'music_l', 'music_r', 'music_anim', 'chill', 'sleep', 'pat', 'typing_combo', 'cat_ride_jiang']) {
    assert.ok(html.includes(`key: '${frame}'`), `missing frame showcase spec: ${frame}`)
  }
  assert.ok(html.includes('data-preview-skin="heterochromia"'), 'missing heterochromia preview skin tab')
  assert.ok(html.includes('startStateWaitLoop'))
  assert.ok(html.includes('state-wait.json'))
  assert.ok(html.includes('syncBalanceFast'))
  assert.ok(html.includes('setInterval(syncBalanceFast,20000)'))
  assert.equal(html.includes('setInterval(syncSettingsFast'), false)
  // No toast spam when applying settings; frame showcase cards open HD preview modal
  assert.equal(html.includes("toast('已保存大小"), false)
  assert.equal(html.includes("toast('已切换皮肤"), false)
  assert.equal(html.includes("toast('已切换音效组"), false)
  assert.ok(html.includes('id="agy-fp-dlg"'))
  assert.ok(html.includes('id="fp-img"'))
  assert.ok(html.includes('id="fp-prev"'))
  assert.ok(html.includes('id="fp-next"'))
  assert.ok(html.includes('id="fp-close"'))
  assert.ok(html.includes('.agy-frame-card:hover'))
  assert.ok(html.includes('ArrowLeft') && html.includes('ArrowRight'))
  assert.ok(html.includes('敲击输入时循环打字，停手0.9秒恢复'))
  assert.ok(html.includes('输出正文或跑后台时，托腮守候'))
  assert.equal(html.includes('id=tp'), false)
  assert.equal(html.includes('id=tpo'), false)
  assert.equal(html.includes('id=ts'), false)
  assert.equal(html.includes('id=tc'), false)
  assert.equal(html.includes('id=tk'), false)
  assert.equal(html.includes('id=ta'), false)
  // No redundant slop pill tags; cat_ride_jiang decoupled into standalone showcase section
  assert.equal(html.includes('agy-frame-tag'), false)
  assert.ok(html.includes('id="agy-cat-overlay-section"'))
  const defMatch = /FRAME_SPECS_DEFAULT=\[([\s\S]*?)\];/.exec(html)
  const yoMatch = /FRAME_SPECS_YO=\[([\s\S]*?)\];/.exec(html)
  assert.ok(defMatch && yoMatch)
  assert.equal(defMatch[1].includes('cat_ride_jiang'), false)
  assert.equal(yoMatch[1].includes('cat_ride_jiang'), false)
  assert.equal((defMatch[1].match(/key:\s*'/g) || []).length, 22)
  assert.equal((yoMatch[1].match(/key:\s*'/g) || []).length, 5)
  const presets = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'skin-prompt-presets.json'), 'utf8'))
  assert.equal(presets.states.length, 22)
  const parsedDef = new Function(`return [${defMatch[1]}]`)()
  assert.deepEqual(
    parsedDef.map((x) => ({ key: x.key, name: x.name, desc: x.desc })),
    presets.states.map((s) => ({ key: s.key, name: s.name, desc: s.timing })),
  )
  // Keep preview image above 610/8=76.25px mipmap cliff to prevent per-frame blur mismatch
  assert.ok(html.includes('.agy-frame-img{width:80px;height:80px;'))
  assert.equal(html.includes('.agy-frame-img{width:74px;height:74px;'), false)
  // Rhythm style inline segmented pills (S19)
  assert.ok(html.includes('id="agy-rhythm-style"'))
  assert.ok(html.includes('data-rhythm-style="sway"'))
  assert.ok(html.includes('data-rhythm-style="bounce"'))
  // Preview images: clean shimmer placeholder + fade-in + no empty visible <img> + tab cache
  assert.ok(html.includes('<div class="agy-overlay-stage is-loading"><img id="agy-cat-overlay-img" class="agy-frame-img anim-cat" alt="猫骑江" hidden></div>'))
  assert.ok(html.includes('<div class="fp-stage is-loading"><img id="fp-img" alt="" hidden></div>'))
  assert.ok(html.includes('opacity:0;transition:opacity 240ms var(--e)'))
  assert.ok(html.includes('.agy-frame-img.is-loaded,#fp-img.is-loaded{opacity:1}'))
  assert.ok(html.includes('.agy-frame-img:not(.is-loaded){animation:none!important}'))
  assert.ok(html.includes('.agy-frame-stage.is-loading::before'))
  assert.ok(html.includes('html[data-motion="off"]'))
  assert.ok(html.includes('mountFrameImg('))
  assert.equal(html.includes("fpImgEl.src=fpBlobs[fpIdx]||fpUrls[fpIdx]||''"), false)
  assert.ok(html.includes('frameCache=new Map()'))
})

test('MCP server 暴露 3 个工具与 ui://xiaojiang/app.html 且无记账工具', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xj-mcp-'))
  const child = spawn(process.execPath, [path.join(ROOT, 'dist', 'mcp-server.mjs')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      AGY_NATIVE_BRIDGE: '0',
      XIAOJIANG_NO_OVERLAY: '1',
      AGY_XIAOJIANG_DATA_DIR: tmp,
      ANTIGRAVITY_APP_DATA_DIR: tmp,
      AGY_NATIVE_PANELS_DATA_DIR: path.join(tmp, 'no-panel'),
    },
  })
  try {
    const replies = []
    let buf = ''
    const waitId = (id) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting id=${id}`)), 4000)
      const check = () => {
        const hit = replies.find((r) => r.id === id)
        if (hit) { clearTimeout(timer); resolve(hit) }
        else setTimeout(check, 15)
      }
      check()
    })
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (line) replies.push(JSON.parse(line))
      }
    })
    const send = (obj) => child.stdin.write(JSON.stringify(obj) + '\n')
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2026-01-26' } })
    const r1 = await waitId(1)
    assert.equal(r1.result.serverInfo.name, 'dsh2agy-xiaojiang')
    assert.equal(r1.result.serverInfo.version, '1.3.0')

    send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
    const r2 = await waitId(2)
    assert.deepEqual(r2.result.tools.map((t) => t.name), ['xiaojiang_open_widget', 'xiaojiang_balance_status', 'xiaojiang_http_bridge'])

    send({ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'ui://xiaojiang/app.html' } })
    const r3 = await waitId(3)
    assert.equal(r3.result.contents[0].mimeType, 'text/html;profile=mcp-app')
    assert.ok(r3.result.contents[0].text.includes('小江挂件'))

    send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'xiaojiang_open_widget', arguments: {} } })
    const r4 = await waitId(4)
    assert.equal(r4.result.structuredContent.ok, true)
    assert.equal(r4.result.structuredContent.version, '1.3.0')
    assert.equal(r4.result.structuredContent.pilotStatus.via, 'standalone')

    send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'xiaojiang_balance_status', arguments: {} } })
    const r5 = await waitId(5)
    assert.equal(r5.result.structuredContent.ok, true)

    send({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'xiaojiang_http_bridge',
        arguments: { method: 'PUT', url: '/xiaojiang/size.json', body: JSON.stringify({ scale: 1.25, soundSet: '02' }) },
      },
    })
    const r6 = await waitId(6)
    assert.equal(r6.result.structuredContent.status, 200)
    const putBody = JSON.parse(r6.result.structuredContent.bodyText)
    assert.equal(putBody.scale, 1.25)
    assert.equal(putBody.soundSet, '02')

    send({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'xiaojiang_http_bridge', arguments: { method: 'GET', url: '/xiaojiang/size.json' } },
    })
    const r7 = await waitId(7)
    const getBody = JSON.parse(r7.result.structuredContent.bodyText)
    assert.equal(getBody.scale, 1.25)
    assert.equal(getBody.soundSet, '02')

    // SSRF guard: external URLs and protocol-relative URLs must never be forwarded
    const mcpSrc = fs.readFileSync(path.join(ROOT, 'dist', 'mcp-server.mjs'), 'utf8')
    assert.ok(mcpSrc.includes('resolveSafeSidecarUrl'))
    assert.ok(mcpSrc.includes('AbortSignal.timeout'))
    send({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'xiaojiang_http_bridge', arguments: { method: 'GET', url: 'https://evil.example/steal' } },
    })
    const r8 = await waitId(8)
    assert.equal(r8.result.structuredContent.status, 404)
  } finally {
    child.stdin.end()
    child.kill()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
