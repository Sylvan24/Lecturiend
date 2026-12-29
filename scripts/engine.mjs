// Builds, signs and verifies engine packages. See docs/ENGINE.md.
//   node scripts/engine.mjs build             assembles release/engine/<version> from the native components
//   node scripts/engine.mjs package           creates the archive, the manifest, the signature and the checksums
//   node scripts/engine.mjs verify [folder]   checks a finished package as the application does
//   node scripts/engine.mjs smoke [folder]    extracts a package and runs its programs
//   node scripts/engine.mjs keygen <folder>   creates a key pair outside the repository
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { unzipSync, zipSync } from 'fflate'
import { keyId, MANIFEST, parseManifest, REQUIRED, safePath, SIGNATURE, signedBy } from '../src/main/manifest.ts'

const [command, argument] = process.argv.slice(2)
const info = JSON.parse(readFileSync('engine.json', 'utf8'))
const version = info.engineVersion
const SPEECH = 'node_modules/@transcribe-cpp/win32-x64-cpu-vulkan'
const root = resolve('release/engine')
const tree = join(root, version)
const assets = join(root, 'assets')
const assetName = `Lecturiend-Engine-${version}-win-x64.zip`
const sha256 = (d) => createHash('sha256').update(d).digest('hex')
const list = (dir, base = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(join(dir, e.name), base) : [relative(base, join(dir, e.name)).replaceAll('\\', '/')])).sort()

/** Names of the libraries in the import tables of a Windows program: regular and delay-loaded. */
function importsOf(path) {
  const b = readFileSync(path)
  const pe = b.readUInt32LE(0x3c)
  if (b.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error(`${path} is not a program`)
  if (b.readUInt16LE(pe + 4) !== 0x8664) throw new Error(`${path} is not built for x64`)
  const optional = pe + 24
  const sections = optional + b.readUInt16LE(pe + 20)
  const at = (rva) => {
    for (let i = 0; i < b.readUInt16LE(pe + 6); i++) {
      const s = sections + i * 40
      const start = b.readUInt32LE(s + 12)
      if (rva >= start && rva < start + Math.max(b.readUInt32LE(s + 8), b.readUInt32LE(s + 16))) return rva - start + b.readUInt32LE(s + 20)
    }
    throw new Error(`${path}: invalid address`)
  }
  const names = []
  for (const [directory, size, field] of [[1, 20, 12], [13, 32, 4]]) {
    const rva = b.readUInt32LE(optional + 112 + directory * 8)
    if (!rva) continue
    for (let p = at(rva); b.readUInt32LE(p + field); p += size) {
      const n = at(b.readUInt32LE(p + field))
      names.push(b.toString('latin1', n, b.indexOf(0, n)).toLowerCase())
    }
  }
  return names
}

/** Libraries that are part of every supported Windows version or supplied by the graphics driver. */
const SYSTEM = /^(?:api-ms-win-.*|kernel32|user32|advapi32|shell32|ole32|oleaut32|ws2_32|crypt32|bcrypt|winhttp|msvcrt|ntdll|psapi|version|setupapi|cfgmgr32|dbghelp|ucrtbase|vulkan-1|iphlpapi|mswsock)\.dll$/
/** The application loads its own copy of these before the speech library. */
const RUNTIME = /^(?:vcruntime140(?:_1)?|msvcp140)\.dll$/

/** Every library must be found beside the program, in Windows, or for the speech library in the application. */
function checkDependencies(dir) {
  let count = 0
  for (const folder of ['llama', 'speech']) {
    const own = new Set(readdirSync(join(dir, folder)).map((f) => f.toLowerCase()))
    for (const f of [...own].filter((x) => /\.(?:dll|exe)$/.test(x))) {
      for (const name of importsOf(join(dir, folder, f))) {
        count++
        if (!own.has(name) && !SYSTEM.test(name) && !(folder === 'speech' && RUNTIME.test(name))) throw new Error(`${folder}/${f} requires ${name}, which is not part of the package`)
      }
    }
  }
  return count
}

function build() {
  // Each script ends immediately if its component is already present.
  for (const s of ['fetch-runtime', 'build-translator', 'build-recognizer', 'build-cpu', 'collect-redist']) execFileSync(process.execPath, [`scripts/${s}.mjs`], { stdio: 'inherit' })
  rmSync(tree, { recursive: true, force: true })
  mkdirSync(tree, { recursive: true })
  cpSync('resources/llama', join(tree, 'llama'), { recursive: true })
  for (const f of readdirSync('resources/vcruntime')) copyFileSync(join('resources/vcruntime', f), join(tree, 'llama', f))
  mkdirSync(join(tree, 'speech'))
  for (const f of readdirSync(SPEECH).filter((x) => x.endsWith('.dll'))) copyFileSync(join(SPEECH, f), join(tree, 'speech', f))
  mkdirSync(join(tree, 'licenses'))
  copyFileSync('resources/licenses/THIRD_PARTY_NOTICES.txt', join(tree, 'licenses/THIRD_PARTY_NOTICES.txt'))
  copyFileSync('LICENSE', join(tree, 'licenses/LICENSE'))
  const missing = REQUIRED.filter((p) => !existsSync(join(tree, p)))
  if (missing.length) throw new Error(`missing: ${missing.join(', ')}`)
  const unsafe = list(tree).filter((p) => !safePath(p))
  if (unsafe.length) throw new Error(`unsuitable file names: ${unsafe.join(', ')}`)
  const said = JSON.parse(execFileSync(join(tree, 'llama/lecturiend-translate.exe'), ['--version'], { encoding: 'utf8' }))
  if (said.engine !== version || said.api !== info.engineApiVersion) throw new Error(`lecturiend-translate reports ${said.engine}; run "node scripts/build-translator.mjs"`)
  // The build scripts keep the published libraries if a tool is missing. That is sufficient for development only.
  for (const folder of ['llama', 'speech']) for (const v of ['alderlake', 'haswell']) if (!readFileSync(join(tree, folder, `ggml-cpu-${v}.dll`)).includes('lecturiend_active')) throw new Error(`${folder}/ggml-cpu-${v}.dll lacks the kernels; run "node scripts/build-cpu.mjs"`)
  const count = checkDependencies(tree)
  console.log(`engine ${version}: ${list(tree).length} files, ${count} library references resolved, ${tree}`)
}

/** Whether a path is inside the repository. The folder .dev is excluded from version control. */
function tracked(path) {
  const inside = (dir) => {
    const r = relative(resolve(dir), resolve(path))
    return !r.startsWith('..') && !isAbsolute(r)
  }
  return inside('.') && !inside('.dev')
}

/** The private key comes from the environment (CI) or a file outside the repository. It is never printed. */
function signingKey() {
  const { LECTURIEND_ENGINE_KEY: pem, LECTURIEND_ENGINE_KEY_FILE: file } = process.env
  if (!pem && !file) return null
  if (file && tracked(file)) throw new Error('the private key must not be stored in the repository')
  const key = createPrivateKey(pem || readFileSync(file))
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('an Ed25519 key is required')
  const own = createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64')
  // Otherwise the mistake would only become apparent when every installed application rejects the published engine.
  if (!trustedKeys().includes(own)) throw new Error(`engine-keys.json does not contain the public key of this private key (${keyId(own)})`)
  return { key, public: own }
}

/** Keys that the application accepts. Tests of the update may supply their own one. */
const trustedKeys = () => (process.env.LECTURIEND_ENGINE_PUBLIC_KEY ? [process.env.LECTURIEND_ENGINE_PUBLIC_KEY] : JSON.parse(readFileSync('engine-keys.json', 'utf8')))

function pack() {
  if (!existsSync(tree)) throw new Error(`${tree} is missing; run "npm run engine:build" first`)
  const paths = list(tree)
  const content = Object.fromEntries(paths.map((p) => [p, readFileSync(join(tree, p))]))
  // A fixed time makes the archive reproducible for identical content.
  const zip = zipSync(content, { level: 9, mtime: new Date(1980, 0, 1) })
  const signer = signingKey()
  const contract = JSON.parse(readFileSync(join(SPEECH, 'contract.json'), 'utf8'))
  const manifest = {
    ...info,
    platform: 'win32',
    architecture: 'x64',
    requiredRuntime: { windows: '10.0.17763', speechInterface: contract.header_hash },
    components: { 'llama.cpp': readFileSync(join(tree, 'llama/BUILD'), 'utf8').trim(), 'transcribe.cpp': contract.version },
    assetName,
    size: zip.length,
    sha256: sha256(zip),
    files: paths.map((path) => ({ path, size: content[path].length, sha256: sha256(content[path]) })),
    publishedAt: new Date().toISOString(),
    signature: { algorithm: 'ed25519', keyId: signer ? keyId(signer.public) : 'unsigned' }
  }
  const raw = Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
  parseManifest(raw)
  rmSync(assets, { recursive: true, force: true })
  mkdirSync(assets, { recursive: true })
  writeFileSync(join(assets, assetName), zip)
  writeFileSync(join(assets, MANIFEST), raw)
  if (signer) writeFileSync(join(assets, SIGNATURE), sign(null, raw, signer.key).toString('base64') + '\n')
  const names = [assetName, MANIFEST, ...(signer ? [SIGNATURE] : [])]
  writeFileSync(join(assets, 'SHA256SUMS.txt'), names.map((n) => `${sha256(readFileSync(join(assets, n)))} *${n}`).join('\n') + '\n')
  console.log(`${assetName}: ${(zip.length / 1e6).toFixed(1)} MB in ${assets}`)
  if (!signer) console.warn('NOT SIGNED: set LECTURIEND_ENGINE_KEY_FILE. The application rejects this package.')
}

/** Uses the same code as the application. The trusted keys come from engine-keys.json or LECTURIEND_ENGINE_PUBLIC_KEY. */
function check(dir) {
  const raw = readFileSync(join(dir, MANIFEST))
  const m = parseManifest(raw)
  const keys = trustedKeys()
  if (!keys.length) throw new Error('engine-keys.json contains no public key')
  if (!existsSync(join(dir, SIGNATURE))) throw new Error('the package is not signed')
  if (!signedBy(raw, readFileSync(join(dir, SIGNATURE), 'utf8'), keys)) throw new Error('the signature is invalid')
  const zip = readFileSync(join(dir, m.assetName))
  if (zip.length !== m.size || sha256(zip) !== m.sha256) throw new Error('the archive differs from the manifest')
  const content = unzipSync(zip)
  const names = Object.keys(content)
  if (names.length !== m.files.length) throw new Error('the archive contains other files than the manifest')
  for (const f of m.files) if (!content[f.path] || content[f.path].length !== f.size || sha256(content[f.path]) !== f.sha256) throw new Error(`${f.path} differs from the manifest`)
  console.log(`engine ${m.engineVersion}: signature, ${names.length} files and checksums are valid`)
  return { m, content }
}

async function smoke(dir) {
  const { m, content } = check(dir)
  const to = mkdtempSync(join(tmpdir(), 'lecturiend-engine-'))
  try {
    for (const [p, d] of Object.entries(content)) {
      mkdirSync(join(to, p, '..'), { recursive: true })
      writeFileSync(join(to, p), d)
    }
    checkDependencies(to)
    const run = (exe) => execFileSync(join(to, 'llama', exe), ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 })
    const said = JSON.parse(run('lecturiend-translate.exe'))
    if (said.engine !== m.engineVersion) throw new Error(`lecturiend-translate reports ${said.engine}`)
    run('llama-server.exe')
    // A separate process, because a loaded library prevents the removal of the folder.
    const script = `const t = await import(${JSON.stringify(pathToFileURL(resolve('node_modules/transcribe-cpp/dist/index.js')).href)}); console.log((await t.getAvailableBackendsAsync()).map((d) => d.description).join(', '))`
    const devices = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { ...process.env, TRANSCRIBE_LIBRARY: join(to, 'speech/transcribe.dll') }, timeout: 60_000 }).trim()
    if (!devices) throw new Error('the speech library found no device')
    console.log(`translation ${said.llama}, interface ${said.api}; speech devices: ${devices}`)
  } finally {
    rmSync(to, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}

function keygen(dir) {
  if (!dir) throw new Error('usage: node scripts/engine.mjs keygen <folder outside the repository>')
  const to = resolve(dir)
  if (tracked(to)) throw new Error('choose a folder outside the repository')
  const file = join(to, 'lecturiend-engine-private.pem')
  if (existsSync(file)) throw new Error(`${file} already exists`)
  mkdirSync(to, { recursive: true })
  // Only the present user may read the folder. Windows ignores the file mode below.
  if (process.platform === 'win32') execFileSync('icacls', [to, '/inheritance:r', '/grant:r', `${userInfo().username}:(OI)(CI)F`], { stdio: 'ignore' })
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  writeFileSync(file, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 })
  const key = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  writeFileSync(join(to, 'lecturiend-engine-public.txt'), key + '\n')
  console.log(`private key: ${file}\npublic key for engine-keys.json: ${key}`)
}

const folder = argument ? resolve(argument) : assets
if (command === 'build') build()
else if (command === 'package') pack()
else if (command === 'verify') check(folder)
else if (command === 'smoke') await smoke(folder)
else if (command === 'keygen') keygen(argument)
else throw new Error('usage: node scripts/engine.mjs build | package | verify | smoke | keygen')
