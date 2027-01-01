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
  assert.ok(s >= 0, `missing start marker: ${startMarker}`)
  const e = src.indexOf(endMarker, s)
  assert.ok(e > s, `missing end marker: ${endMarker}`)
  return src.slice(s, e)
}

function makeCanvas(w, h, alphaFn) {
  return {
    width: w,
    height: h,
    getContext: () => ({
      getImageData: (x, y) => ({ data: [0, 0, 0, alphaFn(x, y)] }),
    }),
  }
}

test('猫骑江双层像素命中：猫耳/猫裙可点、透明区穿透、非骑乘态跳过猫层、水平镜像正确', () => {
  const snippet = extractBetween(CORE_SRC, 'var catBackHit = {', '\nfunction onDocPointerDown(e) {')
  const img = { getBoundingClientRect: () => ({ left: 100, top: 200, right: 300, bottom: 400, width: 200, height: 200 }) }
  const catBackImg = { getBoundingClientRect: () => ({ left: 80, top: 0, right: 320, bottom: 320, width: 240, height: 320 }) }
  const catFrontImg = { getBoundingClientRect: () => ({ left: 80, top: 0, right: 320, bottom: 320, width: 240, height: 320 }) }

  let riding = true
  const ctx = {
    Math,
    img,
    catBackImg,
    catFrontImg,
    hitCanvas: makeCanvas(610, 610, (x, y) => (x >= 200 && x <= 400 && y >= 200 && y <= 400 ? 255 : 0)),
    hitReady: true,
    hitFailed: false,
    state: { flip: false },
    root: { classList: { contains: (k) => k === 'xj-cat-riding' && riding } },
    xjIsCatOverlayActive: () => riding,
    xjRectHit: () => false,
    applyElementClip: () => {},
    buildHitClipPathForCanvas: () => '',
    document: { createElement: () => ({}) },
    Image: function () {},
    AntigravityW_CAT_BACK_URL: '/xiaojiang/cat-back.webp',
    AntigravityW_CAT_FRONT_URL: '/xiaojiang/cat-front.webp',
  }
  vm.runInNewContext(snippet, ctx)

  // 猫耳不透明区位于 catFrontHit 左上角 x in [50..120], y in [40..120]
  ctx.catFrontHit.canvas = makeCanvas(384, 512, (x, y) => (x >= 50 && x <= 120 && y >= 40 && y <= 120 ? 255 : 0))
  ctx.catFrontHit.ready = true
  // 猫后发/裙摆不透明区位于 catBackHit 右下角 x in [300..360], y in [300..420]
  ctx.catBackHit.canvas = makeCanvas(384, 512, (x, y) => (x >= 300 && x <= 360 && y >= 300 && y <= 420 ? 255 : 0))
  ctx.catBackHit.ready = true

  // 1. 骑乘态命中猫耳 (clientX = 80 + 80/384*240 = 130, clientY = 80/512*320 = 50)
  assert.equal(ctx.isXjHit({ clientX: 130, clientY: 50 }), true)

  // 2. 骑乘态命中猫后发/裙摆 (clientX = 80 + 330/384*240 = 286.25, clientY = 360/512*320 = 225)
  assert.equal(ctx.isXjHit({ clientX: 286, clientY: 225 }), true)

  // 3. 骑乘态点击猫图透明左上角 (clientX = 85, clientY = 10) -> 穿透
  assert.equal(ctx.isXjHit({ clientX: 85, clientY: 10 }), false)

  // 4. 水平镜像 state.flip = true：原左侧猫耳 x=80 映射到右侧 x=384-80=304 (clientX = 80 + 304/384*240 = 270)
  ctx.state.flip = true
  assert.equal(ctx.isXjHit({ clientX: 130, clientY: 50 }), false)
  assert.equal(ctx.isXjHit({ clientX: 270, clientY: 50 }), true)
  ctx.state.flip = false

  // 5. 非骑乘态跳过猫层命中，但主精灵本体仍命中
  riding = false
  assert.equal(ctx.isXjHit({ clientX: 130, clientY: 50 }), false)
  assert.equal(ctx.isXjHit({ clientX: 286, clientY: 225 }), false)
  assert.equal(ctx.isXjHit({ clientX: 200, clientY: 300 }), true)

  // 6. 猫前层命中画布失败 -> 退回该层矩形判定
  riding = true
  ctx.catFrontHit.ready = false
  ctx.catFrontHit.failed = true
  assert.equal(ctx.isXjHit({ clientX: 85, clientY: 10 }), true)
  assert.equal(ctx.isXjHit({ clientX: 10, clientY: 10 }), false)
})
