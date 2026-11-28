/** Locate the executable in an extracted Electron download. */
import { join } from 'node:path'
import type { desktopTargetPlatform } from './desktop-build-paths.mjs'

const executable = {
  darwin: 'Electron.app/Contents/MacOS/Electron',
  linux: 'electron',
  win32: 'electron.exe',
} as const

/**
 * Resolve the platform's original executable before electron-builder renames it.
 * @param root - Extracted Electron distribution directory.
 * @param platform - Target Desktop operating system.
 * @returns The executable path under the distribution directory.
 */
export function electronDistributionExecutable(root: string, platform: ReturnType<typeof desktopTargetPlatform>['platform']): string {
  return join(root, executable[platform])
}
