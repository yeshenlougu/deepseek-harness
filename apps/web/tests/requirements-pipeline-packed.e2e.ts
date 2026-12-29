/** Install a requirements pipeline tarball into the stock Web profile. */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { chromium } from 'playwright'
import type { Page, WebSocketRoute } from 'playwright'
import { expect, it } from 'vitest'
import { startMockLlmServer } from '@deepseek-ai/dsh-llm-mock-server'
import {
  hostPlatform, packBundleArtifacts, readReleaseMembers, readWorkspacePackages, selectBundleDependencies, startBundleRegistry,
} from '../../../scripts/local-bundle-registry.ts'
import { withDefaultWeb } from '../../cli/tests/profiles/web/tests/default-web-process.ts'
import { initialState } from '../../../packages/workflow/requirements-pipeline/src/workflow.ts'
import type { PipelineState } from '../../../packages/workflow/requirements-pipeline/src/types.ts'
import { newEnglishPage } from './support.ts'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const name = '@deepseek-ai/dsh-requirements-pipeline'

/** Lose the board connection before the first snapshot, then pause a replacement while inspecting a local draft. */
async function pipelineConnections(page: Page) {
  let socket: { client: WebSocketRoute; server: WebSocketRoute } | undefined
  let first = true
  let hold = false
  let release: (() => void) | undefined
  let received = 0
  let dropped: Promise<void> | undefined
  function disconnect(pair: NonNullable<typeof socket>): Promise<void> {
    return Promise.all([
      pair.client.close({ code: 1012, reason: 'Connection recovery test' }),
      pair.server.close({ code: 1012, reason: 'Connection recovery test' }),
    ]).then(() => undefined)
  }
  await page.routeWebSocket('**/api/remote.mux', (client) => {
    const server = client.connectToServer()
    const pair = { client, server }
    const streams = new Set<string>()
    const pending: (string | Buffer)[] = []
    client.onMessage((data) => {
      if (typeof data === 'string') {
        const frame = JSON.parse(data) as { type: string; streamId: string; endpoint?: string }
        if (frame.type === 'open' && frame.endpoint === 'requirementsPipeline/followBoard') {
          streams.add(frame.streamId)
          socket = pair
        }
      }
      server.send(data)
    })
    server.onMessage((data) => {
      if (typeof data === 'string') {
        const frame = JSON.parse(data) as { type: string; streamId: string }
        if (frame.type === 'item' && streams.has(frame.streamId)) {
          received++
          if (first) {
            first = false
            dropped = disconnect(pair)
            return
          }
          if (hold) {
            pending.push(data)
            release = () => {
              hold = false
              for (const message of pending.splice(0)) client.send(message)
            }
            return
          }
        }
      }
      client.send(data)
    })
  })
  return {
    async checkFirst() {
      expect(first).toBe(false)
      await dropped
      expect(received).toBeGreaterThan(1)
    },
    async interrupt() {
      if (!socket) throw new Error('The board subscription is missing')
      hold = true
      await disconnect(socket)
      await expect.poll(() => !!release, { timeout: 30_000 }).toBe(true)
    },
    resume() { release?.() },
  }
}

/** The workflow editor scrolls below the navigation, including when the tabs wrap. */
async function checkPipelineHeader(page: Page): Promise<void> {
  const navigation = page.getByRole('tablist', { name: 'Requirements pipeline', exact: true })
  const panel = page.getByRole('tabpanel', { name: 'Workflows', exact: true })
  const initial = await navigation.boundingBox()
  expect(initial).not.toBeNull()
  const offset = await panel.evaluate((element) => {
    element.scrollTop = element.scrollHeight
    return element.scrollTop
  })
  expect(offset).toBeGreaterThan(0)
  expect(await navigation.boundingBox()).toEqual(initial)
  expect(await navigation.getByRole('tab', { name: 'Roles', exact: true }).evaluate((tab) => {
    const bounds = tab.getBoundingClientRect()
    return tab.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2))
  })).toBe(true)
  await panel.evaluate((element) => { element.scrollTop = 0 })
}

/** Check the actual scrollable stage area with cards, filtered empty lanes and a shorter window. */
async function checkBoardScroll(page: Page): Promise<void> {
  const board = page.getByRole('tabpanel', { name: 'Board', exact: true })
  const lanes = board.getByRole('region', { name: 'Requirement stages' })
  expect(await board.locator('select').count()).toBe(0)
  const checkBottom = async () => {
    const bounds = await lanes.evaluate((element) => {
      const bottom = element.closest('main')!.getBoundingClientRect().bottom
      const gap = bottom - element.getBoundingClientRect().bottom
      element.scrollLeft = element.scrollWidth
      const scrolled = element.scrollLeft
      element.scrollLeft = 0
      return { gap, scrolled }
    })
    expect(bounds.scrolled).toBeGreaterThan(0)
    expect(Math.abs(bounds.gap)).toBeLessThanOrEqual(4)
  }
  await lanes.getByRole('listitem').first().waitFor()
  await checkBottom()
  if (process.env.DSH_PIPELINE_BOARD_SCREENSHOT) await page.screenshot({ path: process.env.DSH_PIPELINE_BOARD_SCREENSHOT })
  await board.getByLabel('Search requirements', { exact: true }).fill('zzzzzzzzzzzzzzzzzzzzzz')
  await board.getByText('No requirements match these filters', { exact: true }).waitFor()
  await checkBottom()
  if (process.env.DSH_PIPELINE_EMPTY_SCREENSHOT) await page.screenshot({ path: process.env.DSH_PIPELINE_EMPTY_SCREENSHOT })
  await board.getByRole('button', { name: 'Clear filters', exact: true }).click()
  await page.setViewportSize({ width: 1680, height: 600 })
  await checkBottom()
  await board.getByRole('button', { name: 'List', exact: true }).click()
  expect(await lanes.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  await board.getByRole('button', { name: 'Board', exact: true }).click()
  await page.setViewportSize({ width: 1680, height: 1000 })
}

async function checkRoleEditor(page: Page, readPipeline: () => Promise<{ global: PipelineState }>): Promise<void> {
  await page.getByRole('tab', { name: 'Roles', exact: true }).click()
  const roles = page.getByRole('tabpanel', { name: 'Roles', exact: true })
  expect(await roles.locator('select').count()).toBe(0)
  expect(await roles.getByRole('textbox', { name: 'Role ID', exact: true }).count()).toBe(0)
  await roles.getByRole('button', { name: 'New execution role', exact: true }).click()
  const create = page.getByRole('dialog', { name: 'New execution role', exact: true })
  const run = create.getByRole('button', { name: 'Run Technical analyst · v2', exact: true })
  await run.click()
  await page.getByRole('menuitem', { name: 'Technical analyst · v2', exact: true }).waitFor()
  expect(await page.getByRole('menuitem', { name: /Technical analyst/u }).count()).toBe(1)
  await page.keyboard.press('Escape')
  expect(await run.evaluate(element => element === document.activeElement)).toBe(true)
  await create.getByRole('button', { name: 'Cancel', exact: true }).click()
  await create.waitFor({ state: 'hidden' })

  const edit = roles.getByRole('button', { name: 'Edit bindings for Technical analyst', exact: true })
  await edit.click()
  const bindings = page.getByRole('dialog', { name: 'Edit bindings for Technical analyst' })
  expect(await bindings.getByRole('textbox', { name: 'Role ID', exact: true }).inputValue()).toBe('analysis')
  expect(await bindings.locator('select').count()).toBe(0)
  await bindings.getByRole('button', { name: /Run Technical analyst/u }).click()
  const latest = page.getByRole('menuitem', { name: 'Technical analyst · v2', exact: true })
  await latest.waitFor()
  expect(await page.getByRole('menuitem', { name: /Technical analyst/u }).count()).toBe(1)
  if (process.env.DSH_PIPELINE_BINDING_SCREENSHOT) await page.screenshot({ animations: 'disabled', path: process.env.DSH_PIPELINE_BINDING_SCREENSHOT })
  await latest.click()
  const add = bindings.getByRole('button', { name: 'Add binding for Run', exact: true })
  await add.click()
  await page.getByRole('menuitem', { name: 'Developer · v1', exact: true }).waitFor()
  expect(await page.getByRole('menuitem', { name: /Technical analyst/u }).count()).toBe(0)
  await page.getByRole('menuitem', { name: 'Developer · v1', exact: true }).click()
  await add.click()
  await page.getByRole('menuitem', { name: 'Automated auditor · v1', exact: true }).click()
  await bindings.getByRole('button', { name: 'Load model catalog', exact: true }).click()
  await bindings.getByRole('button', { name: /^Model .*fixture-model/u }).click()
  await page.getByRole('menuitem', { name: /pipeline-fixture .*fixture-model/u }).click()
  await bindings.getByRole('textbox', { name: /^Additional tools to deny/u }).fill('example_tool')
  await bindings.getByRole('button', { name: 'Save execution role', exact: true }).click()
  await bindings.waitFor({ state: 'hidden' })
  await roles.getByText('Execution role saved', { exact: true }).waitFor()
  expect(await edit.evaluate(element => element === document.activeElement)).toBe(true)
  const { global } = await readPipeline()
  expect(global.roles.analysis.calls.run).toEqual({ template: 'technical-analysis', version: 2 })
  expect(global.roleProfiles?.find(profile => profile.id === 'analysis')).toMatchObject({
    revision: 1, calls: global.roles.analysis.calls, deniedTools: ['example_tool'],
    alternatives: { run: [{ template: 'development', version: 1 }, { template: 'audit', version: 1 }] },
    model: { provider: 'pipeline-fixture', model: 'fixture-model' },
  })
}

/** Pick a repository directory and keep its row under the same pointer after a partial batch update. */
async function checkRepositoryActions(page: Page, fixtureDirectory: string): Promise<void> {
  const directory = await realpath(fixtureDirectory)
  const repositoryRoot = join(directory, 'git-checkouts')
  const upstream = join(directory, 'git-upstream')
  const checkout = join(repositoryRoot, 'git-smoke')
  const neighboring = join(repositoryRoot, 'neighbor-checkout')
  await mkdir(upstream)
  await mkdir(repositoryRoot)
  const git = (cwd: string, ...args: string[]) => execa('git', ['-c', 'user.name=Pipeline Test', '-c', 'user.email=fixture@example.invalid', ...args], { cwd })
  await git(upstream, 'init', '--quiet', '--initial-branch=main')
  await writeFile(join(upstream, 'evidence.md'), 'Baseline\n')
  await git(upstream, 'add', 'evidence.md')
  await git(upstream, 'commit', '--quiet', '-m', 'Baseline')
  await git(repositoryRoot, 'clone', '--quiet', upstream, checkout)
  await git(checkout, 'branch', 'topic')
  await git(repositoryRoot, 'clone', '--quiet', upstream, neighboring)
  await git(neighboring, 'branch', 'neighbor-topic')
  await writeFile(join(upstream, 'evidence.md'), 'Upstream update\n')
  await git(upstream, 'commit', '--quiet', '-am', 'Update evidence')

  await page.getByRole('tab', { name: 'Repositories', exact: true }).click()
  await page.getByRole('button', { name: 'Add local repository', exact: true }).click()
  const add = page.getByRole('dialog', { name: 'Add local repository', exact: true })
  const directoryField = add.getByRole('textbox', { name: 'Local directory', exact: true })
  await directoryField.fill(repositoryRoot)
  await add.getByRole('button', { name: 'Scan for repositories', exact: true }).click()
  await add.getByRole('checkbox', { name: /git-smoke/u }).check()
  await add.getByRole('checkbox', { name: /neighbor-checkout/u }).check()
  await add.getByRole('button', { name: 'Add selected', exact: true }).click()
  await add.waitFor({ state: 'hidden' })

  await page.getByRole('checkbox', { name: `Select ${checkout}`, exact: true }).check()
  await page.getByRole('checkbox', { name: `Select ${join(directory, 'pipeline-primary')}`, exact: true }).check()
  await page.getByRole('button', { name: 'Batch update', exact: true }).click()
  const batch = page.getByRole('dialog', { name: 'Batch update', exact: true })
  await batch.getByText(/pipeline-primary: Configure an upstream/u).waitFor()
  const switchButton = page.locator('[aria-label="Actions for git-smoke"]').getByText('Switch branch', { exact: true })
  expect(await switchButton.evaluate((button) => {
    const label = document.createRange()
    label.selectNodeContents(button)
    return label.getBoundingClientRect().height < button.getBoundingClientRect().height
  })).toBe(true)
  const originalPosition = await switchButton.boundingBox()
  if (!originalPosition) throw new Error('The branch switch button has no position behind the update dialog')
  await batch.getByRole('button', { name: 'Confirm update', exact: true }).click()
  await batch.waitFor({ state: 'hidden' })
  await page.getByText(/^Updated: 1\./u).waitFor()
  expect((await git(checkout, 'show', 'HEAD:evidence.md')).stdout).toBe('Upstream update')
  const switchPoint = { x: originalPosition.x + originalPosition.width / 2, y: originalPosition.y + originalPosition.height / 2 }
  await page.mouse.move(switchPoint.x, switchPoint.y)
  await expect.poll(() => switchButton.evaluate((button, point) =>
    button.contains(document.elementFromPoint(point.x, point.y)), switchPoint)).toBe(true)
  await page.mouse.down()
  await page.mouse.up()
  const branches = page.getByRole('dialog', { name: 'Switch branch: git-smoke', exact: true })
  await branches.getByRole('radio', { name: 'topic', exact: true }).check()
  await branches.getByRole('button', { name: 'Switch', exact: true }).click()
  await branches.waitFor({ state: 'hidden' })
  expect((await git(checkout, 'branch', '--show-current')).stdout).toBe('topic')
  expect((await git(neighboring, 'branch', '--show-current')).stdout).toBe('main')

  await page.getByRole('button', { name: 'Add local repository', exact: true }).click()
  const browse = add.getByRole('button', { name: 'Browse…', exact: true })
  const picker = page.getByRole('dialog', { name: 'Select folder', exact: true })
  await directoryField.fill(checkout)
  await browse.click()
  await picker.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 4000 })
  await picker.waitFor({ state: 'hidden' })
  expect(await directoryField.inputValue()).toBe(checkout)
  await page.setViewportSize({ width: 390, height: 900 })
  await browse.click()
  await picker.getByRole('button', { name: 'Edit path', exact: true }).click()
  const pickerPath = picker.getByRole('textbox', { name: 'Edit path', exact: true })
  await pickerPath.fill(repositoryRoot)
  await pickerPath.press('Enter')
  await picker.getByRole('button', { name: 'git-smoke', exact: true }).waitFor()
  await picker.getByRole('button', { name: 'Open', exact: true }).click()
  await picker.waitFor({ state: 'hidden' })
  expect(await directoryField.inputValue()).toBe(repositoryRoot)
  await add.getByRole('button', { name: 'Cancel', exact: true }).click()
  await add.waitFor({ state: 'hidden' })
  const table = page.getByRole('table', { name: 'Registered repositories', exact: true })
  expect(await table.evaluate(element => element.getBoundingClientRect().right <= window.innerWidth)).toBe(true)
  await switchButton.click()
  await branches.getByRole('radio', { name: 'main', exact: true }).check()
  await branches.getByRole('button', { name: 'Switch', exact: true }).click()
  await branches.waitFor({ state: 'hidden' })
  expect((await git(checkout, 'branch', '--show-current')).stdout).toBe('main')
}

it('uses the packed requirements pipeline on the stock Web profile', async (test) => {
  const responseText = 'Design discussion response from the fixture model'
  const model = await startMockLlmServer({ sequence: ['success', 'success', 'success'], successText: responseText })
  test.onTestFinished(() => model.close())
  const designTitle = 'Design a requirements workspace for one or more repositories'
  const requirementId = randomUUID()
  const singleId = randomUUID()
  const primaryId = randomUUID()
  const relatedId = randomUUID()
  const singleTitle = 'Design in one checkout'
  const runId = randomUUID()
  const missingRunId = randomUUID()
  const auditId = randomUUID()
  const auditRunId = randomUUID()
  const auditTitle = 'Check the delivery report'
  await withDefaultWeb(test, async ({ root: directory, url }) => {
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      const connection = await pipelineConnections(page)
      const errors: string[] = []
      page.on('pageerror', (error) => { errors.push(error.message) })
      await page.goto(url)
      const notice = page.getByRole('dialog', { name: 'Preview Notice', exact: true })
      await notice.getByRole('button', { name: 'Continue', exact: true }).click()
      const sidebar = page.getByRole('navigation', { name: 'Global panels', exact: true })
      await sidebar.getByRole('button', { name: 'Requirements pipeline', exact: true }).click()
      await page.getByRole('heading', { name: 'Requirements pipeline', exact: true }).waitFor()

      await page.getByRole('tab', { name: 'Workflows', exact: true }).click()
      await page.getByRole('heading', { name: /^Workflow nodes/u }).waitFor({ timeout: 45_000 })
      await connection.checkFirst()
      const workflows = page.getByRole('tabpanel', { name: 'Workflows', exact: true })
      expect(await workflows.locator('select').count()).toBe(0)
      const canvas = workflows.getByRole('region', { name: 'Workflow canvas', exact: true })
      const designNode = canvas.locator('[data-workflow-node="design"] button')
      await designNode.click()
      const automatic = workflows.getByRole('checkbox', { name: 'Allow automatic start', exact: true })
      expect(await automatic.count()).toBe(0)
      await workflows.getByText(/Choose chat or AI auto-design/u).waitFor()
      const file = workflows.getByRole('textbox', { name: 'Archive filename', exact: true })
      expect(await file.inputValue()).toBe('design.md')
      await page.getByText('Reached end', { exact: true }).waitFor()
      await page.setViewportSize({ width: 1680, height: 600 })
      await checkPipelineHeader(page)
      await page.setViewportSize({ width: 1680, height: 1000 })
      await page.getByRole('button', { name: 'Clone template', exact: true }).click()
      await page.getByRole('textbox', { name: 'Workflow name', exact: true }).fill('Confirmed review')
      await page.getByRole('button', { name: 'Expand canvas', exact: true }).click()
      const port = canvas.locator('[data-source-node="design"][data-workflow-port="return"]')
      const analysisNode = canvas.locator('[data-workflow-node="analysis"] button')
      await port.dragTo(analysisNode)
      const destination = workflows.getByRole('button', { name: /^Return /u })
      expect(await destination.textContent()).toBe('Technical analysis · analysis')
      await workflows.getByRole('button', { name: /^Fail once /u }).click()
      await page.getByRole('menuitem', { name: 'Design', exact: true }).click()
      const steps = workflows.getByRole('region', { name: 'Simulate' }).getByRole('listitem')
      expect((await steps.allTextContents()).slice(0, 4)).toEqual(['Technical analysis', 'Design', 'Technical analysis', 'Design'])
      await designNode.press('ArrowRight')
      await file.fill('plan.md')
      const publish = workflows.getByRole('button', { name: 'Publish version', exact: true })
      const reconnect = page.getByRole('button', { name: 'Reconnect', exact: true })
      await connection.interrupt()
      try {
        await reconnect.waitFor()
        expect(await publish.isDisabled()).toBe(true)
        expect(await file.isDisabled()).toBe(true)
        expect(await file.inputValue()).toBe('plan.md')
      } finally { connection.resume() }
      await reconnect.waitFor({ state: 'hidden' })
      expect(await publish.isEnabled()).toBe(true)
      expect(await file.inputValue()).toBe('plan.md')
      expect(await destination.textContent()).toBe('Technical analysis · analysis')
      await workflows.getByRole('button', { name: 'Collapse canvas', exact: true }).click()
      await page.getByRole('button', { name: 'Save draft', exact: true }).click()
      const templatePicker = workflows.getByRole('button', { name: /^Workflow template /u })
      await expect.poll(() => templatePicker.textContent()).toBe('Confirmed review')
      await page.getByRole('button', { name: 'Publish version', exact: true }).click()
      await page.getByRole('status').getByText('Saved', { exact: true }).waitFor()
      await expect.poll(() => workflows.getByRole('button', { name: /^Published version /u }).textContent()).toBe('v1')
      expect(await file.inputValue()).toBe('plan.md')
      expect(await destination.textContent()).toBe('Technical analysis · analysis')
      const readPipeline = async () =>
        JSON.parse(await readFile(join(directory, 'home/storages/requirements_pipeline.json'), 'utf8')) as { global: PipelineState }
      const stored = await readPipeline()
      expect(stored.global.version).toBe(3)
      expect(stored.global).not.toHaveProperty('workflowDiagram')
      const published = stored.global.workflows?.at(-1)?.versions[0]?.definition
      const designStep = published?.nodes.find(node => node.id === 'design')
      expect(designStep?.documents).toEqual(['plan.md'])
      expect(designStep?.position?.x).toBeTypeOf('number')
      expect(designStep?.position?.y).toBeTypeOf('number')
      await templatePicker.press('ArrowDown')
      await page.getByRole('menuitem', { name: 'Standard delivery · Default', exact: true }).click()
      await designNode.click()
      expect(await file.inputValue()).toBe('design.md')
      expect(await destination.textContent()).toBe('Select an option')
      await checkRoleEditor(page, readPipeline)
      await page.getByRole('tab', { name: 'Workflows', exact: true }).click()
      await templatePicker.click()
      await page.getByRole('menuitem', { name: 'Confirmed review', exact: true }).click()
      const runPrompt = workflows.getByRole('button', { name: /^Run prompt /u })
      await runPrompt.click()
      const auditor = page.getByRole('menuitem', { name: 'Automated auditor · v1', exact: true })
      await auditor.waitFor()
      expect(await page.getByRole('menuitem').allTextContents()).toEqual([
        'Role default · Technical analyst', 'Technical analyst · v2', 'Developer · v1', 'Automated auditor · v1',
      ])
      await auditor.click()
      await publish.click()
      await expect.poll(() => workflows.getByRole('button', { name: /^Published version /u }).textContent()).toBe('v2')
      const versions = (await readPipeline()).global.workflows!.at(-1)!.versions
      const analysis = versions.map(version => version.definition.nodes.find(node => node.id === 'analysis'))
      expect(analysis.map(node => node?.promptBindings)).toEqual([undefined, { run: { template: 'audit', version: 1 } }])
      await templatePicker.click()
      await page.getByRole('menuitem', { name: 'Standard delivery · Default', exact: true }).click()
      await designNode.click()
      if (process.env.DSH_PIPELINE_EDITOR_SCREENSHOT) await page.screenshot({ path: process.env.DSH_PIPELINE_EDITOR_SCREENSHOT })
      await templatePicker.click()
      await page.getByRole('menuitem', { name: 'Parallel repositories', exact: true }).click()
      const nodes = workflows.getByRole('button', { name: /^Select node /u })
      await nodes.click()
      const filter = page.getByRole('searchbox', { name: 'Search options' })
      await filter.fill('split')
      const result = page.getByRole('menuitem', { name: 'Parallel split · split', exact: true })
      await result.waitFor()
      const [buttonBounds, rowBounds] = await Promise.all([nodes.boundingBox(), result.boundingBox()])
      expect(rowBounds!.width).toBeGreaterThanOrEqual(buttonBounds!.width - 16)
      await filter.press('Enter')
      await expect.poll(() => nodes.textContent()).toBe('Parallel split · split')
      expect(await workflows.getByRole('button', { name: /^Branch 2 /u }).textContent()).toBe('One related repository · related')
      if (process.env.DSH_PIPELINE_BRANCH_SCREENSHOT) await page.screenshot({ path: process.env.DSH_PIPELINE_BRANCH_SCREENSHOT })
      await templatePicker.click()
      await page.getByRole('menuitem', { name: 'Standard delivery · Default', exact: true }).click()
      await designNode.click()
      const nameField = workflows.getByRole('textbox', { name: 'Node name', exact: true })
      const longName = 'Discuss the workspace and the acceptance evidence before implementation'
      await nameField.fill(longName)
      await page.emulateMedia({ colorScheme: 'dark' })
      await workflows.getByRole('button', { name: /^Pass /u }).click()
      await page.getByRole('menuitem', { name: 'Select an option', exact: true }).click()
      await workflows.getByRole('alert').waitFor()
      expect(await workflows.getByRole('button', { name: 'Publish version' }).isDisabled()).toBe(true)
      if (process.env.DSH_PIPELINE_DARK_SCREENSHOT) await page.screenshot({ path: process.env.DSH_PIPELINE_DARK_SCREENSHOT })
      await page.emulateMedia({ colorScheme: 'light' })
      for (const width of [1230, 1150, 840, 620]) {
        await page.setViewportSize({ width, height: 900 })
        expect(await workflows.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
        expect(await nameField.inputValue()).toBe(longName)
      }
      await workflows.getByRole('button', { name: 'Discard edits' }).click()
      await designNode.click()
      await page.setViewportSize({ width: 390, height: 900 })
      await sidebar.waitFor({ state: 'hidden' })
      expect(await workflows.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
      await expect.poll(async () => (await designNode.boundingBox())?.width ?? 0).toBeGreaterThan(110)
      await checkPipelineHeader(page)
      await canvas.scrollIntoViewIfNeeded()
      if (process.env.DSH_PIPELINE_MOBILE_SCREENSHOT) await page.screenshot({ path: process.env.DSH_PIPELINE_MOBILE_SCREENSHOT })
      await page.setViewportSize({ width: 1680, height: 1000 })
      await sidebar.waitFor({ state: 'visible' })
      await page.getByRole('tab', { name: 'Settings', exact: true }).click()
      const defaults = page.getByRole('form', { name: 'Defaults for new requirements', exact: true })
      await defaults.getByRole('switch', { name: 'Technical analysis', exact: true }).click()
      await defaults.getByRole('button', { name: 'Save defaults', exact: true }).click()
      await defaults.getByText('Defaults saved', { exact: true }).waitFor()

      const settings = page.getByRole('tabpanel', { name: 'Settings', exact: true })
      expect(await settings.locator('[data-workflow-node]').count()).toBe(0)
      expect(await settings.getByRole('button', { name: 'Expand canvas' }).count()).toBe(0)

      await page.getByRole('tab', { name: 'Board', exact: true }).click()
      await checkBoardScroll(page)
      const auditMenu = page.getByRole('button', { name: `Actions for ${auditTitle}`, exact: true })
      await auditMenu.click()
      await page.getByRole('menuitem', { name: 'Review audit result', exact: true }).click()
      const review = page.getByRole('dialog', { name: 'Review audit result', exact: true })
      await review.getByRole('heading', { name: 'Complete findings', exact: true }).waitFor()
      await review.getByText('Validate access for each role', { exact: true }).waitFor()
      expect(await review.getByRole('button', { name: 'Confirm and advance', exact: true }).count()).toBe(0)
      const exception = review.getByRole('button', { name: 'Record exception and advance', exact: true })
      expect(await exception.isDisabled()).toBe(true)
      if (process.env.DSH_PIPELINE_AUDIT_SCREENSHOT) await page.screenshot({ animations: 'disabled', path: process.env.DSH_PIPELINE_AUDIT_SCREENSHOT })
      await review.getByRole('textbox').fill('Recheck permission defaults')
      await review.getByRole('button', { name: 'Request information', exact: true }).click()
      await review.waitFor({ state: 'hidden' })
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
      expect(await dialog.locator('select').count()).toBe(0)
      const workflowMenu = dialog.getByRole('button', { name: 'Select workflow Standard delivery', exact: true })
      await workflowMenu.press('Enter')
      const quick = page.getByRole('menuitem', { name: 'Quick fix', exact: true })
      await quick.waitFor()
      expect(await page.getByRole('menuitem', { name: 'Confirmed review', exact: true }).count()).toBe(1)
      expect(await page.getByRole('menuitem', { name: /· v[0-9]+/u }).count()).toBe(0)
      await quick.click()
      expect(await dialog.getByRole('tablist', { name: 'Design mode' }).count()).toBe(0)
      await dialog.getByRole('button', { name: 'Select workflow Quick fix', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Standard delivery', exact: true }).click()
      expect(await workflowMenu.isVisible()).toBe(true)
      expect(await dialog.getByRole('tab', { name: 'Chat', exact: true }).getAttribute('aria-selected')).toBe('true')
      await dialog.getByRole('tab', { name: 'AI auto-design', exact: true }).click()
      await dialog.getByText(/Design automation is off/u).waitFor()
      if (process.env.DSH_PIPELINE_DESIGN_SCREENSHOT) await page.screenshot({ animations: 'disabled', path: process.env.DSH_PIPELINE_DESIGN_SCREENSHOT })
      const priority = dialog.getByRole('button', { name: 'Priority Normal', exact: true })
      await priority.press('ArrowDown')
      await page.getByRole('menuitem', { name: 'High', exact: true }).click()
      expect(await dialog.getByRole('button', { name: 'Priority High', exact: true }).isVisible()).toBe(true)
      const title = 'Requirement created in the stock Web profile'
      await dialog.getByLabel('Requirement title', { exact: true }).fill(title)
      await dialog.getByRole('button', { name: 'Create requirement', exact: true }).click()
      await page.getByRole('heading', { name: title, exact: true }).waitFor()
      const created = (await readPipeline()).global.requirements.find(item => item.title === title)
      expect(created?.workflow).toMatchObject(stored.global.defaultWorkflow!)
      expect(created?.priority).toBe('high')
      await page.getByRole('button', { name: 'Back to board', exact: true }).click()
      await page.getByRole('listitem').filter({ has: page.getByRole('button', { name: title, exact: true }) })
        .getByText('AI auto-design', { exact: true }).waitFor()
      const designCard = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: designTitle, exact: true }) })
      const startDiscussion = designCard.getByRole('button', { name: 'Create design session', exact: true })
      const cardMenu = designCard.getByRole('button', { name: `Actions for ${designTitle}`, exact: true })
      const checkCardActions = async () => {
        expect(await cardMenu.evaluate((button) => {
          const card = button.closest('li')?.getBoundingClientRect()
          const menu = button.getBoundingClientRect()
          return card && { end: Math.round(card.right - menu.right), bottom: Math.round(card.bottom - menu.bottom) }
        })).toEqual({ end: 4, bottom: 4 })
      }
      expect(await startDiscussion.textContent()).toBe('')
      await checkCardActions()
      await startDiscussion.hover()
      const discussionTip = page.getByRole('tooltip').filter({ hasText: /^Create design session$/u })
      await discussionTip.waitFor()
      await cardMenu.press('ArrowDown')
      await page.getByRole('menuitem', { name: 'Open details', exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: designTitle, exact: true }).click()
      const detail = page.getByRole('dialog', { name: designTitle })
      await detail.waitFor()
      expect(await detail.getByRole('button', { name: 'Create design session', exact: true }).count()).toBe(0)
      const remove = detail.getByRole('button', { name: 'Delete requirement', exact: true })
      const close = detail.getByRole('button', { name: 'Close', exact: true })
      await page.setViewportSize({ width: 448, height: 680 })
      const [titleBox, removeBox, closeBox, tabsBox] = await Promise.all([
        detail.getByRole('heading', { name: designTitle, exact: true }).boundingBox(),
        remove.boundingBox(), close.boundingBox(), detail.getByRole('tablist').boundingBox(),
      ])
      if (!titleBox || !removeBox || !closeBox || !tabsBox) throw new Error('Requirement header or document tabs are missing')
      expect(titleBox.x + titleBox.width).toBeLessThan(removeBox.x)
      expect(removeBox.x + removeBox.width).toBeLessThan(closeBox.x)
      expect(removeBox.y).toBe(closeBox.y)
      expect(removeBox.y + removeBox.height).toBeLessThan(tabsBox.y)
      await remove.hover()
      await page.getByRole('tooltip').filter({ hasText: /^Delete requirement$/u }).waitFor()
      await remove.press('Enter')
      const confirmation = page.getByRole('dialog', { name: 'Delete requirement?', exact: true })
      await confirmation.getByRole('button', { name: 'Cancel', exact: true }).press('Escape')
      await confirmation.waitFor({ state: 'hidden' })
      expect(await remove.evaluate(element => document.activeElement === element)).toBe(true)
      await page.setViewportSize({ width: 1680, height: 1000 })
      await detail.getByRole('tab', { name: 'Technical analysis', exact: true }).click()
      const panel = detail.getByRole('tabpanel', { name: 'Technical analysis' })
      await panel.getByRole('heading', { name: 'Initial analysis', exact: true }).waitFor()
      await panel.getByRole('button', { name: 'Edit', exact: true }).click()
      await panel.getByRole('textbox', { name: 'Markdown content' }).fill('# Revised analysis\n')
      await panel.getByRole('button', { name: 'Preview', exact: true }).click()
      await panel.getByRole('heading', { name: 'Revised analysis', exact: true }).waitFor()
      await panel.getByRole('button', { name: 'Save document', exact: true }).click()
      await panel.getByRole('status').getByText('Document saved', { exact: true }).waitFor()
      await panel.getByRole('button', { name: 'Revision history', exact: true }).click()
      const revisions = page.getByRole('dialog', { name: 'Revision history', exact: true })
      await revisions.getByRole('button', { name: /^v1 · Agent/u }).click()
      await revisions.getByRole('button', { name: 'Compare with current', exact: true }).click()
      await revisions.locator('ins').waitFor()
      expect(await revisions.locator('del').textContent()).toContain('Initial analysis')
      expect(await revisions.locator('ins').textContent()).toContain('Revised analysis')
      await page.keyboard.press('Escape')
      await revisions.waitFor({ state: 'hidden' })
      await detail.getByRole('button', { name: 'Back to board', exact: true }).click()
      await startDiscussion.click()
      await page.getByText(responseText, { exact: true }).first().waitFor()
      await expect.poll(() => model.requests.length).toBe(1)
      const conversation = page.locator('[data-conversation-session]').filter({ hasText: responseText }).first()
      const sessionId = await conversation.getAttribute('data-conversation-session')
      expect(sessionId).toBeTruthy()
      const linked = join(directory, 'home/sessions/.requirements-pipeline/workspaces', `requirement-${requirementId}`)
      expect(await realpath(join(linked, 'pipeline-primary'))).toBe(await realpath(join(directory, 'pipeline-primary')))
      expect(await realpath(join(linked, 'pipeline-related'))).toBe(await realpath(join(directory, 'pipeline-related')))
      const group = page.locator('[data-row-key^="workspace:"]').filter({ hasText: designTitle })
      await group.waitFor()
      if (await group.getAttribute('aria-expanded') === 'false') await group.click()
      await group.locator('xpath=../..').locator(`[data-row-key="session:${sessionId}"]`).waitFor()
      const composer = conversation.locator('[data-composer-input][contenteditable="true"]').last()
      await page.getByRole('button', { name: 'Finalize', exact: true }).waitFor()
      await composer.fill('Keep the requirements editor inline')
      await composer.press('Enter')
      await conversation.getByText(responseText, { exact: true }).nth(1).waitFor()
      expect(model.requests).toHaveLength(2)
      await sidebar.getByRole('button', { name: 'Requirements pipeline', exact: true }).click()
      await page.getByRole('tab', { name: 'Board', exact: true }).click()
      await page.setViewportSize({ width: 390, height: 900 })
      const designCardTitle = designCard.getByRole('button', { name: designTitle, exact: true })
      await designCardTitle.click()
      await detail.waitFor()
      expect(await detail.getByRole('button', { name: 'Open design session', exact: true }).count()).toBe(0)
      await detail.getByRole('button', { name: 'Back to board', exact: true }).click()
      const reopen = designCard.getByRole('button', { name: 'Open design session', exact: true })
      await designCardTitle.press('Tab')
      expect(await reopen.evaluate(element => document.activeElement === element)).toBe(true)
      await checkCardActions()
      await page.getByRole('tooltip').filter({ hasText: /^Open design session$/u }).waitFor()
      await reopen.press('Enter')
      await page.setViewportSize({ width: 1680, height: 1000 })
      await page.getByText(responseText, { exact: true }).first().waitFor()
      expect(await conversation.getAttribute('data-conversation-session')).toBe(sessionId)
      expect(model.requests).toHaveLength(2)
      if (sessionId === null) throw new Error('The design conversation has no identity')
      const progress = page.getByRole('list', { name: 'Requirement progress' })
      await progress.getByText('Design', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Preview design', exact: true }).click()
      const preview = page.getByRole('region', { name: 'Preview design' })
      await preview.getByText('No draft for this node yet').waitFor()
      await preview.getByRole('button', { name: 'Edit', exact: true }).click()
      await preview.getByRole('textbox', { name: 'Markdown content' }).fill('# Confirmed permissions\n')
      await preview.getByRole('button', { name: 'Save draft', exact: true }).click()
      await preview.getByRole('heading', { name: 'Confirmed permissions' }).waitFor()
      if (process.env.DSH_PIPELINE_TEST_SCREENSHOT) await page.screenshot({ path: process.env.DSH_PIPELINE_TEST_SCREENSHOT })
      await preview.getByText('After archiving: Development', { exact: true }).waitFor()
      await preview.getByRole('button', { name: 'Confirm archive', exact: true }).click()
      const finalize = page.getByRole('dialog', { name: 'Archive and advance?' })
      await finalize.getByRole('button', { name: 'Confirm archive', exact: true }).click()
      await progress.locator('[aria-current="step"]').getByText('Development', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Session ended · Read only' }).waitFor()
      const nativePrompt = await page.request.post(new URL('/api/session/prompt', url).href, { data: {
        type: 'client-request', method: 'session/prompt', rpcId: randomUUID(), payload: { args: { request: {
          requestId: randomUUID(), sessionId, mode: 'queue', content: [{ type: 'text', text: 'Closed session must reject this message' }],
        } } },
      } })
      const rejected = await nativePrompt.json() as { result: { ok: boolean; error?: { code: string; message: string } } }
      expect(rejected.result.ok).toBe(false)
      expect(rejected.result.error?.message).toContain('pipeline Session is closed')
      expect(model.requests).toHaveLength(2)
      await sidebar.getByRole('button', { name: 'Requirements pipeline', exact: true }).click()
      await page.getByRole('tab', { name: 'Board', exact: true }).click()
      const singleCard = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: singleTitle, exact: true }) })
      await singleCard.getByRole('button', { name: 'Create design session', exact: true }).click()
      const singleGroup = page.locator('[data-row-key^="workspace:"]').filter({ hasText: /^pipeline-primary$/u })
      await singleGroup.waitFor()
      await expect.poll(async () => (await readPipeline()).global.runs.findLast(run => run.item === singleId)?.status,
        { timeout: 15_000 }).toBe('success')
      const singleSessionId = (await readPipeline()).global.runs.findLast(run => run.item === singleId)?.sessionId
      expect(singleSessionId).toBeTruthy()
      await page.locator(`[data-conversation-session="${singleSessionId}"]`).getByText(responseText, { exact: true }).first().waitFor()
      if (await singleGroup.getAttribute('aria-expanded') === 'false') await singleGroup.click()
      await singleGroup.locator('xpath=../..').locator(`[data-row-key="session:${singleSessionId}"]`).waitFor()
      await page.getByRole('list', { name: 'Requirement progress' }).locator('[aria-current="step"]').getByText('Design', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'More actions', exact: true }).click()
      await page.getByRole('menuitem', { name: 'End discussion', exact: true }).click()
      const end = page.getByRole('dialog', { name: 'End this discussion?' })
      await end.getByRole('button', { name: 'End discussion', exact: true }).click()
      await page.getByRole('button', { name: 'Session ended · Read only' }).waitFor()
      await page.getByRole('list', { name: 'Requirement progress' }).locator('[aria-current="step"]').getByText('Design', { exact: true }).waitFor()
      await sidebar.getByRole('button', { name: 'Requirements pipeline', exact: true }).click()
      await page.getByRole('tab', { name: 'Board', exact: true }).click()
      await singleCard.getByRole('button', { name: `Actions for ${singleTitle}`, exact: true }).click()
      await page.getByRole('menuitem', { name: 'Current node conversations', exact: true }).click()
      const history = page.getByRole('dialog', { name: 'Current node conversations' })
      expect(await history.getByRole('button', { name: 'View session', exact: true }).count()).toBe(1)
      await history.getByRole('button', { name: 'View session', exact: true }).click()
      await page.locator(`[data-conversation-session="${singleSessionId}"]`).getByText(responseText, { exact: true }).first().waitFor()
      await sidebar.getByRole('button', { name: 'Requirements pipeline', exact: true }).click()
      await page.getByRole('tab', { name: 'Board', exact: true }).click()
      const singleMenu = singleCard.getByRole('button', { name: `Actions for ${singleTitle}`, exact: true })
      await singleMenu.click()
      await page.getByRole('menuitem', { name: 'View technical analysis archive', exact: true }).click()
      const missingDetail = page.getByRole('dialog', { name: singleTitle })
      const missingArchive = missingDetail.getByRole('tabpanel', { name: 'Technical analysis' })
      await missingArchive.getByText('This node has no archived file yet. Choose Edit to add its content.', { exact: true }).waitFor()
      await missingDetail.getByRole('button', { name: 'Back to board', exact: true }).click()
      await singleMenu.click()
      await page.getByRole('menuitem', { name: 'Roll back to previous stage', exact: true }).click()
      const rollback = page.getByRole('dialog', { name: 'Roll back requirement?' })
      await rollback.getByText('This visit has no Git checkpoint. You can still roll back the requirement.', { exact: true }).waitFor()
      await rollback.getByRole('textbox', { name: 'Reason for rollback (optional)' }).fill('Regenerate the missing analysis archive')
      if (process.env.DSH_PIPELINE_ROLLBACK_SCREENSHOT) await page.screenshot({ path: process.env.DSH_PIPELINE_ROLLBACK_SCREENSHOT })
      await rollback.getByRole('button', { name: 'Roll back to previous stage', exact: true }).click()
      await rollback.waitFor({ state: 'hidden' })
      await singleCard.getByText('Technical analysis', { exact: true }).waitFor()
      const records = await readFile(join(directory, 'home/storages/requirements_pipeline.json'), 'utf8')
      const archivePath = join(directory, 'home/data/requirements-pipeline/documents', requirementId, runId, 'analysis', 'analysis.md')
      expect(await readFile(archivePath, 'utf8')).toBe('# Initial analysis\n')
      const revised = (await readPipeline()).global.runs.find(entry => entry.id === runId)?.revisions?.at(-1)
      if (!revised) throw new Error('Missing archived revision after editing a workflow document')
      expect(await readFile(join(directory, 'home/data/requirements-pipeline/documents', requirementId, runId,
        revised.id, 'analysis.md'), 'utf8')).toBe('# Revised analysis\n')
      expect(records).toContain('Brief analysis handoff')
      await checkRepositoryActions(page, directory)
      expect(errors).toEqual([])
    } catch (error) {
      if (process.env.DSH_PIPELINE_ERROR_SCREENSHOT) {
        const failed = browser.contexts()[0]?.pages()[0]
        if (failed) await failed.screenshot({ path: process.env.DSH_PIPELINE_ERROR_SCREENSHOT })
        console.error(error)
      }
      throw error
    } finally {
      await browser.close()
    }
  }, {
    patches: [join(root, 'apps/web/tests/pin-browse-picker.overlay.yml')],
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
        const storage = join(home, 'storages')
        await mkdir(storage, { recursive: true })
        const state = initialState()
        state.templates.find(template => template.id === 'technical-analysis')!.versions.push({ version: 2, prompt: 'Inspect the checkout.' })
        const primary = join(directory, 'pipeline-primary')
        const related = join(directory, 'pipeline-related')
        for (const checkout of [primary, related]) {
          await mkdir(checkout)
          await execa('git', ['init', '--quiet'], { cwd: checkout })
        }
        const design = { id: requirementId, title: designTitle, description: 'Plan workspace interactions before finalizing',
          repo: primaryId, relatedRepos: [relatedId],
          tasks: [{ title: 'Permissions', criteria: 'Validate access for each role' }], stage: 'design', visit: 2, block: '', feedback: '', automaticMilestones: [] }
        const analysis = { id: runId, sessionId: 'session-initial-analysis', item: requirementId, repo: null, stage: 'analysis',
          visit: 1, trigger: 'run', input: '', started: 0, ended: 1, status: 'success', outcome: 'completed',
          result: 'Brief analysis handoff', retryOf: null, template: 'technical-analysis', version: 1,
          documents: [{ nodeId: 'analysis', name: '', fileName: 'analysis.md' }] }
        const audit = { ...analysis, id: auditRunId, sessionId: 'session-audit-result', item: auditId, repo: primaryId, stage: 'audit',
          visit: 4, template: 'audit', result: 'Brief overview', documents: [], archiveTargets: [{ nodeId: 'audit', name: 'Audit', fileName: 'audit.md' }] }
        const auditDirectory = join(home, 'data/requirements-pipeline/documents', auditId, auditRunId, 'audit')
        await mkdir(auditDirectory, { recursive: true, mode: 0o700 })
        await writeFile(join(auditDirectory, 'audit.md'), '# Complete findings\n\nPermission checks are incomplete.\n')
        const archiveDirectory = join(home, 'data/requirements-pipeline/documents', requirementId, runId, 'analysis')
        await mkdir(archiveDirectory, { recursive: true, mode: 0o700 })
        await writeFile(join(archiveDirectory, 'analysis.md'), '# Initial analysis\n')
        await writeFile(join(storage, 'requirements_pipeline.json'), JSON.stringify({
          unit: { name: 'requirements_pipeline', version: 1 },
          global: { ...state, version: 1, requirements: [design, { ...design, id: singleId, title: singleTitle, relatedRepos: [] },
            { ...design, id: auditId, title: auditTitle, stage: 'audit', visit: 4, relatedRepos: [] }],
          repositories: [{ id: primaryId, path: await realpath(primary) }, { id: relatedId, path: await realpath(related) }],
          runs: [analysis, audit, { ...analysis, id: missingRunId, item: singleId, sessionId: 'session-legacy-analysis' }] },
          tables: {},
        }))
        await writeFile(join(home, 'cordis.patch.yml'), JSON.stringify([
          { id: 'llm-deepseek', disabled: true },
          { id: 'llm-pi-ai', config: { providers: { 'pipeline-fixture': {
            displayName: 'Pipeline fixture', api: 'anthropic-messages', apiKeyEnv: 'DEEPSEEK_API_KEY', baseURL: model.baseURL,
            models: [{ id: 'fixture-model', contextWindow: 32_000, maxTokens: 4_000 }],
          } } } },
          { id: 'agent-default-model', config: { provider: 'pipeline-fixture', model: 'fixture-model' } },
          { id: 'session-title-llm', disabled: true },
        ]))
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
