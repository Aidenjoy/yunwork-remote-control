import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

// Ensure Python Connector honors DSH_HOME/anywhere/dsh-bridge whenever YUNWORK_ANYWHERE_RUNTIME_TYPE=yunwork,
// even when Web requests runtime_type="dsh".
const providerConfigPath = join(TARGET, 'connector', 'runtimes', 'dsh', 'provider_config.py')
const FORCED_RUNTIME = 'os.environ.get("YUNWORK_ANYWHERE_RUNTIME_TYPE", "").strip() == "yunwork"'
const FUNCTION_SIGNATURE = 'def bridge_directory(runtime_type: str = "dsh") -> Path:'

interface PatchRule {
  readonly label: string
  readonly from: string
  readonly to: string
}

// The Connector source ships in two shapes: the upstream guard that already reads DSH_HOME,
// and the older two-step `runtime_type == "yunwork"` branch kept by the bundled snapshot.
// Both must end up honoring a forced yunwork runtime.
const PATCH_RULES: readonly PatchRule[] = [
  {
    label: 'guarded-condition',
    from: 'if runtime_type == "yunwork" and dsh_home_env and Path(dsh_home_env).is_absolute():',
    to: `if (runtime_type == "yunwork" or ${FORCED_RUNTIME}) and dsh_home_env and Path(dsh_home_env).is_absolute():`,
  },
  {
    label: 'branch-guard',
    from: 'if runtime_type == "yunwork":',
    to: `if runtime_type == "yunwork" or ${FORCED_RUNTIME}:`,
  },
]

const originalRaw = readFileSync(providerConfigPath, 'utf8')
// Windows checkouts may convert the vendored Connector to CRLF; match on LF and restore afterwards.
const usesCrlf = originalRaw.includes('\r\n')
const original = usesCrlf ? originalRaw.replaceAll('\r\n', '\n') : originalRaw

const functionStart = original.indexOf(FUNCTION_SIGNATURE)
if (functionStart < 0) {
  throw new Error(`Failed to locate ${FUNCTION_SIGNATURE} in ${providerConfigPath}`)
}
const boundaries = ['\ndef ', '\nclass ', '\n@']
  .map(marker => original.indexOf(marker, functionStart + FUNCTION_SIGNATURE.length))
  .filter(index => index >= 0)
const functionEnd = boundaries.length > 0 ? Math.min(...boundaries) + 1 : original.length
const block = original.slice(functionStart, functionEnd)

const patch = (): { text: string; status: string } => {
  // Re-running the build must not fail: a patched source already references the override.
  if (block.includes('YUNWORK_ANYWHERE_RUNTIME_TYPE')) return { text: original, status: 'already compliant, skipped' }
  const rule = PATCH_RULES.find(candidate => block.includes(candidate.from))
  if (!rule) {
    throw new Error([
      `Failed to patch bridge_directory in ${providerConfigPath}: unrecognized Connector source.`,
      `Expected the function to contain one of: ${PATCH_RULES.map(candidate => JSON.stringify(candidate.from)).join(', ')}`,
      `Actual function:\n${block}`,
    ].join('\n'))
  }
  const at = functionStart + block.indexOf(rule.from)
  return { text: original.slice(0, at) + rule.to + original.slice(at + rule.from.length), status: `patched (${rule.label})` }
}

const { text: patched, status } = patch()
if (patched !== original) {
  writeFileSync(providerConfigPath, usesCrlf ? patched.replaceAll('\n', '\r\n') : patched, 'utf8')
}
process.stdout.write(`bridge_directory in ${providerConfigPath}: ${status}\n`)

process.stdout.write(`Copied connector from ${SOURCE} -> ${TARGET}\n`)
