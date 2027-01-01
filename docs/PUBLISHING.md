# 上架清单（发布到 npm + 插件索引）

> **状态：已发布** `dsh-plugin-config-guardian@0.1.0`
> - npm：<https://www.npmjs.com/package/dsh-plugin-config-guardian>
> - 发布时间：`2026-12-31T11:22:40.956Z`（epoch `1798716160`）
> - 现成索引 URL（精确时间戳 `1798716160`，均已验证 200）：
>   - GitHub Pages（推荐）：`https://koayweihong.github.io/dsh-plugin-config-guardian/market/index.json`
>   - jsDelivr GitHub 镜像：`https://cdn.jsdelivr.net/gh/koayweihong/dsh-plugin-config-guardian@v0.1.0/market/index.json`
> - 备选（npm tarball，内为预填时间戳 `1798715124`，早约 17 分钟）：
>   - `https://cdn.jsdelivr.net/npm/dsh-plugin-config-guardian@0.1.0/market/index.json`
>   - `https://unpkg.com/dsh-plugin-config-guardian@0.1.0/market/index.json`
> - 源码仓库：<https://github.com/koayweihong/dsh-plugin-config-guardian>（public；topics：`dsh-plugin`、`deepseek-harness`、`dsh`、`plugin-manager`、`cordis`；Pages 已开启）
> - 说明：本仓库 `market/index.json` 的 `publishTimestamp` 已回填精确值 `1798716160`；npm tarball 内的那份是打包时预填的 `1798715124`（早约 17 分钟，只影响「Publish date」排序展示）。把索引改放仓库/静态主机后即为精确值（见第 3 节）。
> - 本文件记录的是 2026-12 的实况（npm 已强制交互式 2FA + staged publishing）。

## 0. 名称与包信息（已完成）

- 包名：`dsh-plugin-config-guardian`（2026-12-30 查询 npm registry 未被占用；`dsh-plugin-guardian`、`dsh-compat-guardian`、`dsh-guardian`、`dsh-my-guardian` 等均已被他人占用）。
- `package.json` 已：去掉 `private`、`license: MIT`、`keywords`、`files`（含 `README.md`、`LICENSE`、`market`、`docs`）、`engines.dsh: ^0.4.0-rc.2`、保留 `dsh.bundle.patch` 与 `exports`（`./icon`、`./locale/*.json`、`./package.json`）。
- `cordis.patch.yml` 行名 `dsh-plugin-config-guardian`；`index.js` 的 `SELF_PACKAGE` 同步，并保留旧名 `@local/dsh-plugin-guardian` 作为旧快照兼容（`LEGACY_SELF_PACKAGES`）。

## 1. 发布前自检

```sh
npm pack --dry-run          # 核对打包清单（files 字段、体积）
$env:ELECTRON_RUN_AS_NODE='1'
& $env:DSH_NODE_EXECUTABLE test\offline-harness.mjs          # 64 项断言
& $env:DSH_NODE_EXECUTABLE test\semver-equivalence.mjs       # 1420 组合 + 4 项宽松判定
& $env:DSH_NODE_EXECUTABLE test\validate-market-index.mjs    # 官方 format-1 校验器
```

## 2. 发布（staged 暂存 + 2FA 批准）

**现状（2026-12 实测）**：直接 `npm publish` 会被要求交互式 2FA（`EOTP`）；bypass-2FA 的 granular token 正被收紧（2027-01 前后全面吊销，目前只能读 + stage）。因此走 **staged publishing**（npm 11.15+，需账号已开 2FA）：

```sh
# 1) 暂存（不需要 2FA；bypass-2FA token 即可）
npm stage publish . --access public
#    → 输出 stage id；新包首次暂存会生成公开占位版本 0.0.0-stage

# 2) 查看
npm stage list
npm stage view <stage-id>

# 3) 批准（需要本人交互式 2FA：CLI 会打印授权链接；或在 npmjs.com → Staged Packages → Approve）
npm stage approve <stage-id>
```

本次记录：stage id `8a64e220-00a2-4199-b914-55787018f5d2`；用户在网页批准后 `0.1.0` 于 `2026-12-31T11:22:40.956Z` 上线。

> 若你拥有带 Bypass 2FA 的 granular token 且 npm 允许直发，`npm publish --access public` 仍可作为备选；遇到 `EOTP` 就改走上面 staged 流程。

## 3. 索引托管（已就绪）

- **推荐（精确时间戳 `1798716160`，已验证 200）**：GitHub Pages —— `https://koayweihong.github.io/dsh-plugin-config-guardian/market/index.json`（main / 根目录 + `.nojekyll`；2027-01-01 构建成功，返回 `publishTimestamp: 1798716160`、`author: koayweihong`，图标 `market/icons/guardian.svg` 200）。
- **镜像**：jsDelivr GitHub —— `https://cdn.jsdelivr.net/gh/koayweihong/dsh-plugin-config-guardian@v0.1.0/market/index.json`（tag `v0.1.0`；也可用 `@main` 跟最新）。
- **备选（npm tarball）**：`https://cdn.jsdelivr.net/npm/dsh-plugin-config-guardian@0.1.0/market/index.json` / unpkg（tarball 内 `publishTimestamp` 为打包预填 `1798715124`）。
- 仓库：<https://github.com/koayweihong/dsh-plugin-config-guardian>（public；topics：`dsh-plugin` `deepseek-harness` `dsh` `plugin-manager` `cordis`；description 与 homepage 已设）。`icons/guardian.svg` 按索引 URL 相对解析；要求 HTTPS、2xx、不重定向、≤128 MiB。

## 4. 用户侧如何装

- 本地/开发：DSH **插件 → 添加插件** 选择本目录（或 `plugin_manager install_bundle` + 绝对路径）。
- 上架后：
  1. **插件 → 实验性插件 → 开启 Custom plugin indexes**；
  2. **插件 → Discover → Add index source**，填入上面的 `index.json` URL；
  3. 在卡片确认来源为 npm 包 `dsh-plugin-config-guardian` 后安装；或直接安装 npm 包。

## 5. 发布后验证（已完成项打勾）

- [x] npm 页面可见 `dsh-plugin-config-guardian@0.1.0`，`dsh.bundle.patch`、`engines.dsh ^0.4.0-rc.2` 存在（`npm view`）。
- [x] `test/validate-market-index.mjs` 两个索引文件 `OK`。
- [x] jsDelivr / unpkg 索引 URL 返回 200。
- [x] profile 从 npm 安装 `0.1.0` 并激活：`include:guardian` `enabled:true, fiberPhase:active`、Config `status:schema`。
- [x] GitHub 仓库创建（public）+ topics + homepage；源码已推送（首提交 `8d06ca7`，27 文件）；GitHub Pages 已构建成功（`https://koayweihong.github.io/dsh-plugin-config-guardian/market/index.json` 已验证 200，精确时间戳；图标 200）；jsDelivr GitHub 镜像同样 200。
- [x] 降噪后 `/guard check` 真实输出复核（2026-12-31 19:43：兼容 161 / 官方内置 99 / 提示 2 / 问题 5，与预期一致）。
- [ ] 干净 profile 安装复核（可选）。

## 6. 版本节奏

- 每次 bump `version` → 更新 `market/index.json` 的 `versions`（新版本 + publishTimestamp）→ `npm stage publish` → 批准。
- `engines.dsh` 随运行版本更新（当前 `^0.4.0-rc.2`）；快照格式只在 `schemaVersion` 升版时变更，回滚端须继续可读旧版。

## 7. 安全与教训

- **发布 token 用完即删**（npmjs.com → Access Tokens → Delete）；之前贴到聊天里的 **recovery codes 请 Regenerate**；不要在任何聊天/日志里贴 token、恢复码、动态码。
- ⚠️ **教训（2026-12-31 19:24 实测）**：对 `link:` 安装的 bundle 执行 `plugin_manager remove_bundle` 后，被链接的**源码目录内容被清空**（目录 mtime 19:24:01 与操作时间吻合；推断为 remove 流程清理了 link 目标）。本次已从 profile 的 npm 安装副本恢复运行时/文档/market，并从会话重建 `test/`（64 断言 + 1420 组合全过）；但**开发期请务必先 git 提交/备份**，或优先用复制安装而非 link；升级发布版前先备份源码。

## 8. 社区推广记录（2027-01-01）

- DSH Discussions（Show Your Plugins!）：https://github.com/deepseek-ai/deepseek-harness/discussions/17183
- awesome-dsh-plugin PR：https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/28813（data/plugins/koayweihong__dsh-plugin-config-guardian.yml，category dev；PR check SUCCESS）
- GitHub Release：https://github.com/koayweihong/dsh-plugin-config-guardian/releases/tag/v0.1.0
- 仓库 Discussions 已开启；issues 开放。
- 未做（需账号手动）：V2EX / 即刻 / 知乎 发帖。
