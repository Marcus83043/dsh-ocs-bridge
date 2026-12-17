/**
 * Settings page for the OCS answer bridge (设置 → OCS 答题桥).
 *
 * Plain browser module: no bundler, no imports. Every host path is chosen with
 * the DSH directory picker or an OS file dialog, so nothing is typed by hand.
 */
window.__ModuleLoader__.load({
  id: 'dsh-ocs-bridge',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const BASE_KEY = 'dsh-ocs-bridge.base'
    const LEGACY_BASE_KEY = 'ocs-dsh-bridge.base'
    const DEFAULT_BASE = 'http://127.0.0.1:38471'
    const CONTACT_EMAIL = '363924184+Marcus83043@users.noreply.github.com'

    function readBase() {
      try {
        return localStorage.getItem(BASE_KEY) || localStorage.getItem(LEGACY_BASE_KEY) || DEFAULT_BASE
      } catch {
        return DEFAULT_BASE
      }
    }

    function writeBase(value) {
      try {
        localStorage.setItem(BASE_KEY, value)
      } catch {}
    }

    function money(value) {
      const amount = Number(value)
      if (!Number.isFinite(amount)) return '—'
      if (amount === 0) return '¥0'
      if (amount < 0.01) return `¥${amount.toFixed(5)}`
      if (amount < 1) return `¥${amount.toFixed(4)}`
      return `¥${amount.toFixed(2)}`
    }

    function tokens(value) {
      const count = Number(value) || 0
      if (count < 1000) return String(count)
      if (count < 1_000_000) return `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k`
      return `${(count / 1_000_000).toFixed(2)}M`
    }

    function walletOf(balance) {
      if (!balance || !Array.isArray(balance.wallets)) return undefined
      return balance.wallets.find((row) => row && row.currency === 'CNY') || balance.wallets[0]
    }

    async function call(base, pathname, body) {
      const init = body === undefined
        ? { method: 'GET' }
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
      const response = await fetch(base + pathname, init)
      const text = await response.text()
      let data
      try {
        data = JSON.parse(text)
      } catch {
        throw new Error(`返回内容不是 JSON：${text.slice(0, 120)}`)
      }
      if (!response.ok) throw new Error(data && data.msg ? data.msg : `HTTP ${response.status}`)
      return data
    }

    async function copyText(text) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text)
          return
        }
      } catch {}
      const area = document.createElement('textarea')
      area.value = text
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.top = '-1000px'
      document.body.appendChild(area)
      area.select()
      let ok = false
      try {
        ok = document.execCommand('copy')
      } finally {
        document.body.removeChild(area)
      }
      if (!ok) throw new Error('浏览器不支持剪贴板')
    }

    const box = {
      border: '1px solid CanvasText',
      borderColor: 'color-mix(in srgb, CanvasText 18%, transparent)',
      borderRadius: 12,
      padding: '14px 16px',
      marginBottom: 14,
    }
    const title = { fontSize: 14, fontWeight: 600, marginBottom: 4 }
    const hint = { fontSize: 12, opacity: 0.65, lineHeight: 1.6, marginBottom: 10 }
    const row = { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }
    const label = { fontSize: 13, minWidth: 96, opacity: 0.85 }
    const value = { fontSize: 12, opacity: 0.7, wordBreak: 'break-all', marginBottom: 10 }
    const input = {
      fontSize: 13,
      padding: '6px 8px',
      borderRadius: 8,
      border: '1px solid color-mix(in srgb, CanvasText 25%, transparent)',
      background: 'transparent',
      color: 'CanvasText',
      minWidth: 0,
      flex: '1 1 220px',
    }
    const button = {
      fontSize: 12,
      padding: '6px 12px',
      borderRadius: 8,
      border: '1px solid color-mix(in srgb, CanvasText 25%, transparent)',
      background: 'transparent',
      color: 'CanvasText',
      cursor: 'pointer',
    }

    function Section(props) {
      return h('section', { style: box }, h('div', { style: title }, props.title), props.subtitle ? h('div', { style: hint }, props.subtitle) : null, props.children)
    }

    function Row(props) {
      return h('div', { style: row }, props.children)
    }

    return {
      name: 'dsh-ocs-bridge-client',
      inject: ['slots', 'uiWorkspace'],
      apply(ctx) {
        async function pickDirectory() {
          const desktop = globalThis.__DSH_DIRECTORY_PICKER__
          if (desktop && typeof desktop.pick === 'function') return desktop.pick()
          if (ctx.uiWorkspace && typeof ctx.uiWorkspace.pickDirectory === 'function') {
            return ctx.uiWorkspace.pickDirectory()
          }
          throw new Error('当前环境不支持系统目录选择')
        }

        function SettingsPage() {
          const [cfg, setCfg] = React.useState(null)
          const [info, setInfo] = React.useState(null)
          const [status, setStatus] = React.useState('')
          const [busy, setBusy] = React.useState('')
          const [baseInput, setBaseInput] = React.useState(readBase())
          const [stats, setStats] = React.useState(null)
          const [update, setUpdate] = React.useState({ current: '', latest: '', hasUpdate: false, checked: false, error: '' })
          const [configJson, setConfigJson] = React.useState('')
          const [configError, setConfigError] = React.useState('')
          const [notices, setNotices] = React.useState({})
          const noticeTimers = React.useRef({})
          const noticeSerial = React.useRef(0)

          const dismissNotices = React.useCallback(() => {
            Object.values(noticeTimers.current).forEach((timer) => clearTimeout(timer))
            noticeTimers.current = {}
            noticeSerial.current += 1
            setNotices({})
          }, [])

          const notify = React.useCallback((slot, text, isError) => {
            noticeSerial.current += 1
            const seq = noticeSerial.current
            // 同一时间只显示一条提示，新提示会替换旧提示。
            Object.values(noticeTimers.current).forEach((timer) => clearTimeout(timer))
            noticeTimers.current = {}
            setNotices({ [slot]: { text, isError: Boolean(isError), seq } })
            noticeTimers.current[slot] = setTimeout(() => {
              setNotices((previous) => {
                if (!previous[slot] || previous[slot].seq !== seq) return previous
                return {}
              })
            }, isError ? 4000 : 1500)
          }, [])

          React.useEffect(() => () => {
            Object.values(noticeTimers.current).forEach((timer) => clearTimeout(timer))
          }, [])

          function noticeLine(slot) {
            const notice = notices[slot]
            if (!notice) return null
            return h('div', {
              key: `${slot}-${notice.seq}`,
              role: notice.isError ? 'alert' : 'status',
              'aria-live': notice.isError ? 'assertive' : 'polite',
              'aria-atomic': 'true',
              ref: (element) => {
                const reduceMotion = typeof window.matchMedia === 'function'
                  && window.matchMedia('(prefers-reduced-motion: reduce)').matches
                if (element && typeof element.animate === 'function' && !reduceMotion) {
                  element.animate(
                    [{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'translateY(0)' }],
                    { duration: 180, easing: 'ease-out' },
                  )
                }
              },
              style: {
                fontSize: 12,
                lineHeight: 1.5,
                marginTop: -4,
                marginBottom: 8,
                opacity: notice.isError ? 1 : 0.8,
                color: notice.isError ? 'var(--dsw-alias-state-error-primary, #ef4444)' : 'inherit',
                wordBreak: 'break-word',
              },
            }, notice.text)
          }

          const loadStats = React.useCallback(async (force) => {
            try {
              const data = await call(readBase(), force ? '/stats?refresh=1' : '/stats')
              setStats(data)
              return true
            } catch {
              return false
            }
          }, [])

          const refresh = React.useCallback(async () => {
            const data = await call(readBase(), '/config')
            setCfg(data.config)
            setInfo(data)
            setUpdate((previous) => ({ ...previous, current: data.version || previous.current }))
            return data
          }, [])

          const loadConfigJson = React.useCallback(async () => {
            try {
              const data = await call(readBase(), '/ocs/config')
              setConfigJson(data.json || '')
              setConfigError('')
            } catch (error) {
              setConfigJson('')
              setConfigError(error.message)
            }
          }, [])

          React.useEffect(() => {
            refresh().catch((error) => setStatus(`无法连接答题服务：${error.message}`))
            loadStats(false)
            loadConfigJson()
          }, [refresh, loadStats, loadConfigJson])

          async function save(patch, note, slot) {
            dismissNotices()
            setBusy('save')
            try {
              const data = await call(readBase(), '/config', { config: patch })
              setCfg(data.config)
              if (slot) notify(slot, note || '已保存')
              else setStatus(note || '已保存')
            } catch (error) {
              if (slot) notify(slot, `保存失败：${error.message}`, true)
              else setStatus(`保存失败：${error.message}`)
              setBusy('')
              return
            }
            try {
              if (patch.port !== undefined) {
                // The server restarts on the new port; follow it so later calls work.
                try {
                  const url = new URL(readBase())
                  url.port = String(patch.port)
                  writeBase(url.origin)
                  setBaseInput(url.origin)
                  await new Promise((resolve) => setTimeout(resolve, 500))
                } catch {}
              }
              await refresh()
              await loadStats(false)
              await loadConfigJson()
            } catch {
              // 配置已经保存成功；这里只是刷新界面数据，失败时不能改写成“保存失败”。
            } finally {
              setBusy('')
            }
          }

          async function checkUpdate() {
            dismissNotices()
            setBusy('check-update')
            try {
              const data = await call(readBase(), '/update/check?force=1')
              setUpdate({
                current: data.current || update.current,
                latest: data.latest || '',
                hasUpdate: Boolean(data.hasUpdate),
                checked: true,
                error: data.error || '',
              })
              if (data.error) notify('update', `检查更新失败：${data.error}`, true)
              else if (data.hasUpdate) notify('update', `发现新版本 ${data.latest}`)
              else notify('update', `已是最新版本 ${data.current}`)
            } catch (error) {
              notify('update', `检查更新失败：${error.message}`, true)
            } finally {
              setBusy('')
            }
          }

          async function applyUpdate() {
            dismissNotices()
            if (!update.hasUpdate) return
            if (typeof window.confirm === 'function' && !window.confirm(`升级到 ${update.latest} 吗？升级后 DSH 会重新加载插件。`)) return
            setBusy('apply-update')
            try {
              const data = await call(readBase(), '/update/apply', { version: update.latest })
              if (data.ok) {
                notify('update', `升级成功！已升级到 ${data.to}，刷新页面后生效`)
                setUpdate((previous) => ({ ...previous, current: data.to, latest: data.to, hasUpdate: false }))
              } else {
                notify('update', `升级失败：${data.message || '未知错误'}`, true)
              }
            } catch (error) {
              notify('update', `升级失败：${error.message}`, true)
            } finally {
              setBusy('')
            }
          }

          async function copyConfigJson() {
            dismissNotices()
            if (!configJson) {
              notify('configCopy', `复制失败：尚未读到题库配置${configError ? `（${configError}）` : ''}`, true)
              return
            }
            try {
              await copyText(configJson)
              notify('configCopy', '复制成功！')
            } catch (error) {
              notify('configCopy', `复制失败：${error.message}（可以手动全选文本框内容）`, true)
            }
          }

          async function copyEmail() {
            dismissNotices()
            try {
              await copyText(CONTACT_EMAIL)
              notify('contact', '复制成功！')
            } catch (error) {
              notify('contact', `复制失败：${error.message}`, true)
            }
          }

          async function chooseDirectory(key, note, slot) {
            dismissNotices()
            setBusy(key)
            try {
              const dir = await pickDirectory()
              if (dir) await save({ [key]: dir }, note || '已选择目录', slot)
            } catch (error) {
              if (slot) notify(slot, `选择目录失败：${error.message}`, true)
              else setStatus(`选择目录失败：${error.message}`)
            } finally {
              setBusy('')
            }
          }

          async function exportBank() {
            dismissNotices()
            setBusy('export')
            try {
              const dir = await pickDirectory()
              if (!dir) return
              const data = await call(readBase(), '/bank/export', { dir })
              if (data.ok) notify('bankIo', `导出成功！共 ${data.count} 条`)
              else notify('bankIo', data.msg || '导出失败', true)
              await refresh()
            } catch (error) {
              notify('bankIo', `导出失败：${error.message}`, true)
            } finally {
              setBusy('')
            }
          }

          async function importBank(event) {
            dismissNotices()
            const file = event.target.files && event.target.files[0]
            if (!file) return
            setBusy('import')
            try {
              const content = await file.text()
              const data = await call(readBase(), '/bank/import', { content })
              if (data.ok) notify('bankIo', `导入成功！已导入 ${data.imported} 条，当前共 ${data.total} 条`)
              else notify('bankIo', data.msg || '导入失败', true)
              await refresh()
            } catch (error) {
              notify('bankIo', `导入失败：${error.message}`, true)
            } finally {
              setBusy('')
              event.target.value = ''
            }
          }

          async function clearBank() {
            dismissNotices()
            if (typeof window.confirm === 'function' && !window.confirm('确定要清空题库文件吗？此操作不可撤销。')) return
            setBusy('clear')
            try {
              await call(readBase(), '/bank/clear', {})
              notify('bankIo', '清空成功')
              await refresh()
            } catch (error) {
              notify('bankIo', `清空失败：${error.message}`, true)
            } finally {
              setBusy('')
            }
          }

          async function refreshStats() {
            dismissNotices()
            setBusy('stats')
            try {
              const ok = await loadStats(true)
              if (ok) notify('stats', '刷新成功！')
              else notify('stats', '刷新失败', true)
            } finally {
              setBusy('')
            }
          }

          if (!cfg) {
            return h('div', null,
              h('div', { style: title }, 'OCS 答题桥'),
              h('div', { style: hint }, status || '正在读取配置…'),
              h(Row, null,
                h('span', { style: label }, '服务地址'),
                h('input', {
                  style: input,
                  value: baseInput,
                  onChange: (event) => setBaseInput(event.target.value),
                  placeholder: DEFAULT_BASE,
                }),
                h('button', {
                  style: button,
                  onClick: () => {
                    dismissNotices()
                    writeBase(baseInput.trim() || DEFAULT_BASE)
                    setStatus('')
                    refresh().catch((error) => setStatus(`无法连接答题服务：${error.message}`))
                  },
                }, '连接'),
              ),
            )
          }

          const bankFile = info && info.bank ? info.bank.file : ''
          const bankCount = info && info.bank ? info.bank.count : 0
          const record = info ? info.record : {}
          const usage = (stats && stats.usage) || {}
          const today = usage.today || {}
          const total = usage.total || {}
          const wallet = walletOf(stats && stats.balance)
          const answerCost = stats ? stats.sessionCost : undefined
          const statText = (labelText, valueText, note) =>
            h(Row, null,
              h('span', { style: { ...label, flex: '0 0 88px' } }, labelText),
              h('span', { style: { fontSize: 13, fontWeight: 600 } }, valueText),
              note ? h('span', { style: { fontSize: 12, opacity: 0.65 } }, note) : null,
            )

          return h('div', null,
            h('div', { style: { fontSize: 16, fontWeight: 600, marginBottom: 4 } }, `OCS 答题桥${update.current ? ` v${update.current}` : ''}`),
            h('div', { style: hint }, 'OCS 网课助手把题目发到本机接口，插件先用当前配置的模型作答，并把见过的题存进题库；下次同类题目直接查题库，不再消耗 token。'),
            h('div', { style: { fontSize: 12, minHeight: 18, opacity: 0.8, marginBottom: 8 } }, busy ? '处理中…' : status),

            h(Section, { title: 'OCS 题库配置', subtitle: '把下面这段整段粘进 OCS 网课助手 v5.x 插件版的「题库配置」；端口或口令一改，这里会跟着变。' },
              h('textarea', {
                readOnly: true,
                spellCheck: false,
                value: configJson,
                style: {
                  ...input,
                  width: '100%',
                  minHeight: 180,
                  resize: 'vertical',
                  fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
                  fontSize: 12,
                  lineHeight: 1.5,
                  boxSizing: 'border-box',
                },
              }),
              h(Row, null,
                h('button', { style: button, onClick: copyConfigJson }, '一键复制'),
                h('span', { style: { fontSize: 12, opacity: 0.7 } }, '口令会原样写进配置里（OCS 需要带着它请求）。'),
              ),
              noticeLine('configCopy'),
            ),

            h(Section, { title: '版本与更新', subtitle: '从 npm 检查 dsh-ocs-bridge 的新版本，并可以直接在这里升级。' },
              statText('当前版本', update.current ? `v${update.current}` : '读取中…', ''),
              statText('最新版本', update.latest ? `v${update.latest}` : (update.checked ? '未知' : '还没检查'), update.hasUpdate ? '有新版本可升级' : (update.checked && update.latest ? '已是最新' : '')),
              h(Row, null,
                h('button', { style: button, disabled: busy !== '', onClick: checkUpdate }, busy === 'check-update' ? '检查中…' : '检查更新'),
                h('button', {
                  style: { ...button, opacity: update.hasUpdate ? 1 : 0.5, cursor: update.hasUpdate ? 'pointer' : 'not-allowed' },
                  disabled: busy !== '' || !update.hasUpdate,
                  onClick: applyUpdate,
                }, busy === 'apply-update' ? '升级中…' : '一键升级'),
              ),
              noticeLine('update'),
            ),

            h(Section, { title: '用量与余额', subtitle: '数字来自本插件自己的统计；花费由已安装的 cost-meter 计价。' },
              statText('账户余额', wallet ? money(Number(wallet.balance)) : '读取中…', wallet ? `（${wallet.currency}）` : ''),
              statText('今日答题', `${Number(today.calls) || 0} 次`, `${tokens(today.tokens)} tokens（输入 ${tokens(today.input)} · 输出 ${tokens(today.output)}）`),
              statText('累计答题', `${Number(total.calls) || 0} 次`, `${tokens(total.tokens)} tokens（输入 ${tokens(total.input)} · 输出 ${tokens(total.output)}）`),
              statText('本对话花费', answerCost ? money(answerCost.costCny ?? answerCost.cost) : '—', answerCost ? `${Number(answerCost.calls) || 0} 次模型调用` : '需要 cost-meter 插件'),
              h(Row, null,
                h('button', { style: button, disabled: busy !== '', onClick: refreshStats }, busy === 'stats' ? '刷新中…' : '刷新用量'),
                h('span', { style: { fontSize: 12, opacity: 0.7 } }, '每道题的 token 和费用也会写进下面的解题记录对话。'),
              ),
              noticeLine('stats'),
            ),

            h(Section, { title: '题库', subtitle: '题库是 JSONL 文件，一行一道题，可以直接分享给别人导入。' },
              h(Row, null,
                h('label', { style: { fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 } },
                  h('input', {
                    type: 'checkbox',
                    checked: Boolean(cfg.bankEnabled),
                    onChange: (event) => save({ bankEnabled: event.target.checked }, event.target.checked ? '已开启题库优先匹配' : '已关闭题库优先匹配', 'bankEnabled'),
                  }),
                  '优先查题库（命中即返回，不花 token）',
                ),
              ),
              noticeLine('bankEnabled'),
              h(Row, null,
                h('label', { style: { fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 } },
                  h('input', {
                    type: 'checkbox',
                    checked: Boolean(cfg.bankSave),
                    onChange: (event) => save({ bankSave: event.target.checked }, event.target.checked ? '已开启自动入库' : '已关闭自动入库', 'bankSave'),
                  }),
                  '把 AI 答过的题存入题库',
                ),
              ),
              noticeLine('bankSave'),
              h(Row, null,
                h('span', { style: label }, '题库目录'),
                h('span', { style: { fontSize: 12, opacity: 0.75, flex: '1 1 260px', wordBreak: 'break-all' } }, info && info.bank ? info.bank.file : ''),
                h('button', { style: button, disabled: busy !== '', onClick: () => chooseDirectory('bankDir', '题库目录已更新', 'bankDir') }, '选择目录…'),
                h('button', { style: button, disabled: busy !== '', onClick: () => save({ bankDir: '' }, '已恢复默认', 'bankDir') }, '默认'),
              ),
              noticeLine('bankDir'),
              h(Row, null,
                h('span', { style: label }, '导入题库'),
                h('label', { style: { ...button, display: 'inline-block' }, onClick: dismissNotices },
                  busy === 'import' ? '导入中…' : '选择文件…',
                  h('input', {
                    type: 'file',
                    accept: '.jsonl,.json,.txt',
                    style: { display: 'none' },
                    onChange: importBank,
                  }),
                ),
                h('button', { style: button, disabled: busy !== '', onClick: exportBank }, busy === 'export' ? '导出中…' : '导出到目录…'),
                h('button', { style: button, disabled: busy !== '', onClick: clearBank }, '清空题库'),
              ),
              noticeLine('bankIo'),
              h('div', { style: value }, `当前共 ${bankCount} 条`),
            ),

            h(Section, { title: '解题记录', subtitle: '每道题都会自动写进工作区里的一个对话，方便回看。' },
              h(Row, null,
                h('label', { style: { fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 } },
                  h('input', {
                    type: 'checkbox',
                    checked: Boolean(cfg.recordEnabled),
                    onChange: (event) => save({ recordEnabled: event.target.checked }, event.target.checked ? '已开启解题记录' : '已关闭解题记录', 'recordEnabled'),
                  }),
                  '记录解题过程',
                ),
              ),
              noticeLine('recordEnabled'),
              h(Row, null,
                h('span', { style: label }, '对话名称'),
                h('input', {
                  style: input,
                  value: cfg.recordSessionName || '',
                  onChange: (event) => setCfg({ ...cfg, recordSessionName: event.target.value }),
                  onBlur: () => {
                    if ((cfg.recordSessionName || '') !== (info.config.recordSessionName || '')) {
                      save({ recordSessionName: cfg.recordSessionName || '' }, '对话名称已保存', 'recordName')
                    }
                  },
                }),
              ),
              noticeLine('recordName'),
              h(Row, null,
                h('span', { style: label }, '记录目录'),
                h('span', { style: { fontSize: 12, opacity: 0.75, flex: '1 1 260px', wordBreak: 'break-all' } }, record.dir || ''),
                h('button', { style: button, disabled: busy !== '', onClick: () => chooseDirectory('recordDir', '记录目录已更新', 'recordDir') }, '选择目录…'),
                h('button', { style: button, disabled: busy !== '', onClick: () => save({ recordDir: '' }, '已恢复默认', 'recordDir') }, '默认'),
              ),
              noticeLine('recordDir'),
              h('div', { style: value }, record.sessionId ? `当前对话：${record.sessionId}` : '还没有创建记录对话，下一道题会自动创建。'),
            ),

            h(Section, { title: '服务', subtitle: '改了端口后，OCS 题库配置里的 url 也要一起改。' },
              h(Row, null,
                h('span', { style: label }, '端口'),
                h('input', {
                  style: { ...input, flex: '0 1 120px' },
                  type: 'number',
                  value: cfg.port,
                  onChange: (event) => setCfg({ ...cfg, port: Number(event.target.value) }),
                  onBlur: () => {
                    const port = Number(cfg.port)
                    if (port && port !== info.config.port) save({ port }, `端口已改为 ${port}，请同步修改 OCS 的 url`, 'port')
                  },
                }),
                h('span', { style: { fontSize: 12, opacity: 0.7 } }, `接口：${readBase()}/tiku`),
              ),
              noticeLine('port'),
              h(Row, null,
                h('span', { style: label }, '访问口令'),
                h('input', {
                  style: input,
                  value: cfg.token || '',
                  placeholder: '留空表示不校验',
                  onChange: (event) => setCfg({ ...cfg, token: event.target.value }),
                  onBlur: () => {
                    if ((cfg.token || '') !== (info.config.token || '')) save({ token: cfg.token || '' }, '口令已保存', 'token')
                  },
                }),
              ),
              noticeLine('token'),
            ),

            h(Section, { title: '联系作者', subtitle: '如有遇到问题、或者想提供建议，欢迎向作者发送邮件' },
              h(Row, null,
                h('span', { style: { fontSize: 13, wordBreak: 'break-all', flex: '1 1 260px' } }, CONTACT_EMAIL),
                h('button', { style: button, onClick: copyEmail }, '一键复制'),
              ),
              noticeLine('contact'),
            ),
          )
        }

        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            { name: 'settings.section', id: 'ocs-bridge', order: 200, label: () => 'OCS 答题桥' },
            SettingsPage,
          ),
        )
      },
    }
  },
})
