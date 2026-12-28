/** Replay a completed Agent turn with a negative pipeline verdict without contacting a provider. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { launchWebScaffold, parseSeedFixture, readPersistedEvents, realizeSeedFixture, seedSession, watchConsole } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

it('shows an archived pipeline failure even when the recorded Agent turn completed', async () => {
  const file = fileURLToPath(new URL('../../../snapshots/web/requirements-pipeline-audit/session.v4.jsonl', import.meta.url))
  const recording = await readFile(file, 'utf8')
  const scaffold = await launchWebScaffold({})
  try {
    const sessionId = await seedSession(scaffold, recording, 'requirements-pipeline-audit')
    const expected = parseSeedFixture(realizeSeedFixture(scaffold, recording, sessionId)).events
    const persisted = await readPersistedEvents(scaffold, sessionId)
    const evidence = (events: typeof persisted) => events.flatMap(event =>
      event.type === 'tool/call' || event.type === 'tool/result' || event.type === 'turn/end' ? [event.data] : [])
    expect(evidence(persisted)).toEqual(evidence(expected))
    expect(evidence(persisted)).toContainEqual(expect.objectContaining({ name: 'submit_pipeline_result',
      arguments: expect.stringContaining('"verdict":"fail"') }))
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      const tripwire = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.locator('[role="treeitem"]').first().click()
      await page.locator('[role="treeitem"]').nth(1).click()
      await page.getByText('The audit found a blocking defect.', { exact: true }).first().waitFor()
      expect(tripwire.pageErrors).toEqual([])
    } finally { await browser.close() }
  } finally { await scaffold.close() }
}, 120_000)
