# OCS 答题桥

把 [OCS 网课助手](https://docs.ocsjs.com/) 的「题库配置」接到本机 **DeepSeek Harness**（DSH），
让刷课脚本把题目交给 DSH 当前登录的模型作答；答过的题会存进本地题库，下次直接命中不花 token。

> 一句话：**OCS 负责抓题，DSH 负责答题，插件在中间开个本地接口。**

[![DSH 插件市场](https://img.shields.io/badge/DSH%20插件市场-已收录-2F6FEB)](https://awesome-dsh-plugin.com/p/Marcus83043/dsh-ocs-bridge/)
[![npm](https://img.shields.io/npm/v/dsh-ocs-bridge)](https://www.npmjs.com/package/dsh-ocs-bridge)
[![license](https://img.shields.io/github/license/Marcus83043/dsh-ocs-bridge)](./LICENSE)

已收录于 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 插件市场：
在 DSH 的 `插件 → 发现` 里搜 **`dsh-ocs-bridge`** 直接安装，详情页见
<https://awesome-dsh-plugin.com/p/Marcus83043/dsh-ocs-bridge/>。

兼容 DSH 0.2.x、0.3.x 与 0.4.x（`engines.dsh`：`>=0.2.0-rc.1 <0.5.0-0`）。

## 快速开始

1. 先装好 **OCS 网课助手**（v5.x）。
2. 点 DSH **左侧栏的「插件」** → **「发现」**（插件市场），搜 `dsh-ocs-bridge`，点 **安装**。
   搜不到时等半天（市场目录每天更新一次），或改用下面第 3 条的「添加插件」。
3. 也可以在「插件 → 添加插件」里输入 `dsh-ocs-bridge`（从 npm 装），点 **安装**。
4. 装完**刷新 DSH 页面**，`设置` 左侧出现 **OCS 答题桥** 即为成功。
5. 把设置页 **OCS 题库配置** 里一键复制的那段 JSON（或下文 [OCS 题库配置](#ocs-题库配置) 那段）粘贴进 **OCS 网课助手 v5.x** 的「题库配置」。
6. 浏览器打开 <http://127.0.0.1:38471/health> 看到 `ok:true` 就能用了。

> 不走插件市场也行：`添加插件` 支持 **Git 仓库** 和 **本地目录**，填 `github:Marcus83043/dsh-ocs-bridge`，
> 或下载 [Release](https://github.com/Marcus83043/dsh-ocs-bridge/releases) 里的 zip 解压后填那个目录路径。

细节、排错、卸载见 [INSTALL.md](./INSTALL.md)。

## 更新插件

装好之后不用再手动下载 zip：打开 `设置 → OCS 答题桥`，最上面的 **版本与更新** 里

- 显示 **当前版本** 和 **最新版本**（最新版本从 npm 查询，带 60 秒缓存）
- 点 **检查更新** 对比一次；有新版时 **一键升级** 按钮会亮起
- 点 **一键升级** 后 DSH 会自己把新版本装上并重新加载插件，**刷新页面**即可

升级走的是 DSH 自带的插件更新接口，所以从 npm 装的人可以用；如果你是从本地目录/Git 装的，DSH 可能拒绝自动替换，这时按原来的方式更新即可。

## 它做什么

- 在 `http://127.0.0.1:38471/tiku` 开一个题库接口（GET/POST 都行）。
- 收到 OCS 发来的题目、选项、题型后，**先查本地题库**；命中就直接回答案，不花 token。
- 没命中才调用本 Profile 里配置的模型（默认 `deepseek-account` / `deepseek-flash`）答题。
- 答完把题目、选项、答案写进题库文件（JSONL），并在工作区里一个专门的对话「OCS 解题记录」里追加一条。
- 相同的题目还会命中内存缓存。

## 常见问题

- **判断题答了还选不中？** OCS 是拿答案和选项文本做比对的（`judgement.ts` 里写死「对/错/正确/错误/√/×/true/false」），所以插件返回的是选项原文，不是 A/B。
- **请求报错 / 没有响应？** 多半是 DSH 没开，或端口被占（改端口后记得同步改 OCS 里的 url）。
- **OCS 里显示「题库答案错误」？** 请求里加 `"debug": true` 再问一次，响应里的 `raw` 是模型原文、`trace` 是解析过程；也可以先清掉那道题的缓存重问。
- **不想花 token？** 设置页把「优先查题库」开着，别人分享的 `ocs-dsh-bank.jsonl` 也能直接导入。

## 设置界面

装好后打开 DSH `设置`，侧栏里会有 **OCS 答题桥** 一页，可以看和改：

- 版本与更新：当前版本、最新版本、**检查更新** 与 **一键升级**
- 用量与余额：账户余额（CNY）、今日/累计答题次数与 token、本记录对话的累计花费（花钱部分需要装 `dsh-cost-meter`，没装也能看 token）
- 题库：是否优先查题库、是否把 AI 答案存进题库、题库目录（用系统目录选择器挑）、**导入（选文件）/ 导出（选目录）/ 清空**
- 解题记录：开关、对话名称、记录目录（用系统目录选择器挑）
- 服务：端口、访问口令
- OCS 题库配置：直接给出**能整段粘进 OCS「题库配置」**的 JSON 数组（端口、口令跟着设置实时变），旁边有 **一键复制** 按钮
- 联系作者：显示作者邮箱，旁边有 **一键复制** 按钮

操作完成后会在对应位置显示一行提示：成功提示约 1.5 秒后自动消失，错误提示保留约 4 秒；点击其他按钮时会立即清除上一条提示。

所有路径都用系统的目录/文件选择框挑，不需要手填。改动会存到 `<profile>/dsh-ocs-bridge/settings.json`，覆盖 `cordis.patch.yml` 里的默认值（patch 会整段替换 config，所以 patch 里要列全它负责的字段）。模型、提示词、超时、并发、缓存这些固定在 `index.js` 的默认值里，界面不开放。

> 设置页是客户端插件，新增/更新后需要**刷新一下 DSH 页面**（或重启 DSH）才会出现。

## OCS 题库配置

在 OCS「题库配置」里粘贴下面这一段（`type` 用 `GM_xmlhttpRequest` 是为了绕过 https 页面对本地 http 的混合内容限制）。

> 最省事的做法：打开设置页 → **OCS 题库配置** → **一键复制**。那段内容会跟着你设的端口、访问口令自动变；如果设了访问口令，`data` 里会自动多一个 `"token": "你的口令"`。

```json
[
  {
    "name": "DSH 本机模型",
    "homepage": "http://127.0.0.1:38471",
    "url": "http://127.0.0.1:38471/tiku",
    "method": "post",
    "contentType": "json",
    "type": "GM_xmlhttpRequest",
    "data": {
      "title": "${title}",
      "options": "${options}",
      "type": "${type}"
    },
    "handler": "return (res) => (res && res.code === 0 && res.data) ? [undefined, res.data.answer] : undefined"
  }
]
```

## 题库文件

- 默认位置：`<当前工作区>/ocs-dsh-bank.jsonl`（可以在设置里改成任意目录）。
- 一行一道题，字段 `q` 题目、`o` 选项文本、`t` 题型、`a` 答案、`at` 时间、`src` 来源（`model` / `shared`）。
- 分享给别人时直接把文件发过去，对方在设置页「题库 → 选择文件…」里挑这个文件即可；也接受 `[{"q":...}]` 形式的 JSON 数组。
- 判断题的答案存的是选项原文（如「对」「错」「正确」），因为 OCS 是拿答案和选项文本比对的。

## 解题记录对话

第一次作答时会自动在工作区里建一个名为「OCS 解题记录」的对话，之后每条都作为一个完整回合追加进去（每题 = 一个 turn，所以它不会像空对话那样被侧栏隐藏）。想关掉或改名字在设置页里改。如果设置了自定义工作目录而它不是已注册的工作区，会话会以该目录创建但不挂在侧栏工作区下。

每题的答案会作为该回合的 `assistant/message` 写入，并带上这次调用的 token 用量；所以除了记录里那行「Token：…」，装了 cost-meter 的话对话里的「本轮费用」也能算出钱。设置页「用量与余额」里的「本对话花费」就是 cost-meter 对这个记录对话的实时计价。

## 配置项（`cordis.patch.yml`）

| 字段 | 默认值 | 说明 |
|---|---|---|
| `host` | `127.0.0.1` | 只监听本机 |
| `port` | `38471` | 端口 |
| `token` | 空 | 设了以后 OCS 请求必须带同值 `token` |
| `bankEnabled` | `true` | 优先查题库 |
| `bankDir` | 空 | 题库目录，空 = 最近使用的那个工作区 |
| `bankFile` | 空 | 直接指定题库文件路径；留空则用 `<bankDir>/ocs-dsh-bank.jsonl` |
| `bankSave` | `true` | 把 AI 答案写进题库 |
| `recordEnabled` | `true` | 追加解题记录 |
| `recordSessionName` | `OCS 解题记录` | 记录对话的名字 |
| `recordDir` | 空 | 记录对话的工作目录，空 = 题库目录 |

下面这些只在 `index.js` 的 `DEFAULTS` 里改（设置页与 patch 都不开放）：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `provider` | `deepseek-account` | 模型路由 |
| `model` | `deepseek-flash` | 模型 id |
| `reasoningEffort` | `low` | 推理档位，空则用模型默认 |
| `systemPrompt` | 空 | 覆盖内置答题提示词 |
| `timeoutMs` | `90000` | 单题超时 |
| `maxTokens` | `512` | 单题输出上限 |
| `cacheSize` | `300` | 内存缓存条数 |
| `concurrency` | `2` | 同时进行的模型调用数 |

## 接口

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/health` | 自检：模型、缓存条数、题库条数、记录会话、当前版本 |
| GET | `/version` | 当前插件版本 |
| GET | `/update/check` | 查 npm 上的最新版本（`?force=1` 跳过缓存），返回 `current` / `latest` / `hasUpdate` |
| POST | `/update/apply` | 一键升级，body `{ "version": "1.4.4" }` 可省略（默认用最新版） |
| GET/POST | `/tiku`（或 `/`） | 答题接口 |
| GET | `/config` | 读设置（含题库/记录状态、settings.json 路径） |
| POST | `/config` | 改设置，body `{ "config": { ... } }` |
| GET | `/ocs/config` | 可直接粘进 OCS「题库配置」的 JSON 数组（跟着当前端口/口令变），设置页的只读文本框用它 |
| GET | `/bank?limit=20` | 题库状态与最近条目 |
| POST | `/bank/import` | 导入，body `{ "content": "..." }`（设置页用这个）、`{ "path": "..." }` 或 `{ "dir": "..." }`（导入目录下全部 .jsonl） |
| POST | `/bank/export` | 导出，body `{ "dir": "..." }`（写入该目录的 `ocs-dsh-bank.jsonl`）或 `{ "path": "..." }` |
| POST | `/bank/clear` | 清空题库 |
| GET | `/record/session` | 记录会话 id |
| GET/POST | `/stats` | 用量与余额：今日/累计 token、账户余额、本对话花费（`?refresh=1` 强制刷余额） |

## 可选请求字段

POST JSON 除 `title` / `options` / `type` 外还可带：

| 字段 | 说明 |
|---|---|
| `provider` / `model` | 本次请求临时换模型路由 |
| `reasoningEffort` | 本次请求的推理档位（`low` / `high` 等） |
| `systemPrompt` | 临时覆盖系统提示词（填空、术语太偏时有用） |
| `debug` | 为 `true` 时响应里附 `raw`（模型原文）和 `trace`（解析过程），排查答错用 |
| `token` | 配置里设了 `token` 时必填 |

请求体请用 UTF-8 发送（`content-type: application/json; charset=utf-8`），否则中文会变成问号，模型只能瞎猜。

## 许可证

MIT，见 [LICENSE](./LICENSE)。
