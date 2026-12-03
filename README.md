# @yundashi/dsh-remote-control（云大师远程控制）

云大师远程控制插件，安装后即可在侧边栏「云大师远程控制」发起登录与设备配对。

## 本地开发与构建

```bash
npm install
npm run build
```

构建产物输出到 `lib/`（包含 `lib/index.js`、`lib/client.js` 与 `lib/bundled-connector/`）。

## Connector 源码与同步

构建只从仓内 `bundled-connector/` 拷贝，保证本机与独立检出（pnpm git 依赖、CI）产出同一份包；需要临时改用其他目录时显式设置 `CONNECTOR_SOURCE`：

```bash
CONNECTOR_SOURCE=/path/to/connector npm run build
```

`bundled-connector/` 是 `../yuncontrol/connector` 的快照。`../yuncontrol` 是**只读上游**：不要在其中修改或提交任何文件，云大师侧需要的隔离语义一律以本仓覆写的形式维护。

其中 3 个文件是本仓**有意维护的隔离覆写**，登记在 `scripts/check-connector-sync.ts` 的 `INTENTIONAL_DIVERGENCE`：

- `connector/runtimes/dsh/provider_config.py`：保留 `YUNWORK_HOME` 隔离、`DSH_HOME` 污染回退与 `<home>/anywhere/dsh-bridge` 会合点；
- `connector/runtimes/yunwork/provider.py`：保留 `YUNWORK_HOME` 数据目录语义；
- `connector/runtimes/acp/profiles/dsh/__init__.py`：显式包标识。

从上游同步后必须重新应用上述覆写，其余文件仍严格比对：

```bash
npm run check:connector-sync   # 有兄弟仓库时比对，漂移则非零退出；独立环境跳过
rm -rf bundled-connector/connector
cp -r ../yuncontrol/connector/connector bundled-connector/connector
cp ../yuncontrol/connector/pyproject.toml bundled-connector/pyproject.toml
# 然后按 INTENTIONAL_DIVERGENCE 重新施加 3 处隔离覆写，再校验
```

隔离契约的回归测试在 `bundled-connector/tests/test_dsh_yunwork_home_isolation.py`（`tests/` 目录不参与打包）：

```bash
CONNECTOR_TEST_ROOT=bundled-connector py -3.13 bundled-connector/tests/test_dsh_yunwork_home_isolation.py
```

## 服务端地址配置

默认线上地址为 `https://agent.yundashi.com`。本地联调通过插件配置或以下运行时环境变量指定服务地址。已保存的服务器设置会在重新启动时恢复。

- `YUNWORK_ANYWHERE_SERVER_URL`
- `YUNWORK_ANYWHERE_WEB_URL`
- `YUNWORK_ANYWHERE_RUNTIME_TYPE`（默认 `yunwork`）

## 校验与打包

```bash
npm run typecheck
node scripts/check-build.ts
npm pack
```

`lib/` 属于构建产物（已在 `.gitignore` 中忽略），因此 `prepack` 会先自动执行 `npm run build`。
打包时不要加 `--ignore-scripts`，否则会跳过 `prepack`，产出的 tarball 将缺少 `lib/index.js`。
打包完成后可用 `npm pack --dry-run` 核对清单，确认包含 `lib/index.js`、`lib/index.d.ts`、`lib/client.js` 与 `lib/bundled-connector/`。

## DSH 与云大师独立 Connector

- 插件沿用现有的账号、绑定与 `<dshHome>/anywhere/dsh-bridge-next` 数据；默认 `runtimeType=yunwork` 和 `YUNWORK_HOME` 适配保持不变。
- 启动时用 `<stateRoot>/connector` 设置 `AA_CONNECTOR_SCOPE`，分别维护运行记录、Router、日志和设备 ID 历史；同作用域仍只允许运行一个 Connector。
- Bridge 只连接所属 Host 的发现文件。打包直接复制受版本管理的 Connector 快照，不再按进程品牌把不同 Runtime 的发现路径合并。
- 重新登录优先保留现有私有绑定，避免从另一产品的全局历史轮换设备 token；跨作用域重复 connectorId 和重复原生资源会被本机互斥拒绝。
- 必须发布并更新插件，同时重新打包包含修复 Connector 的云大师客户端；服务端无需改动，不执行数据迁移或清空。
- 发布前仍需真实双客户端执行远程任务，并持续运行至少 30 分钟。进程级 CLI/Router 验证不能替代图形客户端验收。

## 同一设备同时运行 DSH 和云大师

同一个本地 Connector 使用已配对的配置连接云端。设置 `AA_SHARED_DSH_BRIDGES=1`，并提供 `AA_CONNECTOR_SCOPE`、`DSH_HOME` 和 `YUNWORK_HOME` 的绝对路径。两个应用数据目录必须独立。两端插件设置 `bridgeOnly: true`，或者用 `YUNDASHI_BRIDGE_ONLY=1` 启动对应应用。两条 Bridge 使用独立 Router，在同一个云端设备下分别运行 DSH 和云大师。
