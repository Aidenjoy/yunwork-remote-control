# @yundashi/dsh-remote-control（云大师远程控制）

云大师远程控制插件，安装后即可在侧边栏「云大师远程控制」发起登录与设备配对。

## 本地开发与构建

```bash
npm install
npm run build
```

构建产物输出到 `lib/`（包含 `lib/index.js`、`lib/client.js` 与 `lib/bundled-connector/`）。

## 服务端地址配置

默认线上地址为 `https://agent.yundashi.com`。若需覆盖，可在插件配置中设置或使用环境变量：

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
