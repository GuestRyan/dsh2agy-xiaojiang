import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export function peImportsDll(exePath, dllName = 'WebView2Loader.dll') {
  try {
    const buf = fs.readFileSync(exePath)
    if (buf.length < 0x40 || buf.readUInt16LE(0) !== 0x5a4d) return false
    const peOff = buf.readUInt32LE(0x3c)
    if (peOff <= 0 || peOff + 24 > buf.length) return false
    if (buf.readUInt32LE(peOff) !== 0x00004550) return false
    const numberOfSections = buf.readUInt16LE(peOff + 6)
    const sizeOfOptionalHeader = buf.readUInt16LE(peOff + 20)
    const optOff = peOff + 24
    if (optOff + sizeOfOptionalHeader > buf.length || sizeOfOptionalHeader < 2) return false
    const magic = buf.readUInt16LE(optOff)
    const importDirOffset = magic === 0x20b ? optOff + 120 : (magic === 0x10b ? optOff + 104 : -1)
    if (importDirOffset < 0 || importDirOffset + 8 > optOff + sizeOfOptionalHeader) return false
    const importRva = buf.readUInt32LE(importDirOffset)
    const importSize = buf.readUInt32LE(importDirOffset + 4)
    if (importRva === 0 || importSize === 0) return false

    const secTableOff = optOff + sizeOfOptionalHeader
    const sections = []
    for (let i = 0; i < numberOfSections; i++) {
      const sh = secTableOff + i * 40
      if (sh + 40 > buf.length) break
      const virtualSize = buf.readUInt32LE(sh + 8)
      const virtualAddress = buf.readUInt32LE(sh + 12)
      const rawSize = buf.readUInt32LE(sh + 16)
      const rawPointer = buf.readUInt32LE(sh + 20)
      sections.push({ virtualSize, virtualAddress, rawSize, rawPointer })
    }
    const rvaToOffset = (rva) => {
      for (const s of sections) {
        const span = Math.max(s.virtualSize, s.rawSize)
        if (rva >= s.virtualAddress && rva < s.virtualAddress + span) {
          const off = s.rawPointer + (rva - s.virtualAddress)
          return off >= 0 && off < buf.length ? off : -1
        }
      }
      return -1
    }

    let descOff = rvaToOffset(importRva)
    if (descOff < 0) return false
    const target = String(dllName || '').toLowerCase()
    for (let i = 0; i < 4096 && descOff + 20 <= buf.length; i++, descOff += 20) {
      const origFirstThunk = buf.readUInt32LE(descOff)
      const nameRva = buf.readUInt32LE(descOff + 12)
      const firstThunk = buf.readUInt32LE(descOff + 16)
      if (origFirstThunk === 0 && nameRva === 0 && firstThunk === 0) break
      if (nameRva === 0) continue
      const nameOff = rvaToOffset(nameRva)
      if (nameOff < 0) continue
      let end = nameOff
      while (end < buf.length && end - nameOff < 260 && buf[end] !== 0) end += 1
      const name = buf.subarray(nameOff, end).toString('ascii').toLowerCase()
      if (name === target) return true
    }
    return false
  } catch {
    return false
  }
}

export function checkDesktopBinaryDeps(binPath) {
  if (process.platform !== 'win32' || !binPath || !fs.existsSync(binPath)) {
    return { ok: true, dynamicWebView2: false, missingDll: '', error: '' }
  }
  const dynamicWebView2 = peImportsDll(binPath, 'WebView2Loader.dll')
  if (!dynamicWebView2) {
    return { ok: true, dynamicWebView2: false, missingDll: '', error: '' }
  }
  const expectedDll = path.join(path.dirname(binPath), 'WebView2Loader.dll')
  if (fs.existsSync(expectedDll)) {
    return { ok: true, dynamicWebView2: true, missingDll: '', error: '' }
  }
  return {
    ok: false,
    dynamicWebView2: true,
    missingDll: expectedDll,
    error: 'xiaojiang-desktop.exe 动态依赖 WebView2Loader.dll，但同目录缺少该文件（请使用 MSVC 静态单文件版本或在同目录放置 WebView2Loader.dll）',
  }
}

function defaultResolveBinary(pluginRoot) {
  const candidates = [
    path.join(pluginRoot, 'bin', process.platform === 'win32' ? 'xiaojiang-desktop.exe' : 'xiaojiang-desktop'),
    path.join(pluginRoot, 'desktop-tauri', 'target', 'release', process.platform === 'win32' ? 'xiaojiang-desktop.exe' : 'xiaojiang-desktop'),
  ]
  for (const p of candidates) {
    if (fs.existsSync(p)) return p
  }
  return ''
}

export function createDesktopManager({
  pluginRoot,
  endpointUrl = '',
  token = '',
  env = process.env,
  spawnImpl = spawn,
  resolveBinary = defaultResolveBinary,
  checkBinaryDeps = checkDesktopBinaryDeps,
  parentPid = process.pid,
  onUnexpectedExit = null,
  redact = null,
} = {}) {
  let child = null
  let currentMode = 'stopped'
  let lastError = ''
  let lastCrash = null
  let lastSpawnAt = 0
  let disposed = false
  let desiredMode = 'stopped'

  function sanitizeText(text) {
    let out = String(text ?? '')
    if (token && token.length >= 6 && out.includes(token)) {
      out = out.split(token).join('[REDACTED]')
    }
    out = out
      .replace(/sk-[A-Za-z0-9_-]{12,}/g, 'sk-[REDACTED]')
      .replace(/(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1[REDACTED]')
      .replace(/([?&](?:token|access_token|api_key)=)[A-Za-z0-9._~%-]{6,}/gi, '$1[REDACTED]')
      .replace(/(x-codeium-csrf-token["']?\s*[:=]\s*["']?)[A-Za-z0-9._-]{6,}/gi, '$1[REDACTED]')
    if (typeof redact === 'function') {
      try { out = String(redact(out) ?? out) } catch {}
    }
    return out
  }

  function getStatus() {
    const binPath = resolveBinary(pluginRoot)
    return {
      available: Boolean(binPath),
      running: Boolean(child && child.exitCode === null && !child.killed),
      mode: currentMode,
      desiredMode,
      pid: child && child.exitCode === null ? child.pid : null,
      lastSpawnAt: lastSpawnAt || null,
      error: lastError || null,
      lastCrash: lastCrash ? { ...lastCrash } : null,
    }
  }

  function stopChild() {
    const proc = child
    child = null
    currentMode = 'stopped'
    if (proc && proc.exitCode === null && !proc.killed) {
      try { proc.kill() } catch {}
    }
  }

  function computeDesiredMode({ desktopMode = false, audioBeat = false } = {}) {
    if (desktopMode) return 'desktop'
    if (audioBeat) return 'audio-only'
    return 'stopped'
  }

  function reconcile(state = {}, opts = {}) {
    if (disposed) return getStatus()
    const preserveError = Boolean(opts && opts.preserveError)
    desiredMode = computeDesiredMode(state)
    if (String(env.XIAOJIANG_NO_DESKTOP || '') === '1') {
      stopChild()
      return getStatus()
    }
    if (desiredMode === 'stopped') {
      stopChild()
      if (!preserveError) lastError = ''
      return getStatus()
    }
    const alive = Boolean(child && child.exitCode === null && !child.killed)
    if (alive && currentMode === desiredMode) {
      return getStatus()
    }
    stopChild()
    const binPath = resolveBinary(pluginRoot)
    if (!binPath) {
      lastError = '未找到 xiaojiang-desktop.exe'
      return getStatus()
    }
    const depCheck = typeof checkBinaryDeps === 'function' ? checkBinaryDeps(binPath) : { ok: true }
    if (depCheck && depCheck.ok === false) {
      lastError = sanitizeText(depCheck.error || '桌面进程依赖校验失败')
      try { console.error('[xiaojiang-desktop]', lastError) } catch {}
      return getStatus()
    }
    if (!endpointUrl || !token) {
      lastError = '缺少回环服务地址或凭据'
      return getStatus()
    }
    try {
      const args = [
        '--mode', desiredMode,
        '--endpoint', endpointUrl,
        '--parent-pid', String(parentPid),
      ]
      const cleanEnv = { ...env }
      for (const k of [
        'ELECTRON_RUN_AS_NODE',
        'ELECTRON_NO_ATTACH_CONSOLE',
        'NODE_OPTIONS',
        'CHROME_CRASHPAD_PIPE_NAME',
        'WEBVIEW2_USER_DATA_FOLDER',
        'WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS',
      ]) {
        delete cleanEnv[k]
      }
      cleanEnv.XIAOJIANG_TOKEN = token
      cleanEnv.XIAOJIANG_ENDPOINT = endpointUrl

      const spawnedMode = desiredMode
      const spawnedAt = Date.now()
      let stderrTail = ''
      const proc = spawnImpl(binPath, args, {
        windowsHide: spawnedMode !== 'desktop',
        stdio: ['ignore', 'ignore', 'pipe'],
        env: cleanEnv,
      })
      child = proc
      currentMode = spawnedMode
      lastSpawnAt = spawnedAt
      if (!preserveError) lastError = ''
      if (proc && proc.stderr && typeof proc.stderr.on === 'function') {
        proc.stderr.on('data', (chunk) => {
          stderrTail = (stderrTail + String(chunk || '')).slice(-1024)
        })
      }
      if (proc && typeof proc.on === 'function') {
        proc.on('error', (err) => {
          if (child === proc) {
            const wasDesired = desiredMode === spawnedMode
            child = null
            currentMode = 'stopped'
            lastError = sanitizeText(String(err?.message || err))
            lastCrash = {
              code: null,
              signal: null,
              mode: spawnedMode,
              uptimeMs: Math.max(0, Date.now() - spawnedAt),
              error: lastError,
              atMs: Date.now(),
              spawnError: true,
            }
            try { proc.stderr?.removeAllListeners?.('data') } catch {}
            try { console.error('[xiaojiang-desktop] spawn error:', lastError) } catch {}
            if (typeof onUnexpectedExit === 'function' && !disposed && wasDesired) {
              try {
                onUnexpectedExit({ code: null, signal: null, mode: spawnedMode, uptimeMs: lastCrash.uptimeMs, error: lastError, spawnError: true })
              } catch {}
            }
          }
        })
        proc.on('exit', (code, signal) => {
          if (child === proc) {
            const uptimeMs = Math.max(0, Date.now() - spawnedAt)
            const wasDesired = desiredMode === spawnedMode
            child = null
            currentMode = 'stopped'
            try { proc.stderr?.removeAllListeners?.('data') } catch {}
            const detail = sanitizeText(stderrTail.trim())
            if (code !== 0 || signal || (spawnedMode === 'desktop' && uptimeMs < 4000)) {
              lastError = sanitizeText(`desktop exited (code=${code ?? 'null'}, signal=${signal ?? 'null'}, uptime=${uptimeMs}ms)${detail ? `: ${detail}` : ''}`)
              lastCrash = {
                code: code ?? null,
                signal: signal ?? null,
                mode: spawnedMode,
                uptimeMs,
                error: lastError,
                atMs: Date.now(),
                spawnError: false,
              }
              try { console.error('[xiaojiang-desktop]', lastError) } catch {}
              if (typeof onUnexpectedExit === 'function' && !disposed && wasDesired) {
                try { onUnexpectedExit({ code, signal, mode: spawnedMode, uptimeMs, error: lastError, spawnError: false }) } catch {}
              }
            }
          }
        })
      }
      if (proc && typeof proc.unref === 'function') proc.unref()
    } catch (err) {
      lastError = sanitizeText(String(err?.message || err))
      child = null
      currentMode = 'stopped'
    }
    return getStatus()
  }

  function setEndpoint(nextUrl, nextToken) {
    if (nextUrl) endpointUrl = String(nextUrl)
    if (nextToken) token = String(nextToken)
  }

  function dispose() {
    disposed = true
    stopChild()
  }

  return {
    getStatus,
    reconcile,
    setEndpoint,
    stop: stopChild,
    dispose,
  }
}
