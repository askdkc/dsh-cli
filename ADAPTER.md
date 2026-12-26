# Adapter 边界与上游契约

## 边界规则

官方 `@deepseek-ai/*` 包只允许在 `src/dsh-adapter/` 内被 import。
UI 层(`screens/`、`components/`、`ink/`、`hooks/`、`utils/`、`terminal-utils/`)
一律通过 adapter 的 facade(`src/dsh-adapter/types.ts` 的类型 re-export、
`channel.ts`/`plugin.ts` 等运行期服务)间接接触上游。

门禁:`pnpm run verify:boundary`(扫描全部源码,发现越界 import 即失败;
已挂进 `build`)。

## 上游契约

- 宿主 peer 范围为 `*`；Cordis/Schemastery 和 standalone 的 `@deepseek-ai/dsh` 跟随 `latest`，DSH 子包的开发依赖跟随 `next`。
  pnpm 的 frozen-lockfile 检查不允许 `*` 对应 prerelease，所以获取依赖使用 dist-tag。
  兼容性由实际 API、类型和 patch 所有权验证。
- `verify:contract` 检查 blessed list 中的开发依赖是否存在；Cordis/Schemastery 不比较 major；实际 lifecycle、Schema API 和类型检查决定可用性。
- Node 保留既有最低运行环境 `22.19.0`，不因后续 major/奇偶标签排除运行环境；实际启动与 API 检验仍然必需。
- launcher/profile 通过 Node 从 profile 解析实际 bundle patch 的入口与文件，不用产品版号差异决定兼容性。
- 新旧 DSH 版本号本身不触发启动警告或降级提示。缺失 API 仍由 adapter 和集成测试报告。

## Patch Surface

`cordis.patch.yml` 里对官方行的干预已快照到 `patch-surface.snapshot.json`:

- **disabled overrides**：23 行，全部按当前 preset 所有权禁用。
- **config overrides**：8 行，包含 TUI persona、DeepSeek 默认值与隐私设置。
- **inserts**：16 行。共享 host 服务使用 TUI 作用域 id，在官方同 id/name 行
  已启用时自行禁用。preset 使用当前声明式 registry；PTC runtime 由 base 提供。
  不再插入旧目录 roster 或旧 code-runtime 行，不做包版本/缺失 API 分派。

`verify:patch-surface` 的快照只记录 TUI 自己的 inserts/config overrides。
Web 的 insert ID 冲突、禁用所有权和 TUI 与 Web 的有意差异按结构验证，
不按版本索引；上游只改版本号时无需更新快照。
只有 TUI 自己的 surface 有意变化时，审阅后运行
`node --import tsx/esm scripts/verify-patch-surface.ts --snapshot`。
`verify:web-coexistence` 还验证官方服务启用时 TUI 让出所有权，禁用或缺失时由 TUI 提供。

## 上游更新

- manifest 不钉住 DSH 版本；lockfile 记录实际解析结果，普通安装与构建使用 frozen lockfile。
  更新前先审查 `scripts/harness-release-approvals.json` 中的包名和版本，在对应的
  `dshVersions` 中保留当前版本并加入目标版本，运行 `pnpm sync:harness-release-policy`。
  根目录用 `pnpm update:dsh`，便携模板用 `pnpm update:dsh:standalone`。
  两个命令只更新锁文件，验证失败会恢复原文件。认证包单独运行
  `pnpm --dir dsh-auth update '@deepseek-ai/dsh-*'`。
  核对 `next` 解析的子包版本与 `@deepseek-ai/dsh@latest` 一致，移除不再使用的审批项，
  重新同步并运行 `pnpm verify:harness-release-policy` 和 `pnpm install --frozen-lockfile --ignore-scripts`。
- 发布包保留 `kiokuko-dsh` 和 `agenticreplay` 的 `latest` 标签。更新这两个依赖时，
  同步修改 `firstPartyExempt` 及根目录和 standalone 的 `pnpm-workspace.yaml` 中对应的
  `@latest` 覆盖项，重新生成两份锁文件，确保便携包使用与开发环境相同的版本。
- CI `upstream-contract` 检出上游默认分支并记录 commit SHA；源码类型声明来自该 checkout，
  安装与升级测试单独解析一次 `@deepseek-ai/dsh@latest`，共用该版本。
  如果 `next` 或 `alpha` 比 `latest` 更新，另用版本号最高的预发布包验证新 profile 的安装和交互。
  即使版本号相同，CI 也分别验证源码与已安装包的 Web patch。`DSH_HARNESS_SOURCE_ROOT` 优先，否则使用相邻的
  `deepseek-harness`。显式指定或 CI 必需的源码缺失时失败。
- 旧 SQLite 迁移工具的依赖闭包继续隔离在 `vendor/sqlite-island`，不限制当前 host。
- 上游实际 API 变化在 `src/dsh-adapter/` 内修复；不因版本更新增加旧版分支。
- standalone 更新锁文件时跟随 `latest`。打包时临时工作区使用锁定的 DSH 版本，
  从实际安装的 manifest 核对版本并取得 CLI 入口，使用官方 base + TUI bundle。
  自动生成的旧 patch 可迁移；用户编辑的 patch 和 profile 字段不会被覆盖。

## 当前 API 接缝

前台 shell 使用 `execute(resolve(spec)).result()`，失败不重复执行。
工具结果直接读取 V4 消息的 `content`、`isError` 和 call-ID。
Live Session 使用 `snapshotEvents()`、exclusive `seq` 与 `inheritedEventCount`。
带历史的会话先经 `sessionData.create` 写入种子和继承边界，再由 `agents.createFromData` 接管写入句柄。
持久化通过 `open(id, 'read')` 读取，并始终关闭 handle；列表消费 `list({ signal })` 的 snapshot。

Loader 行只调度 TUI runtime，Config 仍由原 Loader 行拥有。
`applyPatches`/`applyEntryPatches` 返回 `{ data, index }`；消费方取 `.data` 传给 Loader，
不把整个结果当作条目数组。
`@deepseek-ai/dsh-error` 是多个 host 包（例如 `dsh-typert-protocol`）的必需 peer。
本仓库 `autoInstallPeers: false`，所以它随其他 host 包一起留在 devDependencies 的 `next` 通道，
既不进 `dependencies`/`optionalDependencies`，也不成为 TUI 自己的 peer。
设置使用 Config 的 volatile 字段、owner 的 Loader ID 和更新事件，写入当前 profile。
不注册旧 settings.yaml scope。当前 TUI 自定义事件仍在严格读取前注册；
旧 DSH 格式转换由官方 format catalog 负责，TUI 不自带旧 packed-row decoder。
