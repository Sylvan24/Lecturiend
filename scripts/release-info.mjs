// Generates the software bill of materials (CycloneDX), the signed description of the installer for the update within the
// application, and the SHA-256 checksums of the release files.
import { createHash, randomUUID, sign } from 'node:crypto'
import { createReadStream, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { APP_MANIFEST, APP_SIGNATURE, appPayload, keyId, parseAppManifest, signedBy } from '../src/main/manifest.ts'
import { signingKey, trustedKeys } from './signing.mjs'
import { shipped } from './shipped.mjs'

// The test source of engine updates is compiled in and must not be published.
const main = readFileSync('out/main/index.js', 'utf8')
if (/https?:\/\/(?:127\.0\.0\.1|localhost)[:/]\d*\/?releases/.test(main) || process.env.LECTURIEND_ENGINE_TEST) throw new Error('this build uses a test server for engine updates')
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages
const read = (p) => readFileSync(p, 'utf8')
const sha256 = (p) =>
  new Promise((done, fail) => {
    const h = createHash('sha256')
    createReadStream(p).on('data', (d) => h.update(d)).on('end', () => done(h.digest('hex'))).on('error', fail)
  })
const license = (id) => (!id ? [] : /\s(OR|AND|WITH)\s/.test(id) ? [{ expression: id }] : [{ license: { [/^[\w.+-]+$/.test(id) ? 'id' : 'name']: id } }])
const licensed = (name, text) => [{ license: { name, ...(text ? { url: text } : {}) } }]

const npm = shipped(lock).map(([path, p]) => {
  const name = path.replace(/^.*node_modules\//, '')
  const integrity = /^sha512-(.+)$/.exec(p.integrity ?? '')
  return {
    type: 'library', name, version: p.version, purl: `pkg:npm/${name.replace('@', '%40')}@${p.version}`, licenses: license(p.license),
    ...(integrity ? { hashes: [{ alg: 'SHA-512', content: Buffer.from(integrity[1], 'base64').toString('hex') }] } : {})
  }
})
const llama = read('resources/llama/BUILD').trim()
const transcribe = /COMMIT = '(\w+)'/.exec(read('scripts/build-recognizer.mjs'))[1]
const miniaudio = /miniaudio - v([\d.]+)/.exec(read('native/third_party/miniaudio.h'))?.[1]
const vorbis = /stb_vorbis[^\n]*v([\d.]+)|Ogg Vorbis audio decoder - v([\d.]+)/.exec(read('native/third_party/stb_vorbis.c'))
const native = [
  { type: 'framework', name: 'electron', version: lock['node_modules/electron'].version, purl: `pkg:npm/electron@${lock['node_modules/electron'].version}`, licenses: license('MIT'), description: 'Contains Chromium and Node.js; their licenses are in LICENSES.chromium.html beside the program.' },
  { type: 'library', name: 'lecturiend-engine', version: JSON.parse(read('engine.json')).engineVersion, licenses: license('MIT'), description: 'Bundle of the translation and speech runtimes, which can be updated separately.' },
  { type: 'library', name: 'llama.cpp', version: llama, purl: `pkg:github/ggml-org/llama.cpp@${llama}`, licenses: license('MIT') },
  ...[['boringssl', 'Apache-2.0'], ['cpp-httplib', 'MIT'], ['nlohmann-json', 'MIT'], ['wuffs', 'Apache-2.0 OR MIT'], ['xxhash', 'BSD-2-Clause'], ['rotate-bits', 'MIT']]
    .map(([name, id]) => ({ type: 'library', name, version: `as in llama.cpp ${llama}`, licenses: license(id) })),
  { type: 'library', name: 'onnxruntime', version: `as in sherpa-onnx ${lock['node_modules/sherpa-onnx-win-x64'].version}`, licenses: license('MIT') },
  { type: 'library', name: 'transcribe.cpp', version: '0.6.0', purl: `pkg:github/handy-computer/transcribe.cpp@${transcribe}`, licenses: license('MIT'), description: 'Changed by native/transcribe.patch.' },
  { type: 'library', name: 'miniaudio', version: miniaudio ?? 'see source', licenses: licensed('Public domain or MIT-0') },
  { type: 'library', name: 'stb_vorbis', version: vorbis?.[1] ?? vorbis?.[2] ?? 'see source', licenses: licensed('Public domain or MIT') },
  { type: 'library', name: 'GCC runtime libraries', version: 'as installed with the compiler', licenses: license('GPL-3.0-only WITH GCC-exception-3.1') },
  { type: 'library', name: 'LLVM OpenMP runtime', version: `as in llama.cpp ${llama}`, licenses: license('Apache-2.0 WITH LLVM-exception') },
  { type: 'library', name: 'Microsoft Visual C++ Runtime', version: '14', licenses: licensed('Microsoft Visual Studio license terms, redistributable') }
]
const field = (block, name) => new RegExp(`${name}: '([^']+)'`).exec(block)?.[1]
const models = read('src/shared/catalog.ts').split(/\n  \{\n/).slice(1).filter((b) => field(b, 'sha256')).map((b) => ({
  type: 'machine-learning-model', name: field(b, 'name'), version: field(b, 'revision'), scope: 'optional', licenses: license(field(b, 'license')),
  hashes: [{ alg: 'SHA-256', content: field(b, 'sha256') }], description: 'Not in the installer. Downloaded when the user asks for it.',
  externalReferences: [{ type: 'distribution', url: `https://huggingface.co/${field(b, 'repo')}/resolve/${field(b, 'revision')}/${field(b, 'file')}` }]
}))
const bom = {
  bomFormat: 'CycloneDX', specVersion: '1.6', serialNumber: `urn:uuid:${randomUUID()}`, version: 1,
  metadata: { timestamp: new Date().toISOString(), component: { type: 'application', name: 'Lecturiend', version, licenses: license('MIT') } },
  components: [...npm, ...native, ...models]
}
const sbom = `Lecturiend-${version}.cdx.json`
writeFileSync(join('release', sbom), JSON.stringify(bom, null, 2) + '\n')
const setup = `Lecturiend-Setup-${version}.exe`
if (!existsSync(join('release', setup))) throw new Error(`no installer for ${version} among ${readdirSync('release').join(', ')}`)

// Without a key, the release remains usable, but the application only refers to its download page.
for (const f of [APP_MANIFEST, APP_SIGNATURE]) rmSync(join('release', f), { force: true })
const signer = signingKey()
if (signer) {
  const raw = Buffer.from(JSON.stringify({
    kind: 'lecturiend-app', version, platform: 'win32', architecture: 'x64', windows: '10.0.17763',
    ...JSON.parse(read('app-release.json')),
    assetName: setup, size: statSync(join('release', setup)).size, sha256: await sha256(join('release', setup)),
    installedSize: readdirSync('release/win-unpacked', { recursive: true, withFileTypes: true }).reduce((n, f) => n + (f.isFile() ? statSync(join(f.parentPath, f.name)).size : 0), 0),
    publishedAt: new Date().toISOString(), signature: { algorithm: 'ed25519', keyId: keyId(signer.public) }
  }, null, 2) + '\n')
  parseAppManifest(raw)
  const signature = sign(null, appPayload(raw), signer.key).toString('base64')
  if (!signedBy(appPayload(raw), signature, trustedKeys())) throw new Error('the signature is invalid')
  writeFileSync(join('release', APP_MANIFEST), raw)
  writeFileSync(join('release', APP_SIGNATURE), signature + '\n')
} else console.warn('NOT SIGNED: set LECTURIEND_ENGINE_KEY_FILE. The application cannot install this version by itself.')

const files = [setup, sbom, ...(signer ? [APP_MANIFEST, APP_SIGNATURE] : [])]
const sums = await Promise.all(files.map(async (f) => `${await sha256(join('release', f))} *${f}`))
writeFileSync('release/SHA256SUMS.txt', sums.join('\n') + '\n')
console.log(`${npm.length} packages, ${native.length} native components, ${models.length} models\n${sums.join('\n')}`)
