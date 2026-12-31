/**
 * Localiza la oficina de un directorio sin escanear y sin crear nada.
 *
 * Lo usan los hooks: corren en cada tool, en cualquier carpeta, y en un
 * proyecto sin corrida tienen que ser un no-op.
 */
import { readdirSync } from "node:fs"
import path from "node:path"
import { isUnsafeRoot } from "../projectRoot.js"

/** `state.json`, o su copia en cuarentena: una oficina corrupta sigue existiendo. */
export function hasState(officeDir: string): boolean {
  try {
    return readdirSync(officeDir).some((f) => f === "state.json" || f.startsWith("state.json.corrupt-"))
  } catch {
    return false
  }
}

/**
 * Sube desde `dir` buscando `.oficina/state.json`. No se detiene en otros
 * marcadores (monorepos) y para antes del home y de la raíz del disco.
 */
export function locateOffice(dir: string): string | null {
  let current = path.resolve(dir)
  while (!isUnsafeRoot(current)) {
    if (hasState(path.join(current, ".oficina"))) return current
    current = path.dirname(current)
  }
  return null
}
