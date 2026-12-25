import { existsSync } from 'node:fs'

/** Packages whose code is part of the distributed application: runtime dependencies and packages bundled by Vite. */
export const shipped = (lock) =>
  Object.entries(lock).filter(([path, p]) => path && existsSync(path) && (!p.dev || /node_modules\/(react|react-dom|scheduler|lucide-react)$/.test(path)) && !/node_modules\/@napi-rs\//.test(path))
