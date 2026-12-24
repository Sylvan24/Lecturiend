import { existsSync } from 'node:fs'

/** Packages whose code is in the finished app: those it needs to run, and those Vite puts into the pages. */
export const shipped = (lock) =>
  Object.entries(lock).filter(([path, p]) => path && existsSync(path) && (!p.dev || /node_modules\/(react|react-dom|scheduler|lucide-react)$/.test(path)) && !/node_modules\/@napi-rs\//.test(path))
