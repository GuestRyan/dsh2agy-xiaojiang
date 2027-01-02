import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  fetchAntigravityQuota,
  saveRendererQuotaSnapshot,
  readOverlaySettings,
  writeOverlaySettings,
  normalizeClickRefreshCooldownSec,
} from './antigravity-quota.mjs'
import { getTodayTokenUsage, formatTokenCount } from './antigravity-tokens.mjs'
import { readPilotDispatchFromPanelBus } from './pilot-events.mjs'
import { buildEmbeddedXiaojiangScript } from './xiaojiang-overlay-client.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(__dirname, '..')
export const PLUGIN_VERSION = '1.3.0'
export const VERSION_LABEL = 'V1.3.0'

const DEFAULT_DATA_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'dsh2agy-xiaojiang')
const VALID_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const BUNDLED_SKIN_IDS = new Set(['default', 'heterochromia', 'yo', 'cat_ride_jiang'])
const DEFAULT_HETEROCHROMIA_EYE_COLORS = { left: '#8B5CF6', right: '#3B82F6' }
const REMOVED_BUBBLE_IMG_IDS = new Set(['bimg_money1', 'bimg_petpet'])

function normalizeHexColor(v, fallback) {
  const raw = typeof v === 'string' ? v.trim() : ''
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw.toUpperCase()
  const m3 = /^#([0-9a-fA-F]{3})$/.exec(raw)
  if (m3) {
    const s = m3[1].toUpperCase()
    return `#${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`
  }
  return fallback
}

const PRESET_GROUPS = {
  '00': { id: '00', name: '00 默认', press: '00_press', release: '00_release', preset: true },
  '01': { id: '01', name: '01 卡林巴', press: '01_press', release: '01_release', preset: true },
  '02': { id: '02', name: '02 卵石', press: '02_press', release: '02_release', preset: true },
  '03': { id: '03', name: '03 轻扣', press: '03_press', release: '03_release', preset: true },
  '04': { id: '04', name: '04 马林巴', press: '04_press', release: '04_release', preset: true },
}

const PRESET_ORDER = ['00', '01', '02', '03', '04']

const PRESET_FRAGMENTS = {
  '00_press': { id: '00_press', name: '00 默认·按下', preset: true, mime: 'audio/mpeg', media: '00_default_press.mp3' },
  '00_release': { id: '00_release', name: '00 默认·松开', preset: true, mime: 'audio/mpeg', media: '00_default_release.mp3' },
  '01_press': { id: '01_press', name: '01 卡林巴·按下', preset: true, mime: 'audio/mpeg', media: '01_kalimba_press.mp3' },
  '01_release': { id: '01_release', name: '01 卡林巴·松开', preset: true, mime: 'audio/mpeg', media: '01_kalimba_release.mp3' },
  '02_press': { id: '02_press', name: '02 卵石·按下', preset: true, mime: 'audio/mpeg', media: '02_pebble_press.mp3' },
  '02_release': { id: '02_release', name: '02 卵石·松开', preset: true, mime: 'audio/mpeg', media: '02_pebble_release.mp3' },
  '03_press': { id: '03_press', name: '03 轻扣·按下', preset: true, mime: 'audio/mpeg', media: '03_snap_press.mp3' },
  '03_release': { id: '03_release', name: '03 轻扣·松开', preset: true, mime: 'audio/mpeg', media: '03_snap_release.mp3' },
  '04_press': { id: '04_press', name: '04 马林巴·按下', preset: true, mime: 'audio/mpeg', media: '04_marimba_press.mp3' },
  '04_release': { id: '04_release', name: '04 马林巴·松开', preset: true, mime: 'audio/mpeg', media: '04_marimba_release.mp3' },
}

const MIME_BY_EXT = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
}

function mimeForFile(filePath, fallback = 'application/octet-stream') {
  return MIME_BY_EXT[path.extname(String(filePath || '')).toLowerCase()] || fallback
}

export function resolveSafeMediaFile(baseDir, id, ext, allowedExts) {
  const safeId = String(id || '').trim()
  if (!VALID_ID_RE.test(safeId) || !allowedExts.includes(ext)) return null
  const root = path.resolve(baseDir)
  const resolved = path.resolve(root, `${safeId}.${ext}`)
  if (!resolved.startsWith(root + path.sep)) return null
  return resolved
}

function normalizeSoundSetId(raw, customGroups = []) {
  const s = String(raw || '').trim()
  if (!s) return '00'
  if (Object.prototype.hasOwnProperty.call(PRESET_GROUPS, s)) return s
  if (Array.isArray(customGroups) && customGroups.some((g) => g && g.id === s)) return s
  return '00'
}

function normalizeEventSel(raw, customFragments = [], customGroups = []) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (s.startsWith('preset:')) {
    const m = /^preset:(\d{2}):(press|release)$/.exec(s)
    if (m && Object.prototype.hasOwnProperty.call(PRESET_GROUPS, m[1])) return s
    return 'preset:00:press'
  }
  if (s.startsWith('frag:')) {
    const id = s.slice(5)
    if (Object.prototype.hasOwnProperty.call(PRESET_FRAGMENTS, id)) return s
    if (Array.isArray(customFragments) && customFragments.some((f) => f && f.id === id)) return s
    return 'preset:00:press'
  }
  if (s.startsWith('grp:')) {
    const id = s.slice(4)
    if (Object.prototype.hasOwnProperty.call(PRESET_GROUPS, id)) return s
    if (Array.isArray(customGroups) && customGroups.some((g) => g && g.id === id)) return s
    return 'preset:00:press'
  }
  return 'preset:00:press'
}

const DEFAULT_BUBBLE_IMGS = []
const CONVERSATION_ID_RE = /^[A-Za-z0-9_-]{6,80}$/
const ACTIVE_MODEL_TAIL_BYTES = 262144
const activeModelCache = new Map()

function unquoteToolArg(val) {
  if (val === null || val === undefined) return ''
  let s = String(val).trim()
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    try {
      const parsed = JSON.parse(s)
      if (typeof parsed === 'string') return parsed.trim()
    } catch {
      return s.slice(1, -1).trim()
    }
  }
  return s
}

function parseToolArgArrayLen(val) {
  if (Array.isArray(val)) return val.length
  if (typeof val === 'string') {
    const s = val.trim()
    if (s.startsWith('[')) {
      try {
        const parsed = JSON.parse(s)
        if (Array.isArray(parsed)) return parsed.length
      } catch {}
    }
  }
  return 0
}

function parseToolArgInt(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.floor(val)
  const s = unquoteToolArg(val)
  if (!s) return 0
  const n = Number(s)
  return Number.isFinite(n) ? Math.floor(n) : 0
}

function classifyTranscriptError(rec) {
  const errText = [rec?.error, rec?.error_code, rec?.content, rec?.message]
    .filter((x) => x !== null && x !== undefined)
    .map((x) => String(x))
    .join(' ')
  if (/quota|exhausted|resource_exhausted|credits?\s*(?:depleted|exhausted|insufficient)|insufficient\s*quota|limit\s+reached|额度已用尽|配额已耗尽/i.test(errText)) {
    return 'quota_exhausted'
  }
  if (/API error\s*\(attempt|HTTP\s*50[234]|Unavailable|No capacity|EOF|ECONNRESET|ETIMEDOUT|timed?\s*out|overloaded|try again|retrying|rate[\s_-]*limit|\b429\b/i.test(errText)) {
    return 'retry'
  }
  return 'fatal'
}

const PURE_UUID_SENDER_RE = /sender=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?!\/task-)(?:\b|$)/i

const latestCidCache = new Map()
const WORKER_TRANSCRIPT_RE = /You have just started|recorded on the board|one agent in a swarm|delegated subagent/i

function classifyTranscriptHead(filePath) {
  let fd = null
  try {
    fd = fs.openSync(filePath, 'r')
    const buf = Buffer.allocUnsafe(1024)
    const n = fs.readSync(fd, buf, 0, buf.length, 0)
    if (n <= 0) return 'empty'
    const head = buf.subarray(0, n).toString('utf8')
    const firstNl = head.indexOf('\n')
    const firstLine = firstNl >= 0 ? head.slice(0, firstNl) : head
    const tm = /"type"\s*:\s*"([^"]+)"/.exec(firstLine)
    const sm = /"source"\s*:\s*"([^"]+)"/.exec(firstLine)
    const recType = tm ? tm[1] : ''
    const recSource = sm ? sm[1] : ''
    if (recType === 'USER_INPUT' || recSource === 'USER_EXPLICIT') return 'user'
    if (recType === 'SYSTEM_MESSAGE' && (recSource === 'SYSTEM' || recSource === 'SYSTEM_SDK' || WORKER_TRANSCRIPT_RE.test(firstLine))) {
      return 'worker'
    }
    return 'normal'
  } catch {
    return 'normal'
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch {}
    }
  }
}

function findLatestConversationId(baseDir) {
  const now = Date.now()
  const cached = latestCidCache.get(baseDir)
  if (cached && now - cached.at < 2000) {
    return cached.cid
  }
  let bestUserCid = ''
  let bestUserMtime = 0
  let bestNormalCid = ''
  let bestNormalMtime = 0
  let bestWorkerCid = ''
  let bestWorkerMtime = 0
  try {
    const brainDir = path.join(baseDir, 'brain')
    if (fs.existsSync(brainDir)) {
      for (const name of fs.readdirSync(brainDir)) {
        if (!CONVERSATION_ID_RE.test(name)) continue
        const p = path.join(brainDir, name, '.system_generated', 'logs', 'transcript.jsonl')
        try {
          const st = fs.statSync(p)
          if (!st || !st.isFile() || st.size <= 0) continue
          const kind = classifyTranscriptHead(p)
          if (kind === 'empty') continue
          if (kind === 'user') {
            if (st.mtimeMs > bestUserMtime) {
              bestUserMtime = st.mtimeMs
              bestUserCid = name
            }
          } else if (kind === 'normal') {
            if (st.mtimeMs > bestNormalMtime) {
              bestNormalMtime = st.mtimeMs
              bestNormalCid = name
            }
          } else if (st.mtimeMs > bestWorkerMtime) {
            bestWorkerMtime = st.mtimeMs
            bestWorkerCid = name
          }
        } catch {}
      }
    }
  } catch {}
  const bestCid = bestUserCid || bestNormalCid || bestWorkerCid
  latestCidCache.set(baseDir, { cid: bestCid, at: now })
  if (latestCidCache.size > 16) {
    const oldest = latestCidCache.keys().next().value
    if (oldest !== undefined) latestCidCache.delete(oldest)
  }
  return bestCid
}

export function readConversationActiveModel({ cid, appDataDir } = {}) {
  const baseDir = appDataDir && String(appDataDir).trim()
    ? path.resolve(String(appDataDir).trim())
    : (process.env.ANTIGRAVITY_APP_DATA_DIR && String(process.env.ANTIGRAVITY_APP_DATA_DIR).trim()
      ? path.resolve(String(process.env.ANTIGRAVITY_APP_DATA_DIR).trim())
      : path.join(os.homedir(), '.gemini', 'antigravity'))
  const rawCid = String(cid == null ? '' : cid).trim()
  const safeCid = (!rawCid || rawCid === '__latest__') ? findLatestConversationId(baseDir) : rawCid
  if (!CONVERSATION_ID_RE.test(safeCid)) {
    return {
      ok: true,
      found: false,
      cid: '',
      resolvedCid: '',
      model: '',
      planModel: '',
      workModel: '',
      phase: '',
      activeSubagentCount: 0,
      errorKind: '',
      isRetrying: false,
      quotaExhausted: false,
      isCompacting: false,
      isCanceled: false,
      isTyping: false,
      hasGenericBgWork: false,
      hasBackgroundWork: false,
      mtimeMs: 0,
    }
  }
  const logPath = path.join(baseDir, 'brain', safeCid, '.system_generated', 'logs', 'transcript.jsonl')
  let stat
  try {
    stat = fs.statSync(logPath)
  } catch {
    return {
      ok: true,
      found: false,
      cid: safeCid,
      resolvedCid: safeCid,
      model: '',
      planModel: '',
      workModel: '',
      phase: '',
      activeSubagentCount: 0,
      errorKind: '',
      isRetrying: false,
      quotaExhausted: false,
      isCompacting: false,
      isCanceled: false,
      isTyping: false,
      hasGenericBgWork: false,
      hasBackgroundWork: false,
      mtimeMs: 0,
    }
  }
  const cached = activeModelCache.get(logPath)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    const freshNow = (Date.now() - Number(stat.mtimeMs || 0)) < 120_000
    const activity = freshNow ? cached.rawActivity : 'idle'
    const activeSubagentCount = freshNow ? cached.rawActiveSubagentCount : 0
    const isCompacting = freshNow ? cached.rawIsCompacting : false
    const isCanceled = freshNow ? cached.rawIsCanceled : false
    const isTyping = freshNow ? cached.rawIsTyping : false
    const hasGenericBgWork = Boolean(activity === 'idle' && !cached.payload.hasError && cached.rawPendingBg && freshNow)
    const hasBackgroundWork = Boolean(activity === 'idle' && !cached.payload.hasError && (cached.rawPendingBg || activeSubagentCount > 0) && freshNow)
    const turnCompleted = Boolean(cached.rawTurnCompleted && freshNow && activity === 'idle' && !hasBackgroundWork)
    return {
      ...cached.payload,
      activity,
      activeSubagentCount,
      isCompacting,
      isCanceled,
      isTyping,
      hasGenericBgWork,
      hasBackgroundWork,
      turnCompleted,
    }
  }

  let text = ''
  let fd = null
  try {
    const readLen = Math.min(stat.size, ACTIVE_MODEL_TAIL_BYTES)
    const startOffset = Math.max(0, stat.size - readLen)
    fd = fs.openSync(logPath, 'r')
    const buf = Buffer.allocUnsafe(readLen)
    const bytesRead = fs.readSync(fd, buf, 0, readLen, startOffset)
    text = buf.subarray(0, bytesRead).toString('utf8')
    if (startOffset > 0) {
      const nl = text.indexOf('\n')
      text = nl >= 0 ? text.slice(nl + 1) : ''
    }
  } catch {
    return {
      ok: true,
      found: false,
      cid: safeCid,
      resolvedCid: safeCid,
      model: '',
      planModel: '',
      workModel: '',
      phase: '',
      activeSubagentCount: 0,
      errorKind: '',
      isRetrying: false,
      quotaExhausted: false,
      isCompacting: false,
      isCanceled: false,
      isTyping: false,
      hasGenericBgWork: false,
      hasBackgroundWork: false,
      mtimeMs: stat.mtimeMs,
    }
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch {}
    }
  }

  const lines = text.split(/\r?\n/)
  const entries = []
  let lastUserIdx = -1
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let rec
    try { rec = JSON.parse(trimmed) } catch { continue }
    if (!rec || typeof rec !== 'object') continue
    if (rec.type === 'USER_INPUT') lastUserIdx = entries.length
    entries.push(rec)
  }

  const slice = lastUserIdx >= 0 ? entries.slice(lastUserIdx + 1) : entries
  const seq = []
  let latestModel = ''
  for (const rec of slice) {
    const m = String(rec.model || rec.metadata?.model || '').trim()
    if (!m) continue
    latestModel = m
    if (!seq.length || seq[seq.length - 1] !== m) seq.push(m)
  }

  let planModel = ''
  let workModel = ''
  let phase = ''
  if (seq.length === 1) {
    planModel = seq[0]
    phase = 'plan'
  } else if (seq.length >= 2) {
    planModel = seq[0]
    for (let i = seq.length - 1; i >= 1; i--) {
      if (seq[i] !== planModel) { workModel = seq[i]; break }
    }
    phase = workModel && latestModel === workModel ? 'work' : 'plan'
  }

  let inPlanMode = false
  for (const rec of entries) {
    const typ = String(rec.type || '')
    const calls = Array.isArray(rec.tool_calls) ? rec.tool_calls : []
    for (const tc of calls) {
      const name = String(tc?.name || '').trim()
      if (name === 'enter_plan_mode') inPlanMode = true
      else if (name === 'exit_plan_mode') inPlanMode = false
    }
    if (typ === 'SYSTEM_MESSAGE') {
      const contentStr = String(rec.content || '')
      if (/Plan mode is off/i.test(contentStr)) inPlanMode = false
      else if (/Plan mode is on|\[plan review\]/i.test(contentStr)) inPlanMode = true
    }
  }

  let exitedPlanInTurn = false
  let hasError = false
  let errorKind = ''
  let pendingAskQuestion = false
  let pendingBgTasks = 0
  let activeSubagentCount = 0
  let bgTouched = false
  let isCompactingRaw = false
  for (let i = 0; i < slice.length; i++) {
    const rec = slice[i]
    const typ = String(rec.type || '')
    const st = String(rec.status || '').toUpperCase()
    const calls = Array.isArray(rec.tool_calls) ? rec.tool_calls : []
    if (typ === 'CHECKPOINT') {
      hasError = false
      errorKind = ''
      isCompactingRaw = false
      pendingAskQuestion = false
    } else if (typ === 'ERROR_MESSAGE' || (typ === 'PLANNER_RESPONSE' && st === 'ERROR')) {
      hasError = true
      errorKind = classifyTranscriptError(rec)
      pendingAskQuestion = false
    } else if (
      (typ === 'PLANNER_RESPONSE' && st === 'DONE') ||
      (typ === 'GENERIC' && st === 'DONE') ||
      (st === 'RUNNING' || st === 'IN_PROGRESS' || st === 'STREAMING') ||
      calls.length > 0
    ) {
      hasError = false
      errorKind = ''
      isCompactingRaw = false
    }
    if (/CANCELED|CANCELLED|ABORTED/.test(st)) {
      pendingAskQuestion = false
    }
    if (calls.length > 0) {
      let hasAskInCalls = false
      for (const tc of calls) {
        const name = String(tc?.name || '').trim()
        const args = tc?.arguments || tc?.args || tc?.input || {}
        if (name === 'exit_plan_mode') exitedPlanInTurn = true
        else if (name === 'enter_plan_mode') exitedPlanInTurn = false
        if (name === 'ask_question') { pendingAskQuestion = true; hasAskInCalls = true }
        if (name === 'invoke_subagent' || name === 'run_workflow') {
          activeSubagentCount += 1
          bgTouched = true
        } else if (name === 'swarm') {
          const act = unquoteToolArg(args?.action).toLowerCase()
          if (act === 'add') {
            const tasksLen = parseToolArgArrayLen(args?.tasks)
            const nVal = parseToolArgInt(args?.n)
            const delta = tasksLen > 0 ? tasksLen : (nVal > 0 ? nVal : 1)
            activeSubagentCount += delta
            bgTouched = true
          } else if (act === 'kill' && activeSubagentCount > 0) {
            activeSubagentCount = Math.max(0, activeSubagentCount - 1)
          }
        } else if (name === 'manage_subagents') {
          const act = unquoteToolArg(args?.Action ?? args?.action).toLowerCase()
          if (act === 'kill_all') {
            activeSubagentCount = 0
          } else if (act === 'kill' && activeSubagentCount > 0) {
            const cnt = Math.max(1, parseToolArgArrayLen(args?.ConversationIds ?? args?.conversationIds))
            activeSubagentCount = Math.max(0, activeSubagentCount - cnt)
          }
        } else if (name === 'manage_task') {
          const act = unquoteToolArg(args?.Action ?? args?.action).toLowerCase()
          if (act === 'kill' && pendingBgTasks > 0) {
            pendingBgTasks = Math.max(0, pendingBgTasks - 1)
          }
        }
      }
      if (!hasAskInCalls && typ === 'PLANNER_RESPONSE') pendingAskQuestion = false
    } else if (typ === 'PLANNER_RESPONSE' && (st === 'DONE' || st === '')) {
      pendingAskQuestion = false
    } else if (typ === 'GENERIC' || typ === 'SYSTEM_MESSAGE') {
      if (pendingAskQuestion && (st === 'DONE' || st === 'ERROR' || /CANCELED|CANCELLED|ABORTED/.test(st))) pendingAskQuestion = false
      const contentStr = String(rec.content || '')
      if (typ === 'SYSTEM_MESSAGE') {
        if (/Plan mode is off/i.test(contentStr)) exitedPlanInTurn = true
        else if (/Plan mode is on|\[plan review\]/i.test(contentStr)) exitedPlanInTurn = false
      }
      if (/background task with task id:/i.test(contentStr)) {
        pendingBgTasks += 1
        bgTouched = true
      }
      if (/All your subagents and background tasks have been stopped/i.test(contentStr)) {
        activeSubagentCount = 0
        pendingBgTasks = 0
      } else if (bgTouched && (pendingBgTasks > 0 || activeSubagentCount > 0)) {
        if (/Task id\s+"[^"]+"\s+finished/i.test(contentStr)) {
          if (pendingBgTasks > 0) pendingBgTasks = Math.max(0, pendingBgTasks - 1)
          else if (activeSubagentCount > 0) activeSubagentCount = Math.max(0, activeSubagentCount - 1)
        } else if (/subagent.*(completed|finished|done)|swarm.*(completed|finished|done)/i.test(contentStr) || PURE_UUID_SENDER_RE.test(contentStr)) {
          if (activeSubagentCount > 0) activeSubagentCount = Math.max(0, activeSubagentCount - 1)
          else if (pendingBgTasks > 0) pendingBgTasks = Math.max(0, pendingBgTasks - 1)
        }
      }
    }
  }

  if (inPlanMode) phase = 'plan'
  else if (exitedPlanInTurn) phase = 'work'

  const lastUserRec = lastUserIdx >= 0 ? entries[lastUserIdx] : null
  const turnKey = lastUserRec
    ? `${lastUserRec.step_index ?? lastUserIdx}:${String(lastUserRec.created_at || '')}`
    : ''

  let rawActivity = 'idle'
  let rawIsCanceled = false
  let rawIsTyping = false
  let rawTurnCompleted = false
  const lastEntry = entries.length ? entries[entries.length - 1] : null
  if (lastEntry) {
    const lastType = String(lastEntry.type || '')
    const st = String(lastEntry.status || '').toUpperCase()
    const lastCalls = Array.isArray(lastEntry.tool_calls) ? lastEntry.tool_calls : []
    if (/CANCELED|CANCELLED|ABORTED/.test(st)) {
      rawIsCanceled = true
    } else if (/^(?:WAITING|WAITING_FOR_USER|PENDING_APPROVAL|PENDING_USER|REQUIRES_ACTION|AWAITING_USER|AWAITING_APPROVAL)$/.test(st) || pendingAskQuestion) {
      rawActivity = 'waiting'
    } else if (/RUNNING|IN_PROGRESS|STREAMING/.test(st)) {
      rawActivity = 'running'
      const draft = String(lastEntry.content || lastEntry.text || lastEntry.response || '').trim()
      if (lastType === 'PLANNER_RESPONSE' && !inPlanMode && lastCalls.length === 0 && draft.length > 0) {
        rawIsTyping = true
      }
    } else if (!hasError) {
      if (lastType === 'GENERIC' || lastType === 'USER_INPUT') {
        rawActivity = 'running'
      } else if (lastType === 'PLANNER_RESPONSE') {
        if (lastCalls.length > 0) {
          if (pendingBgTasks > 0 || activeSubagentCount > 0) {
            rawActivity = 'idle'
          } else {
            rawActivity = 'running'
          }
        } else if (st === 'DONE' || st === '') {
          rawActivity = 'idle'
          rawTurnCompleted = !(pendingBgTasks > 0 || activeSubagentCount > 0)
        }
      }
    }
  }
  const rawPendingBg = pendingBgTasks > 0
  const rawActiveSubagentCount = activeSubagentCount
  const rawIsCompacting = isCompactingRaw
  const isFresh = (Date.now() - Number(stat.mtimeMs || 0)) < 120_000
  const activity = isFresh ? rawActivity : 'idle'
  const freshSubagentCount = isFresh ? rawActiveSubagentCount : 0
  const isCompacting = isFresh ? rawIsCompacting : false
  const isCanceled = isFresh ? rawIsCanceled : false
  const isTyping = isFresh ? rawIsTyping : false
  const hasGenericBgWork = Boolean(activity === 'idle' && !hasError && rawPendingBg && isFresh)
  const hasBackgroundWork = Boolean(activity === 'idle' && !hasError && (rawPendingBg || freshSubagentCount > 0) && isFresh)
  const turnCompleted = Boolean(rawTurnCompleted && isFresh && activity === 'idle' && !hasBackgroundWork)

  const payload = {
    ok: true,
    found: true,
    cid: safeCid,
    resolvedCid: safeCid,
    model: latestModel,
    planModel,
    workModel,
    phase,
    activity,
    inPlanMode,
    hasError,
    errorKind,
    isRetrying: hasError && errorKind === 'retry',
    quotaExhausted: hasError && errorKind === 'quota_exhausted',
    isCompacting,
    isCanceled,
    isTyping,
    activeSubagentCount: freshSubagentCount,
    hasGenericBgWork,
    hasBackgroundWork,
    turnCompleted,
    turnKey,
    mtimeMs: stat.mtimeMs,
    transcriptMtimeMs: Number(stat.mtimeMs || 0),
  }
  activeModelCache.set(logPath, {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    rawActivity,
    rawPendingBg,
    rawActiveSubagentCount,
    rawIsCompacting,
    rawIsCanceled,
    rawIsTyping,
    rawTurnCompleted,
    payload,
  })
  if (activeModelCache.size > 32) {
    const oldest = activeModelCache.keys().next().value
    if (oldest) activeModelCache.delete(oldest)
  }
  return payload
}

export function resolveDataDir(overrideDir) {
  if (overrideDir && String(overrideDir).trim()) return path.resolve(String(overrideDir).trim())
  const envDir = String(process.env.AGY_XIAOJIANG_DATA_DIR || '').trim()
  return envDir ? path.resolve(envDir) : DEFAULT_DATA_DIR
}

export function maskPath(input, dataDir = resolveDataDir()) {
  let s = String(input == null ? '' : input)
  try {
    if (dataDir) {
      s = s.split(dataDir).join('%AGY_XIAOJIANG_DATA_DIR%')
      s = s.split(String(dataDir).replace(/\\/g, '/')).join('%AGY_XIAOJIANG_DATA_DIR%')
    }
    const home = os.homedir()
    if (home) {
      s = s.split(home).join('%USERPROFILE%')
      s = s.split(home.replace(/\\/g, '/')).join('%USERPROFILE%')
    }
    s = s.replace(/[A-Za-z]:\\Users\\[^\\/]+/g, '%USERPROFILE%')
    s = s.replace(/\/(Users|home)\/[^\/]+/g, '%USERPROFILE%')
  } catch {}
  return s
}

function resolveMediaFile(relName) {
  const p = path.join(PLUGIN_ROOT, 'assets', 'media', relName)
  try {
    if (fs.existsSync(p)) return p
  } catch {}
  return ''
}

function resolveDefaultSkinFile() {
  const candidates = [
    path.join(PLUGIN_ROOT, 'assets', 'skins', 'default.webp'),
    path.join(PLUGIN_ROOT, 'assets', 'skins', 'default.png'),
  ]
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p
    } catch {}
  }
  return ''
}

function resolveCatOverlayFile() {
  const candidates = [
    path.join(PLUGIN_ROOT, 'assets', 'skins', 'gemini_cat_overlay.webp'),
    path.join(PLUGIN_ROOT, 'assets', 'skins', 'gemini_cat_overlay.png'),
  ]
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p
    } catch {}
  }
  return ''
}

function resolveCatBackFile() {
  const candidates = [
    path.join(PLUGIN_ROOT, 'assets', 'skins', 'gemini_cat_back.webp'),
    path.join(PLUGIN_ROOT, 'assets', 'skins', 'gemini_cat_back.png'),
  ]
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p
    } catch {}
  }
  return ''
}

function resolveCatFrontFile() {
  const candidates = [
    path.join(PLUGIN_ROOT, 'assets', 'skins', 'gemini_cat_front.webp'),
    path.join(PLUGIN_ROOT, 'assets', 'skins', 'gemini_cat_front.png'),
  ]
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p
    } catch {}
  }
  return ''
}

const EXPRESSION_FRAMES = new Set([
  'idle',
  'eat',
  'wait',
  'xd',
  'grin',
  'think',
  'chin',
  'sad',
  'typing',
  'typing_1',
  'typing_2',
  'typing_3',
  'retry',
  'exhausted',
  'compact',
  'swarm',
  'dragged',
  'fall',
  'music_l',
  'music_r',
  'music_anim',
  'chill',
  'pat',
  'typing_combo',
  'sleep',
])

function resolveExpressionFrame(raw) {
  const frame = String(raw == null ? '' : raw).trim().toLowerCase()
  return EXPRESSION_FRAMES.has(frame) ? frame : ''
}

function resolveRoleDefaultSkinFile(roleId, dataDir) {
  const id = String(roleId || '').trim()
  if (!id || id === 'default') return resolveDefaultSkinFile()
  if (!VALID_ID_RE.test(id)) return ''
  const candidates = [
    path.join(PLUGIN_ROOT, 'assets', 'skins', `${id}.webp`),
    path.join(dataDir || '', 'roles', `${id}.webp`),
    path.join(dataDir || '', 'roles', `${id}.png`),
    path.join(dataDir || '', 'roles', `${id}.gif`),
    path.join(PLUGIN_ROOT, 'assets', 'skins', `${id}.png`),
    path.join(PLUGIN_ROOT, 'assets', 'skins', `${id}.gif`),
  ]
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p
    } catch {}
  }
  return ''
}

function resolveFrameSkinFile(frame, dataDir, roleId = 'default') {
  const safe = resolveExpressionFrame(frame)
  let id = String(roleId || '').trim()
  if (!id || id === 'default') id = 'default'
  else if (!VALID_ID_RE.test(id)) return ''
  if (!safe || safe === 'idle') return resolveRoleDefaultSkinFile(id, dataDir)
  const candidates = [
    path.join(PLUGIN_ROOT, 'assets', 'skins', `${id}_${safe}.webp`),
    path.join(dataDir || '', 'roles', `${id}_${safe}.webp`),
    path.join(dataDir || '', 'roles', `${id}_${safe}.png`),
    path.join(PLUGIN_ROOT, 'assets', 'skins', `${id}_${safe}.png`),
  ]
  if (/^typing_[123]$/.test(safe)) {
    candidates.push(
      path.join(PLUGIN_ROOT, 'assets', 'skins', `${id}_typing.webp`),
      path.join(dataDir || '', 'roles', `${id}_typing.webp`),
      path.join(dataDir || '', 'roles', `${id}_typing.png`),
      path.join(PLUGIN_ROOT, 'assets', 'skins', `${id}_typing.png`),
    )
  }
  if (safe === 'music_anim' && id === 'heterochromia') {
    candidates.push(path.join(PLUGIN_ROOT, 'assets', 'skins', 'default_music_anim.webp'))
  }
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p
    } catch {}
  }
  return resolveRoleDefaultSkinFile(id, dataDir)
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
  fs.renameSync(tmp, filePath)
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

function ensureBundledSkins(dataDir) {
  const skinsDir = path.join(PLUGIN_ROOT, 'assets', 'skins')
  const bundledIndexPath = path.join(skinsDir, 'roles.json')
  if (!fs.existsSync(bundledIndexPath)) return

  const targetDir = path.join(dataDir, 'roles')
  try {
    fs.mkdirSync(targetDir, { recursive: true })
  } catch {
    return
  }

  const bundled = readJsonSafe(bundledIndexPath, null)
  const bundledRoles = Array.isArray(bundled?.roles) ? bundled.roles : []
  if (!bundledRoles.length) return

  for (const role of bundledRoles) {
    if (!role || !role.id || role.id === 'default') continue
    if (!VALID_ID_RE.test(role.id)) continue
    const ext = role.format === 'webp' ? 'webp' : (role.format === 'gif' ? 'gif' : 'png')
    const fileName = `${role.id}.${ext}`
    const srcImg = path.join(skinsDir, fileName)
    const dstImg = path.join(targetDir, fileName)
    try {
      if (fs.existsSync(srcImg)) {
        let shouldCopy = !fs.existsSync(dstImg)
        if (!shouldCopy) {
          const srcSt = fs.statSync(srcImg)
          const dstSt = fs.statSync(dstImg)
          if (srcSt.size !== dstSt.size || srcSt.mtimeMs > dstSt.mtimeMs + 1) shouldCopy = true
        }
        if (shouldCopy) fs.copyFileSync(srcImg, dstImg)
      }
    } catch {}
    if (ext === 'webp') {
      const oldPng = path.join(targetDir, `${role.id}.png`)
      if (fs.existsSync(oldPng)) {
        try { fs.unlinkSync(oldPng) } catch {}
      }
    }
  }
  for (const f of ['default.png', 'default_eat.png', 'default_grin.png', 'default_wait.png', 'default_xd.png', 'yo_eat.png', 'yo_grin.png', 'yo_wait.png', 'yo_xd.png']) {
    const p = path.join(targetDir, f)
    if (fs.existsSync(p)) {
      try { fs.unlinkSync(p) } catch {}
    }
  }

  const targetIndexPath = path.join(targetDir, 'roles.json')
  const existing = readJsonSafe(targetIndexPath, null)
  const cur = existing && Array.isArray(existing.roles) ? existing : { version: 1, roles: [] }

  let changed = !fs.existsSync(targetIndexPath)

  for (const r of cur.roles) {
    if (!r) continue
    if (r.id === 'default' && !r.name) {
      r.name = '默认'
      changed = true
    }
    if (r.id === 'heterochromia' && (!r.name || r.name === '粉金异瞳')) {
      r.name = '异瞳'
      changed = true
    }
    const br = bundledRoles.find((x) => x && x.id === r.id)
    if (br && r.format !== br.format) {
      r.format = br.format
      changed = true
    }
    if (br && Array.isArray(br.frames) && JSON.stringify(r.frames || []) !== JSON.stringify(br.frames)) {
      r.frames = br.frames.slice()
      changed = true
    }
  }

  for (const role of bundledRoles) {
    if (!role || !role.id) continue
    if (!cur.roles.some((r) => r && r.id === role.id)) {
      cur.roles.push({ ...role })
      changed = true
    }
  }

  if (changed) {
    try {
      writeJsonAtomic(targetIndexPath, { version: 1, roles: cur.roles })
    } catch {}
  }
}

function clampNum(v, lo, hi, def) {
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def
}

function normalizeTypingHands(v) {
  const src = v && typeof v === 'object' ? v : {}
  const presets = { default: 1, soft: 1, brisk: 1, compact: 1 }
  const preset = typeof src.preset === 'string' && presets[src.preset] ? src.preset : 'default'
  return {
    enabled: v == null || src.enabled !== false,
    preset,
    position: clampNum(src.position, 0, 100, 50),
    spacing: clampNum(src.spacing, 8, 80, 24),
    color: typeof src.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(src.color) ? src.color : '#FFEDE6',
    stroke: typeof src.stroke === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(src.stroke) ? src.stroke : '#4C2326',
    afterimage: src.afterimage !== false,
    bodyPress: src.bodyPress !== false,
    sound: src.sound === true,
  }
}

function normalizeRoleExtras(r) {
  const src = r && typeof r === 'object' ? r : {}
  const cb = src.collisionBox && typeof src.collisionBox === 'object' ? src.collisionBox : {}
  const qb = src.qBounce && typeof src.qBounce === 'object' ? src.qBounce : {}
  const modes = { classic: 1, soft: 1, bouncy: 1, jelly: 1, none: 1 }
  const effects = { none: 1, jelly: 1, ripple: 1, float: 1, spin: 1 }
  const out = {
    collisionBox: {
      enabled: cb.enabled === true,
      left: clampNum(cb.left, 0, 30, 0),
      right: clampNum(cb.right, 0, 30, 0),
      top: clampNum(cb.top, 0, 30, 0),
      bottom: clampNum(cb.bottom, 0, 30, 0),
    },
    qBounce: {
      mode: typeof qb.mode === 'string' && modes[qb.mode] ? qb.mode : 'classic',
      level: clampNum(qb.level, 0, 100, 50),
    },
    entryEffect: typeof src.entryEffect === 'string' && effects[src.entryEffect] ? src.entryEffect : 'none',
  }
  if (src.id === 'heterochromia' || (src.eyeColors && typeof src.eyeColors === 'object')) {
    const ec = src.eyeColors && typeof src.eyeColors === 'object' ? src.eyeColors : {}
    out.eyeColors = {
      left: normalizeHexColor(ec.left, DEFAULT_HETEROCHROMIA_EYE_COLORS.left),
      right: normalizeHexColor(ec.right, DEFAULT_HETEROCHROMIA_EYE_COLORS.right),
    }
  }
  return out
}

function defaultSizeConfig() {
  return {
    scale: 1,
    sound: true,
    vol: 0.9,
    soundSet: '00',
    usageMode: 'antigravity',
    bubbleOn: true,
    pressOn: true,
    turnCostOn: false,
    turnCostCloseMs: 5000,
    scrollGapOn: false,
    scrollGapPx: 17,
    menuBtnHide: false,
    snap: { avoidSidebar: false },
    opacity: 1,
    hoverOpaque: true,
    typingHands: normalizeTypingHands(null),
  }
}

function defaultBubbleConfig() {
  return {
    v: 1,
    items: [
      { kind: 'normal' },
    ],
    lib: [],
    tapAdvance: false,
    editor: { offsetX: 0, offsetY: 0, scale: 1 },
  }
}

function waitDefaultLines(kind) {
  const isApproval = kind === 'approval'
  return [
    { type: 'session', size: 10, bold: true, tpl: '[ {session} ]', len: 5, rgb: 'champagne', color: '' },
    { type: 'text', text: isApproval ? '正在等待授权' : '正在等待回答', size: 7, bold: true, bgRgb: '', bg: '', rgb: 'indigo', color: '' },
  ]
}

function defaultUsageSettings() {
  return {
    notifyOnlyWhenBlurred: true,
    taskEnd: { on: true, sel: 'preset:00:press', systemNotify: false },
    subagent: { mute: true },
    wait: { charClose: false },
    events: {
      press: { vol: 1 },
      turnCost: { vol: 1, volSet: false, bubbleOn: true, systemNotify: false },
      question: { on: true, soundOn: false, sel: 'preset:00:press', vol: 1, autoClose: true, ttlSec: 180, bubbleOn: true, systemNotify: false, lines: waitDefaultLines('question') },
      approval: { on: true, soundOn: false, sel: 'preset:00:press', vol: 1, autoClose: true, ttlSec: 180, bubbleOn: true, systemNotify: false, lines: waitDefaultLines('approval') },
      recovery: { systemNotify: false },
    },
    alert: {
      on: false,
      below: 10,
      msg: 'Gemini 额度提示: 当前剩余 {below}%',
      lines: [
        { type: 'text', text: 'Gemini 额度偏低', size: 6, bold: true },
        { type: 'text', text: '剩余 {below}%', size: 6, bold: true, rgb: 'rouge', color: '' },
      ],
      autoClose: true,
      ttlSec: 6,
      systemNotify: false,
    },
    budget: {
      on: false,
      amount: 1000000,
      msg: '今日已用 Token 已达提示值 {amount}',
      lines: [
        { type: 'text', text: '今日 Token 已达', size: 6, bold: true },
        { type: 'text', text: '{amount}', size: 7, bold: true, rgb: 'rouge', color: '' },
      ],
      autoClose: true,
      ttlSec: 6,
      systemNotify: false,
    },
    turnCost: {
      lines: [
        { type: 'text', text: '今日 Token 消耗:', size: 8, bold: true },
        { type: 'today', size: 4, tpl: '今日已用 {today}', bold: true, rgb: 'indigo', color: '' },
      ],
    },
    models: {},
  }
}

const FRAME_SVG_TAGS = ['path', 'ellipse', 'circle', 'rect', 'polygon', 'polyline', 'g']
const FRAME_SVG_ATTRS = [
  'd', 'points', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'width', 'height',
  'fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linejoin',
  'stroke-linecap', 'transform', 'opacity', 'fill-opacity', 'stroke-opacity',
]

function frameColorOk(v, def) {
  const s = String(v == null ? '' : v).trim()
  if (/^#[0-9a-fA-F]{3}$/.test(s) || /^#[0-9a-fA-F]{6}$/.test(s)) return s
  if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\)$/.test(s)) return s
  if (s === 'transparent' || s === 'none') return s
  return def
}

function frameNumIn(v, def, min, max) {
  const n = Number(v)
  let x = Number.isFinite(n) ? n : def
  if (typeof min === 'number' && x < min) x = min
  if (typeof max === 'number' && x > max) x = max
  return Math.round(x * 1000) / 1000
}

function frameSvgSanitize(code) {
  let s = String(code == null ? '' : code).slice(0, 8000)
  if (!s) return ''
  s = s.replace(/<\s*(script|foreignObject|style|iframe|image|use|animate|set)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
  s = s.replace(/<\s*(script|foreignObject|style|iframe|image|use|animate|set)\b[^>]*\/?>/gi, '')
  s = s.replace(/<\s*\/?\s*([A-Za-z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)\/?>/g, (m0, tag, attrs) => {
    const t = String(tag)
    if (!FRAME_SVG_TAGS.includes(t)) return ''
    const closing = /^<\s*\//.test(m0)
    const selfClose = /\/\s*>$/.test(m0)
    let out = '<' + (closing ? '/' : '') + t
    if (!closing) {
      const re = /([A-Za-z][\w:-]*)\s*=\s*("([^"]*)"|'([^']*)')/g
      let m
      while ((m = re.exec(attrs))) {
        const name = String(m[1]).toLowerCase()
        const val = String(m[3] !== undefined ? m[3] : m[4])
        if (!FRAME_SVG_ATTRS.includes(name)) continue
        if (/javascript:|url\s*\(|expression\s*\(/i.test(val)) continue
        if (/[<>]/.test(val)) continue
        out += ` ${name}="${val.replace(/"/g, '&quot;')}"`
      }
    }
    return out + (selfClose && !closing ? '/>' : '>')
  })
  return s.replace(/[^<>]+(?=<|$)/g, '')
}

function frameSanitizeOne(raw, idx) {
  const s = raw && typeof raw === 'object' ? raw : {}
  let id = String(s.id == null ? '' : s.id).trim().slice(0, 64)
  if (!id) id = `frame_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const slotsIn = s.slots && typeof s.slots === 'object' ? s.slots : {}
  const slot = (kind) => {
    const d = slotsIn[kind] && typeof slotsIn[kind] === 'object' ? slotsIn[kind] : {}
    const paint = d.paint && typeof d.paint === 'object' ? d.paint : {}
    const out = {
      dx: frameNumIn(d.dx, 0, -1026, 1026),
      dy: frameNumIn(d.dy, 0, -700, 700),
      scale: frameNumIn(d.scale, 1, 0.2, 4),
      kind: d.kind === 'image' ? 'image' : 'svg',
      svgPreset: ['classic', 'roundrect', 'zigzag', 'custom'].includes(String(d.svgPreset)) ? String(d.svgPreset) : 'classic',
      svgCode: frameSvgSanitize(d.svgCode),
      imgId: String(d.imgId == null ? '' : d.imgId).slice(0, 64),
      imgScale: frameNumIn(d.imgScale, 1, 0.1, 6),
      imgOpacity: frameNumIn(d.imgOpacity, 1, 0, 1),
      paint: {
        bgOn: paint.bgOn === undefined ? true : paint.bgOn !== false,
        bg: frameColorOk(paint.bg, '#FFFFFF'),
        bgAlpha: frameNumIn(paint.bgAlpha, 1, 0, 1),
        lineOn: paint.lineOn === undefined ? true : paint.lineOn !== false,
        line: frameColorOk(paint.line, '#203170'),
        lineW: frameNumIn(paint.lineW, 18, 0, 120),
        lineAlpha: frameNumIn(paint.lineAlpha, 1, 0, 1),
        dashOn: paint.dashOn === true,
        dash: /^[0-9][0-9.,\s]*$/.test(String(paint.dash == null ? '' : paint.dash).trim()) ? String(paint.dash).trim().slice(0, 40) : '0',
        cap: ['butt', 'square', 'round'].includes(String(paint.cap)) ? String(paint.cap) : 'round',
        join: ['miter', 'bevel', 'round'].includes(String(paint.join)) ? String(paint.join) : 'round',
      },
    }
    if (kind === 'small1' || kind === 'small2') out.on = d.on === undefined ? true : d.on !== false
    return out
  }
  const safe = s.safe && typeof s.safe === 'object' ? s.safe : {}
  const w = frameNumIn(safe.w, 646, 40, 1026)
  const h = frameNumIn(safe.h, 400, 40, 700)
  return {
    id,
    name: String(s.name == null ? '' : s.name).trim().slice(0, 24) || `泡泡框${idx + 1}`,
    builtin: s.builtin === true,
    pinned: Math.round(frameNumIn(s.pinned, 0, 0, 9999)),
    createdAt: Math.round(frameNumIn(s.createdAt, Date.now(), 0, 1e15)),
    textColor: frameColorOk(s.textColor, ''),
    safe: { x: frameNumIn(safe.x, 190, 0, 1026 - w), y: frameNumIn(safe.y, 90, 0, 700 - h), w, h },
    slots: { big: slot('big'), small1: slot('small1'), small2: slot('small2') },
  }
}

function framesSanitize(list, defId) {
  const arr = Array.isArray(list) ? list.slice(0, 50) : []
  const out = []
  for (let i = 0; i < arr.length; i++) {
    const f = frameSanitizeOne(arr[i], i)
    if (f.id === 'frame_classic') continue
    out.push(f)
  }
  let def = String(defId == null ? '' : defId).slice(0, 64)
  if (!out.some((x) => x.id === def)) def = 'frame_classic'
  return { frames: out, defaultFrameId: def }
}

function itemsSanitizeFrames(items) {
  const list = Array.isArray(items) ? items : []
  const cleanOne = (obj) => {
    if (!obj || typeof obj !== 'object') return obj
    if (typeof obj.frameId === 'string') obj.frameId = obj.frameId.slice(0, 64)
    else delete obj.frameId
    const ov = obj.frameOverride
    if (ov && typeof ov === 'object') {
      const keep = {}
      for (const slot of ['big', 'small1', 'small2']) {
        const raw = ov[slot]
        if (!raw || typeof raw !== 'object') continue
        const p = {}
        for (const k of ['bgOn', 'bg', 'bgAlpha', 'lineOn', 'line', 'lineW', 'lineAlpha', 'dashOn', 'dash', 'cap', 'join']) {
          if (Object.prototype.hasOwnProperty.call(raw, k)) p[k] = raw[k]
        }
        const norm = frameSanitizeOne({ slots: { [slot]: { paint: p } } }, 0).slots[slot].paint
        const only = {}
        for (const k of Object.keys(p)) {
          if (Object.prototype.hasOwnProperty.call(norm, k)) only[k] = norm[k]
        }
        keep[slot] = only
      }
      if (Object.keys(keep).length) obj.frameOverride = keep
      else delete obj.frameOverride
    } else {
      delete obj.frameOverride
    }
    return obj
  }
  for (const it of list) {
    if (!it || typeof it !== 'object') continue
    cleanOne(it)
    if (it.kind === 'choice' && Array.isArray(it.options)) {
      for (const o of it.options) {
        if (o) {
          cleanOne(o)
          if (o.item) cleanOne(o.item)
        }
      }
    }
    const sanitizeCols = (cols) => cols.slice(0, 3).map((col) => {
      if (!col || typeof col !== 'object') return { ratio: 1, modules: [] }
      const ratio = clampNum(col.ratio, 0.05, 100, 1)
      const rawMods = Array.isArray(col.modules)
        ? col.modules
        : (Array.isArray(col.items) ? col.items : (Array.isArray(col.mods) ? col.mods : []))
      return { ratio, modules: rawMods.slice(0, 12).map((m) => (m && typeof m === 'object' ? { ...m } : m)) }
    })
    if (it.kind === 'columns' && Array.isArray(it.columns)) {
      it.columns = sanitizeCols(it.columns)
    }
    if (Array.isArray(it.modules)) {
      for (const m of it.modules) {
        if (m && typeof m === 'object' && m.type === 'columns' && Array.isArray(m.columns)) {
          m.columns = sanitizeCols(m.columns)
        }
      }
    }
  }
  return list
}

function jsonReply(payload, status = 200) {
  return {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
    isBinary: false,
    bodyText: JSON.stringify(payload),
    bodyBase64: '',
  }
}

function binaryReply(buf, contentType, status = 200) {
  return {
    status,
    headers: {
      'content-type': contentType,
      'cache-control': 'no-store',
      'content-length': String(buf.length),
    },
    isBinary: true,
    bodyText: '',
    bodyBase64: buf.toString('base64'),
  }
}

function textReply(text, status = 404) {
  return {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    },
    isBinary: false,
    bodyText: String(text),
    bodyBase64: '',
  }
}

let embeddedWidgetScriptCache = ''

export async function createXiaojiangHost(options = {}) {
  const env = options.env || process.env
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const dataDir = resolveDataDir(options.dataDir)
  const appDataDir = options.appDataDir ? path.resolve(String(options.appDataDir)) : undefined
  fs.mkdirSync(dataDir, { recursive: true })
  ensureBundledSkins(dataDir)

  const rolesDir = path.join(dataDir, 'roles')
  const rolesIndexPath = path.join(rolesDir, 'roles.json')
  const prefsPath = path.join(dataDir, 'prefs.json')
  const sizePath = path.join(dataDir, 'size.json')
  const bubblePath = path.join(dataDir, 'bubble.json')
  const usageSettingsPath = path.join(dataDir, 'usage-settings.json')
  const desktopConfigPath = path.join(dataDir, 'desktop-config.json')
  const rhythmConfigPath = path.join(dataDir, 'rhythm-config.json')
  const audioDir = path.join(dataDir, 'audio')
  const audioIndexPath = path.join(audioDir, 'audio.json')
  const bubbleImgDir = path.join(dataDir, 'bubble-imgs')
  const bubbleImgIndexPath = path.join(bubbleImgDir, 'bubble-imgs.json')

  let overlayStatusProvider = null
  let overlayConfigChangeHandler = null
  let overlayStateChangeHandler = null
  let overlayOpenPanelHandler = null
  let desktopManager = null
  let stateVersion = 1
  const stateWaiters = new Set()
  const rhythmSubscribers = new Set()
  const registeredSecrets = new Set()
  let reconcileTimer = null
  let rhythmRuntimeStatus = { state: 'stopped', bpm: 0, hasAudio: false, error: '', updatedAtMs: 0, frameCount: 0 }
  let notificationPermission = 'default'
  const ALLOWED_NOTIFY_PERMS = new Set(['granted', 'denied', 'default', 'unsupported'])
  function normalizeNotificationPermission(val) {
    const s = String(val || '').trim()
    return ALLOWED_NOTIFY_PERMS.has(s) ? s : 'default'
  }

  function clampDesktopCoord(v) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return null
    return Math.max(-32768, Math.min(32768, Math.round(v)))
  }

  function sanitizeWidgetPos(raw) {
    if (raw === null) return null
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
    const hAnchor = raw.hAnchor === 'left' ? 'left' : (raw.hAnchor === 'right' ? 'right' : null)
    const vAnchor = raw.vAnchor === 'top' ? 'top' : (raw.vAnchor === 'bottom' ? 'bottom' : null)
    const left = clampDesktopCoord(raw.left)
    const top = clampDesktopCoord(raw.top)
    const hDist = clampDesktopCoord(raw.hDist)
    const vDist = clampDesktopCoord(raw.vDist)
    if (left === null && top === null && hDist === null && vDist === null) return undefined
    const out = { v: 2 }
    if (hAnchor) out.hAnchor = hAnchor
    if (hDist !== null) out.hDist = hDist
    if (vAnchor) out.vAnchor = vAnchor
    if (vDist !== null) out.vDist = vDist
    if (left !== null) out.left = left
    if (top !== null) out.top = top
    return out
  }

  function readDesktopConfig() {
    const parsed = readJsonSafe(desktopConfigPath, null)
    const x = parsed ? clampDesktopCoord(parsed.x) : null
    const y = parsed ? clampDesktopCoord(parsed.y) : null
    const scaleFactor = parsed && typeof parsed.scaleFactor === 'number' && Number.isFinite(parsed.scaleFactor) && parsed.scaleFactor > 0.25 && parsed.scaleFactor <= 4
      ? parsed.scaleFactor : 1
    const guideSeen = Boolean(parsed && parsed.guideSeen === true)
    const widgetPos = parsed ? sanitizeWidgetPos(parsed.widgetPos) : undefined
    const out = { x, y, scaleFactor, guideSeen }
    if (widgetPos) out.widgetPos = widgetPos
    return out
  }

  function writeDesktopConfig(patch = {}) {
    const old = readDesktopConfig()
    const next = {
      x: patch.x === null ? null : (clampDesktopCoord(patch.x) ?? old.x),
      y: patch.y === null ? null : (clampDesktopCoord(patch.y) ?? old.y),
      scaleFactor: typeof patch.scaleFactor === 'number' && Number.isFinite(patch.scaleFactor) && patch.scaleFactor > 0.25 && patch.scaleFactor <= 4
        ? patch.scaleFactor : old.scaleFactor,
      guideSeen: typeof patch.guideSeen === 'boolean' ? patch.guideSeen : old.guideSeen,
    }
    const hasWp = Object.prototype.hasOwnProperty.call(patch, 'widgetPos')
    const wp = hasWp ? sanitizeWidgetPos(patch.widgetPos) : old.widgetPos
    if (wp) next.widgetPos = wp
    writeJsonAtomic(desktopConfigPath, next)
    return next
  }

  function normalizeTempoScale(value) {
    const n = Number(value)
    return n === 0.5 || n === 2 ? n : 1
  }

  function normalizeRhythmStyle(value) {
    return value === 'bounce' ? 'bounce' : 'sway'
  }

  function readRhythmConfig() {
    const parsed = readJsonSafe(rhythmConfigPath, null)
    const rawLead = parsed && Number.isFinite(Number(parsed.leadMs)) ? Math.round(Number(parsed.leadMs)) : 0
    return {
      audioBeat: Boolean(parsed && parsed.audioBeat === true),
      typingHandsOnly: Boolean(parsed && parsed.typingHandsOnly === true),
      leadMs: Math.max(-100, Math.min(150, rawLead)),
      tempoScale: normalizeTempoScale(parsed && parsed.tempoScale),
      rhythmStyle: normalizeRhythmStyle(parsed && parsed.rhythmStyle),
    }
  }

  function writeRhythmConfig(patch = {}) {
    const old = readRhythmConfig()
    const next = {
      audioBeat: typeof patch.audioBeat === 'boolean' ? patch.audioBeat : old.audioBeat,
      typingHandsOnly: typeof patch.typingHandsOnly === 'boolean' ? patch.typingHandsOnly : old.typingHandsOnly,
      leadMs: patch.leadMs !== undefined && Number.isFinite(Number(patch.leadMs))
        ? Math.max(-100, Math.min(150, Math.round(Number(patch.leadMs))))
        : old.leadMs,
      tempoScale: patch.tempoScale !== undefined ? normalizeTempoScale(patch.tempoScale) : old.tempoScale,
      rhythmStyle: patch.rhythmStyle !== undefined ? normalizeRhythmStyle(patch.rhythmStyle) : old.rhythmStyle,
    }
    writeJsonAtomic(rhythmConfigPath, next)
    return next
  }

  function reconcileDesktopCompanion(opts = {}) {
    if (!desktopManager) return null
    const settings = readOverlaySettings({ dataDir })
    const rhythm = readRhythmConfig()
    return desktopManager.reconcile({
      desktopMode: settings.desktopMode === true,
      audioBeat: rhythm.audioBeat === true,
    }, opts)
  }

  function buildFullStateSnapshot() {
    const prefs = readPrefs()
    const settings = { ...readOverlaySettings({ dataDir }), tokenUnit: prefs.tokenUnit }
    const rp = rolesPayload()
    return {
      ok: true,
      version: stateVersion,
      changed: true,
      size: readSizeConfig(),
      settings,
      desktop: readDesktopConfig(),
      desktopStatus: desktopManager ? desktopManager.getStatus() : null,
      rhythm: readRhythmConfig(),
      rhythmStatus: { ...rhythmRuntimeStatus },
      notificationPermission,
      overlay: overlayStatusProvider ? overlayStatusProvider() : null,
      roles: rp.roles,
      selectedRole: rp.selectedRole,
      audioGroups: audioGroupsPayload(),
      bubble: readBubbleConfig(),
      usage: readUsageSettings(),
    }
  }

  async function notifyStateChange(type, payload = null, { skipOverlayPush = false } = {}) {
    let snap = null
    if (type !== 'ui-command') {
      stateVersion += 1
      snap = buildFullStateSnapshot()
      if (stateWaiters.size > 0) {
        for (const w of Array.from(stateWaiters)) {
          stateWaiters.delete(w)
          try { w.resolve(snap) } catch {}
        }
      }
    }
    if (!skipOverlayPush && overlayStateChangeHandler) {
      try { await overlayStateChangeHandler({ type, payload, version: stateVersion, snapshot: snap }) } catch {}
    }
  }

  function defaultRolesIndex() {
    return {
      version: 1,
      roles: [{ id: 'default', name: '默认', pinnedAt: 1, createdAt: 0 }],
    }
  }

  function readRolesIndex() {
    const parsed = readJsonSafe(rolesIndexPath, null)
    if (parsed && Array.isArray(parsed.roles)) {
      if (!parsed.roles.some((r) => r && r.id === 'default')) {
        parsed.roles.unshift(defaultRolesIndex().roles[0])
      }
      return parsed
    }
    return defaultRolesIndex()
  }

  function writeRolesIndex(index) {
    const roles = (Array.isArray(index?.roles) ? index.roles : []).map((r) => {
      if (!r || typeof r !== 'object') return r
      return { ...r, ...normalizeRoleExtras(r) }
    })
    writeJsonAtomic(rolesIndexPath, { version: 1, roles })
  }

  function sortRoles(roles) {
    return roles.slice().sort((a, b) => {
      const ap = a.pinnedAt && a.pinnedAt > 0 ? a.pinnedAt : 0
      const bp = b.pinnedAt && b.pinnedAt > 0 ? b.pinnedAt : 0
      if (ap && bp) return bp - ap
      if (ap) return -1
      if (bp) return 1
      return (b.createdAt || 0) - (a.createdAt || 0)
    })
  }

  function roleImageFilePath(id, fmt) {
    if (!VALID_ID_RE.test(id) || id === 'default') return ''
    const exts = fmt === 'gif' ? ['gif', 'webp', 'png'] : ['webp', 'png', 'gif']
    for (const ext of exts) {
      const p = resolveSafeMediaFile(rolesDir, id, ext, ['webp', 'png', 'gif'])
      if (p && fs.existsSync(p)) return p
    }
    return ''
  }

  function readPrefs() {
    const parsed = readJsonSafe(prefsPath, null)
    const rawRole = typeof parsed?.selectedRole === 'string' ? parsed.selectedRole.trim() : ''
    const rawUnit = typeof parsed?.tokenUnit === 'string' ? parsed.tokenUnit.trim().toLowerCase() : ''
    return {
      selectedRole: rawRole || 'default',
      tokenUnit: rawUnit === 'en' ? 'en' : 'zh',
    }
  }

  function writePrefs(patch = {}) {
    const cur = readPrefs()
    const nextRole = typeof patch.selectedRole === 'string' && patch.selectedRole.trim()
      ? patch.selectedRole.trim()
      : cur.selectedRole
    const nextUnit = patch.tokenUnit === 'en'
      ? 'en'
      : (patch.tokenUnit === 'zh' ? 'zh' : cur.tokenUnit)
    const next = {
      selectedRole: nextRole,
      tokenUnit: nextUnit,
    }
    writeJsonAtomic(prefsPath, next)
    return next
  }

  function getSelectedRole() {
    const prefs = readPrefs()
    const id = prefs.selectedRole
    if (!id || id === 'default' || !VALID_ID_RE.test(id)) return 'default'
    const idx = readRolesIndex()
    const role = idx.roles.find((r) => r && r.id === id)
    if (!role) return 'default'
    const imgPath = roleImageFilePath(id, role.format)
    return imgPath ? id : 'default'
  }

  async function getPilotDispatchStatus() {
    const selectedRole = getSelectedRole()
    const catSkinAvailable = Boolean(
      resolveCatBackFile() ||
      resolveCatFrontFile() ||
      resolveCatOverlayFile() ||
      resolveRoleDefaultSkinFile('cat_ride_jiang', dataDir),
    )
    const overlaySettings = readOverlaySettings({ dataDir })
    return readPilotDispatchFromPanelBus({
      selectedRole,
      catSkinAvailable,
      linkedSkinAutoSwitch: overlaySettings.linkedSkinAutoSwitch !== false,
      env,
      fetchImpl,
    })
  }

  function rolesPayload() {
    const index = readRolesIndex()
    const selectedRole = getSelectedRole()
    return {
      ok: true,
      selectedRole,
      roles: sortRoles(index.roles).map((r) => ({
        id: r.id,
        name: String(r.name || r.id),
        url: r.id === 'default' ? '/xiaojiang/image.webp' : `/xiaojiang/role-image.webp?id=${encodeURIComponent(r.id)}`,
        pinned: Boolean(r.pinnedAt && r.pinnedAt > 0),
        pinnedAt: r.pinnedAt || null,
        createdAt: r.createdAt || null,
        format: r.format === 'gif' || r.format === 'apng' || r.format === 'webp' ? r.format : 'png',
        ...normalizeRoleExtras(r),
      })),
    }
  }

  function readAudioIndex() {
    const parsed = readJsonSafe(audioIndexPath, null)
    return {
      version: 1,
      fragments: Array.isArray(parsed?.fragments) ? parsed.fragments : [],
      groups: Array.isArray(parsed?.groups) ? parsed.groups : [],
    }
  }

  function writeAudioIndex(index) {
    fs.mkdirSync(audioDir, { recursive: true })
    writeJsonAtomic(audioIndexPath, index)
  }

  function readSizeConfig() {
    const def = defaultSizeConfig()
    const parsed = readJsonSafe(sizePath, null)
    if (!parsed || typeof parsed !== 'object') return def
    const customGroups = readAudioIndex().groups
    return {
      scale: typeof parsed.scale === 'number' && Number.isFinite(parsed.scale) ? parsed.scale : def.scale,
      sound: parsed.sound !== false,
      vol: typeof parsed.vol === 'number' && Number.isFinite(parsed.vol) ? parsed.vol : def.vol,
      soundSet: normalizeSoundSetId(typeof parsed.soundSet === 'string' && parsed.soundSet ? parsed.soundSet : def.soundSet, customGroups),
      usageMode: 'antigravity',
      bubbleOn: parsed.bubbleOn !== false,
      pressOn: parsed.pressOn !== false,
      turnCostOn: parsed.turnCostOn === true,
      turnCostCloseMs: typeof parsed.turnCostCloseMs === 'number' ? parsed.turnCostCloseMs : def.turnCostCloseMs,
      scrollGapOn: parsed.scrollGapOn === true,
      scrollGapPx: typeof parsed.scrollGapPx === 'number' ? Math.round(parsed.scrollGapPx) : def.scrollGapPx,
      menuBtnHide: parsed.menuBtnHide === true,
      snap: { avoidSidebar: Boolean(parsed.snap && parsed.snap.avoidSidebar === true) },
      opacity: clampNum(parsed.opacity, 0.2, 1, def.opacity),
      hoverOpaque: parsed.hoverOpaque !== false,
      typingHands: normalizeTypingHands(parsed.typingHands),
    }
  }

  function writeSizeConfig(patch = {}) {
    const old = readSizeConfig()
    const customGroups = readAudioIndex().groups
    const pickB = (v, cur) => (typeof v === 'boolean' ? v : cur)
    const pickN = (v, cur) => (typeof v === 'number' && Number.isFinite(v) ? v : cur)
    const pickS = (v, cur) => (typeof v === 'string' && v ? v : cur)
    const clampScale = (v) => Math.round(Math.max(0.5, Math.min(2.0, v)) * 20) / 20
    const next = {
      scale: clampScale(pickN(patch.scale, old.scale)),
      sound: pickB(patch.sound, old.sound),
      vol: pickN(patch.vol, old.vol),
      soundSet: normalizeSoundSetId(pickS(patch.soundSet, old.soundSet), customGroups),
      usageMode: 'antigravity',
      bubbleOn: pickB(patch.bubbleOn, old.bubbleOn),
      pressOn: pickB(patch.pressOn, old.pressOn),
      turnCostOn: pickB(patch.turnCostOn, old.turnCostOn),
      turnCostCloseMs: Math.max(0, pickN(patch.turnCostCloseMs, old.turnCostCloseMs)),
      scrollGapOn: pickB(patch.scrollGapOn, old.scrollGapOn),
      scrollGapPx: Math.max(0, Math.round(pickN(patch.scrollGapPx, old.scrollGapPx))),
      menuBtnHide: pickB(patch.menuBtnHide, old.menuBtnHide),
      snap: { avoidSidebar: patch.snap && typeof patch.snap === 'object' ? pickB(patch.snap.avoidSidebar, old.snap.avoidSidebar) : old.snap.avoidSidebar },
      opacity: clampNum(patch.opacity, 0.2, 1, old.opacity),
      hoverOpaque: pickB(patch.hoverOpaque, old.hoverOpaque),
      typingHands: patch.typingHands && typeof patch.typingHands === 'object'
        ? normalizeTypingHands({ ...old.typingHands, ...patch.typingHands, preset: patch.typingHands.preset || old.typingHands.preset })
        : old.typingHands,
      updatedAt: new Date().toISOString(),
    }
    writeJsonAtomic(sizePath, next)
    return { ok: true, ...next }
  }

  function readBubbleConfig() {
    const parsed = readJsonSafe(bubblePath, null)
    if (parsed && parsed.v === 1 && Array.isArray(parsed.items)) {
      const ed = parsed.editor && typeof parsed.editor === 'object' ? parsed.editor : {}
      return { ...parsed, editor: { offsetX: clampNum(ed.offsetX, -400, 400, 0), offsetY: clampNum(ed.offsetY, -400, 400, 0), scale: clampNum(ed.scale, 0.4, 2.5, 1) } }
    }
    return defaultBubbleConfig()
  }

  function readUsageSettings() {
    const def = defaultUsageSettings()
    const saved = readJsonSafe(usageSettingsPath, null)
    if (!saved || typeof saved !== 'object') return def
    if (typeof saved.notifyOnlyWhenBlurred === 'boolean') def.notifyOnlyWhenBlurred = saved.notifyOnlyWhenBlurred
    const idx = readAudioIndex()
    if (saved.taskEnd && typeof saved.taskEnd === 'object') {
      def.taskEnd = { ...def.taskEnd, ...saved.taskEnd }
      def.taskEnd.sel = normalizeEventSel(def.taskEnd.sel, idx.fragments, idx.groups)
    }
    if (saved.subagent && typeof saved.subagent === 'object') def.subagent = { mute: saved.subagent.mute !== false }
    if (saved.wait && typeof saved.wait === 'object') def.wait = { charClose: Boolean(saved.wait.charClose) }
    if (saved.alert && typeof saved.alert === 'object') def.alert = { ...def.alert, ...saved.alert, systemNotify: saved.alert.systemNotify === true }
    if (saved.budget && typeof saved.budget === 'object') def.budget = { ...def.budget, ...saved.budget, systemNotify: saved.budget.systemNotify === true }
    if (def.taskEnd) def.taskEnd.systemNotify = saved.taskEnd && saved.taskEnd.systemNotify === true
    if (saved.turnCost && typeof saved.turnCost === 'object') def.turnCost = { ...def.turnCost, ...saved.turnCost }
    if (saved.events && typeof saved.events === 'object') {
      for (const k of Object.keys(def.events)) {
        if (saved.events[k] && typeof saved.events[k] === 'object') {
          def.events[k] = { ...def.events[k], ...saved.events[k] }
          if (typeof def.events[k].systemNotify !== 'boolean') def.events[k].systemNotify = false
          if (typeof def.events[k].sel === 'string') {
            def.events[k].sel = normalizeEventSel(def.events[k].sel, idx.fragments, idx.groups)
          }
        }
      }
      if (def.events.turnCost) {
        delete def.events.turnCost.autoClose
        delete def.events.turnCost.ttlSec
      }
    }
    return def
  }

  function writeUsageSettings(patch = {}) {
    const cur = readUsageSettings()
    const p = patch && typeof patch === 'object' ? patch : {}
    if (typeof p.notifyOnlyWhenBlurred === 'boolean') cur.notifyOnlyWhenBlurred = p.notifyOnlyWhenBlurred
    if (p.taskEnd && typeof p.taskEnd === 'object') {
      cur.taskEnd = {
        ...cur.taskEnd,
        ...p.taskEnd,
        systemNotify: typeof p.taskEnd.systemNotify === 'boolean' ? p.taskEnd.systemNotify : Boolean(cur.taskEnd.systemNotify),
      }
    }
    if (p.subagent && typeof p.subagent === 'object') cur.subagent = { mute: p.subagent.mute !== false }
    if (p.wait && typeof p.wait === 'object') cur.wait = { ...cur.wait, ...p.wait }
    if (p.alert && typeof p.alert === 'object') {
      cur.alert = {
        ...cur.alert,
        ...p.alert,
        systemNotify: typeof p.alert.systemNotify === 'boolean' ? p.alert.systemNotify : Boolean(cur.alert.systemNotify),
      }
    }
    if (p.budget && typeof p.budget === 'object') {
      cur.budget = {
        ...cur.budget,
        ...p.budget,
        systemNotify: typeof p.budget.systemNotify === 'boolean' ? p.budget.systemNotify : Boolean(cur.budget.systemNotify),
      }
    }
    if (p.turnCost && typeof p.turnCost === 'object') cur.turnCost = { ...cur.turnCost, ...p.turnCost }
    if (p.events && typeof p.events === 'object') {
      for (const k of Object.keys(p.events)) {
        if (p.events[k] && typeof p.events[k] === 'object') {
          cur.events[k] = { ...(cur.events[k] || {}), ...p.events[k] }
          if (typeof cur.events[k].systemNotify !== 'boolean') cur.events[k].systemNotify = false
        }
      }
      if (cur.events.turnCost) {
        delete cur.events.turnCost.autoClose
        delete cur.events.turnCost.ttlSec
      }
    }
    if (p.resetEvents === true) {
      const fresh = defaultUsageSettings()
      cur.events = fresh.events
      cur.wait = fresh.wait
      cur.taskEnd = fresh.taskEnd
      cur.subagent = fresh.subagent
    }
    const audioIdx = readAudioIndex()
    if (cur.taskEnd && typeof cur.taskEnd.sel === 'string') {
      cur.taskEnd.sel = normalizeEventSel(cur.taskEnd.sel, audioIdx.fragments, audioIdx.groups)
    }
    if (cur.events && typeof cur.events === 'object') {
      for (const k of Object.keys(cur.events)) {
        if (cur.events[k] && typeof cur.events[k].sel === 'string') {
          cur.events[k].sel = normalizeEventSel(cur.events[k].sel, audioIdx.fragments, audioIdx.groups)
        }
      }
    }
    writeJsonAtomic(usageSettingsPath, cur)
    return { ok: true, settings: cur }
  }

  function audioFragmentsPayload() {
    const index = readAudioIndex()
    const presets = Object.keys(PRESET_FRAGMENTS).map((k) => ({
      id: k,
      name: PRESET_FRAGMENTS[k].name,
      preset: true,
    }))
    const custom = index.fragments.map((f) => ({
      id: f.id,
      name: String(f.name || f.id),
      preset: false,
      createdAt: f.createdAt || null,
    }))
    return presets.concat(custom)
  }

  function audioGroupsPayload() {
    const index = readAudioIndex()
    const customs = index.groups.map((g) => ({
      id: g.id,
      name: String(g.name || g.id),
      press: typeof g.press === 'string' ? g.press : null,
      release: typeof g.release === 'string' ? g.release : null,
      preset: false,
      pinned: Boolean(g.pinnedAt && g.pinnedAt > 0),
      pinnedAt: g.pinnedAt || null,
      createdAt: g.createdAt || 0,
    }))
    const pinned = customs.filter((g) => g.pinned).sort((a, b) => b.pinnedAt - a.pinnedAt)
    const unpinned = customs.filter((g) => !g.pinned).sort((a, b) => b.createdAt - a.createdAt)
    const presets = PRESET_ORDER.map((id) => ({
      ...PRESET_GROUPS[id],
      pinned: false,
      pinnedAt: null,
      createdAt: 0,
    }))
    return pinned.concat(presets, unpinned)
  }

  function loadAudioFragmentBytes(fragId) {
    const id = String(fragId || '').trim()
    if (!VALID_ID_RE.test(id)) return null
    const preset = PRESET_FRAGMENTS[id]
    if (preset) {
      const p = resolveMediaFile(preset.media)
      if (!p) return null
      try {
        return { bytes: fs.readFileSync(p), mime: preset.mime }
      } catch {
        return null
      }
    }
    for (const ext of ['wav', 'mp3', 'ogg']) {
      const p = resolveSafeMediaFile(audioDir, id, ext, ['wav', 'mp3', 'ogg'])
      if (!p) continue
      try {
        if (fs.existsSync(p)) return { bytes: fs.readFileSync(p), mime: MIME_BY_EXT[`.${ext}`] || 'audio/wav' }
      } catch {}
    }
    return null
  }

  function readBubbleImgIndex() {
    const parsed = readJsonSafe(bubbleImgIndexPath, null)
    return {
      version: 1,
      images: Array.isArray(parsed?.images) ? parsed.images : [],
    }
  }

  function writeBubbleImgIndex(index) {
    fs.mkdirSync(bubbleImgDir, { recursive: true })
    writeJsonAtomic(bubbleImgIndexPath, index)
  }

  function bubbleImgPayload() {
    const index = readBubbleImgIndex()
    const seen = new Set(index.images.map((im) => im.id))
    const builtins = DEFAULT_BUBBLE_IMGS
      .filter((d) => !seen.has(d.id))
      .map((d) => ({
        id: d.id,
        name: d.name,
        format: d.format,
        url: `/xiaojiang/bubble-img.png?id=${encodeURIComponent(d.id)}`,
        createdAt: null,
        builtin: true,
      }))
    const custom = index.images
      .filter((im) => im && !REMOVED_BUBBLE_IMG_IDS.has(im.id))
      .slice()
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .map((im) => ({
        id: im.id,
        name: String(im.name || im.id),
        format: im.format === 'gif' ? 'gif' : (im.format === 'webp' ? 'webp' : 'png'),
        url: `/xiaojiang/bubble-img.png?id=${encodeURIComponent(im.id)}`,
        createdAt: im.createdAt || null,
      }))
    return { ok: true, images: builtins.concat(custom) }
  }

  function registerSecret(val) {
    const s = String(val ?? '')
    if (s.length >= 6) registeredSecrets.add(s)
  }

  function redactSecrets(text) {
    let out = String(text ?? '')
    for (const s of registeredSecrets) {
      if (out.includes(s)) out = out.split(s).join('[REDACTED]')
    }
    for (const [k, v] of Object.entries(env || process.env)) {
      if (/(API_KEY|TOKEN|SECRET|PASSWORD|CSRF)/i.test(k) && typeof v === 'string' && v.length >= 6) {
        if (out.includes(v)) out = out.split(v).join('[REDACTED]')
      }
    }
    out = out.replace(/sk-[A-Za-z0-9_-]{12,}/g, 'sk-[REDACTED]')
    out = out.replace(/(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1[REDACTED]')
    out = out.replace(/([?&](?:token|access_token|api_key)=)[A-Za-z0-9._~%-]{6,}/gi, '$1[REDACTED]')
    out = out.replace(/(x-codeium-csrf-token["']?\s*[:=]\s*["']?)[A-Za-z0-9._-]{6,}/gi, '$1[REDACTED]')
    return out
  }

  async function readRequestJson(body) {
    if (!body) return {}
    if (typeof body === 'object' && !Buffer.isBuffer(body)) return body
    try {
      return JSON.parse(String(body))
    } catch {
      return {}
    }
  }

  let lastClickForceRefreshAt = 0

  async function getAntigravityQuota(opts = {}) {
    return fetchAntigravityQuota({ ...opts, dataDir, ...(options.quotaFetchImpl ? { fetchImpl: options.quotaFetchImpl } : {}) })
  }

  async function invokeRoute({ method = 'GET', url = '/xiaojiang/balance.json', body = '', source = 'http' } = {}) {
    const skipOverlayPush = source === 'overlay-bridge'
    let parsed
    try {
      parsed = new URL(String(url || ''), 'http://127.0.0.1')
    } catch {
      return jsonReply({ ok: false, error: 'Invalid route URL' }, 400)
    }

    const pathname = parsed.pathname
    if (!pathname.startsWith('/xiaojiang/')) {
      return jsonReply({ ok: false, error: 'Route outside /xiaojiang/' }, 404)
    }

    const upperMethod = String(method || 'GET').toUpperCase()

    try {
      if (pathname === '/xiaojiang/balance.json') {
        const trigger = parsed.searchParams.get('trigger') || ''
        const rendererSynced = parsed.searchParams.get('rendererSynced') === '1'
        const reqForceRefresh = parsed.searchParams.get('forceRefresh') === '1' || trigger === 'click'
        const force = parsed.searchParams.get('refresh') === '1' || parsed.searchParams.get('force') === '1' || reqForceRefresh
        const { tokenUnit } = readPrefs()
        const overlaySettings = readOverlaySettings({ dataDir })
        const clickRefreshCooldownSec = normalizeClickRefreshCooldownSec(overlaySettings.clickRefreshCooldownSec)
        let agQuotaForce = force
        let agQuotaForceRefresh = parsed.searchParams.get('forceRefresh') === '1'
        let clickRefresh = null
        if (trigger === 'click') {
          const nowMs = Date.now()
          const cooldownMs = clickRefreshCooldownSec * 1000
          if (rendererSynced) {
            lastClickForceRefreshAt = nowMs
            agQuotaForce = false
            agQuotaForceRefresh = false
            clickRefresh = { triggered: true, cooledDown: false, via: 'renderer', cooldownSec: clickRefreshCooldownSec, remainingMs: 0 }
          } else if (cooldownMs > 0 && lastClickForceRefreshAt > 0 && nowMs - lastClickForceRefreshAt < cooldownMs) {
            const remainingMs = Math.max(0, cooldownMs - (nowMs - lastClickForceRefreshAt))
            agQuotaForce = false
            agQuotaForceRefresh = false
            clickRefresh = { triggered: false, cooledDown: true, via: 'cache', cooldownSec: clickRefreshCooldownSec, remainingMs }
          } else {
            lastClickForceRefreshAt = nowMs
            agQuotaForce = true
            agQuotaForceRefresh = true
            clickRefresh = { triggered: true, cooledDown: false, via: 'ls', cooldownSec: clickRefreshCooldownSec, remainingMs: 0 }
          }
        }
        const [agQuota, tokenUsage] = await Promise.all([
          getAntigravityQuota({ force: agQuotaForce, forceRefresh: agQuotaForceRefresh }),
          Promise.resolve(getTodayTokenUsage({ force: trigger === 'click' ? Boolean(clickRefresh?.triggered) : force, unit: tokenUnit, appDataDir })),
        ])
        const h5Pct = agQuota?.ok ? (agQuota.gemini?.h5?.remainingPct ?? null) : null
        const wkPct = agQuota?.ok ? (agQuota.gemini?.weekly?.remainingPct ?? null) : null
        const pilotDispatch = await getPilotDispatchStatus()
        return jsonReply({
          ok: true,
          mode: 'antigravity',
          version: PLUGIN_VERSION,
          versionLabel: VERSION_LABEL,
          selectedRole: pilotDispatch.selectedRole,
          pilotDispatch,
          tokenUnit,
          linkedSkinAutoSwitch: overlaySettings.linkedSkinAutoSwitch !== false,
          modelHairpin: overlaySettings.modelHairpin !== false,
          debugMode: overlaySettings.debugMode === true,
          clickRefreshCooldownSec,
          ...(clickRefresh ? { clickRefresh } : {}),
          primaryTitle: agQuota?.display?.title || 'Gemini 5小时 / 本周额度',
          totalBalance: h5Pct,
          bonusBalance: wkPct,
          rechargeBalance: h5Pct,
          currency: '%',
          todayTokens: tokenUsage.todayTokens,
          todayTokensFormatted: tokenUsage.todayFormatted,
          todayTokensZh: tokenUsage.todayFormattedZh,
          todayTokensEn: tokenUsage.todayFormattedEn,
          byModel: tokenUsage.byModel,
          todayUsage: tokenUsage.todayTokens,
          todayUsageLabel: '今日已用',
          antigravityQuota: agQuota,
          stale: Boolean(agQuota?.stale),
          isPeak: false,
          peakNextChangeAt: null,
          peakHolidays: [],
        })
      }

      if (upperMethod === 'GET' && pathname === '/xiaojiang/widget-core.js') {
        embeddedWidgetScriptCache = buildEmbeddedXiaojiangScript()
        return {
          status: 200,
          headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' },
          isBinary: false,
          bodyText: embeddedWidgetScriptCache,
          bodyBase64: '',
        }
      }

      if (upperMethod === 'GET' && pathname === '/xiaojiang/skin-prompt-presets.json') {
        const presetPath = path.join(PLUGIN_ROOT, 'assets', 'skin-prompt-presets.json')
        const presets = readJsonSafe(presetPath, null)
        if (!presets) return jsonReply({ ok: false, error: 'presets_not_found' }, 404)
        return jsonReply({ ok: true, presets })
      }

      if (pathname === '/xiaojiang/pilot-status.json') {
        return jsonReply(await getPilotDispatchStatus())
      }

      if (pathname === '/xiaojiang/active-model.json') {
        const cid = parsed.searchParams.get('cid') || ''
        return jsonReply(readConversationActiveModel({ cid, appDataDir }))
      }

      if (pathname === '/xiaojiang/roles.json') {
        if (upperMethod === 'POST' || upperMethod === 'PUT') {
          const input = await readRequestJson(body)
          const name = String(input.name || '').trim().slice(0, 20) || '新角色'
          const image = String(input.image || '')
          const m = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(image)
          if (!m) return jsonReply({ ok: false, error: 'invalid image data' }, 400)
          const buf = Buffer.from(m[2], 'base64')
          if (buf.length < 8 || buf.length > 20 * 1024 * 1024) {
            return jsonReply({ ok: false, error: 'image too large' }, 400)
          }
          const declared = input.format === 'gif' ? 'gif' : (input.format === 'apng' ? 'apng' : (input.format === 'webp' ? 'webp' : null))
          const fmt = declared || (m[1] === 'gif' ? 'gif' : (m[1] === 'webp' ? 'webp' : 'png'))
          const id = `role_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
          const ext = fmt === 'gif' ? 'gif' : (fmt === 'webp' ? 'webp' : 'png')
          fs.mkdirSync(rolesDir, { recursive: true })
          const safeRolePath = resolveSafeMediaFile(rolesDir, id, ext, ['webp', 'png', 'gif'])
          if (!safeRolePath) return jsonReply({ ok: false, error: 'invalid role id' }, 400)
          fs.writeFileSync(safeRolePath, buf)
          const index = readRolesIndex()
          index.roles.push({ id, name, format: fmt, pinnedAt: null, createdAt: Date.now(), ...normalizeRoleExtras(input) })
          writeRolesIndex(index)
          const rp = rolesPayload()
          await notifyStateChange('roles', rp, { skipOverlayPush })
          return jsonReply(rp)
        }
        return jsonReply(rolesPayload())
      }

      if (pathname === '/xiaojiang/role-select.json' && (upperMethod === 'POST' || upperMethod === 'PUT')) {
        const input = await readRequestJson(body)
        const id = String(input.id ?? input.roleId ?? '').trim()
        if (!id || (id !== 'default' && !VALID_ID_RE.test(id))) {
          return jsonReply({ ok: false, error: 'invalid role id' }, 400)
        }
        if (id !== 'default') {
          const index = readRolesIndex()
          const role = index.roles.find((r) => r && r.id === id)
          if (!role || !roleImageFilePath(id, role.format)) {
            return jsonReply({ ok: false, error: 'role not found' }, 404)
          }
        }
        writePrefs({ selectedRole: id })
        await notifyStateChange('role', { selectedRole: id }, { skipOverlayPush })
        return jsonReply({ ok: true, selectedRole: id })
      }

      if (pathname === '/xiaojiang/role-pin.json' && (upperMethod === 'POST' || upperMethod === 'PUT')) {
        const input = await readRequestJson(body)
        const id = String(input.id || '').trim()
        if (!VALID_ID_RE.test(id)) return jsonReply({ ok: false, error: 'invalid role id' }, 400)
        const index = readRolesIndex()
        const role = index.roles.find((r) => r && r.id === id)
        if (!role) return jsonReply({ ok: false, error: 'role not found' }, 404)
        role.pinnedAt = input.pinned === true ? Date.now() : null
        writeRolesIndex(index)
        const rp = rolesPayload()
        await notifyStateChange('roles', rp, { skipOverlayPush })
        return jsonReply(rp)
      }

      if (pathname === '/xiaojiang/role-delete.json' && (upperMethod === 'POST' || upperMethod === 'PUT' || upperMethod === 'DELETE')) {
        const input = await readRequestJson(body)
        const id = String(input.id || '').trim()
        if (id === 'default' || BUNDLED_SKIN_IDS.has(id)) return jsonReply({ ok: false, error: 'cannot delete bundled role' }, 400)
        if (!VALID_ID_RE.test(id)) return jsonReply({ ok: false, error: 'invalid role id' }, 400)
        const index = readRolesIndex()
        const role = index.roles.find((r) => r && r.id === id)
        if (!role) return jsonReply({ ok: false, error: 'role not found' }, 404)
        const imgPath = roleImageFilePath(id, role.format)
        index.roles = index.roles.filter((r) => r && r.id !== id)
        writeRolesIndex(index)
        if (imgPath) {
          try { fs.unlinkSync(imgPath) } catch {}
        }
        if (readPrefs().selectedRole === id) {
          writePrefs({ selectedRole: 'default' })
        }
        const rp = rolesPayload()
        await notifyStateChange('roles', rp, { skipOverlayPush })
        return jsonReply(rp)
      }

      if (pathname === '/xiaojiang/cat-overlay.webp' || pathname === '/xiaojiang/cat-overlay.png') {
        const p = resolveCatOverlayFile()
        if (!p) return textReply('cat overlay unavailable', 404)
        return binaryReply(fs.readFileSync(p), mimeForFile(p, 'image/webp'))
      }

      if (pathname === '/xiaojiang/cat-back.webp' || pathname === '/xiaojiang/cat-back.png') {
        const p = resolveCatBackFile()
        if (!p) return textReply('cat back unavailable', 404)
        return binaryReply(fs.readFileSync(p), mimeForFile(p, 'image/webp'))
      }

      if (pathname === '/xiaojiang/cat-front.webp' || pathname === '/xiaojiang/cat-front.png') {
        const p = resolveCatFrontFile()
        if (!p) return textReply('cat front unavailable', 404)
        return binaryReply(fs.readFileSync(p), mimeForFile(p, 'image/webp'))
      }

      if (pathname === '/xiaojiang/image.png' || pathname === '/xiaojiang/image.webp') {
        const frame = resolveExpressionFrame(parsed.searchParams.get('frame'))
        const p = resolveFrameSkinFile(frame, dataDir, 'default')
        if (!p) return textReply('image unavailable', 404)
        return binaryReply(fs.readFileSync(p), mimeForFile(p, 'image/webp'))
      }

      if (pathname === '/xiaojiang/role-image.png' || pathname === '/xiaojiang/role-image.webp') {
        const id = String(parsed.searchParams.get('id') || '').trim()
        const frame = parsed.searchParams.get('frame')
        if (id === 'default') {
          const p = resolveFrameSkinFile(frame, dataDir, 'default')
          if (!p) return textReply('role image unavailable', 404)
          return binaryReply(fs.readFileSync(p), mimeForFile(p, 'image/webp'))
        }
        if (!VALID_ID_RE.test(id)) return textReply('role image unavailable', 404)
        const index = readRolesIndex()
        const role = index.roles.find((r) => r && r.id === id)
        const framePath = resolveFrameSkinFile(frame, dataDir, id)
        const imgPath = framePath || roleImageFilePath(id, role?.format)
        if (!imgPath) return textReply('role image unavailable', 404)
        return binaryReply(fs.readFileSync(imgPath), mimeForFile(imgPath, 'image/webp'))
      }

      if (pathname === '/xiaojiang/heterochromia-masks.png') {
        const p = path.join(PLUGIN_ROOT, 'assets', 'heterochromia-eye-masks.png')
        if (!fs.existsSync(p)) return textReply('masks unavailable', 404)
        return binaryReply(fs.readFileSync(p), 'image/png')
      }

      if (pathname === '/xiaojiang/role-config.json' && (upperMethod === 'POST' || upperMethod === 'PUT')) {
        const input = await readRequestJson(body)
        const id = typeof input.id === 'string' ? input.id.trim() : ''
        if (!VALID_ID_RE.test(id)) return jsonReply({ ok: false, error: 'invalid role id' }, 400)
        const index = readRolesIndex()
        const role = index.roles.find((r) => r && r.id === id)
        if (!role) return jsonReply({ ok: false, error: 'role not found' }, 404)
        const merged = {
          ...role,
          ...input,
          collisionBox: input.collisionBox && typeof input.collisionBox === 'object'
            ? { ...(role.collisionBox || {}), ...input.collisionBox }
            : role.collisionBox,
          qBounce: input.qBounce && typeof input.qBounce === 'object'
            ? { ...(role.qBounce || {}), ...input.qBounce }
            : role.qBounce,
          eyeColors: input.eyeColors && typeof input.eyeColors === 'object'
            ? { ...(role.eyeColors || {}), ...input.eyeColors }
            : role.eyeColors,
        }
        Object.assign(role, normalizeRoleExtras(merged))
        writeRolesIndex(index)
        const rp = rolesPayload()
        await notifyStateChange('roles', rp, { skipOverlayPush })
        return jsonReply(rp)
      }

      if (pathname === '/xiaojiang/size.json') {
        if (upperMethod === 'PUT' || upperMethod === 'POST') {
          const input = await readRequestJson(body)
          if (typeof input.scale !== 'number' || !Number.isFinite(input.scale)) {
            return jsonReply({ ok: false, error: 'missing scale' }, 400)
          }
          const saved = writeSizeConfig(input)
          await notifyStateChange('size', saved, { skipOverlayPush })
          return jsonReply(saved)
        }
        return jsonReply({
          ok: true,
          ...readSizeConfig(),
          version: PLUGIN_VERSION,
          versionLabel: VERSION_LABEL,
        })
      }

      if (pathname === '/xiaojiang/bubble.json') {
        if (upperMethod === 'POST' || upperMethod === 'PUT') {
          const input = await readRequestJson(body)
          if (!input || typeof input !== 'object' || !Array.isArray(input.items) || !Array.isArray(input.lib)) {
            return jsonReply({ ok: false, error: 'invalid bubble config' }, 400)
          }
          const ed = input.editor && typeof input.editor === 'object' ? input.editor : {}
          const cfg = {
            v: 1,
            items: itemsSanitizeFrames(input.items),
            lib: input.lib,
            tapAdvance: input.tapAdvance === true,
            editor: {
              offsetX: clampNum(ed.offsetX, -400, 400, 0),
              offsetY: clampNum(ed.offsetY, -400, 400, 0),
              scale: clampNum(ed.scale, 0.4, 2.5, 1),
            },
          }
          if (Array.isArray(input.frames)) {
            const fr = framesSanitize(input.frames, input.defaultFrameId)
            cfg.frames = fr.frames
            cfg.defaultFrameId = fr.defaultFrameId
          }
          writeJsonAtomic(bubblePath, cfg)
          await notifyStateChange('bubble', cfg, { skipOverlayPush })
          return jsonReply({ ok: true, config: cfg })
        }
        return jsonReply({ ok: true, config: readBubbleConfig() })
      }

      if (pathname === '/xiaojiang/audio.json') {
        if (upperMethod === 'POST' || upperMethod === 'PUT') {
          const input = await readRequestJson(body)
          const action = String(input.action || '')
          const index = readAudioIndex()
          if (action === 'upload-fragment') {
            const name = String(input.name || '').trim().slice(0, 40) || '未命名音频'
            const m = /^data:audio\/wav;base64,([A-Za-z0-9+/=]+)$/.exec(String(input.audio || ''))
            if (!m) return jsonReply({ ok: false, error: 'invalid wav data' }, 400)
            const buf = Buffer.from(m[1], 'base64')
            if (buf.length < 44 || buf.length > 8 * 1024 * 1024) {
              return jsonReply({ ok: false, error: 'audio too large' }, 400)
            }
            const id = `audio_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
            fs.mkdirSync(audioDir, { recursive: true })
            fs.writeFileSync(path.join(audioDir, `${id}.wav`), buf)
            index.fragments.push({ id, name, createdAt: Date.now() })
            writeAudioIndex(index)
            const out = { ok: true, id, fragments: audioFragmentsPayload() }
            await notifyStateChange('audio', out, { skipOverlayPush })
            return jsonReply(out)
          }
          if (action === 'save-group') {
            const id = String(input.id || '')
            const name = String(input.name || '').trim().slice(0, 20) || '未命名音效组'
            const press = String(input.press ?? '')
            const release = String(input.release ?? '')
            const validIds = new Set(audioFragmentsPayload().map((f) => f.id))
            const validPress = press === '' ? '' : (validIds.has(press) ? press : PRESET_GROUPS['00'].press)
            const validRelease = release === '' ? '' : (validIds.has(release) ? release : PRESET_GROUPS['00'].release)
            const existing = id ? index.groups.find((g) => g.id === id) : null
            if (existing) {
              existing.name = name
              existing.press = validPress
              existing.release = validRelease
            } else {
              const gid = `group_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
              index.groups.push({ id: gid, name, press: validPress, release: validRelease, pinnedAt: null, createdAt: Date.now() })
            }
            writeAudioIndex(index)
            const out = { ok: true, groups: audioGroupsPayload() }
            await notifyStateChange('audio', out, { skipOverlayPush })
            return jsonReply(out)
          }
          if (action === 'delete-group') {
            const id = String(input.id || '').trim()
            if (Object.prototype.hasOwnProperty.call(PRESET_GROUPS, id)) {
              return jsonReply({ ok: false, error: 'cannot delete preset group' }, 400)
            }
            if (!VALID_ID_RE.test(id)) return jsonReply({ ok: false, error: 'invalid group id' }, 400)
            index.groups = index.groups.filter((g) => g.id !== id)
            writeAudioIndex(index)
            const out = { ok: true, groups: audioGroupsPayload() }
            await notifyStateChange('audio', out, { skipOverlayPush })
            return jsonReply(out)
          }
          if (action === 'delete-fragment') {
            const id = String(input.id || '').trim()
            if (Object.prototype.hasOwnProperty.call(PRESET_FRAGMENTS, id)) {
              return jsonReply({ ok: false, error: 'cannot delete preset fragment' }, 400)
            }
            if (!VALID_ID_RE.test(id)) return jsonReply({ ok: false, error: 'invalid fragment id' }, 400)
            index.fragments = index.fragments.filter((f) => f.id !== id)
            writeAudioIndex(index)
            for (const ext of ['wav', 'mp3', 'ogg']) {
              const p = resolveSafeMediaFile(audioDir, id, ext, ['wav', 'mp3', 'ogg'])
              if (p && fs.existsSync(p)) { try { fs.unlinkSync(p) } catch {} }
            }
            const out = { ok: true, fragments: audioFragmentsPayload(), groups: audioGroupsPayload() }
            await notifyStateChange('audio', out, { skipOverlayPush })
            return jsonReply(out)
          }
          if (action === 'pin-group') {
            const id = String(input.id || '')
            const g = index.groups.find((x) => x.id === id)
            if (!g) return jsonReply({ ok: false, error: 'group not found' }, 404)
            g.pinnedAt = input.pinned === true ? Date.now() : null
            writeAudioIndex(index)
            const out = { ok: true, groups: audioGroupsPayload() }
            await notifyStateChange('audio', out, { skipOverlayPush })
            return jsonReply(out)
          }
          return jsonReply({ ok: false, error: 'unknown action' }, 400)
        }
        return jsonReply({
          ok: true,
          groups: audioGroupsPayload(),
          fragments: audioFragmentsPayload(),
        })
      }

      if (pathname === '/xiaojiang/audio-file' || pathname === '/xiaojiang/audio-fragment' || pathname === '/xiaojiang/audio-fragment.wav') {
        const id = String(parsed.searchParams.get('id') || '').trim()
        const loaded = loadAudioFragmentBytes(id)
        if (!loaded) return textReply('audio fragment unavailable', 404)
        return binaryReply(loaded.bytes, loaded.mime)
      }

      if (pathname === '/xiaojiang/sound/press.mp3' || pathname === '/xiaojiang/sound/release.mp3') {
        const slot = pathname.endsWith('release.mp3') ? 'release' : 'press'
        const customGroups = readAudioIndex().groups
        const setName = normalizeSoundSetId(parsed.searchParams.get('set') || '00', customGroups)
        const presetGrp = PRESET_GROUPS[setName]
        if (presetGrp) {
          const fragId = typeof presetGrp[slot] === 'string' ? presetGrp[slot] : ''
          if (fragId === '') {
            return { status: 204, headers: { 'cache-control': 'no-store' }, isBinary: false, bodyText: '', bodyBase64: '' }
          }
          const loaded = loadAudioFragmentBytes(fragId)
          if (!loaded) return textReply('sound unavailable', 404)
          return binaryReply(loaded.bytes, loaded.mime)
        }
        const grp = customGroups.find((g) => g.id === setName)
        if (grp) {
          const fragId = typeof grp[slot] === 'string' ? grp[slot] : ''
          if (fragId === '') {
            return { status: 204, headers: { 'cache-control': 'no-store' }, isBinary: false, bodyText: '', bodyBase64: '' }
          }
          const loaded = loadAudioFragmentBytes(fragId)
          if (loaded) return binaryReply(loaded.bytes, loaded.mime)
        }
        const fallback = loadAudioFragmentBytes(PRESET_GROUPS['00'][slot])
        if (!fallback) return textReply('sound unavailable', 404)
        return binaryReply(fallback.bytes, fallback.mime)
      }

      if (pathname === '/xiaojiang/bubble-imgs.json') {
        return jsonReply(bubbleImgPayload())
      }

      if (pathname === '/xiaojiang/bubble-img-upload.json' && (upperMethod === 'POST' || upperMethod === 'PUT')) {
        const input = await readRequestJson(body)
        const action = String(input.action || '')
        const index = readBubbleImgIndex()
        if (action === 'upload') {
          const name = String(input.name || '').trim().slice(0, 40) || ''
          const m = /^data:image\/(png|gif|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(input.data || '').trim())
          if (!m) return jsonReply({ ok: false, error: 'invalid image data' }, 400)
          const format = m[1] === 'gif' ? 'gif' : (m[1] === 'webp' ? 'webp' : 'png')
          const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64')
          if (buf.length < 64 || buf.length > 8 * 1024 * 1024) {
            return jsonReply({ ok: false, error: 'image too large' }, 400)
          }
          const id = `bimg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
          const safePath = resolveSafeMediaFile(bubbleImgDir, id, format, ['webp', 'png', 'gif'])
          if (!safePath) return jsonReply({ ok: false, error: 'invalid image id' }, 400)
          fs.mkdirSync(bubbleImgDir, { recursive: true })
          fs.writeFileSync(safePath, buf)
          index.images.push({ id, name, format, createdAt: Date.now() })
          writeBubbleImgIndex(index)
          return jsonReply(bubbleImgPayload())
        }
        if (action === 'delete') {
          const id = String(input.id || '').trim()
          if (!VALID_ID_RE.test(id)) return jsonReply({ ok: false, error: 'invalid image id' }, 400)
          const img = index.images.find((x) => x.id === id)
          if (!img) return jsonReply({ ok: false, error: 'image not found' }, 404)
          index.images = index.images.filter((x) => x.id !== id)
          writeBubbleImgIndex(index)
          const ext = ['webp', 'png', 'gif'].includes(img.format) ? img.format : 'png'
          const safePath = resolveSafeMediaFile(bubbleImgDir, id, ext, ['webp', 'png', 'gif'])
          if (safePath && fs.existsSync(safePath)) { try { fs.unlinkSync(safePath) } catch {} }
          return jsonReply(bubbleImgPayload())
        }
        return jsonReply({ ok: false, error: 'unknown action' }, 400)
      }

      if (pathname === '/xiaojiang/bubble-img' || pathname === '/xiaojiang/bubble-img.png') {
        const id = String(parsed.searchParams.get('id') || '').trim()
        if (!VALID_ID_RE.test(id) || REMOVED_BUBBLE_IMG_IDS.has(id)) return textReply('bubble image unavailable', 404)
        const index = readBubbleImgIndex()
        const custom = index.images.find((x) => x.id === id)
        if (custom) {
          const ext = ['webp', 'png', 'gif'].includes(custom.format) ? custom.format : 'png'
          const p = resolveSafeMediaFile(bubbleImgDir, id, ext, ['webp', 'png', 'gif'])
          if (p && fs.existsSync(p)) {
            return binaryReply(fs.readFileSync(p), mimeForFile(p, 'image/png'))
          }
        }
        return textReply('bubble image unavailable', 404)
      }

      if (pathname === '/xiaojiang/about.json') {
        const { tokenUnit } = readPrefs()
        const tokenUsage = getTodayTokenUsage({ unit: tokenUnit, appDataDir })
        const quota = await getAntigravityQuota({ force: false }).catch(() => null)
        const trackedFiles = [
          ['偏好设置', prefsPath],
          ['外观/设置', sizePath],
          ['泡泡配置', bubblePath],
          ['音效/提示设置', usageSettingsPath],
          ['角色索引', rolesIndexPath],
        ].map(([label, p]) => {
          const exists = fs.existsSync(p)
          let bytes = null
          let mtime = null
          if (exists) {
            try {
              const st = fs.statSync(p)
              bytes = st.size
              mtime = st.mtimeMs
            } catch {}
          }
          return { label, found: exists, path: maskPath(p, dataDir), bytes, mtime }
        })
        return jsonReply({
          ok: true,
          version: PLUGIN_VERSION,
          versionLabel: VERSION_LABEL,
          mode: 'antigravity',
          tokenUnit,
          dataDir: maskPath(dataDir, dataDir),
          pluginRoot: maskPath(PLUGIN_ROOT, dataDir),
          selectedRole: getSelectedRole(),
          tokenUsage: {
            date: tokenUsage.date,
            todayTokens: tokenUsage.todayTokens,
            todayFormatted: tokenUsage.todayFormatted,
            todayFormattedZh: tokenUsage.todayFormattedZh,
            todayFormattedEn: tokenUsage.todayFormattedEn,
            turns: tokenUsage.turns,
          },
          quotaStatus: quota ? { ok: Boolean(quota.ok), source: quota.source, stale: Boolean(quota.stale) } : null,
          files: trackedFiles,
        })
      }

      if (pathname === '/xiaojiang/usage-settings.json') {
        if (upperMethod === 'PUT' || upperMethod === 'POST') {
          const input = await readRequestJson(body)
          const saved = writeUsageSettings(input)
          await notifyStateChange('usage-settings', saved.settings, { skipOverlayPush })
          return jsonReply({ ...saved, notificationPermission })
        }
        return jsonReply({ ok: true, settings: readUsageSettings(), notificationPermission })
      }

      if (pathname === '/xiaojiang/notify-status.json') {
        if (upperMethod === 'POST' || upperMethod === 'PUT') {
          const input = await readRequestJson(body)
          const rawPerm = String(input?.permission || '').trim()
          if (!ALLOWED_NOTIFY_PERMS.has(rawPerm)) {
            return jsonReply({ ok: false, error: 'invalid notification permission' }, 400)
          }
          notificationPermission = rawPerm
          await notifyStateChange('notify-status', { permission: notificationPermission }, { skipOverlayPush: true })
          return jsonReply({ ok: true, notificationPermission, permission: notificationPermission })
        }
        return jsonReply({ ok: true, notificationPermission, permission: notificationPermission })
      }

      if (pathname === '/xiaojiang/agy-quota-push.json' && upperMethod === 'POST') {
        const payload = await readRequestJson(body)
        const saved = saveRendererQuotaSnapshot(payload, { dataDir })
        return jsonReply({ ok: true, antigravityQuota: saved })
      }

      if (pathname === '/xiaojiang/prefs.json') {
        if (upperMethod === 'PUT' || upperMethod === 'POST') {
          const patch = await readRequestJson(body)
          const next = writePrefs({
            ...(typeof patch.selectedRole === 'string' && VALID_ID_RE.test(patch.selectedRole.trim())
              ? { selectedRole: patch.selectedRole.trim() }
              : {}),
            ...(patch.tokenUnit === 'zh' || patch.tokenUnit === 'en'
              ? { tokenUnit: patch.tokenUnit }
              : {}),
          })
          await notifyStateChange('prefs', next, { skipOverlayPush })
          return jsonReply({ ok: true, ...next })
        }
        return jsonReply({ ok: true, ...readPrefs() })
      }

      if (pathname === '/xiaojiang/agy-config.json') {
        if (upperMethod === 'PUT' || upperMethod === 'POST') {
          const patch = await readRequestJson(body)
          if (patch.tokenUnit === 'zh' || patch.tokenUnit === 'en') {
            writePrefs({ tokenUnit: patch.tokenUnit })
          }
          const next = writeOverlaySettings(patch, { dataDir })
          const settings = { ...next, tokenUnit: readPrefs().tokenUnit }
          try { await overlayConfigChangeHandler?.(settings) } catch {}
          try { reconcileDesktopCompanion() } catch {}
          await notifyStateChange('agy-config', settings, { skipOverlayPush })
          return jsonReply({
            ok: true,
            settings,
            desktopStatus: desktopManager ? desktopManager.getStatus() : null,
            overlay: overlayStatusProvider ? overlayStatusProvider() : null,
          })
        }
        const settings = { ...readOverlaySettings({ dataDir }), tokenUnit: readPrefs().tokenUnit }
        return jsonReply({
          ok: true,
          settings,
          desktopStatus: desktopManager ? desktopManager.getStatus() : null,
          overlay: overlayStatusProvider ? overlayStatusProvider() : null,
        })
      }

      if (pathname === '/xiaojiang/desktop-config.json') {
        if (upperMethod === 'PUT' || upperMethod === 'POST') {
          const patch = await readRequestJson(body)
          const saved = writeDesktopConfig(patch)
          await notifyStateChange('desktop-config', saved, { skipOverlayPush: true })
          return jsonReply({ ok: true, desktop: saved, status: desktopManager ? desktopManager.getStatus() : null })
        }
        return jsonReply({ ok: true, desktop: readDesktopConfig(), status: desktopManager ? desktopManager.getStatus() : null })
      }

      if (pathname === '/xiaojiang/desktop-action.json' && (upperMethod === 'POST' || upperMethod === 'PUT')) {
        const input = await readRequestJson(body)
        const action = String(input.action || '').trim()
        if (action === 'open-panel') {
          if (typeof overlayOpenPanelHandler === 'function') {
            try {
              const res = await overlayOpenPanelHandler()
              if (res && typeof res === 'object') return jsonReply(res)
            } catch {}
          }
          return jsonReply({
            ok: false,
            action: 'open-panel',
            returnedToWindow: false,
            code: 'panel_unavailable',
            message: '未检测到 Antigravity 面板入口，可先点「回到窗口」后打开设置面板',
          })
        }
        if (action === 'enter' || action === 'return') {
          const desktopMode = action === 'enter'
          const preserveError = action === 'return' && input.preserveError === true
          const next = writeOverlaySettings({ desktopMode }, { dataDir })
          const settings = { ...next, tokenUnit: readPrefs().tokenUnit }
          try { await overlayConfigChangeHandler?.(settings) } catch {}
          await notifyStateChange('agy-config', settings, { skipOverlayPush })
          const statusSnap = desktopManager ? desktopManager.getStatus() : null
          if (reconcileTimer) { clearTimeout(reconcileTimer); reconcileTimer = null }
          const delayMs = action === 'return' && !preserveError ? 280 : 40
          reconcileTimer = setTimeout(() => {
            reconcileTimer = null
            try { reconcileDesktopCompanion({ preserveError }) } catch {}
          }, delayMs)
          if (reconcileTimer.unref) reconcileTimer.unref()
          return jsonReply({ ok: true, action, settings, desktopStatus: statusSnap })
        }
        if (action === 'reset-pos') {
          const saved = writeDesktopConfig({ x: null, y: null, widgetPos: null, scaleFactor: 1 })
          await notifyStateChange('desktop-config', saved, { skipOverlayPush })
          return jsonReply({ ok: true, action, desktop: saved })
        }
        return jsonReply({ ok: false, error: 'unknown desktop action' }, 400)
      }

      if (pathname === '/xiaojiang/rhythm-config.json') {
        if (upperMethod === 'PUT' || upperMethod === 'POST') {
          const patch = await readRequestJson(body)
          const saved = writeRhythmConfig(patch)
          if (!saved.audioBeat) {
            rhythmRuntimeStatus = { ...rhythmRuntimeStatus, state: 'stopped', bpm: 0, hasAudio: false, error: '', updatedAtMs: Date.now() }
          }
          try { reconcileDesktopCompanion() } catch {}
          await notifyStateChange('rhythm-config', saved, { skipOverlayPush })
          return jsonReply({ ok: true, rhythm: saved, status: { ...rhythmRuntimeStatus } })
        }
        return jsonReply({ ok: true, rhythm: readRhythmConfig(), status: { ...rhythmRuntimeStatus } })
      }

      if (pathname === '/xiaojiang/rhythm-status.json') {
        if (upperMethod === 'POST' || upperMethod === 'PUT') {
          const patch = await readRequestJson(body)
          const allowed = new Set(['stopped', 'starting', 'listening', 'detecting', 'active', 'error'])
          const prevKey = `${rhythmRuntimeStatus.state}:${Math.round(rhythmRuntimeStatus.bpm || 0)}:${rhythmRuntimeStatus.hasAudio ? 1 : 0}:${rhythmRuntimeStatus.error || ''}`
          const nextState = allowed.has(String(patch.state || '')) ? String(patch.state) : rhythmRuntimeStatus.state
          const nextBpm = Number.isFinite(Number(patch.bpm)) ? Math.max(0, Math.min(300, Number(patch.bpm))) : rhythmRuntimeStatus.bpm
          const nextHasAudio = patch.hasAudio !== undefined
            ? Boolean(patch.hasAudio)
            : (nextState === 'active' || nextState === 'detecting')
          const nextError = typeof patch.error === 'string' ? patch.error.slice(0, 120) : ''
          rhythmRuntimeStatus = {
            ...rhythmRuntimeStatus,
            state: nextState,
            bpm: Math.round(nextBpm * 10) / 10,
            hasAudio: nextHasAudio,
            error: nextError,
            updatedAtMs: Date.now(),
          }
          const nextKey = `${rhythmRuntimeStatus.state}:${Math.round(rhythmRuntimeStatus.bpm || 0)}:${rhythmRuntimeStatus.hasAudio ? 1 : 0}:${rhythmRuntimeStatus.error || ''}`
          if (nextKey !== prevKey) {
            await notifyStateChange('rhythm-status', rhythmRuntimeStatus, { skipOverlayPush: true })
          }
          return jsonReply({ ok: true, status: { ...rhythmRuntimeStatus } })
        }
        return jsonReply({ ok: true, rhythm: readRhythmConfig(), status: { ...rhythmRuntimeStatus } })
      }

      if (pathname === '/xiaojiang/rhythm-frame' && upperMethod === 'POST') {
        const frame = await readRequestJson(body)
        if (!frame || !Array.isArray(frame.bins) || frame.bins.length !== 128 || !Number.isFinite(Number(frame.time))) {
          return jsonReply({ ok: false, error: 'invalid rhythm frame' }, 400)
        }
        const clean = { time: Number(frame.time), bins: frame.bins.map((v) => (Number.isFinite(Number(v)) ? Number(v) : 0)) }
        rhythmRuntimeStatus = {
          ...rhythmRuntimeStatus,
          frameCount: (rhythmRuntimeStatus.frameCount || 0) + 1,
          updatedAtMs: Date.now(),
        }
        for (const fn of Array.from(rhythmSubscribers)) {
          try { fn(clean) } catch {}
        }
        return { status: 204, headers: { 'cache-control': 'no-store' }, isBinary: false, bodyText: '', bodyBase64: '' }
      }

      if (pathname === '/xiaojiang/rhythm-engine.js') {
        const rhythmPath = path.join(PLUGIN_ROOT, 'assets', 'xiaojiang-rhythm.js')
        if (!fs.existsSync(rhythmPath)) return textReply('rhythm engine unavailable', 404)
        return {
          status: 200,
          headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' },
          isBinary: false,
          bodyText: fs.readFileSync(rhythmPath, 'utf8'),
          bodyBase64: '',
        }
      }

      if (pathname === '/xiaojiang/state-wait.json') {
        const since = Number(parsed.searchParams.get('since') || 0)
        const rawTimeout = Number(parsed.searchParams.get('timeoutMs') || 10000)
        const timeoutMs = Number.isFinite(rawTimeout) ? Math.max(50, Math.min(12000, Math.round(rawTimeout))) : 10000
        if (!Number.isFinite(since) || since < stateVersion) {
          return jsonReply(buildFullStateSnapshot())
        }
        const snap = await new Promise((resolve) => {
          const waiter = {
            resolve(val) {
              clearTimeout(timer)
              resolve(val)
            },
          }
          const timer = setTimeout(() => {
            stateWaiters.delete(waiter)
            resolve({ ok: true, version: stateVersion, changed: false })
          }, timeoutMs)
          if (timer.unref) timer.unref()
          stateWaiters.add(waiter)
        })
        return jsonReply(snap)
      }

      if (pathname === '/xiaojiang/ui-command.json' && (upperMethod === 'POST' || upperMethod === 'PUT')) {
        const input = await readRequestJson(body)
        const kind = String(input.kind || '').trim()
        const allowed = new Set(['role-import', 'sound', 'bubble', 'snap', 'res', 'open-panel', 'open-settings', 'debug-toggle', 'request-notify-permission', 'test-notify', 'about'])
        if (!allowed.has(kind)) return jsonReply({ ok: false, error: 'unknown command' }, 400)
        await notifyStateChange('ui-command', { kind })
        return jsonReply({ ok: true, kind })
      }

      if (pathname === '/xiaojiang/api-models.json') {
        return jsonReply({ ok: true, models: [], templates: [] })
      }

      if (pathname === '/xiaojiang/last-turn.json') {
        return jsonReply({ ok: true, seq: 0, turn: null, amount: null })
      }

      if (pathname === '/xiaojiang/wait.json') {
        return jsonReply({ ok: true, sessionName: '', pending: null })
      }

      if (pathname === '/xiaojiang/update-check.json') {
        return jsonReply({
          ok: true,
          current: PLUGIN_VERSION,
          versionLabel: VERSION_LABEL,
          latest: PLUGIN_VERSION,
          hasUpdate: false,
          source: 'local',
        })
      }

      return jsonReply({ ok: false, error: `Unknown route: ${pathname}` }, 404)
    } catch (err) {
      return jsonReply({ ok: false, error: redactSecrets(String(err?.message || err)) }, 500)
    }
  }

  function dispose() {
    if (reconcileTimer) { clearTimeout(reconcileTimer); reconcileTimer = null }
    for (const w of Array.from(stateWaiters)) {
      stateWaiters.delete(w)
      try { w.resolve({ ok: true, version: stateVersion, changed: false }) } catch {}
    }
    rhythmSubscribers.clear()
  }

  return {
    dataDir,
    pluginRoot: PLUGIN_ROOT,
    version: PLUGIN_VERSION,
    versionLabel: VERSION_LABEL,
    getPrefs: readPrefs,
    writePrefs,
    getSelectedRole,
    getPilotDispatchStatus,
    getAntigravityQuota,
    getTodayTokenUsage: (opts = {}) => getTodayTokenUsage({ unit: readPrefs().tokenUnit, appDataDir, ...opts }),
    formatTokenCount,
    invokeRoute,
    setOverlayHooks({ getStatus, onConfigChange, onStateChange, openPanel } = {}) {
      overlayStatusProvider = typeof getStatus === 'function' ? getStatus : null
      overlayConfigChangeHandler = typeof onConfigChange === 'function' ? onConfigChange : null
      overlayStateChangeHandler = typeof onStateChange === 'function' ? onStateChange : null
      overlayOpenPanelHandler = typeof openPanel === 'function' ? openPanel : null
    },
    setDesktopManager(mgr) {
      desktopManager = mgr || null
      try { reconcileDesktopCompanion() } catch {}
    },
    subscribeRhythm(fn) {
      if (typeof fn !== 'function') return () => {}
      rhythmSubscribers.add(fn)
      return () => rhythmSubscribers.delete(fn)
    },
    getRhythmStatus() {
      return { ...rhythmRuntimeStatus }
    },
    getRhythmConfig: readRhythmConfig,
    getNotificationPermission: () => normalizeNotificationPermission(notificationPermission),
    getSnapshot: buildFullStateSnapshot,
    registerSecret,
    redactSecrets,
    maskPath: (p) => maskPath(p, dataDir),
    dispose,
  }
}
