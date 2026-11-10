import { writeFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { build } from 'vite'

// Keep every audit in a fresh directory; never clear a user's existing build.
const outDir = resolve('dist', `3d-audit-${Date.now()}`)
const normalize = (id) => relative(process.cwd(), id).replaceAll('\\', '/')

await build({
  ...(process.env.BUILD_BASE ? { base: process.env.BUILD_BASE } : {}),
  build: { outDir, emptyOutDir: false, manifest: true },
  plugins: [{
    name: 'audit-3d-chunks',
    writeBundle(_options, bundle) {
      const chunks = Object.values(bundle)
        .filter((item) => item.type === 'chunk')
        .map((chunk) => ({
          file: chunk.fileName,
          entry: chunk.facadeModuleId ? normalize(chunk.facadeModuleId) : null,
          isEntry: chunk.isEntry,
          isDynamicEntry: chunk.isDynamicEntry,
          rawBytes: Buffer.byteLength(chunk.code),
          gzipBytes: gzipSync(chunk.code).length,
          imports: chunk.imports,
          dynamicImports: chunk.dynamicImports,
          modules: Object.entries(chunk.modules).map(([id, module]) => ({
            id: normalize(id),
            renderedLength: module.renderedLength,
          })),
        }))
      writeFileSync(resolve(outDir, '3d-bundle-audit.json'), JSON.stringify({
        note: 'gzipBytes is a local compression estimate, not measured HTTP transfer bytes.',
        chunks,
      }, null, 2))
    },
  }],
})

console.log(`3D bundle audit: ${outDir}`)
