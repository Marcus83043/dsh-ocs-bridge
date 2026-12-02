# 发版清单（本项目内部约定）

## 1. 版本号

同步修改 `package.json` 的 `version` 与 `index.js` 里 `getBalance({ version: ... })`，两处必须一致。

## 2. Release 标题格式（硬性约定）

```
<包名> <版本号>
```

例：

```
dsh-ocs-bridge 1.4.1
dsh-ocs-bridge 1.4.0
```

- 只有「包名 + 一个空格 + 版本号」，**不加任何前缀或后缀**。
- 不要写 `— 文档修正`、`v1.4.1 修复 xxx`、`Release v1.4.1` 之类的修饰。
- Tag 仍然是 `v<版本号>`（如 `v1.4.1`）。

## 3. 发布命令

```bash
# 1) 提交并打 tag
git add -A && git commit -m "release: 1.4.1"
git tag v1.4.1 && git push origin main && git push origin v1.4.1

# 2) npm（令牌写进项目目录 .npmrc，用完删掉）
pnpm publish --access public --no-git-checks

# 3) Release（标题严格按第 2 节）
git archive --format=zip -o dsh-ocs-bridge-1.4.1.zip v1.4.1
gh release create v1.4.1 dsh-ocs-bridge-1.4.1.zip \
  --title "dsh-ocs-bridge 1.4.1" --notes-file notes.md --latest
```

## 4. 发布后核对

- `https://registry.npmjs.org/dsh-ocs-bridge/latest` → `version` 是新版本号
- `https://api.github.com/repos/Marcus83043/dsh-ocs-bridge/releases/latest` → `name` 等于标题格式、`tag_name` 等于 `v<版本号>`
- `main` 分支的 `package.json` 与 npm 上的一致

若 npm 显示已发布但 `latest` 还停在旧版本，手动推一下 dist-tag：

```bash
curl -X PUT -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  --data '"1.4.1"' https://registry.npmjs.org/-/package/dsh-ocs-bridge/dist-tags/latest
```

（npm 现在的 staged publishing 会先生成 `0.0.0-stage` 占位版，公共 CDN 也可能滞后几十秒，属正常。）
