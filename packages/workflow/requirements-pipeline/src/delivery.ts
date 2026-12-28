/** Read-only checkout and change request evidence. No Forge action service is used. */
import type { Context } from '@deepseek-ai/cordis'
import type { ChangeRequestSnapshot } from '@deepseek-ai/dsh-experimental-forge'
import { checkoutIdentities, checkoutRemote, collectGitEvidence } from './git.ts'
import type { CheckoutIdentity, DeliveryEvidence, ForgeEvidence, Repository, Requirement, Run } from './types.ts'
import { requireCondition } from './errors.ts'

/** Accept only credential-free links that an installed Forge provider recognizes.
 * @param ctx - Profile composition.
 * @param url - Owner-supplied change request URL.
 * @returns Provider-normalized change request link.
 */
export function canonicalChangeRequest(ctx: Context, url: string): string {
  const address = URL.parse(url)
  requireCondition(address?.protocol === 'https:' && !address.username && !address.password && !address.search
    && !address.hash && url.length <= 2048, 'invalid', 'Enter a credential-free HTTPS change request URL.')
  const forge = ctx.get('forge')
  const ref = forge?.changeRequestFromUrl(address.href)
  requireCondition(forge && ref, 'invalid', 'Enable the Forge provider for this change request.')
  return forge.changeRequestUrl(ref)
}

function summary(url: string, snapshot: ChangeRequestSnapshot): ForgeEvidence {
  return {
    url, draft: snapshot.draft, state: snapshot.state, head: snapshot.headSha,
    checks: snapshot.checksTruncated ? 'incomplete' : snapshot.checksRollup,
    jobs: snapshot.checks.map(check => ({ name: check.name, state: check.state })),
  }
}

async function observeForge(ctx: Context, url: string, signal: AbortSignal): Promise<ForgeEvidence> {
  const unavailable: ForgeEvidence = { url, state: 'unavailable', draft: false, head: '', checks: 'none', jobs: [] }
  try {
    const ref = ctx.get('forge')?.changeRequestFromUrl(url)
    const service = ctx.get('forge:status')
    if (!ref || !service) return unavailable
    const response = await service.fetchChecks(ref, signal)
    if ('headSha' in response) {
      if (ctx.get('forge')?.changeRequestUrl(response.ref) !== url) return unavailable
      return summary(url, response)
    }
    if (response.code !== 'unavailable') return unavailable
    const result = Promise.withResolvers<ForgeEvidence>()
    const stop = service.watch(ref, (update) => {
      if ('snapshot' in update && ctx.get('forge')?.changeRequestUrl(update.snapshot.ref) === url) {
        result.resolve(summary(url, update.snapshot))
      } else result.resolve(unavailable)
    }, { maxAgeMs: 0 })
    const cancel = () => { result.resolve(unavailable) }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      signal.throwIfAborted()
      service.refresh(ref)
      return await result.promise
    } finally {
      signal.removeEventListener('abort', cancel)
      stop()
    }
  } catch (cause) {
    signal.throwIfAborted()
    ctx.logger.warn('requirements pipeline: unable to refresh change request evidence', cause)
    return unavailable
  }
}

/** Collect settlement evidence or revalidate a previously observed head without silently replacing it.
 * @param ctx - Optional Forge service owner.
 * @param item - Requirement with owner-linked change request URLs.
 * @param run - Invocation with an immutable checkout baseline.
 * @param repositories - Reserved checkout roots.
 * @param signal - Host cancellation.
 * @returns Evidence for every repository, marking unreadable and changed heads stale.
 */
export async function collectDelivery(
  ctx: Context, item: Requirement, run: Run, repositories: Repository[], signal: AbortSignal,
): Promise<DeliveryEvidence[]> {
  return Promise.all(repositories.map(async (repository) => {
    const prior = run.delivery?.find(value => value.repo === repository.id)
    const before = run.baseline?.find(value => value.repo === repository.id)
    const url = item.changeRequests?.find(value => value.repo === repository.id)?.url
    try {
      const [after] = await checkoutIdentities([repository], signal)
      requireCondition(before && after, 'checkout', 'No checkout baseline is available.')
      const evidence = await collectGitEvidence(repository, before, after, signal)
      if (prior && (prior.after !== after.commit || prior.branch !== after.branch)) {
        return { ...prior, stale: true, at: Date.now() }
      }
      if (url) {
        const expected = ctx.get('forge')?.changeRequestFromUrl(url)?.repository
        const source = await checkoutRemote(repository.path, signal)
        const origin = source && ctx.get('forge')?.repositoryFromRemote(source)
        if (expected && origin && expected.forge === origin.forge && expected.host === origin.host
          && expected.owner === origin.owner && expected.name === origin.name) {
          evidence.forge = await observeForge(ctx, url, signal)
        }
        const [current] = await checkoutIdentities([repository], signal)
        evidence.stale ||= current?.commit !== after.commit || current?.branch !== after.branch
      }
      return evidence
    } catch (cause) {
      signal.throwIfAborted()
      ctx.logger.warn('requirements pipeline: unavailable checkout evidence', cause)
      return missing(repository, before)
    }
  }))
}

function missing(repository: Repository, before: CheckoutIdentity | undefined): DeliveryEvidence {
  return { repo: repository.id, before: before?.commit ?? null, after: null, branch: '', stale: true,
    changes: [], files: [], truncated: false, at: Date.now() }
}
