import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

const chunkLimitBytes = 500_000
const precompressMinBytes = 1024
const assetsDir = join(process.cwd(), 'server', 'ui', 'assets')
const assetNames = (await readdir(assetsDir)).sort()
const chunkNames = assetNames.filter((name) => name.endsWith('.js'))

if (chunkNames.length === 0) {
  throw new Error(`No client JavaScript chunks found in ${assetsDir}`)
}

const chunks = await Promise.all(chunkNames.map(async (name) => ({
  name,
  size: (await stat(join(assetsDir, name))).size,
})))
const oversized = chunks.filter((chunk) => chunk.size > chunkLimitBytes)

if (oversized.length > 0) {
  const details = oversized
    .map((chunk) => `${chunk.name} (${chunk.size} bytes)`)
    .join(', ')
  throw new Error(
    `Client JavaScript chunks must not exceed ${chunkLimitBytes} bytes: ${details}`,
  )
}

const compressible = await Promise.all(assetNames
  .filter((name) => name.endsWith('.js') || name.endsWith('.css'))
  .map(async (name) => ({ name, size: (await stat(join(assetsDir, name))).size })))
const uncompressed = compressible
  .filter((asset) => asset.size >= precompressMinBytes && !assetNames.includes(`${asset.name}.br`))
  .map((asset) => asset.name)

if (uncompressed.length > 0) {
  throw new Error(`Client assets have no brotli copy: ${uncompressed.join(', ')}`)
}

const largest = chunks.reduce((current, chunk) =>
  chunk.size > current.size ? chunk : current)
const precompressed = assetNames.filter((name) => name.endsWith('.br')).length

console.log(
  `Client bundle OK: ${chunks.length} chunks, largest ${largest.name} (${largest.size} bytes), ${precompressed} brotli copies`,
)
