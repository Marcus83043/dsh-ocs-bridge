# 安装 OCS 答题桥

这个插件让 [OCS 网课助手](https://docs.ocsjs.com/) 把题目发给本机的 DeepSeek Harness（DSH）作答，
并在本机留一个题库，重复的题不再花 token。

插件是 **Host-only 插件 + 一个客户端设置页**，没有 npm 依赖，不需要联网安装依赖包。

## 需要什么

| 必需 / 可选 | 说明 |
|---|---|
| DSH Desktop `0.2.x` | 本插件用到的 `ctx.llm` / `ctx.agents` / `ctx.get('profileContext')` 在这些版本里 |
| OCS 网课助手脚本 | 装在超星/学习通页面上的那个油猴脚本，用 **v5.x 插件版** |
| dsh-cost-meter（可选） | 想在设置页看到「花了多少钱」就装它；不装也能看到 token 数 |

## 安装（首选插件市场）

### 1. 插件市场（推荐）

1. 点 DSH **左侧栏的「插件」** → **「添加插件」**。
2. 输入 `dsh-ocs-bridge`，点 **安装**。
3. **刷新 DSH 页面**，打开 `设置`，左侧列表最下面应该出现 **OCS 答题桥**。

### 2. 从 Git 仓库或本地目录装

「添加插件」也支持 Git 仓库和本地目录，二选一：

- Git 仓库：填 `github:Marcus83043/dsh-ocs-bridge`（或 `https://github.com/Marcus83043/dsh-ocs-bridge`）。
- 本地目录：下载 [Release](https://github.com/Marcus83043/dsh-ocs-bridge/releases) 里的 zip，解压到一个**不会被清理**的目录，
  然后填该目录的绝对路径，例如 `C:\Users\<你>\Documents\dsh-ocs-bridge`（本地目录安装是软链接，删了源目录插件就坏了）。

### 3. 让 agent 装

在 DSH 里新开对话，说：

> 用 plugin_manager 的 install_bundle，target 传 `github:Marcus83043/dsh-ocs-bridge`（或本地目录绝对路径）。

出现授权提示时允许，装完刷新页面。

## 装完自检

- 浏览器打开 <http://127.0.0.1:38471/health>，应返回 `{"ok":true,...}`。
- 设置页 `OCS 答题桥` 里能看到「OCS 题库配置 / 版本与更新 / 用量与余额 / 题库 / 解题记录 / 服务」几组。
- 端口被占的话，在设置页「服务 → 端口」改一个（比如 38472），然后点「OCS 题库配置 → 一键复制」重新粘一遍。

## 配置 OCS

在 OCS 的「题库配置」里把它加进 JSON 数组（`type` 必须是 `GM_xmlhttpRequest`，
否则 https 页面请求本机 http 会被浏览器拦掉；油猴脚本的 `@connect` 里最好有 `127.0.0.1`）：

```json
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
```

上面这段就是包内 `ocs-题库配置.json` 的内容（默认端口）。更省事的是在设置页「OCS 题库配置」点 **一键复制**——内容会跟着你设的端口和访问口令自动更新。
DSH 要开着，答题时它才是「AI」。

## 第一次用会看到什么

- OCS 每问一题：插件先查本地题库 → 命中就直接返回（0 token）→ 没命中才调模型，答完写进题库。
- DSH 工作区里会自动出现一个「OCS 解题记录」对话，每题一条，含答案、token、用时。
- 装了 dsh-cost-meter 的话，那条记录里的「本轮费用」也能看到钱。

## 更新

`设置 → OCS 答题桥 → 版本与更新` 里点 **检查更新**，会显示当前版本和 npm 上的最新版本；
有新版时 **一键升级** 按钮亮起，点一下让 DSH 自己装好新版本，刷新页面即可。

从本地目录或 Git 装的副本可能不被允许自动替换，那就按原来的方式重新安装一次。
页面里的 **当前配置** 能看到当前生效的完整配置 JSON，并支持一键复制。

## 卸载

`设置 → 插件管理` 里停用/移除，或让 agent 执行 plugin_manager 的 remove_bundle。
卸载不会删题库文件（默认在工作区的 `ocs-dsh-bank.jsonl`）和设置（profile 下的 `dsh-ocs-bridge/settings.json`）。

## 分享题库

题库是纯 JSONL，一行一道题（`q` 题目、`o` 选项、`t` 题型、`a` 答案、`at` 时间、`src` 来源）。
直接把文件发给别人，对方在设置页 `题库 → 选择文件…` 导入即可；也接受 `[{...}]` 形式的 JSON 数组。
