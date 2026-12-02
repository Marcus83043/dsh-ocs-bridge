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
          const [configFile, setConfigFile] = React.useState('')

          const loadStats = React.useCallback(async (force) => {
            try {
              const data = await call(readBase(), force ? '/stats?refresh=1' : '/stats')
              setStats(data)
            } catch {}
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
              const data = await call(readBase(), '/config/json')
              setConfigJson(data.json || '')
              setConfigFile(data.settingsFile || '')
            } catch (error) {
              setConfigJson(`读取失败：${error.message}`)
            }
          }, [])

          React.useEffect(() => {
            refresh().catch((error) => setStatus(`无法连接答题服务：${error.message}`))
            loadStats(false)
            loadConfigJson()
          }, [refresh, loadStats, loadConfigJson])

          async function save(patch, note) {
            setBusy('save')
            try {
              const data = await call(readBase(), '/config', { config: patch })
              setCfg(data.config)
              setStatus(note || '已保存')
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
            } catch (error) {
              setStatus(`保存失败：${error.message}`)
            } finally {
              setBusy('')
            }
          }

          async function checkUpdate() {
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
              if (data.error) setStatus(`检查更新失败：${data.error}`)
              else if (data.hasUpdate) setStatus(`发现新版本 ${data.latest}`)
              else setStatus(`已是最新版本 ${data.current}`)
            } catch (error) {
              setStatus(`检查更新失败：${error.message}`)
            } finally {
              setBusy('')
            }
          }

          async function applyUpdate() {
            if (!update.hasUpdate) return
            if (typeof window.confirm === 'function' && !window.confirm(`升级到 ${update.latest} 吗？升级后 DSH 会重新加载插件。`)) return
            setBusy('apply-update')
            try {
              const data = await call(readBase(), '/update/apply', { version: update.latest })
              if (data.ok) {
                setStatus(`已升级到 ${data.to}，刷新页面后生效`)
                setUpdate((previous) => ({ ...previous, current: data.to, latest: data.to, hasUpdate: false }))
              } else {
                setStatus(`升级失败：${data.message || '未知错误'}`)
              }
            } catch (error) {
              setStatus(`升级失败：${error.message}`)
            } finally {
              setBusy('')
            }
          }

          async function copyConfigJson() {
            try {
              if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(configJson)
              } else {
                throw new Error('浏览器不支持剪贴板')
              }
              setStatus('配置 JSON 已复制到剪贴板')
            } catch (error) {
              setStatus(`复制失败：${error.message}（可以手动全选文本框内容）`)
            }
          }

          async function chooseDirectory(key, note) {
            setBusy(key)
            try {
              const dir = await pickDirectory()
              if (dir) await save({ [key]: dir }, note ? `${note}：${dir}` : `已选择：${dir}`)
            } catch (error) {
              setStatus(`选择目录失败：${error.message}`)
            } finally {
              setBusy('')
            }
          }

          async function exportBank() {
            setBusy('export')
            try {
              const dir = await pickDirectory()
              if (!dir) return
              const data = await call(readBase(), '/bank/export', { dir })
              setStatus(data.ok ? `已导出 ${data.count} 条到 ${data.file}` : data.msg)
              await refresh()
            } catch (error) {
              setStatus(`导出失败：${error.message}`)
            } finally {
              setBusy('')
            }
          }

          async function importBank(event) {
            const file = event.target.files && event.target.files[0]
            if (!file) return
            setBusy('import')
            try {
              const content = await file.text()
              const data = await call(readBase(), '/bank/import', { content })
              setStatus(data.ok ? `导入 ${data.imported} 条，当前共 ${data.total} 条` : data.msg)
              await refresh()
            } catch (error) {
              setStatus(`导入失败：${error.message}`)
            } finally {
              setBusy('')
              event.target.value = ''
            }
          }

          async function clearBank() {
            if (typeof window.confirm === 'function' && !window.confirm('确定要清空题库文件吗？此操作不可撤销。')) return
            setBusy('clear')
            try {
              await call(readBase(), '/bank/clear', {})
              setStatus('题库已清空')
              await refresh()
            } catch (error) {
              setStatus(`清空失败：${error.message}`)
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
              update.error ? h('div', { style: { fontSize: 12, opacity: 0.7, color: 'red' } }, `检查失败：${update.error}`) : null,
            ),

            h(Section, { title: '用量与余额', subtitle: '数字来自本插件自己的统计；花费由已安装的 cost-meter 计价。' },
              statText('账户余额', wallet ? money(Number(wallet.balance)) : '读取中…', wallet ? `（${wallet.currency}）` : ''),
              statText('今日答题', `${Number(today.calls) || 0} 次`, `${tokens(today.tokens)} tokens（输入 ${tokens(today.input)} · 输出 ${tokens(today.output)}）`),
              statText('累计答题', `${Number(total.calls) || 0} 次`, `${tokens(total.tokens)} tokens（输入 ${tokens(total.input)} · 输出 ${tokens(total.output)}）`),
              statText('本对话花费', answerCost ? money(answerCost.costCny ?? answerCost.cost) : '—', answerCost ? `${Number(answerCost.calls) || 0} 次模型调用` : '需要 cost-meter 插件'),
              h(Row, null,
                h('button', { style: button, disabled: busy !== '', onClick: () => loadStats(true) }, '刷新用量'),
                h('span', { style: { fontSize: 12, opacity: 0.7 } }, '每道题的 token 和费用也会写进下面的解题记录对话。'),
              ),
            ),

            h(Section, { title: '题库', subtitle: '题库是 JSONL 文件，一行一道题，可以直接分享给别人导入。' },
              h(Row, null,
                h('label', { style: { fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 } },
                  h('input', {
                    type: 'checkbox',
                    checked: Boolean(cfg.bankEnabled),
                    onChange: (event) => save({ bankEnabled: event.target.checked }, event.target.checked ? '已开启题库优先匹配' : '已关闭题库优先匹配'),
                  }),
                  '优先查题库（命中即返回，不花 token）',
                ),
              ),
              h(Row, null,
                h('label', { style: { fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 } },
                  h('input', {
                    type: 'checkbox',
                    checked: Boolean(cfg.bankSave),
                    onChange: (event) => save({ bankSave: event.target.checked }, event.target.checked ? '已开启自动入库' : '已关闭自动入库'),
                  }),
                  '把 AI 答过的题存入题库',
                ),
              ),
              h(Row, null,
                h('span', { style: label }, '题库目录'),
                h('span', { style: { fontSize: 12, opacity: 0.75, flex: '1 1 260px', wordBreak: 'break-all' } }, info && info.bank ? info.bank.file : ''),
                h('button', { style: button, disabled: busy !== '', onClick: () => chooseDirectory('bankDir', '题库目录已更新') }, '选择目录…'),
                h('button', { style: button, disabled: busy !== '', onClick: () => save({ bankDir: '' }, '题库目录已恢复默认') }, '默认'),
              ),
              h(Row, null,
                h('span', { style: label }, '导入题库'),
                h('label', { style: { ...button, display: 'inline-block' } },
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
              h('div', { style: value }, `当前共 ${bankCount} 条`),
            ),

            h(Section, { title: '解题记录', subtitle: '每道题都会自动写进工作区里的一个对话，方便回看。' },
              h(Row, null,
                h('label', { style: { fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 } },
                  h('input', {
                    type: 'checkbox',
                    checked: Boolean(cfg.recordEnabled),
                    onChange: (event) => save({ recordEnabled: event.target.checked }, event.target.checked ? '已开启解题记录' : '已关闭解题记录'),
                  }),
                  '记录解题过程',
                ),
              ),
              h(Row, null,
                h('span', { style: label }, '对话名称'),
                h('input', {
                  style: input,
                  value: cfg.recordSessionName || '',
                  onChange: (event) => setCfg({ ...cfg, recordSessionName: event.target.value }),
                  onBlur: () => save({ recordSessionName: cfg.recordSessionName }, '对话名称已保存'),
                }),
              ),
              h(Row, null,
                h('span', { style: label }, '记录目录'),
                h('span', { style: { fontSize: 12, opacity: 0.75, flex: '1 1 260px', wordBreak: 'break-all' } }, record.dir || ''),
                h('button', { style: button, disabled: busy !== '', onClick: () => chooseDirectory('recordDir', '记录目录已更新') }, '选择目录…'),
                h('button', { style: button, disabled: busy !== '', onClick: () => save({ recordDir: '' }, '记录目录已恢复默认') }, '默认'),
              ),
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
                    if (port && port !== info.config.port) save({ port }, `端口已改为 ${port}，请同步修改 OCS 的 url`)
                  },
                }),
                h('span', { style: { fontSize: 12, opacity: 0.7 } }, `接口：${readBase()}/tiku`),
              ),
              h(Row, null,
                h('span', { style: label }, '访问口令'),
                h('input', {
                  style: input,
                  value: cfg.token || '',
                  placeholder: '留空表示不校验',
                  onChange: (event) => setCfg({ ...cfg, token: event.target.value }),
                  onBlur: () => save({ token: cfg.token }, '口令已保存'),
                }),
              ),
            ),

            h(Section, { title: '当前配置', subtitle: configFile ? `保存在 ${configFile}（只读）` : '下面是把当前生效的全部配置拼成的 JSON（只读）。' },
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
                h('span', { style: { fontSize: 12, opacity: 0.7 } }, '口令以 ******** 显示，复制出去不会泄露。'),
              ),
            ),

            h('div', { style: { fontSize: 12, minHeight: 18, opacity: 0.8 } }, busy ? '处理中…' : status),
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
