/**
 * The browser shows MCP connection state and skills for one preset and workspace.
 * Management calls use the owner-authorized Settings and skill file services.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: the ctx.remote Context merge and the remoteAccess service merge.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
// Type-only: the root `main`, `sidebar.panellist`, and `settings.section` declarations.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { McpPanelController, createMcpStore } from './mcp/store.ts'
import { McpPage, type McpPanelFace } from './mcp/page.tsx'
import { createMcpSettingsOperations } from './mcp/settings.ts'
import { SkillsPanelController, createSkillsStore, readStoredScope } from './skills/store.ts'
import { SkillsPage, type SkillsPanelFace } from './skills/page.tsx'
import { McpPanelIcon, SkillsPanelIcon } from './shared/icons.tsx'
import { SettingsLink, type SettingsLinkInjected } from './shared/settings-link.tsx'
import { inventoryLocales, type CapabilityInventoryLocaleKey } from './locales.ts'

export type { McpPanelFace } from './mcp/page.tsx'
export type { SkillsPanelFace } from './skills/page.tsx'
export type { CapabilityInventoryLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Capability inventory panel copy. */
    'capabilityInventory': CapabilityInventoryLocaleKey
  }
}

/** Dictionary namespace owned by this plugin. */
export const NS = 'capabilityInventory'

/** The MCP servers panel id shared by its sidebar entry, settings entry, and main panel. */
export const PANEL_MCP = 'mcp' as MainPanelId

/** The skills panel id shared by its sidebar entry, settings entry, and main panel. */
export const PANEL_SKILLS = 'skills' as MainPanelId

/** Services required by the registrations, the streams, and the scope selectors. */
export const inject = [
  'slots', 'locale', 'remote', 'remote.mcpManager', 'remote.skills',
  'remote.agentPresets', 'remote.directoryPicker', 'layout', 'remoteAccess',
]

/**
 * Register both panels, their sidebar entries, and their settings entries,
 * each only while this Peer may read the corresponding inventory.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, inventoryLocales), 'ui-capability-inventory: dictionaries')
  const t = ctx.locale.bind(NS)

  ctx.remoteAccess.whenAccess('mcpManager/inventory', function* () {
    const handle = createMcpStore()
    const instance = handle.create()
    const store: typeof handle = { ...handle, create: () => instance }
    const controller = new McpPanelController(ctx, instance)
    ctx.effect(() => () => { controller.dispose() }, 'ui-capability-inventory: MCP controller')
    // The stream belongs to the visible panel: activating opens it, leaving closes it.
    const sync = (): void => {
      if (ctx.layout.panelInfo.getSnapshot().activePanelId === PANEL_MCP) controller.activate()
      else controller.deactivate()
    }
    ctx.effect(() => ctx.layout.panelInfo.subscribe(sync), 'ui-capability-inventory: MCP activation')
    sync()

    yield ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: PANEL_MCP,
      locale: NS,
      store,
      inject: (): McpPanelFace => ({
        refresh: () => { void controller.refresh() },
        restart: (serverName) => { void controller.restart(serverName) },
        probe: (serverName) => { void controller.probe(serverName) },
        ...ctx.get('remote.settings') === undefined ? {} : {
          settings: createMcpSettingsOperations(ctx, () => { void controller.refresh() }),
        },
      }),
    }, McpPage))
    yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: PANEL_MCP,
      order: 10,
      label: () => t('panelMcp'),
      locale: NS,
    }, McpPanelIcon))
    yield ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section',
      id: PANEL_MCP,
      order: 16,
      label: () => t('settingsMcp'),
      inject: (): SettingsLinkInjected => ({ open: () => { ctx.layout.selectPanel(PANEL_MCP) } }),
    }, SettingsLink))
  })

  ctx.remoteAccess.whenAccess('skills/inventory', function* () {
    const handle = createSkillsStore(readStoredScope())
    const instance = handle.create()
    const store: typeof handle = { ...handle, create: () => instance }
    const controller = new SkillsPanelController(ctx, instance)
    ctx.effect(() => () => { controller.deactivate() }, 'ui-capability-inventory: skills controller')
    const sync = (): void => {
      if (ctx.layout.panelInfo.getSnapshot().activePanelId === PANEL_SKILLS) controller.activate()
      else controller.deactivate()
    }
    ctx.effect(() => ctx.layout.panelInfo.subscribe(sync), 'ui-capability-inventory: skills activation')
    sync()

    yield ctx.slots.inject('main', () => ctx.slots.register({
      name: 'main',
      key: PANEL_SKILLS,
      locale: NS,
      store,
      inject: (): SkillsPanelFace => {
        const management = ctx.get('remote.skillManagement') as ClientContext['remote']['skillManagement'] | undefined
        return {
          refresh: () => { void controller.refresh() },
          selectPreset: (presetId) => { controller.selectPreset(presetId) },
          pickDirectory: () => { void controller.pickDirectory() },
          copyPath: (path) => {
            try {
              void navigator.clipboard.writeText(path).catch((error: unknown) => { ctx.logger.error(error) })
            } catch (error: unknown) {
              ctx.logger.error(error)
            }
          },
          ...management === undefined ? {} : {
            management: {
              open: (...args) => management.open(...args),
              create: (...args) => management.create(...args),
              update: (...args) => management.update(...args),
              remove: (...args) => management.removeSkill(...args),
            },
          },
          home: ctx.remote.$host.home,
        }
      },
    }, SkillsPage))
    yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: PANEL_SKILLS,
      order: 11,
      label: () => t('panelSkills'),
      locale: NS,
    }, SkillsPanelIcon))
    yield ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section',
      id: PANEL_SKILLS,
      order: 17,
      label: () => t('settingsSkills'),
      inject: (): SettingsLinkInjected => ({ open: () => { ctx.layout.selectPanel(PANEL_SKILLS) } }),
    }, SettingsLink))
  })
}
