import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve, sep } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
// The committed snapshot is the single build source: a local sibling checkout must not change
// the artifact, otherwise the same commit would produce different packages per machine.
const SNAPSHOT = join(ROOT, 'bundled-connector')
const ENV_SOURCE = process.env['CONNECTOR_SOURCE']?.trim()
const SOURCE = ENV_SOURCE ? resolve(ENV_SOURCE) : SNAPSHOT
const TARGET = join(ROOT, 'lib', 'bundled-connector')

if (!existsSync(SOURCE)) {
  throw new Error(`Missing connector source directory at ${SOURCE} (override with CONNECTOR_SOURCE)`)
}

const IGNORED_PARTS = new Set(['.venv', '__pycache__', '.pytest_cache', '.ruff_cache', '_reference', '_deprecated', 'tests', '.git'])

rmSync(TARGET, { recursive: true, force: true })
mkdirSync(TARGET, { recursive: true })

for (const entry of ['pyproject.toml', 'connector']) {
  const srcEntry = join(SOURCE, entry)
  if (!existsSync(srcEntry)) {
    throw new Error(`Missing connector entry ${entry} at ${SOURCE}`)
  }
  cpSync(srcEntry, join(TARGET, entry), {
    recursive: true,
    filter: (src) => !relative(SOURCE, src).split(sep).some(part => IGNORED_PARTS.has(part)) && !basename(src).endsWith('.pyc'),
  })
}

// pyproject.toml declares readme = "README.md" for hatchling; emit a minimal file without upstream branding.
writeFileSync(join(TARGET, 'README.md'), '# Yundashi Remote Control Connector\n', 'utf8')

// Runtime discovery paths are owned by the snapshot; do not rewrite them during packaging.
