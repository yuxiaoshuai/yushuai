import { fileURLToPath } from 'node:url'
import config from '../vite.config.js'

const root = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '')
// Explicit acceptance build only; normal production builds gain no diagnostic
// asset or runtime hooks. Run with --manifest and a fresh --outDir.
export default {
  ...config, root,
  plugins: [...config.plugins, {
    name: 'online-acceptance-module-audit', apply: 'build',
    generateBundle(_options, bundle) {
      const entries = Object.values(bundle).filter(item => item.type === 'chunk')
        .map(item => [item.fileName, Object.keys(item.modules).map(id => id.replaceAll('\\', '/').replace(root + '/', ''))])
      this.emitFile({ type: 'asset', fileName: 'online-bundle-modules.json', source: JSON.stringify(Object.fromEntries(entries), null, 2) })
    },
  }],
}
