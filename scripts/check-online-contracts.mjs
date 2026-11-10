import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

// Read-only: check both repositories before changing a published contract version.
const frontend = fileURLToPath(new URL('..', import.meta.url))
const backend = path.resolve(process.argv[2] ?? path.join(frontend, '../../A-Project-serve/yushuai-service'))
const contractNames = [
  'protocol.v1.json', 'protocol-fixtures.v1.json', 'online-config.v1.json',
  'tank-rules.v1.json', 'tank-vectors.v1.json', 'tank-map.v1.json',
  'tank-local-config.v1.json', 'tank-simulation-vectors.v1.json',
]
let checked = 0
for (const name of contractNames) {
  const canonical = readFileSync(path.join(frontend, 'docs/online/contracts', name))
  const paths = [path.join(backend, 'docs/online/contracts', name)]
  paths.push(path.join(backend, name.includes('fixtures') || name.includes('vectors')
    ? 'src/test/resources/online' : 'src/main/resources/online/contracts', name))
  for (const copy of paths) {
    assert.ok(canonical.equals(readFileSync(copy)), `Contract drift: ${copy}`)
    checked++
  }
}
console.log(`Online contract copies match (${checked} comparisons).`)
