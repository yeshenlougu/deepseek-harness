import { clientBundle } from '../../client/tsdown.client.ts'

export default clientBundle(import.meta.dirname, ['lib/types/index.js', 'lib/types/tools.js', 'lib/types/web.js'], {
  hostPhase: true,
  lib: { outputOptions: { chunkFileNames: 'shared-[hash].js' } },
})
