/** Install a requirements pipeline tarball into the stock Web profile. */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import {
  hostPlatform, packBundleArtifacts, readReleaseMembers, readWorkspacePackages, selectBundleDependencies, startBundleRegistry,
} from '../../../scripts/local-bundle-registry.ts'
import { withDefaultWeb } from '../../cli/tests/profiles/web/tests/default-web-process.ts'
import { newEnglishPage } from './support.ts'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const name = '@deepseek-ai/dsh-requirements-pipeline'

it('uses the packed requirements pipeline on the stock Web profile', async (test) => {
  await withDefaultWeb(test, async ({ root: directory, url }) => {
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      const errors: string[] = []
      page.on('pageerror', (error) => { errors.push(error.message) })
      await page.goto(url)
      const notice = page.getByRole('dialog', { name: 'Preview Notice', exact: true })
      await notice.getByRole('button', { name: 'Continue', exact: true }).click()
      const sidebar = page.getByRole('navigation', { name: 'Global panels', exact: true })
      await sidebar.getByRole('button', { name: 'Requirements pipeline', exact: true }).click()
      await page.getByRole('heading', { name: 'Pipeline Manager', exact: true }).waitFor()

      await page.getByRole('tab', { name: 'Settings', exact: true }).click()
      const defaults = page.getByRole('form', { name: 'Defaults for new requirements', exact: true })
      await defaults.getByRole('switch', { name: 'Technical analysis', exact: true }).click()
      await defaults.getByRole('button', { name: 'Save defaults', exact: true }).click()
      await defaults.getByText('Defaults saved', { exact: true }).waitFor()

      await page.getByRole('button', { name: 'Expand canvas', exact: true }).click()
      await page.getByRole('button', { name: 'Edit workflow', exact: true }).click()
      await page.locator('[data-workflow-node="design"]').click()
      const automatic = page.getByRole('switch', { name: 'Enable automatic runs', exact: true })
      expect(await automatic.getAttribute('aria-checked')).toBe('false')
      expect(await page.getByRole('textbox', { name: 'Archive filename', exact: true }).inputValue()).toBe('design.md')

      await page.getByRole('tab', { name: 'Board', exact: true }).click()
      const disableAll = page.getByRole('button', { name: 'Disable all', exact: true })
      expect(await disableAll.isDisabled()).toBe(true)
      await page.getByRole('button', { name: 'Enable (3)', exact: true }).click()
      const stageSwitch = page.getByRole('switch', { name: 'Board automation for Technical analysis', exact: true })
      await stageSwitch.waitFor()
      await expect.poll(() => stageSwitch.isEnabled()).toBe(true)
      await page.setViewportSize({ width: 620, height: 900 })
      await stageSwitch.press('Space')
      await stageSwitch.waitFor({ state: 'hidden' })
      expect(await page.getByRole('heading', { name: 'Automatic runs', exact: true }).first().evaluate(element => element === document.activeElement)).toBe(true)
      await disableAll.click()
      await page.getByRole('switch', { name: /^Board automation for /u }).first().waitFor({ state: 'hidden' })
      expect(await disableAll.isDisabled()).toBe(true)
      await page.setViewportSize({ width: 1680, height: 1000 })

      await page.getByRole('button', { name: 'New requirement', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'New requirement', exact: true })
      const title = 'Requirement created in the stock Web profile'
      await dialog.getByLabel('Requirement title', { exact: true }).fill(title)
      await dialog.getByRole('button', { name: 'Create requirement', exact: true }).click()
      await page.getByRole('heading', { name: title, exact: true }).waitFor()
      expect(await readFile(join(directory, 'home/storages/requirements_pipeline.json'), 'utf8')).toContain(title)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  }, {
    async prepare(directory) {
      const packages = readWorkspacePackages(root)
      const selection = selectBundleDependencies({ entries: [name], packages, platform: hostPlatform() })
      const registryDirectory = join(directory, 'registry')
      const artifacts = await packBundleArtifacts({
        root, destination: registryDirectory, members: selection.members, release: readReleaseMembers(root), signal: test.signal,
      })
      const archive = artifacts.find(artifact => artifact.name === name)?.archive
      if (archive === undefined) throw new Error('Requirements pipeline tarball is missing')
      const registry = await startBundleRegistry({ directory: registryDirectory, artifacts, workspaceNames: selection.workspaceNames })
      try {
        const home = join(directory, 'home')
        const userConfig = join(directory, 'empty.npmrc')
        await writeFile(userConfig, '')
        await execa(process.execPath, [join(root, 'apps/cli/lib/bin.js'), 'plugin', '--profile', 'web', 'add', archive, '--registry', registry.url], {
          cwd: directory, cancelSignal: test.signal, killDescendants: true,
          env: { DSH_HOME: home, DSH_AGENTS_HOME: join(directory, '.agents'), DSH_TELEMETRY_DISABLED: '1', npm_config_userconfig: userConfig },
        })
      } finally {
        await registry.close()
      }
    },
  })
})
