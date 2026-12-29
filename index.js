/**
 * OCS 网课助手 ↔ DSH bridge.
 *
 * A Host-only plugin: it opens a tiny HTTP server on the loopback interface and
 * turns OCS AnswererWrapper requests into one-shot DSH model calls through
 * `ctx.llm`. Answers are cached in memory, and optionally stored in a local
 * question bank so repeated questions cost no tokens.
 *
 * Companion pieces:
 * - `client.js` registers a Settings page (设置 → OCS 答题桥) that edits the
 *   fields below through this server's `/config` route, shows the ready-to-paste
 *   OCS question-bank config JSON (`/ocs/config`), and checks or installs
 *   updates through `/update/check` and `/update/apply`.
 * - Solved questions can be appended to a dedicated DSH conversation so the
 *   history is visible in the workspace sidebar.
 */

import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-ocs-bridge'
export const inject = ['llm']

const DEFAULTS = {
  host: '127.0.0.1',
  port: 38471,
  provider: 'deepseek-account',
  model: 'deepseek-flash',
  reasoningEffort: 'low',
  /** Optional shared secret. When set, requests must carry `token`. */
  token: '',
  systemPrompt: '',
  timeoutMs: 90000,
  maxTokens: 512,
  cacheSize: 300,
  concurrency: 2,
  /** Question bank: look up before calling the model, and store new answers. */
  bankEnabled: true,
  /** Directory holding the bank file; empty means the current workspace. */
  bankDir: '',
  /** Explicit bank file path; empty means `<bankDir>/ocs-dsh-bank.jsonl`. */
  bankFile: '',
  /** Save every model answer into the bank. */
  bankSave: true,
  /** Append solved questions to a dedicated conversation. */
  recordEnabled: true,
  recordSessionName: 'OCS 解题记录',
  /** Directory for the record conversation; empty means the bank directory. */
  recordDir: '',
  /** Number of turns already written into the record conversation. */
  recordTurn: 0,
  /** Token accounting, kept in settings.json and shown in the settings page. */
  stats: { calls: 0, input: 0, output: 0, cacheRead: 0, days: {} },
}

const SYSTEM_PROMPT = `你是网课考试答题助手，唯一任务是给出答案。只输出答案本身，不要解释，不要标点，不要换行，不要复述题目。
规则：
1. 单选题：只输出一个选项字母，例如 A。
2. 判断题：只输出「对」或「错」。
3. 多选题：只输出全部正确选项的字母，按字母顺序连续拼接，例如 ABD。
4. 填空题、简答题：只输出需要填写的内容本身；如果有多个空，用 ### 分隔。
5. 必须尽力判断并给出最可能的答案；只有题目文本为空或完全无法辨认时才输出 UNKNOWN。`

const TYPE_LABEL = {
  single: '单选题',
  multiple: '多选题',
  judgement: '判断题',
  completion: '填空题/简答题',
}

const BANK_FILE_NAME = 'ocs-dsh-bank.jsonl'

const PACKAGE_NAME = 'dsh-ocs-bridge'
const REGISTRY_LATEST_URL = `https://registry.npmjs.org/${PACKAGE_NAME}/latest`

function packageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
    return typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

const VERSION = packageVersion()

function stateDir(ctx) {
  try {
    const profile = ctx.get('profileContext')
    if (profile && typeof profile.dir === 'string' && profile.dir) return path.join(profile.dir, 'OCS 答题桥')
  } catch {}
  const base = process.env.DSH_PROFILE_DIR || path.join(os.homedir(), '.dsh', 'profiles', 'default')
  return path.join(base, 'OCS 答题桥')
}

/** Pre-rename state directory, still read once so old settings survive the rename. */
function legacyStateDir(ctx) {
  try {
    const profile = ctx.get('profileContext')
    if (profile && typeof profile.dir === 'string' && profile.dir) return path.join(profile.dir, 'ocs-dsh-bridge')
  } catch {}
  const base = process.env.DSH_PROFILE_DIR || path.join(os.homedir(), '.dsh', 'profiles', 'default')
  return path.join(base, 'ocs-dsh-bridge')
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2))
    fs.renameSync(tmp, file)
  } catch (error) {
    console.log('[dsh-ocs-bridge] failed to write settings:', error && error.message ? error.message : String(error))
  }
}

/** Key used to match one question across answerers; tolerant of whitespace and punctuation. */
function questionKey(type, title, options) {
  const norm = (text) => String(text || '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[（）()【】[\]{}，,。.；;：:！!？?、"“”‘’'`~·]/g, '')
  return `${type || ''}\u0000${norm(title)}\u0000${norm(options)}`
}

function questionOnlyKey(type, title) {
  const norm = (text) => String(text || '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[（）()【】[\]{}，,。.；;：:！!？?、"“”‘’'`~·]/g, '')
  return `${type || ''}\u0000${norm(title)}`
}

export function apply(ctx, rawConfig = {}) {
  const settingsFile = path.join(stateDir(ctx), 'settings.json')
  const stored = readJson(settingsFile) || readJson(path.join(legacyStateDir(ctx), 'settings.json')) || {}
  const config = { ...DEFAULTS, ...(rawConfig || {}), ...stored }
  config.stats = { ...DEFAULTS.stats, ...(config.stats || {}) }
  config.stats.days = { ...(config.stats.days || {}) }

  const cache = new Map()
  const queue = []
  let active = 0
  let closed = false
  let server = undefined

  /** Question bank state. */
  const bank = new Map()
  const bankQuestionOnly = new Map()
  const recent = []
  let bankFile = ''

  /** Record conversation state. */
  const record = { sessionId: undefined, creating: undefined, failures: 0 }

  const log = (...args) => {
    try {
      const logger = typeof ctx.logger === 'function' ? ctx.logger('OCS 答题桥') : undefined
      if (logger && typeof logger.info === 'function') logger.info(...args)
      else console.log('[dsh-ocs-bridge]', ...args)
    } catch {
      console.log('[dsh-ocs-bridge]', ...args)
    }
  }

  /** Read a workspace's main directory across DSH 0.3 and 0.4 workspace layouts. */
  function workspaceMainDirectory(registry, item) {
    if (!item) return undefined
    try {
      const environments = registry && registry.environments
      if (environments && typeof environments.mainDirectory === 'function' && item.defaultEnvironmentId) {
        const directory = environments.mainDirectory(item.defaultEnvironmentId)
        if (typeof directory === 'string' && directory) return directory
      }
    } catch {}
    return typeof item.path === 'string' && item.path ? item.path : undefined
  }

  /** The workspace the user is most likely working in: the most recently touched one. */
  function activeWorkspace() {
    try {
      const registry = ctx.get('workspaceRegistry')
      const list = registry && typeof registry.list === 'function' ? registry.list() : []
      let best
      for (const item of list) {
        const directory = workspaceMainDirectory(registry, item)
        if (!directory) continue
        if (!best || String(item.updatedAt || '') > String(best.item.updatedAt || '')) best = { item, directory }
      }
      if (best) return { path: best.directory, id: best.item.id }
    } catch {}
    return undefined
  }

  function workspaceDir() {
    const active = activeWorkspace()
    return active ? active.path : process.cwd()
  }

  /** Account wallet balance, cached for a minute so the UI can poll freely. */
  let balanceCache = { at: 0, value: undefined }
  async function accountBalance(force = false) {
    const now = Date.now()
    if (!force && now - balanceCache.at < 60_000) return balanceCache.value
    const account = ctx.get('deepseekAccount')
    if (!account || typeof account.getBalance !== 'function') return undefined
    try {
      const client = {
        version: VERSION,
        locale: 'zh-CN',
        timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
      }
      const result = await account.getBalance(client)
      const pick = (rows) => (Array.isArray(rows) ? rows.map((row) => ({ currency: row.currency, balance: row.balance })) : [])
      const value =
        result && result.status === 'ready'
          ? { wallets: pick(result.value), bonusWallets: pick(result.bonusWallets) }
          : undefined
      balanceCache = { at: now, value }
      return value
    } catch (error) {
      log('balance query failed:', error && error.message ? error.message : String(error))
      balanceCache = { at: now, value: undefined }
      return undefined
    }
  }

  /** Money spent by the record conversation, when the cost-meter plugin is installed. */
  async function sessionCost() {
    const meter = ctx.get('costMeter')
    const id = currentRecordSessionId()
    if (!meter || !id) return undefined
    try {
      // getSessionBilling reads the live session records, so it already knows
      // the tokens we append ourselves; getSessionCost only reads the ledger.
      if (typeof meter.getSessionBilling === 'function') {
        const billing = await meter.getSessionBilling({ sessionId: id, displayCurrency: 'CNY' })
        if (billing && billing.found) {
          const kinds = Array.isArray(billing.kinds) ? billing.kinds : []
          const sum = (key) => kinds.reduce((total, kind) => total + (Number(kind[key]) || 0), 0)
          return {
            input: sum('input'),
            output: sum('output'),
            cacheRead: sum('cacheRead'),
            calls: sum('calls'),
            cost: Number(billing.cost) || 0,
            costCny: Number(billing.costCny ?? billing.cost) || 0,
            currency: 'CNY',
          }
        }
      }
      if (typeof meter.getSessionCost !== 'function') return undefined
      const value = await meter.getSessionCost(id)
      if (!value || typeof value !== 'object') return undefined
      return {
        input: Number(value.input) || 0,
        output: Number(value.output) || 0,
        cacheRead: Number(value.cacheRead) || 0,
        calls: Number(value.calls) || 0,
        costCny: Number(value.costCny) || 0,
        cost: Number(value.cost) || 0,
      }
    } catch (error) {
      log('session cost query failed:', error && error.message ? error.message : String(error))
      return undefined
    }
  }

  function resolveBankFile() {
    if (config.bankFile) return path.resolve(String(config.bankFile))
    const dir = config.bankDir ? path.resolve(String(config.bankDir)) : workspaceDir()
    return path.join(dir, BANK_FILE_NAME)
  }

  function resetBank() {
    bank.clear()
    bankQuestionOnly.clear()
    recent.length = 0
    bankFile = resolveBankFile()
    if (!config.bankEnabled) return
    let text = ''
    try {
      text = fs.readFileSync(bankFile, 'utf8')
    } catch {
      return
    }
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        addBankEntry(JSON.parse(trimmed), false)
      } catch {}
    }
    log(`bank loaded: ${bank.size} entries from ${bankFile}`)
  }

  function addBankEntry(entry, persist) {
    if (!entry || typeof entry !== 'object') return false
    const title = String(entry.q || entry.title || '').trim()
    const answer = String(entry.a || entry.answer || '').trim()
    if (!title || !answer) return false
    const options = String(entry.o || entry.options || '')
    const type = String(entry.t || entry.type || '')
    const item = {
      q: title,
      o: options,
      t: type,
      a: answer,
      at: String(entry.at || new Date().toISOString()),
      src: String(entry.src || 'shared'),
    }
    const key = questionKey(type, title, options)
    if (bank.has(key)) return false
    bank.set(key, item)
    if (options) bankQuestionOnly.set(questionOnlyKey(type, title), item)
    recent.push(item)
    if (recent.length > 500) recent.shift()
    if (persist && config.bankSave) {
      try {
        fs.mkdirSync(path.dirname(bankFile), { recursive: true })
        fs.appendFileSync(bankFile, `${JSON.stringify(item)}\n`)
      } catch (error) {
        log('bank write failed:', error && error.message ? error.message : String(error))
      }
    }
    return true
  }

  function bankLookup(type, title, options) {
    if (!config.bankEnabled) return undefined
    const hit = bank.get(questionKey(type, title, options))
    if (hit) return hit
    const loose = bankQuestionOnly.get(questionOnlyKey(type, title))
    if (loose && !loose.o) return loose
    return undefined
  }

  function recentList(limit) {
    const size = Math.max(1, Math.min(200, Number(limit) || 20))
    return recent.slice(-size).reverse()
  }

  function saveSettings() {
    writeJson(settingsFile, { ...config, recordSessionId: record.sessionId || '' })
  }

  function remember(key, value) {
    const size = Math.max(1, Number(config.cacheSize) || DEFAULTS.cacheSize)
    if (cache.size >= size) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    cache.set(key, value)
  }

  async function limited(task) {
    if (active >= Math.max(1, Number(config.concurrency) || 1)) {
      await new Promise((resolve) => queue.push(resolve))
    }
    active += 1
    try {
      return await task()
    } finally {
      active -= 1
      const next = queue.shift()
      if (next) next()
    }
  }

  async function askModel({ title, options, type, signal, target, strict }) {
    let text = ''
    let failure
    let usage
    const startedAt = Date.now()
    const stream = ctx.llm.stream({
      provider: String(target.provider),
      model: String(target.model),
      ...(target.reasoningEffort ? { reasoningEffort: target.reasoningEffort } : {}),
      system: target.system !== undefined
        ? String(target.system)
        : config.systemPrompt ? String(config.systemPrompt) : SYSTEM_PROMPT,
      messages: [{ role: 'user', content: [{ type: 'text', text: buildPrompt(title, options, type, strict) }] }],
      ...(config.maxTokens ? { maxTokens: Number(config.maxTokens) } : {}),
      signal,
    })
    for await (const chunk of stream) {
      if (!chunk || typeof chunk !== 'object') continue
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
        text += chunk.text
      } else if (chunk.type === 'usage' && chunk.usage) {
        usage = chunk.usage
      } else if (chunk.type === 'finish' && chunk.reason) {
        const kind = chunk.reason.kind
        if (kind === 'error' || kind === 'aborted') failure = chunk.reason.failure || { message: kind }
      }
    }
    if (failure) throw new Error(failure.message || 'model call failed')
    addUsage(usage)
    return { text, usage, ms: Date.now() - startedAt }
  }

  // ------------------------------------------------------------- accounting

  function todayKey(date = new Date()) {
    const pad = (value) => String(value).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  }

  /** Fold one model call's TokenUsage into the persisted totals. */
  function addUsage(usage) {
    if (!usage) return
    const input = Math.max(0, Number(usage.inputTokens) || 0)
    const output = Math.max(0, Number(usage.outputTokens) || 0)
    const cacheRead = Math.max(0, Number(usage.cacheReadTokens) || 0)
    const day = todayKey()
    const bucket = config.stats.days[day] || { calls: 0, input: 0, output: 0, cacheRead: 0 }
    bucket.calls += 1
    bucket.input += input
    bucket.output += output
    bucket.cacheRead += cacheRead
    config.stats.days[day] = bucket
    config.stats.calls += 1
    config.stats.input += input
    config.stats.output += output
    config.stats.cacheRead += cacheRead
    pruneUsageDays()
    saveSettings()
  }

  /** Keep a year of daily rows; older days are folded into nowhere but stay readable. */
  function pruneUsageDays() {
    const keys = Object.keys(config.stats.days).sort()
    while (keys.length > 400) {
      const oldest = keys.shift()
      if (oldest) delete config.stats.days[oldest]
    }
  }

  function usageSummary() {
    const day = config.stats.days[todayKey()] || { calls: 0, input: 0, output: 0, cacheRead: 0 }
    const total = {
      calls: config.stats.calls,
      input: config.stats.input,
      output: config.stats.output,
      cacheRead: config.stats.cacheRead,
    }
    const shape = (bucket) => ({
      calls: bucket.calls || 0,
      input: bucket.input || 0,
      output: bucket.output || 0,
      cacheRead: bucket.cacheRead || 0,
      tokens: (bucket.input || 0) + (bucket.output || 0) + (bucket.cacheRead || 0),
    })
    const recentDays = Object.keys(config.stats.days)
      .sort()
      .slice(-14)
      .reverse()
      .map((date) => ({ date, ...shape(config.stats.days[date]) }))
    return { today: shape(day), total: shape(total), days: recentDays }
  }

  // ---------------------------------------------------------------- records

  function formatRecord({ title, options, type, answer, source, at, usage, ms }) {
    const lines = [`题目：${title}`]
    if (options) lines.push(options)
    lines.push(`答案：${answer}`)
    if (usage) {
      const input = Number(usage.inputTokens) || 0
      const output = Number(usage.outputTokens) || 0
      const cacheRead = Number(usage.cacheReadTokens) || 0
      const seconds = ms === undefined ? '' : ` · 用时 ${(ms / 1000).toFixed(1)}s`
      const cached = cacheRead > 0 ? ` · 缓存读取 ${cacheRead}` : ''
      lines.push(`Token：输入 ${input} · 输出 ${output}${cached}${seconds}`)
    } else {
      lines.push('Token：0（题库命中，未调用模型）')
    }
    lines.push(`（${type || '未标注'} · ${source} · ${at}）`)
    return lines.join('\n')
  }

  function currentRecordSessionId() {
    if (record.sessionId) return record.sessionId
    if (!config.recordSessionId) return null
    const sessions = ctx.get('sessions')
    return sessions && typeof sessions.get === 'function' && sessions.get(config.recordSessionId)
      ? config.recordSessionId
      : null
  }

  function recordDirPath() {
    if (config.recordDir) return path.resolve(String(config.recordDir))
    if (config.bankDir) return path.resolve(String(config.bankDir))
    return workspaceDir()
  }

  async function ensureRecordSession() {
    const sessions = ctx.get('sessions')
    if (!sessions || typeof sessions.get !== 'function') return undefined
    if (!record.sessionId && config.recordSessionId) {
      // Survive a plugin reload: reuse the conversation we already created.
      if (sessions.get(config.recordSessionId)) record.sessionId = config.recordSessionId
    }
    if (record.sessionId && sessions.get(record.sessionId)) return sessions.get(record.sessionId)
    if (record.creating) return record.creating
    const controller = ctx.get('sessionController')
    if (!controller || typeof controller.create !== 'function') return undefined

    record.creating = (async () => {
      const cwd = recordDirPath()
      let created
      try {
        const registry = ctx.get('workspaceRegistry')
        const list = registry && typeof registry.list === 'function' ? registry.list() : []
        const match = list.find((item) => {
          const directory = workspaceMainDirectory(registry, item)
          return directory && path.resolve(directory).toLowerCase() === cwd.toLowerCase()
        })
        created = match
          ? await controller.create({ workspaceId: match.id })
          : await controller.create({ cwd })
      } catch (error) {
        log('record session create failed:', error && error.message ? error.message : String(error))
        return undefined
      }
      record.sessionId = created && created.sessionId
      const session = record.sessionId ? sessions.get(record.sessionId) : undefined
      if (session) {
        try {
          const titles = ctx.get('sessionTitle')
          if (titles && typeof titles.rename === 'function') titles.rename(session, String(config.recordSessionName))
        } catch {}
      }
      saveSettings()
      log('record session:', record.sessionId)
      return session
    })().finally(() => {
      record.creating = undefined
    })
    return record.creating
  }

  async function appendRecord(entry) {
    if (!config.recordEnabled) return
    try {
      const session = await ensureRecordSession()
      if (!session || typeof session.append !== 'function') return
      const text = formatRecord(entry)
      // A conversation only leaves the "blank" state on `turn/start`; the sidebar
      // hides blank conversations, so every record is written as a finished turn.
      const turn = (Number(config.recordTurn) || 0) + 1
      session.append('turn/start', { turn })
      session.append('step/start', { turn, step: 1 })
      session.append(
        'user/message',
        {
          role: 'user',
          id: `ocs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          content: [{ type: 'text', text }],
          source: { kind: 'user' },
        },
        { surfaceOp: 'append' },
      )
      // Record the answer as the step's assistant message. The usage travels with
      // it, which is how the GUI's per-turn cost panel and dsh-cost-meter learn
      // what this answer cost.
      session.append(
        'assistant/message',
        {
          turn,
          step: 1,
          message: {
            id: `ocs-msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            role: 'assistant',
            content: [{ type: 'text', text: `答案：${entry.answer}` }],
            source: {
              kind: 'model',
              provider: String(entry.provider || config.provider),
              model: String(entry.model || config.model),
            },
          },
          ...(entry.usage ? { usage: entry.usage } : {}),
          stream: [],
        },
        { surfaceOp: 'append' },
      )
      session.append('step/end', { turn, step: 1 })
      session.append('turn/end', { turn, reason: { kind: 'completed' } })
      config.recordTurn = turn
      record.failures = 0
      saveSettings()
    } catch (error) {
      record.failures += 1
      log('record append failed:', error && error.message ? error.message : String(error))
      if (record.failures > 5 && record.sessionId) {
        record.sessionId = undefined
        record.failures = 0
        saveSettings()
      }
    }
  }

  // ----------------------------------------------------------------- answer

  async function answer(payload) {
    const title = String(payload.title || '').trim()
    const optionsText = normalizeOptions(payload.options)
    const type = String(payload.type || '').trim()
    if (!title) return { code: 1, msg: '缺少题目内容' }

    const target = {
      provider: String(payload.provider || config.provider),
      model: String(payload.model || config.model),
      reasoningEffort: payload.reasoningEffort ?? config.reasoningEffort,
      ...(payload.systemPrompt !== undefined && payload.systemPrompt !== null
        ? { system: String(payload.systemPrompt) }
        : {}),
    }

    const hit = bankLookup(type, title, optionsText)
    if (hit) {
      log('bank hit:', title.slice(0, 40))
      const stamp = new Date().toISOString()
      void appendRecord({ title, options: optionsText, type, answer: hit.a, source: '题库', at: stamp })
      return {
        code: 0,
        msg: 'bank',
        data: { question: undefined, answer: hit.a },
        source: 'bank',
        usage: { input: 0, output: 0, cacheRead: 0, tokens: 0, calls: 0, ms: 0 },
      }
    }

    const key = `${target.provider}\u0000${target.model}\u0000${target.reasoningEffort ?? ''}\u0000${type}\u0000${title}\u0000${optionsText}`
    const cached = cache.get(key)
    if (cached) {
      log('cache hit:', title.slice(0, 40))
      return {
        code: 0,
        msg: 'cached',
        data: cached,
        source: 'cache',
        usage: { input: 0, output: 0, cacheRead: 0, tokens: 0, calls: 0, ms: 0 },
      }
    }

    const attempt = async (strict) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), Math.max(5000, Number(config.timeoutMs) || DEFAULTS.timeoutMs))
      try {
        const call = await limited(() =>
          askModel({ title, options: optionsText, type, signal: controller.signal, target, strict }),
        )
        return { ok: true, text: call.text, usage: call.usage, ms: call.ms }
      } catch (error) {
        const message = error && error.message ? error.message : String(error)
        log('model error:', message)
        if (error && error.name === 'AbortError') return { ok: false, msg: 'AI 超时未返回' }
        return { ok: false, msg: `AI 调用失败：${message}` }
      } finally {
        clearTimeout(timer)
      }
    }

    const spent = { input: 0, output: 0, cacheRead: 0, ms: 0, calls: 0 }
    const addSpent = (result) => {
      if (!result || !result.usage) return
      spent.calls += 1
      spent.input += Number(result.usage.inputTokens) || 0
      spent.output += Number(result.usage.outputTokens) || 0
      spent.cacheRead += Number(result.usage.cacheReadTokens) || 0
      spent.ms += Number(result.ms) || 0
    }

    const first = await attempt(false)
    addSpent(first)
    if (!first.ok) return { code: 1, msg: first.msg }

    const trace = payload.debug ? {} : undefined
    let lastText = first.text
    let result = toAnswer(first.text, type, optionsText, trace)
    if (!result && type !== 'completion') {
      // Weak models like to bail out with UNKNOWN; ask once more, more firmly.
      log('retrying with strict prompt')
      const second = await attempt(true)
      addSpent(second)
      if (second.ok) {
        lastText = second.text
        result = toAnswer(second.text, type, optionsText, trace)
      }
    }

    const usage = {
      inputTokens: spent.input,
      outputTokens: spent.output,
      totalTokens: spent.input + spent.output,
      ...(spent.cacheRead > 0 ? { cacheReadTokens: spent.cacheRead } : {}),
    }
    const usageMeta = {
      input: spent.input,
      output: spent.output,
      cacheRead: spent.cacheRead,
      tokens: spent.input + spent.output + spent.cacheRead,
      calls: spent.calls,
      ms: spent.ms,
    }

    if (!result) {
      log('unusable answer:', JSON.stringify(String(lastText).slice(0, 120)))
      return { code: 1, msg: 'AI 返回了无法解析的答案', raw: String(lastText).slice(0, 400), usage: usageMeta }
    }
    remember(key, result)

    const stamp = new Date().toISOString()
    if (config.bankEnabled && config.bankSave) {
      addBankEntry({ q: title, o: optionsText, t: type, a: result.answer, at: stamp, src: 'model' }, true)
    }
    void appendRecord({
      title,
      options: optionsText,
      type,
      answer: result.answer,
      source: 'AI',
      at: stamp,
      usage,
      ms: spent.ms,
      provider: target.provider,
      model: target.model,
    })

    return {
      code: 0,
      msg: 'ok',
      data: result,
      source: 'model',
      usage: usageMeta,
      ...(payload.debug ? { raw: String(lastText), trace } : {}),
    }
  }

  function buildPrompt(title, options, type, strict) {
    const label = TYPE_LABEL[type] || '未标注题型'
    const lines = [`题型：${label}`, `题目：${title}`]
    if (options) lines.push(`选项：\n${options}`)
    if (strict) {
      lines.push(
        type === 'judgement'
          ? '要求：必须判断正误，只输出「对」或「错」，禁止输出 UNKNOWN 或任何解释。'
          : '要求：必须从上面的选项中选出最可能的答案，直接输出选项字母，禁止输出 UNKNOWN 或任何解释。',
      )
    }
    return lines.join('\n')
  }

  function normalizeOptions(value) {
    if (value === undefined || value === null) return ''
    if (Array.isArray(value)) return value.map((item) => String(item)).join('\n')
    if (typeof value === 'string') return value
    return JSON.stringify(value)
  }

  /** Option labels actually present in the options text, e.g. "A. 北京" -> {A,B,C,D}. */
  function optionLabels(options) {
    const labels = new Set()
    if (!options) return labels
    const pattern = /(?<![A-Za-z])([A-Z])\s*[.、．:：)）]/g
    let match
    while ((match = pattern.exec(options)) !== null) labels.add(match[1])
    return labels
  }

  function toAnswer(text, type, options, trace) {
    const raw = String(text || '').trim()
    if (trace) trace.raw = raw
    if (!raw) return undefined
    if (/^UNKNOWN\b/i.test(raw)) return undefined
    if (type === 'completion') return { question: undefined, answer: raw }

    const labels = optionLabels(options)
    if (trace) trace.labels = [...labels]
    const upper = raw.toUpperCase()
    let letters = ''
    for (const char of upper) {
      if (char < 'A' || char > 'Z') continue
      if (letters.includes(char)) continue
      if (labels.size > 0 && !labels.has(char)) continue
      letters += char
    }
    if (trace) trace.letters = letters
    const plainLetters =
      letters.length > 0 && letters.length <= 8
        ? [...letters].sort().join('')
        : ''

    // Judgement questions: OCS pairs an answer with an option by TEXT
    // (resolveJudgement compares clearString(optionText) with 对/正确/√/…), so
    // "A" is never selectable — hand back the option's own wording instead.
    if (type === 'judgement') {
      const pairs = judgementOptions(options)
      if (trace) trace.judgement = pairs.map((pair) => pair.text)
      const truth = judgementTruth(raw, plainLetters, pairs)
      const option = pairs.find((pair) => pair.truth === truth)
      if (option) return { question: undefined, answer: option.text }
      if (truth === undefined) return undefined
      // Option wording is not 对/错-like (a two-choice single question); fall through
      // to the letter answer so OCS's single-choice resolver can still match it.
    }

    if (plainLetters) {
      // Reject runs like "ABCD" that are just prose rather than real answer letters.
      if (labels.size > 0 || /^[A-Z]{1,3}$/.test(plainLetters)) {
        return { question: undefined, answer: plainLetters }
      }
    }

    if (options && raw.length <= 40 && !/UNKNOWN/i.test(raw) && !/\s/.test(raw)) {
      return { question: undefined, answer: raw }
    }
    return undefined
  }

  /** Words OCS treats as "true" / "false" for judgement questions. */
  const JUDGE_TRUE = ['是', '对', '正确', '√', '对的', '是的', '正确的', 'true', 't', 'yes', '1', 'a', 'v']
  const JUDGE_FALSE = ['非', '否', '错', '错误', '×', 'x', '错的', '不对', '不正确', '不是', 'false', 'f', 'no', '0', 'b']

  /** Same normalisation OCS uses: strip a leading "A."/"A、" label, then keep CJK/alnum/√/×. */
  function clearLike(text) {
    return String(text || '')
      .replace(/^\s*[A-Za-z]\s*[.、．:：)）]\s*/, '')
      .replace(/^\s*[A-Za-z](?=[\u2E80-\u9FFF])/, '')
      .trim()
      .toLowerCase()
      .replace(/[^\u2E80-\u9FFFa-z0-9√×]/g, '')
  }

  /** Split the options text into lines and classify each as true/false/unknown. */
  function judgementOptions(options) {
    if (!options) return []
    return String(options)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const text = line.replace(/^\s*[A-Za-z]\s*[.、．:：)）]?\s*/, '').trim() || line
        const key = clearLike(line)
        const truth = JUDGE_TRUE.includes(key) ? true : JUDGE_FALSE.includes(key) ? false : undefined
        return { text, truth }
      })
  }

  function judgementTruth(raw, letters, pairs) {
    const key = clearLike(raw)
    if (!key) return undefined
    if (JUDGE_TRUE.includes(key)) return true
    if (JUDGE_FALSE.includes(key)) return false
    if (key === 'a' || key === 'b') {
      const hit = pairs[key === 'a' ? 0 : 1]
      return hit && hit.truth !== undefined ? hit.truth : key === 'a'
    }
    const hasTrue = /正确|对|是的|是|√|true|yes/.test(key)
    const hasFalse = /错误|错|不对|不是|否|×|false|no/.test(key)
    if (hasTrue && !hasFalse) return true
    if (hasFalse && !hasTrue) return false
    if (pairs.length === 2) {
      for (const letter of letters || '') {
        const hit = pairs[letter.charCodeAt(0) - 65]
        if (hit && hit.truth !== undefined) return hit.truth
      }
    }
    return undefined
  }

  // ------------------------------------------------------------------ update

  const updateCheck = { at: 0, value: undefined }

  function compareVersion(left, right) {
    const parse = (text) => String(text || '').replace(/^v/, '').split('-')[0].split('.').map((part) => Number(part) || 0)
    const a = parse(left)
    const b = parse(right)
    for (let index = 0; index < 3; index += 1) {
      const diff = (a[index] || 0) - (b[index] || 0)
      if (diff !== 0) return diff
    }
    return 0
  }

  async function latestPublished(force = false) {
    const now = Date.now()
    if (!force && updateCheck.value && now - updateCheck.at < 60_000) return updateCheck.value
    const value = { version: '', error: '' }
    try {
      const response = await fetch(REGISTRY_LATEST_URL, { headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`registry HTTP ${response.status}`)
      const body = await response.json()
      value.version = typeof body.version === 'string' ? body.version : ''
    } catch (error) {
      value.error = error && error.message ? error.message : String(error)
    }
    updateCheck.at = now
    updateCheck.value = value
    return value
  }

  function pluginManager() {
    try {
      const manager = ctx.get('pluginManager')
      return manager && typeof manager.updateBundle === 'function' ? manager : undefined
    } catch {
      return undefined
    }
  }

  // ----------------------------------------------------------------- server

  function sendJson(res, status, payload) {
    const body = JSON.stringify(payload)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
    })
    res.end(body)
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0
      const chunks = []
      req.on('data', (chunk) => {
        size += chunk.length
        if (size > 4 * 1024 * 1024) {
          reject(new Error('request body too large'))
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', reject)
    })
  }

  // 生成可以直接粘贴进 OCS「题库配置」的 JSON 数组，跟着当前端口/口令实时变。
  function ocsConfigJson() {
    const wildcard = config.host === '0.0.0.0' || config.host === '::' || config.host === ''
    const host = wildcard ? '127.0.0.1' : config.host
    const base = `http://${host}:${config.port}`
    const data = { title: '${title}', options: '${options}', type: '${type}' }
    if (config.token) data.token = config.token
    return JSON.stringify(
      [
        {
          name: 'DSH 本机模型',
          homepage: base,
          url: `${base}/tiku`,
          method: 'post',
          contentType: 'json',
          type: 'GM_xmlhttpRequest',
          data,
          handler:
            'return (res) => (res && res.code === 0 && res.data) ? [undefined, res.data.answer] : undefined',
        },
      ],
      null,
      2,
    )
  }

  function publicConfig() {
    return {
      host: config.host,
      port: config.port,
      provider: config.provider,
      model: config.model,
      reasoningEffort: config.reasoningEffort,
      token: config.token,
      systemPrompt: config.systemPrompt,
      timeoutMs: config.timeoutMs,
      maxTokens: config.maxTokens,
      cacheSize: config.cacheSize,
      concurrency: config.concurrency,
      bankEnabled: config.bankEnabled,
      bankDir: config.bankDir,
      bankFile: config.bankFile,
      bankSave: config.bankSave,
      recordEnabled: config.recordEnabled,
      recordSessionName: config.recordSessionName,
      recordDir: config.recordDir,
    }
  }

  function applyConfigPatch(patch) {
    if (!patch || typeof patch !== 'object') return { changed: [] }
    const editable = Object.keys(DEFAULTS)
    const changed = []
    for (const key of editable) {
      if (!(key in patch)) continue
      let value = patch[key]
      if (typeof DEFAULTS[key] === 'boolean') value = Boolean(value)
      if (['port', 'timeoutMs', 'maxTokens', 'cacheSize', 'concurrency'].includes(key)) {
        const num = Number(value)
        if (!Number.isFinite(num) || num <= 0) continue
        value = Math.round(num)
      }
      if (typeof DEFAULTS[key] === 'string') value = value === null || value === undefined ? '' : String(value)
      if (config[key] !== value) {
        config[key] = value
        changed.push(key)
      }
    }
    if (changed.length > 0) saveSettings()
    return { changed }
  }

  async function handle(req, res) {
    if (req.method === 'OPTIONS') return sendJson(res, 200, { ok: true })
    const url = new URL(req.url || '/', 'http://127.0.0.1')

    let body = {}
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      const raw = await readBody(req)
      if (raw) {
        const contentType = String(req.headers['content-type'] || '')
        try {
          body = contentType.includes('json') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw))
        } catch {
          return sendJson(res, 400, { code: 1, msg: 'invalid request body' })
        }
      }
    }

    if (url.pathname === '/health') {
      return sendJson(res, 200, {
        ok: true,
        version: VERSION,
        provider: config.provider,
        model: config.model,
        cached: cache.size,
        bank: { enabled: config.bankEnabled, file: bankFile, count: bank.size },
        record: { enabled: config.recordEnabled, sessionId: currentRecordSessionId() },
      })
    }

    if (url.pathname === '/version') {
      return sendJson(res, 200, { ok: true, name: PACKAGE_NAME, version: VERSION })
    }

    if (url.pathname === '/update/check') {
      const force = url.searchParams.get('force') === '1' || Boolean(body && body.force)
      const published = await latestPublished(force)
      const latest = published.version
      return sendJson(res, 200, {
        ok: true,
        current: VERSION,
        latest,
        hasUpdate: Boolean(latest) && compareVersion(latest, VERSION) > 0,
        error: published.error,
        canUpgrade: Boolean(pluginManager()),
      })
    }

    if (url.pathname === '/update/apply' && req.method === 'POST') {
      const wanted = String(body.version || '').trim()
      const published = await latestPublished(false)
      const target = wanted || published.version
      if (!/^\d+\.\d+\.\d+/.test(target)) {
        return sendJson(res, 200, { ok: false, message: '没有可用的新版本号' })
      }
      const manager = pluginManager()
      if (!manager) {
        return sendJson(res, 200, { ok: false, message: '当前 DSH 没有暴露 pluginManager，无法一键升级' })
      }
      try {
        const result = await manager.updateBundle(PACKAGE_NAME, target)
        const outcome = result && result.result ? result.result : {}
        const failed = outcome.application === 'failed' || outcome.application === 'cancelled'
        const detail = outcome.error
          ? outcome.error.diagnostic || outcome.error.message || outcome.error.code || ''
          : ''
        log('update:', target, failed ? 'failed' : 'applied', detail)
        return sendJson(res, 200, {
          ok: !failed,
          from: result ? result.from : VERSION,
          to: result ? result.to : target,
          step: result ? result.step : '',
          application: outcome.application,
          changed: Boolean(outcome.changed),
          message: failed ? String(detail || '升级失败') : `已升级到 ${target}`,
        })
      } catch (error) {
        const message = error && error.message ? error.message : String(error)
        log('update error:', message)
        return sendJson(res, 200, { ok: false, message })
      }
    }

    if (url.pathname === '/ocs/config' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        version: VERSION,
        settingsFile,
        json: ocsConfigJson(),
      })
    }

    if (url.pathname === '/config') {
      if (req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          version: VERSION,
          config: publicConfig(),
          settingsFile,
          bank: { enabled: config.bankEnabled, file: bankFile, count: bank.size },
          record: {
            enabled: config.recordEnabled,
            sessionId: currentRecordSessionId(),
            dir: recordDirPath(),
          },
          workspace: workspaceDir(),
        })
      }
      const { changed } = applyConfigPatch(body && body.config ? body.config : body)
      resetBank()
      const needsRestart = changed.includes('host') || changed.includes('port')
      if (needsRestart) {
        setTimeout(() => {
          stopServer()
          startServer()
        }, 50)
      }
      return sendJson(res, 200, { ok: true, changed, needsRestart, config: publicConfig() })
    }

    if (url.pathname === '/bank') {
      if (req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          enabled: config.bankEnabled,
          file: bankFile,
          count: bank.size,
          dir: path.dirname(bankFile),
          recent: recentList(url.searchParams.get('limit')),
        })
      }
      return sendJson(res, 405, { ok: false, msg: 'method not allowed' })
    }

    if (url.pathname === '/bank/import' && req.method === 'POST') {
      let text = ''
      try {
        if (typeof body.path === 'string' && body.path.trim()) text = fs.readFileSync(path.resolve(body.path.trim()), 'utf8')
        else if (typeof body.dir === 'string' && body.dir.trim()) {
          const dir = path.resolve(body.dir.trim())
          const files = fs.readdirSync(dir).filter((file) => /\.(jsonl|json|txt)$/i.test(file))
          if (files.length === 0) return sendJson(res, 200, { ok: false, msg: '该目录里没有 .jsonl / .json 题库文件' })
          text = files.map((file) => fs.readFileSync(path.join(dir, file), 'utf8')).join('\n')
        } else if (typeof body.content === 'string') text = body.content
      } catch (error) {
        return sendJson(res, 200, { ok: false, msg: `读取失败：${error && error.message ? error.message : String(error)}` })
      }
      let entries = []
      const trimmed = text.trim()
      if (!trimmed) return sendJson(res, 200, { ok: false, msg: '题库文件为空' })
      if (trimmed.startsWith('[')) {
        try {
          entries = JSON.parse(trimmed)
        } catch {
          return sendJson(res, 200, { ok: false, msg: 'JSON 解析失败' })
        }
      } else {
        for (const line of trimmed.split(/\r?\n/)) {
          if (!line.trim()) continue
          try {
            entries.push(JSON.parse(line))
          } catch {}
        }
      }
      let imported = 0
      for (const entry of entries) if (addBankEntry(entry, true)) imported += 1
      log(`bank import: ${imported} new entries`)
      return sendJson(res, 200, { ok: true, imported, total: bank.size, file: bankFile })
    }

    if (url.pathname === '/bank/export' && req.method === 'POST') {
      let target = bankFile
      if (typeof body.path === 'string' && body.path.trim()) target = path.resolve(body.path.trim())
      else if (typeof body.dir === 'string' && body.dir.trim()) target = path.join(path.resolve(body.dir.trim()), BANK_FILE_NAME)
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true })
        const lines = [...bank.values()].map((item) => JSON.stringify(item)).join('\n')
        fs.writeFileSync(target, lines ? `${lines}\n` : '')
        return sendJson(res, 200, { ok: true, file: target, count: bank.size })
      } catch (error) {
        return sendJson(res, 200, { ok: false, msg: `导出失败：${error && error.message ? error.message : String(error)}` })
      }
    }

    if (url.pathname === '/bank/clear' && req.method === 'POST') {
      try {
        bank.clear()
        bankQuestionOnly.clear()
        recent.length = 0
        fs.mkdirSync(path.dirname(bankFile), { recursive: true })
        fs.writeFileSync(bankFile, '')
        return sendJson(res, 200, { ok: true, count: 0 })
      } catch (error) {
        return sendJson(res, 200, { ok: false, msg: `清空失败：${error && error.message ? error.message : String(error)}` })
      }
    }

    if (url.pathname === '/record/session' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        enabled: config.recordEnabled,
        sessionId: currentRecordSessionId(),
        name: config.recordSessionName,
        dir: recordDirPath(),
        count: bank.size,
      })
    }

    if (url.pathname === '/stats') {
      const force = Boolean(body && body.refresh) || url.searchParams.get('refresh') === '1'
      const [balance, cost] = await Promise.all([accountBalance(force), sessionCost()])
      return sendJson(res, 200, {
        ok: true,
        usage: usageSummary(),
        balance,
        sessionCost: cost,
        sessionId: currentRecordSessionId(),
        provider: config.provider,
        model: config.model,
      })
    }

    if (url.pathname === '/tiku' || url.pathname === '/') {
      const payload = {
        title: body.title ?? body.question ?? url.searchParams.get('title') ?? url.searchParams.get('question'),
        options: body.options ?? body.optionsArray ?? url.searchParams.get('options'),
        type: body.type ?? url.searchParams.get('type'),
        token: body.token ?? url.searchParams.get('token'),
        provider: body.provider ?? url.searchParams.get('provider'),
        model: body.model ?? url.searchParams.get('model'),
        reasoningEffort: body.reasoningEffort ?? url.searchParams.get('reasoningEffort'),
        systemPrompt: body.systemPrompt ?? url.searchParams.get('systemPrompt'),
        debug: Boolean(body.debug ?? url.searchParams.get('debug')),
      }

      if (config.token && payload.token !== config.token) {
        return sendJson(res, 403, { code: 1, msg: 'invalid token' })
      }

      const result = await answer(payload)
      log(result.code === 0 ? 'answered:' : 'failed:', String(payload.title || '').slice(0, 40))
      return sendJson(res, 200, result)
    }

    return sendJson(res, 404, { code: 1, msg: 'not found' })
  }

  function startServer() {
    server = http.createServer((req, res) => {
      handle(req, res).catch((error) => {
        log('handler error:', error && error.message ? error.message : String(error))
        try {
          sendJson(res, 500, { code: 1, msg: 'internal error' })
        } catch {}
      })
    })
    server.on('error', (error) => {
      log('server error:', error && error.message ? error.message : String(error))
    })
    server.listen(Number(config.port) || DEFAULTS.port, String(config.host) || DEFAULTS.host, () => {
      log(`listening on http://${config.host}:${config.port}/tiku (${config.provider}/${config.model})`)
    })
  }

  function stopServer() {
    if (!server) return
    try {
      server.close()
    } catch {}
    server = undefined
  }

  resetBank()

  ctx.effect(() => {
    startServer()
    return () => {
      closed = true
      for (const resolve of queue.splice(0)) resolve()
      stopServer()
    }
  })

  return () => {
    closed = true
  }
}
