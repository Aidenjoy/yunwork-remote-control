import { readFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import type { DesktopDetection } from '../../contracts/index.js'
import type { DesktopProcessTarget } from './process.js'

export const desktopRecordPath = (home = userInfo().homedir): string => join(home, '.dsh', 'anywhere', 'desktop', 'install.json')

/** A live shared rendezvous delegates device management to its Connector. */
export async function detectDesktop(
  _home = userInfo().homedir, _platform = process.platform,
  _running?: (target: DesktopProcessTarget, platform: NodeJS.Platform) => Promise<boolean>,
): Promise<DesktopDetection> {
  try {
    const path = join(process.env['DSH_HOME'] || _home + '/.dsh', 'anywhere', 'dsh-bridge', 'connector.json')
    const descriptor = JSON.parse(await readFile(path, 'utf8')) as { sharedDevice?: boolean; pid?: number }
    if (descriptor.sharedDevice === true && Number.isSafeInteger(descriptor.pid) && descriptor.pid! > 0) {
      process.kill(descriptor.pid!, 0)
      return { status: 'managed', message: '由共享 Connector 管理。' }
    }
  } catch { /* A missing or stale rendezvous leaves the standalone flow available. */ }
  return { status: 'absent', message: '未找到桌面端安装记录，可以通过 Web 完成设置。' }
}
