# 插件守护（Plugin guardian）

为 DSH 0.4.0-rc.2 提供三条**按需触发**的本地插件配置守护命令。无定时器、无常驻监听、
不写会话日志、零运行时 token 开销；所有数据只落在工作区的快照文件里（外加 storage
`guardian` 域中一条最近操作的日志指针）。

## 命令

### `/guard snapshot`

经 `configEditor` 读取全部插件行及其生效配置，写入
`<工作区>/.dsh-guardian/snapshots/<ISO 时间>.json`（`schemaVersion: 1`；Windows 文件名
不允许冒号，时间里的 `:` 与 `.` 已替换为 `-`）。超过保留份数（默认 20，可配置）的旧快照
自动清理；回滚前快照不参与清理。成功提示包含「本地配置，勿外传」。

### `/guard check`

逐个插件行读取 `engines.dsh`（无则看 `@deepseek-ai/dsh*` peerDependencies 范围），对
`0.4.0-rc.2` 判定：兼容 / 可能不兼容 / 未声明；官方 `@deepseek-ai/*` 包未声明版本范围的
归为「官方内置」（随应用版本，不列为问题）；只声明了 peer 范围且仅因预发布语义（如
`"*"`、`">=0.0.1-rc <2"` 对 `0.4.0-rc.2`）不严格匹配的归为「提示」（运行时可能仍加载，
不列为问题）。全程只读。输出先给汇总计数（兼容 / 官方内置 / 提示 / 问题，问题再分可能不兼容
与未声明），只逐行展开问题插件（含原因）。包目录解析与 DSH 自身的 Config 检查器使用同一机制。

### `/guard rollback <快照文件>`

先写入一份「回滚前快照」（`pre-rollback-<时间>.json`），再经 `configEditor` **逐行**恢复
快照中的配置。任一行失败立即停止，并列出已恢复 / 未恢复清单与原因；绝不清空配置、绝不
跳过校验。最终生效状态以 DSH 实际应用结果为准。快照名只接受快照目录内的纯文件名；
`schemaVersion` 不符会给出可读错误且不做任何修改。恢复 guardian 自身行会触发热重载并
关闭存储域；存储日志指针属辅助信息，此时静默跳过、不产生告警（快照文件才是持久事实）。

## 配置（全部可调）

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `snapshotDir` | `.dsh-guardian/snapshots` | 快照目录；相对路径基于会话工作区根 |
| `keep` | 20 | 保留的普通快照份数（1–500） |
| `outputLimit` | 50 | 每条命令输出的行数上限（5–500），超限截断并提示 |

## 安全与边界

- 文件读写只走 `ctx.fs`，写入附带按会话解析的沙箱策略：`read-only` 模式下写失败会给出
  可见报错；`workspace-write` 模式下只允许写入会话工作区。
- 配置读写只走 `configEditor`；不直接改 `cordis.patch.yml`。
- 不申请任何宽权限、不提权；异常一律以可读文本输出，不静默失败。
- 更新友好：读取快照先校验 `schemaVersion`；本插件声明 `engines.dsh: ^0.4.0-rc.2`。

## 随包文件

- `market/index.json` + `market/icons/guardian.svg`：可直接托管的 format-1 插件索引
  （含本包条目；`publishTimestamp` 发布后换为 npm 实际发布时间，或用官方参考生成器重生）。
- `docs/verified-index.example.json`：与 `market/index.json` 同结构的 format-1 索引样例
  （经官方 `@deepseek-ai/dsh-plugin-market-index` 校验）。
- `docs/snapshot.example.json`：真实快照样例，直接取自本机真实快照
  `2026-12-30T14-06-18-868Z.json`（`/guard snapshot` 实测产出）的前 19 行 + guardian 行；
  信封与 `snapshot` 输出逐键一致（schemaVersion/format/guardianVersion/dshVersion/
  createdAt/rows），行结构为 `{id, name, config}`（patch id，非 `include:` 前缀）。
- `test/validate-market-index.mjs`：用官方索引校验器校验两个 format-1 文件。
- `test/semver-equivalence.mjs`：将 `lib/semver-check.js`（零依赖 semver 判定）与
  安装内真实 node-semver 对照验证（1400+ 组合，0 差异；另含 4 项预发布宽松判定用例）；
  经 DSH 运行时执行。
- `test/offline-harness.mjs`：用完整 mock 的 commands/configEditor/storage/fs/
  sandboxPolicy 驱动真实 `index.js` 的 64 项断言（HMR dispose 回基线 ×3、read-only
  写失败可见、workspace-write 围栏、configEditor 拒写/快照目录不可写/版本缺失三类
  故障可读报错、schemaVersion 校验、输出截断、自身行最后、域降级警告、自身行重载后
  日志指针跳过、官方内置包不计问题、自身行按 name 兜底识别、预发布 peer 归“提示”）。
