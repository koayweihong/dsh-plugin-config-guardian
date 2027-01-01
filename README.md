# 插件守护（dsh-plugin-config-guardian）

为 DeepSeek Harness（DSH）`0.4.0-rc.2` 提供三条**按需触发**的本地插件配置守护命令。零定时器、零常驻监听、零运行时 token 开销。详细说明见 [docs/DETAIL.md](docs/DETAIL.md)。

- `/guard snapshot` — 快照全部插件行与配置到 `workspace/.dsh-guardian/snapshots/`
- `/guard check` — 检查插件版本声明对 DSH 0.4.0-rc.2 的兼容性（只读）
- `/guard rollback <快照文件>` — 先写回滚前快照，再逐行恢复；失败即停

GitHub：<https://github.com/koayweihong/dsh-plugin-config-guardian> · npm：<https://www.npmjs.com/package/dsh-plugin-config-guardian> · 索引（GitHub Pages，精确时间戳）：`https://koayweihong.github.io/dsh-plugin-config-guardian/market/index.json`

## 安装

- **本地 / 开发**：DSH 的 **插件 → 添加插件** 选择本目录（或 `plugin_manager install_bundle`，目标为本目录绝对路径）。包名 `dsh-plugin-config-guardian`，声明 `engines.dsh: ^0.4.0-rc.2`。
- **已发布（npm 0.1.0）**：`dsh-plugin-config-guardian@0.1.0`（<https://www.npmjs.com/package/dsh-plugin-config-guardian>）。索引直接用 **GitHub Pages** `https://koayweihong.github.io/dsh-plugin-config-guardian/market/index.json`（精确时间戳，已验证 200；备选 jsDelivr GitHub 镜像 `https://cdn.jsdelivr.net/gh/koayweihong/dsh-plugin-config-guardian@v0.1.0/market/index.json`、npm 版 `https://cdn.jsdelivr.net/npm/dsh-plugin-config-guardian@0.1.0/market/index.json`）：开启实验性 **Custom plugin indexes** → **发现（Discover）→ 添加索引源** → 安装；或直接安装 npm 包。

## 发布（维护者）

完整步骤见 [docs/PUBLISHING.md](docs/PUBLISHING.md)。要点：

1. `npm stage publish . --access public` 暂存 → 在 npmjs.com **Staged Packages**（或 `npm stage approve <id>`）用 2FA 批准（npm 现已要求发布交互式 2FA，直发 `npm publish` 会 `EOTP`）。
2. 发布后更新 `market/index.json` 的 `publishTimestamp` 为真实发布时间（或用官方参考生成器重新生成）。
3. 索引已托管：GitHub Pages（`https://koayweihong.github.io/dsh-plugin-config-guardian/market/index.json`，精确时间戳，已验证 200）与 jsDelivr GitHub 镜像 / npm tarball 路径。
4. 仓库加 `dsh-plugin` topic，回填 `author`/`homepage`/`repository`。

## 开发与测试

- `test/semver-equivalence.mjs`：`lib/semver-check.js`（零依赖 semver 判定）与安装内真实 node-semver 对照（1400+ 组合 0 差异 + 4 项预发布宽松判定用例）。
- `test/offline-harness.mjs`：完整 mock 五服务驱动真实 `index.js`，64 项断言（HMR dispose 基线、沙箱围栏、故障可见性、schemaVersion 校验、自身行重载后日志指针跳过、官方内置包不计问题、自身行按 name 兜底识别、预发布 peer 归“提示”等）。
- `test/validate-market-index.mjs`：用官方 `@deepseek-ai/dsh-plugin-market-index` 校验两个 format-1 索引文件。

运行方式（经 DSH 运行时提供 Node）：

```powershell
$env:ELECTRON_RUN_AS_NODE='1'
& $env:DSH_NODE_EXECUTABLE .\test\offline-harness.mjs
```

## 结构

- `index.js` — 唯一入口；按命令分函数（snapshot/check/rollback）+ 公共 util；新增子命令只需在 `SUBCOMMANDS` 表加一行并新增一个函数。
- `lib/semver-check.js` — 零依赖 semver 范围判定（对齐 node-semver 语义，支持 peer “提示”用的预发布宽松判定）。
- `market/` — 可托管的 format-1 索引与图标（`market/index.json` + `market/icons/guardian.svg`）。
- `docs/DETAIL.md` — 插件详情页文档；`docs/snapshot.example.json` — 真实快照样例（20 行）；`docs/verified-index.example.json` — format-1 索引样例。
- `docs/PUBLISHING.md` — 上架清单。
- `test/` — 离线验收台、semver 对照、索引校验。

## 许可

MIT（见 [LICENSE](LICENSE)）。
