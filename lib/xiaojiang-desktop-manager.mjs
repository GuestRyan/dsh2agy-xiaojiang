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
      const proc = spawnImpl(binPath, args, {
        windowsHide: true,
        stdio: 'ignore',
        env: {
          ...env,
          XIAOJIANG_TOKEN: token,
          XIAOJIANG_ENDPOINT: endpointUrl,
        },
      })
      child = proc
      currentMode = desiredMode
      lastSpawnAt = Date.now()
      lastError = ''
      if (proc && typeof proc.on === 'function') {
        proc.on('error', (err) => {
          if (child === proc) {
            child = null
            currentMode = 'stopped'
            lastError = String(err?.message || err)
          }
        })
        proc.on('exit', () => {
          if (child === proc) {
            child = null
            currentMode = 'stopped'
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
