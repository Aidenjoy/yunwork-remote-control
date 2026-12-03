// Guards the bundled-uv lookup that feeds the Python Connector.
//
// The plugin must take uv from its own optional platform package
// (@dataiku/uv-<os>-<arch>). The @dataiku/uv meta package ships a postinstall
// download, and pnpm 11 aborts an install with ERR_PNPM_IGNORED_BUILDS when a
// production dependency has an unreviewed build script, so no consumer should
// have to approve anything to install this plugin.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdtemp, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { promisify } from 'node:util'
import { ensureExecutable, resolveUv, withPackageIndexes } from '../src/host/connector/environment.ts'
import { DEFAULT_CONNECTOR_SETTINGS } from '../src/contracts/connector.ts'
import type { ResolvedConfig } from '../src/host/config.ts'

const require = createRequire(import.meta.url)
const root = new URL('../', import.meta.url)
const platformPackage = `@dataiku/uv-${process.platform}-${process.arch}`
const uvName = process.platform === 'win32' ? 'uv.exe' : 'uv'
const workdir = await mkdtemp(join(tmpdir(), 'uv-resolution-'))

/** resolveUv reads these two fields; the rest of ResolvedConfig is irrelevant here. */
const config = (uvPath: string, stateRoot = workdir) => ({ uvPath, stateRoot } as unknown as ResolvedConfig)

// 1. The production tree must not depend on the @dataiku/uv meta package any more.
const manifest = JSON.parse(await readFile(new URL('package.json', root), 'utf8')) as {
  dependencies: Record<string, string>
  optionalDependencies?: Record<string, string>
}
assert.equal(
  manifest.dependencies['@dataiku/uv'],
  undefined,
  '@dataiku/uv 带 postinstall，不能回到 dependencies；请继续依赖平台包 @dataiku/uv-<os>-<arch>',
)
assert.match(
  manifest.optionalDependencies?.[platformPackage] ?? '',
  /^\d+\.\d+\.\d+$/,
  `optionalDependencies 必须精确锁定平台包 ${platformPackage}`,
)

// 2. The platform package is what resolveUv finds, and it ships no build script.
const platformDirectory = dirname(require.resolve(`${platformPackage}/package.json`))
const platformManifest = JSON.parse(await readFile(join(platformDirectory, 'package.json'), 'utf8')) as {
  name: string
  scripts?: Record<string, string>
}
assert.equal(platformManifest.name, platformPackage)
assert.equal(
  platformManifest.scripts,
  undefined,
  `${platformPackage} 不允许带构建脚本，否则 pnpm 11 安装会以 ERR_PNPM_IGNORED_BUILDS 失败`,
)

const bundled = await resolveUv(config('uv'), DEFAULT_CONNECTOR_SETTINGS)
assert.ok(bundled, `resolveUv 应从 ${platformPackage} 解析出打包的 uv`)
assert.equal(basename(bundled), uvName, '解析结果必须指向平台包里的 uv 二进制')
assert.ok(
  bundled.startsWith(join(platformDirectory, 'bin')) || bundled.startsWith(join(workdir, 'bin')),
  `解析结果应位于平台包内，实际为 ${bundled}`,
)
assert.ok(
  bundled.replaceAll(sep, '/').includes(`uv-${process.platform}-${process.arch}`)
    || bundled.startsWith(join(workdir, 'bin')),
  `解析结果应来自 ${platformPackage}，实际为 ${bundled}`,
)
await access(bundled, constants.X_OK)
const { stdout } = await promisify(execFile)(bundled, ['--version'], { windowsHide: true, timeout: 20_000 })
assert.match(stdout, /^uv \d+\./, `打包的 uv 无法执行：${stdout.trim()}`)

// 3. An explicit settings.uvPath wins over the bundled binary (host override).
const overridden = await resolveUv(config('uv'), { ...DEFAULT_CONNECTOR_SETTINGS, uvPath: process.execPath })
assert.equal(overridden, process.execPath, 'settings.uvPath 应优先于打包的 uv')

// 4. Fallbacks kept intact: PATH lookup for another command name, and null when nothing matches.
const fromPath = await resolveUv(config('node'), DEFAULT_CONNECTOR_SETTINGS)
assert.ok(fromPath && /^node(\.exe)?$/i.test(basename(fromPath)), `PATH 兜底应能解析 node，实际为 ${fromPath}`)
assert.equal(
  await resolveUv(config('uv-binary-that-does-not-exist'), DEFAULT_CONNECTOR_SETTINGS),
  null,
  '找不到时 resolveUv 应返回 null，交给调用方报错',
)

// 5. ensureExecutable refuses a missing file and returns an existing one untouched.
await assert.rejects(ensureExecutable(join(workdir, 'missing-uv'), join(workdir, 'bin')), '缺失的二进制不应被当成可用')
assert.equal(await ensureExecutable(bundled, join(workdir, 'bin')), bundled, '可执行的二进制应原样返回')

// 6. Same module, same contract: the mirror is uv's first index and PyPI the fallback.
const plain = withPackageIndexes({ PATH: '/usr/bin', UV_INDEX: 'https://mirror.invalid/simple' }, '')
assert.equal(plain['UV_DEFAULT_INDEX'], 'https://pypi.org/simple')
assert.equal(plain['UV_INDEX_URL'], 'https://pypi.org/simple')
assert.equal(plain['PIP_INDEX_URL'], 'https://pypi.org/simple')
assert.equal(plain['UV_INDEX'], undefined, '未选镜像时必须丢弃继承的 UV_INDEX')
assert.equal(plain['PATH'], '/usr/bin', '无关的环境变量应透传')
const mirrored = withPackageIndexes({}, 'https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple/')
assert.equal(mirrored['UV_INDEX'], 'https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple')
assert.equal(mirrored['PIP_INDEX_URL'], 'https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple')
assert.equal(mirrored['UV_INDEX_URL'], 'https://pypi.org/simple', '官方 PyPI 仍是 fallback 索引')

console.log(`uv 解析检查通过：${platformPackage} 提供 ${uvName}（无构建脚本），PATH 兜底与索引环境保持原行为。`)
