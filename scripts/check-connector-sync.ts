import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const SNAPSHOT = join(ROOT, 'bundled-connector')
const UPSTREAM = resolve(ROOT, '..', 'yuncontrol', 'connector')

// Mirrors the copy filter in bundle-connector.ts: these never ship and must not trigger drift.
const IGNORED_PARTS = new Set(['.venv', '__pycache__', '.pytest_cache', '.ruff_cache', '_reference', '_deprecated', 'tests', '.git'])
const ENTRIES = ['pyproject.toml', 'connector']

interface Divergence {
  readonly path: string
  readonly reason: string
}

// ../yuncontrol is a read-only upstream, so the isolation fixes this repo needs cannot live there.
// Every other file still has to match exactly, which keeps upstream updates visible.
const INTENTIONAL_DIVERGENCE: readonly Divergence[] = [
  {
    path: 'connector/runtimes/dsh/provider_config.py',
    reason: '保留 YUNWORK_HOME 隔离与 <home>/anywhere/dsh-bridge 会合点',
  },
  {
    path: 'connector/runtimes/yunwork/provider.py',
    reason: '保留 YUNWORK_HOME 数据目录语义',
  },
  {
    path: 'connector/runtimes/acp/profiles/dsh/__init__.py',
    reason: '为 ACP dsh profile 提供显式包标识',
  },
]
const DIVERGENCE = new Map(INTENTIONAL_DIVERGENCE.map(item => [item.path, item.reason]))

const skipped = (name: string) => IGNORED_PARTS.has(name) || name.endsWith('.pyc')

function walk(root: string, dir: string, files: Set<string>): void {
  for (const name of readdirSync(dir)) {
    if (skipped(name)) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(root, full, files)
    else files.add(relative(root, full).split(sep).join('/'))
  }
}

function collect(root: string): Set<string> {
  const files = new Set<string>()
  for (const entry of ENTRIES) {
    const full = join(root, entry)
    if (!existsSync(full)) continue
    if (statSync(full).isDirectory()) walk(root, full, files)
    else files.add(entry)
  }
  return files
}

if (!existsSync(UPSTREAM)) {
  process.stdout.write(`connector sync check skipped: no sibling checkout at ${UPSTREAM}\n`)
  process.exit(0)
}

if (!existsSync(SNAPSHOT)) {
  process.stderr.write(`connector sync check failed: missing snapshot at ${SNAPSHOT}\n`)
  process.exit(1)
}

const upstream = collect(UPSTREAM)
const snapshot = collect(SNAPSHOT)
const missing = [...upstream].filter(file => !snapshot.has(file)).sort()
const extra = [...snapshot].filter(file => !upstream.has(file)).sort()
const changed = [...upstream]
  .filter(file => snapshot.has(file) && !readFileSync(join(UPSTREAM, file)).equals(readFileSync(join(SNAPSHOT, file))))
  .sort()

const accepted = INTENTIONAL_DIVERGENCE.filter(item => changed.includes(item.path) || extra.includes(item.path))
const unexpectedChanged = changed.filter(file => !DIVERGENCE.has(file))
const unexpectedExtra = extra.filter(file => !DIVERGENCE.has(file))
// A file that exists upstream but not in the snapshot is always a failure: the override set
// may not hide a deletion, otherwise a missing upstream file would pass unnoticed.
const failures = missing.length + unexpectedChanged.length + unexpectedExtra.length

const list = (title: string, files: readonly string[]) => {
  if (files.length === 0) return
  process.stderr.write(`${title} (${files.length}):\n`)
  for (const file of files.slice(0, 20)) process.stderr.write(`  ${file}\n`)
  if (files.length > 20) process.stderr.write(`  ... and ${files.length - 20} more\n`)
}

if (failures === 0) {
  if (accepted.length === 0) {
    process.stdout.write(`connector snapshot is in sync with ${UPSTREAM} (${upstream.size} files)\n`)
  } else {
    process.stdout.write(`connector snapshot matches ${UPSTREAM} apart from ${accepted.length} intentional override(s):\n`)
    for (const item of accepted) process.stdout.write(`  ${item.path} — ${item.reason}\n`)
    process.stdout.write(`remaining ${upstream.size - accepted.length} upstream files verified strictly\n`)
  }
  process.exit(0)
}

process.stderr.write('bundled-connector/ drifted from ../yuncontrol/connector:\n')
list('missing in snapshot', missing)
list('content differs', unexpectedChanged)
list('only in snapshot', unexpectedExtra)
if (accepted.length > 0) {
  process.stderr.write(`intentional overrides also differ (${accepted.length}):\n`)
  for (const item of accepted) process.stderr.write(`  ${item.path} — ${item.reason}\n`)
}
process.stderr.write([
  '',
  'Refresh the snapshot from the read-only upstream, then re-apply the isolation overrides:',
  '  rm -rf bundled-connector/connector',
  '  cp -r ../yuncontrol/connector/connector bundled-connector/connector',
  '  cp ../yuncontrol/connector/pyproject.toml bundled-connector/pyproject.toml',
  '  # then restore the files listed in INTENTIONAL_DIVERGENCE (scripts/check-connector-sync.ts)',
  '  npm run build',
  '',
].join('\n'))
process.exit(1)
