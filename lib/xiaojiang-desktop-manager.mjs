import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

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
  parentPid = process.pid,
  onUnexpectedExit = null,
} = {}) {
  let child = null
  let currentMode = 'stopped'
  let lastError = ''
  let lastSpawnAt = 0
  let disposed = false
  let desiredMode = 'stopped'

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

  function reconcile(state = {}) {
    if (disposed) return getStatus()
    desiredMode = computeDesiredMode(state)
    if (String(env.XIAOJIANG_NO_DESKTOP || '') === '1') {
      stopChild()
      return getStatus()
    }
    if (desiredMode === 'stopped') {
      stopChild()
      lastError = ''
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
      lastError = ''
      if (proc && proc.stderr && typeof proc.stderr.on === 'function') {
        proc.stderr.on('data', (chunk) => {
          stderrTail = (stderrTail + String(chunk || '')).slice(-1024)
        })
      }
      if (proc && typeof proc.on === 'function') {
        proc.on('error', (err) => {
          if (child === proc) {
            child = null
            currentMode = 'stopped'
            lastError = String(err?.message || err)
            try { console.error('[xiaojiang-desktop] spawn error:', lastError) } catch {}
          }
        })
        proc.on('exit', (code, signal) => {
          if (child === proc) {
            const uptimeMs = Date.now() - spawnedAt
            child = null
            currentMode = 'stopped'
            const detail = stderrTail.trim()
            if (code !== 0 || signal || (spawnedMode === 'desktop' && uptimeMs < 4000)) {
              lastError = `desktop exited (code=${code ?? 'null'}, signal=${signal ?? 'null'}, uptime=${uptimeMs}ms)${detail ? `: ${detail}` : ''}`
              try { console.error('[xiaojiang-desktop]', lastError) } catch {}
              if (typeof onUnexpectedExit === 'function' && !disposed) {
                try { onUnexpectedExit({ code, signal, mode: spawnedMode, uptimeMs, error: lastError }) } catch {}
              }
            }
          }
        })
      }
      if (proc && typeof proc.unref === 'function') proc.unref()
    } catch (err) {
      lastError = String(err?.message || err)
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
