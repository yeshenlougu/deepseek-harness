/** Management persistence through the generated Remotes in the Web profile. */
import { randomUUID } from 'node:crypto'
import { chmod, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { launchWebScaffold, type WebScaffold } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

async function remote(target: WebScaffold, method: string, args: Record<string, unknown>): Promise<unknown> {
  const response = await target.hostFetch(`/api/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method, payload: { args } }),
  })
  expect(response.status).toBe(200)
  const { result } = await response.json() as { result: { ok: boolean; error?: unknown } }
  if (!result.ok) throw new Error(`${method}: ${JSON.stringify(result.error)}`)
  return result
}

it('updates the MCP inventory and discovers a personal skill through the Web profile', async () => {
  const scaffold = await launchWebScaffold()
  try {
    const settings = await remote(scaffold, 'settings/describe', {}) as {
      value: { namespaces: { ns: string; revision: number }[] }
    }
    const namespace = settings.value.namespaces.find(row => row.ns === 'mcp-manager')
    expect(namespace).toBeDefined()
    await remote(scaffold, 'settings/mutate', {
      ns: 'mcp-manager', expectedRevision: namespace?.revision,
      ops: [{ op: 'set', path: ['servers', 'fixture-mcp'], value: {
        transport: 'streamable-http', url: 'http://127.0.0.1:1/mcp', enabled: false,
      } }],
    })
    await expect.poll(() => remote(scaffold, 'mcpManager/inventory', {})).toMatchObject({
      ok: true,
      value: { entries: expect.arrayContaining([expect.objectContaining({ serverName: 'fixture-mcp', status: 'disabled' })]) },
    })

    // A permissive test runner umask must not make the fixture home group-writable.
    await chmod(scaffold.harnessHome, 0o700)
    const name = 'fixture-review'
    const content = '---\nname: fixture-review\ndescription: Review a fixture change.\n---\n\nCheck the fixtures.\n'
    await expect(remote(scaffold, 'skillManagement/create', { input: { name, content } }))
      .resolves.toMatchObject({ ok: true })
    const path = join(scaffold.harnessHome, 'skills', name, 'SKILL.md')
    await expect(readFile(path, 'utf8')).resolves.toBe(content)
    await expect(remote(scaffold, 'skills/inventory', { request: {} })).resolves.toMatchObject({
      ok: true,
      value: { entries: expect.arrayContaining([expect.objectContaining({ name, layer: 'user-dsh', path })]) },
    })

    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      page.setDefaultTimeout(10_000)
      await page.goto(scaffold.authenticatedUrl)
      const nav = page.getByRole('navigation', { name: 'Global panels' })
      await nav.getByRole('button', { name: 'More', exact: true }).click()
      await page.getByRole('menuitem', { name: 'MCP servers', exact: true }).click()
      await page.getByRole('button', { name: /fixture-mcp/ }).click()
      await page.getByRole('button', { name: 'Edit server', exact: true }).click()
      await page.getByRole('button', { name: 'Show connection settings', exact: true }).click()
      expect(await page.getByLabel('Endpoint URL').inputValue()).toBe('http://127.0.0.1:1/mcp')
      await page.keyboard.press('Escape')

      await nav.getByRole('button', { name: 'More', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Skills', exact: true }).click()
      await page.getByRole('heading', { name: 'Skills', exact: true }).waitFor()
      await page.getByRole('button', { name: /fixture-review/ }).click()
      await page.getByRole('button', { name: 'Remove skill', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Remove skill' })
      await expect.poll(async () => {
        const error = await dialog.getByRole('alert').allTextContents()
        return error.length > 0 ? error.join(' ') : await dialog.getByRole('button', { name: 'Remove skill', exact: true }).count()
      }, { timeout: 5_000 }).toBe(1)
      await dialog.getByRole('button', { name: 'Remove skill', exact: true }).click()
      await page.getByText('Skill instructions removed.', { exact: true }).waitFor()
      await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})
