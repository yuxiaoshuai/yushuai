import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

// Run against `vite build --manifest`. Follow static imports only: a dynamic
// game entry is allowed, but the homepage must not eagerly load its runtime.
const output = path.resolve(process.argv[2] || 'dist')
const manifest = JSON.parse(await readFile(path.join(output, '.vite/manifest.json'), 'utf8'))
const entries = Object.entries(manifest).filter(([, value]) => value.isEntry)
assert(entries.length > 0, 'Build manifest contains no entry')
const eager = new Set()
function visit(key) {
  if (eager.has(key)) return
  eager.add(key)
  for (const child of manifest[key]?.imports || []) visit(child)
}
for (const [key] of entries) visit(key)
const runtimes = Object.keys(manifest).filter(key => /games\/tank\/adapters\/(localGameSession|networkGameSession)\.js$/.test(key))
assert.equal(runtimes.length, 2, 'Both game sessions must remain explicit dynamic chunks')
for (const key of runtimes) assert(!eager.has(key), `Game runtime eagerly imported by site entry: ${key}`)
const modulesFile = path.join(output, 'online-bundle-modules.json')
let moduleAudit = null
try { moduleAudit = JSON.parse(await readFile(modulesFile, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
if (moduleAudit) {
  const eagerFiles = new Set([...eager].map(key => manifest[key]?.file))
  const owners = new Map()
  for (const [file, modules] of Object.entries(moduleAudit)) for (const id of modules) {
    if (eagerFiles.has(file)) assert(!/src\/games\/tank\/(engine|adapters|input|renderer)\//.test(id), `Eager tank engine module: ${id}`)
    // Rollup virtual wrappers can legitimately repeat; actual component source cannot.
    if (!id.includes('node_modules/element-plus/') || id.includes('?') || id.includes('\u0000')) continue
    assert(!owners.has(id), `Element Plus source duplicated in ${owners.get(id)} and ${file}`)
    owners.set(id, file)
  }
  console.log(`Module audit: ${owners.size} distinct Element Plus modules, no duplicate source or eager tank runtime`)
}
console.log(JSON.stringify({ entryFiles: entries.map(([, x]) => x.file), eagerChunks: eager.size,
  lazyTankSessions: runtimes.map(key => manifest[key].file), moduleAudit: Boolean(moduleAudit) }, null, 2))
