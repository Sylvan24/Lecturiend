// Key handling shared by the release scripts of the application and the engine.
import { createPrivateKey, createPublicKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { keyId } from '../src/main/manifest.ts'

/** Whether a path is inside the repository. The folder .dev is excluded from version control. */
export function tracked(path) {
  const inside = (dir) => {
    const r = relative(resolve(dir), resolve(path))
    return !r.startsWith('..') && !isAbsolute(r)
  }
  return inside('.') && !inside('.dev')
}

/** The private key comes from the environment (CI) or a file outside the repository. It is never printed. */
export function signingKey() {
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
export const trustedKeys = () => (process.env.LECTURIEND_ENGINE_PUBLIC_KEY ? [process.env.LECTURIEND_ENGINE_PUBLIC_KEY] : JSON.parse(readFileSync('engine-keys.json', 'utf8')))
