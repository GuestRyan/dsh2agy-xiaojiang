import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createXiaojiangHost, PLUGIN_VERSION } from '../../lib/xiaojiang-host.mjs'
import { createDesktopManager } from '../../lib/xiaojiang-desktop-manager.mjs'
import { startGlobalXiaojiangOverlay } from '../../lib/xiaojiang-overlay-host.mjs'

let host = null
let overlay = null
let desktopManager = null
let server = null
let endpointFile = ''
let shuttingDown = false
let crashFallbackInFlight = false

const ALLOWED_ORIGIN_RE = /^(?:https?:\/\/(?:127\.0\.0\.1|localhost|tauri\.localhost)(?::\d+)?|tauri:\/\/localhost)$/i

function redactRuntimeText(text, token) {
  let out = String(text ?? '')
  if (token && token.length >= 6 && out.includes(token)) {
    out = out.split(token).join('[REDACTED]')
  }
  out = out.replace(/([?&](?:token|access_token|api_key)=)[A-Za-z0-9._~%-]{6,}/gi, '$1[REDACTED]')
  return host?.redactSecrets ? host.redactSecrets(out) : out
}

function applyCorsHeaders(req, res, origin) {
  res.setHeader('Vary', 'Origin')
  if (!origin) return true
  if (!ALLOWED_ORIGIN_RE.test(origin)) return false
  res.setHeader('Access-Control-Allow-Origin', origin)
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS,HEAD')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,Cache-Control,Pragma,X-Requested-With')
  res.setHeader('Access-Control-Expose-Headers', 'Content-Type,Content-Length,Cache-Control')
  res.setHeader('Access-Control-Max-Age', '600')
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
  if (String(req.headers['access-control-request-private-network'] || '').toLowerCase() === 'true') {
    res.setHeader('Access-Control-Allow-Private-Network', 'true')
  }
  return true
}

function writeEndpointDescriptor(file, info) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(info, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(tmp, file)
}

function removeOwnEndpoint(file) {
  if (!file) return
  try {
    const cur = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (cur && cur.pid === process.pid) fs.unlinkSync(file)
  } catch {}
}

function authorized(req, url, token) {
  const q = url.searchParams.get('token') || ''
  const h = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  const candidate = q || h
  if (!candidate) return false
  const left = Buffer.from(candidate, 'utf8')
  const right = Buffer.from(token, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

async function main() {
  const token = randomBytes(24).toString('base64url')
  host = await createXiaojiangHost()
  host.registerSecret?.(token)

  server = http.createServer(async (req, res) => {
    try {
      const origin = String(req.headers.origin || '').trim()
      const originAllowed = applyCorsHeaders(req, res, origin)
      if (req.method === 'OPTIONS') {
        if (origin && !originAllowed) {
          res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
          res.end('{"ok":false,"error":"Origin not allowed"}')
          return
        }
        res.writeHead(204)
        res.end()
        return
      }
      const parsed = new URL(req.url || '/', 'http://127.0.0.1')
      if (!authorized(req, parsed, token)) {
        res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
        res.end('{"ok":false,"error":"Unauthorized"}')
        return
      }
      if (originAllowed) {
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
      }
      if (parsed.pathname === '/healthz') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        const body = JSON.stringify({
          ok: true,
          version: PLUGIN_VERSION,
          overlay: overlay?.getStatus?.() || null,
          desktop: desktopManager?.getStatus?.() || null,
          rhythm: host?.getRhythmStatus?.() || null,
        })
        res.end(redactRuntimeText(body, token))
        return
      }
      if (parsed.pathname === '/xiaojiang/rhythm-stream' && req.method === 'GET') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-store',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        })
        res.write(': connected\n\n')
        let cleaned = false
        let ping = null
        let unsub = () => {}
        const cleanup = () => {
          if (cleaned) return
          cleaned = true
          if (ping) { clearInterval(ping); ping = null }
          try { unsub() } catch {}
          req.removeListener('close', cleanup)
          req.removeListener('error', cleanup)
          res.removeListener('close', cleanup)
          res.removeListener('error', cleanup)
        }
        unsub = host.subscribeRhythm((frame) => {
          try {
            if (cleaned || res.writableEnded || res.destroyed) { cleanup(); return }
            if (res.writableNeedDrain) return
            res.write(`event: frame\ndata: ${JSON.stringify(frame)}\n\n`)
          } catch {
            cleanup()
          }
        })
        ping = setInterval(() => {
          try {
            if (cleaned || res.writableEnded || res.destroyed) { cleanup(); return }
            res.write(': ping\n\n')
          } catch {
            cleanup()
          }
        }, 15000)
        if (ping.unref) ping.unref()
        req.on('close', cleanup)
        req.on('error', cleanup)
        res.on('close', cleanup)
        res.on('error', cleanup)
        return
      }
      if (!parsed.pathname.startsWith('/xiaojiang/')) {
        res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
        res.end('{"ok":false,"error":"Not found"}')
        return
      }
      const chunks = []
      for await (const ch of req) chunks.push(ch)
      const payload = await host.invokeRoute({
        method: req.method || 'GET',
        url: parsed.pathname + parsed.search,
        body: Buffer.concat(chunks),
      })
      if (!payload.isBinary && payload.bodyText) payload.bodyText = redactRuntimeText(payload.bodyText, token)
      res.writeHead(payload.status || 200, payload.headers || { 'content-type': 'application/json; charset=utf-8' })
      if (payload.isBinary) res.end(Buffer.from(payload.bodyBase64 || '', 'base64'))
      else res.end(payload.bodyText || '')
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(redactRuntimeText(String(err?.message || err), token))
    }
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  endpointFile = path.join(host.dataDir, 'sidecar-endpoint.json')
  const endpointUrl = `http://127.0.0.1:${port}`
  writeEndpointDescriptor(endpointFile, {
    pid: process.pid,
    port,
    url: endpointUrl,
    token,
    version: PLUGIN_VERSION,
    updatedAtMs: Date.now(),
  })
  desktopManager = createDesktopManager({
    pluginRoot: host.pluginRoot,
    endpointUrl,
    token,
    redact: (text) => redactRuntimeText(text, token),
    onUnexpectedExit: ({ mode, code, signal, uptimeMs, spawnError }) => {
      if (shuttingDown || !host || mode !== 'desktop') return
      const isCrash = Boolean(spawnError) || code !== 0 || Boolean(signal) || uptimeMs < 4000
      if (!isCrash || crashFallbackInFlight) return
      crashFallbackInFlight = true
      host.invokeRoute({
        method: 'POST',
        url: '/xiaojiang/desktop-action.json',
        body: Buffer.from(JSON.stringify({
          action: 'return',
          reason: 'crash-fallback',
          preserveError: true,
        }), 'utf8'),
      }).catch(() => {}).finally(() => {
        crashFallbackInFlight = false
      })
    },
  })
  host.setDesktopManager(desktopManager)
  overlay = startGlobalXiaojiangOverlay({ host, version: PLUGIN_VERSION, role: 'sidecar' })
}

async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  removeOwnEndpoint(endpointFile)
  try { desktopManager?.dispose?.() } catch {}
  try { await overlay?.dispose?.({ keepInPage: false }) } catch {}
  try { server?.closeAllConnections?.() } catch {}
  try { server?.close?.() } catch {}
  try { host?.dispose?.() } catch {}
  process.exit(0)
}

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, shutdown)

main().catch((err) => {
  console.error('[xiaojiang-sidecar] fatal:', err?.message || err)
  process.exit(1)
})
