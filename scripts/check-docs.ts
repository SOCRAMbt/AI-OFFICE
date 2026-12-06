/**
 * Verificación de documentación para `docs:check`.
 *
 * Cubre lo que un README suelto no cubre:
 *   - README.md y README.es.md existen y no están vacíos.
 *   - Cada paquete público tiene README.md, LICENSE y un package.json con
 *     license MIT, engines.node, repository y (para la CLI) bin.
 *   - Ningún manifest público arrastra `workspace:*` (defecto de empaquetado).
 *   - Los workflows de CI/publicación existen y declaran los jobs esperados.
 *   - Las docs vivas (READMEs, READMEs de paquetes, docs/ sin archive ni
 *     release-notes ni api) NO arrastran referencias funcionales al panel
 *     retirado, comandos de paquetes inexistentes (`npx ai-office`) ni
 *     nombres/versiones viejos (`oficina-opencode`, `v3.x`).
 *
 * Sale con código 1 si algo falta, para que el CI lo trabe.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const PUBLIC_PKGS = [
  "ai-office-cli",
  "ai-office-core",
  "ai-office-host-antigravity",
  "ai-office-host-claudecode",
  "ai-office-host-codex",
  "ai-office-host-cursor",
  "ai-office-host-gemini",
  "ai-office-host-grok",
  "ai-office-host-opencode",
];

// ── Escaneo de referencias prohibidas (puro, testeable) ──────────────────
//
// `findForbiddenReferences` recibe la lista de archivos de estado actual y
// la de docs vivas restantes, ya con su contenido, y devuelve los problemas
// encontrados. Es puro (sin fs) a propósito: el test lo ejerce con fixtures
// en memoria y demuestra que FALLA si se reintroduce una referencia vetada.

export const LEVEL_A: Array<[string, RegExp]> = [
  ["referencia al panel retirado (dashboard)", /dashboard/i],
  ["API startDashboard", /startDashboard/i],
  ["comando dashboard:demo", /dashboard:demo/i],
  ["asset demo-dashboard", /demo-dashboard/i],
  ["comando inexistente npx ai-office", /\bnpx\s+ai-office(?!-cli)\b/i],
];
export const LEVEL_B: Array<[string, RegExp]> = [
  ["paquete viejo oficina-opencode", /oficina-opencode/i],
  ["versión vieja v3.x del producto", /\bv3\.\d/i],
  ["versión vieja v2.x del producto", /\bv2\.\d/i],
];

export type DocInput = { rel: string; content: string };

export function findForbiddenReferences(
  currentState: DocInput[],
  otherLive: DocInput[],
): string[] {
  const currentSet = new Set(currentState.map((d) => d.rel));
  const all = [...currentState, ...otherLive];
  const found: string[] = [];
  for (const { rel, content } of all) {
    const rules = currentSet.has(rel) ? [...LEVEL_A, ...LEVEL_B] : LEVEL_A;
    content.split(/\r?\n/).forEach((line, i) => {
      for (const [label, re] of rules) {
        if (re.test(line)) {
          found.push(`${rel}:${i + 1}: ${label} → "${line.trim().slice(0, 80)}"`);
        }
      }
    });
  }
  return found;
}

const problems: string[] = [];
const ok = (m: string) => console.log(`  ok  ${m}`);
const bad = (m: string) => {
  problems.push(m);
  console.error(`  FALTA ${m}`);
};

function read(rel: string): string | undefined {
  try {
    return fs.readFileSync(path.join(projectRoot, rel), "utf8");
  } catch {
    return undefined;
  }
}

function main() {
// 1. READMEs raíz.
for (const rel of ["README.md", "README.es.md"]) {
  const c = read(rel);
  if (!c) bad(`${rel} no existe`);
  else if (c.trim().length < 200) bad(`${rel} parece vacío`);
  else ok(`${rel} presente (${c.length} bytes)`);
}

// 2. Paquetes públicos: README + LICENSE + manifest coherente.
for (const pkg of PUBLIC_PKGS) {
  const dir = `packages/${pkg}`;
  const readme = read(`${dir}/README.md`);
  if (!readme) bad(`${dir}/README.md no existe`);
  else ok(`${dir}/README.md`);

  if (!read(`${dir}/LICENSE`)) bad(`${dir}/LICENSE no existe`);
  else ok(`${dir}/LICENSE`);

  const raw = read(`${dir}/package.json`);
  if (!raw) {
    bad(`${dir}/package.json no existe`);
    continue;
  }
  let j: any;
  try {
    j = JSON.parse(raw);
  } catch {
    bad(`${dir}/package.json no es JSON válido`);
    continue;
  }
  if (j.license !== "MIT") bad(`${pkg}: license != MIT (${j.license})`);
  else ok(`${pkg}: license MIT`);
  if (!j.engines || !j.engines.node) bad(`${pkg}: falta engines.node`);
  else ok(`${pkg}: engines.node ${j.engines.node}`);
  if (!j.repository || !j.repository.url) bad(`${pkg}: falta repository`);
  else ok(`${pkg}: repository`);
  if (pkg === "ai-office-cli") {
    if (!j.bin || !j.bin["ai-office"]) bad(`ai-office-cli: falta bin.ai-office`);
    else ok(`ai-office-cli: bin.ai-office`);
  }
  // Ningún workspace:* en el manifest.
  for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
    for (const [dep, spec] of Object.entries(j[field] || {})) {
      if (typeof spec === "string" && spec.startsWith("workspace:")) {
        bad(`${pkg}: ${field}.${dep} usa workspace:*`);
      }
    }
  }
}

// 3. Workflows esperados.
const ci = read(".github/workflows/ci.yml");
if (!ci) bad(".github/workflows/ci.yml no existe");
else {
  for (const job of ["typecheck:", "lint:", "test:", "build:", "release:"]) {
    if (!ci.includes(job)) bad(`ci.yml: falta job ${job}`);
  }
  if (ci.includes("npm publish --access public")) {
    bad("ci.yml: publica desde la raíz (debe probar release, no publicar)");
  }
  ok("ci.yml revisado");
}
const publish = read(".github/workflows/publish.yml");
if (!publish) bad(".github/workflows/publish.yml no existe");
else {
  if (!publish.includes("matrix:")) bad("publish.yml: no enumera workspaces (falta matrix)");
  if (!publish.includes("ai-office-host-opencode")) bad("publish.yml: no incluye hosts en la matriz");
  ok("publish.yml revisado");
}

// 4. Docs vivas: sin referencias funcionales al panel retirado ni a paquetes
//    o versiones viejas. Se excluyen a propósito los registros históricos
//    (docs/archive/**, docs/release-notes/**, docs/api/**) y los changelogs:
//    ahí la historia es correcta y no debe reescribirse.
//
//    La lógica vive en `findForbiddenReferences` (arriba), pura y testeable.
const pkgReadmes = PUBLIC_PKGS.map((p) => `packages/${p}/README.md`);
const CURRENT_STATE_DOCS: string[] = [
  "README.md",
  "README.es.md",
  "AGENTS.md",
  "docs/QUE-ES.md",
  "docs/index.html",
  "docs/GOOD-FIRST-ISSUES.md",
  ...pkgReadmes,
];
const currentStateSet = new Set(CURRENT_STATE_DOCS);

// docs/ vivas: todo .md/.html salvo archive, release-notes y api.
function walkDocs(dir: string, acc: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(path.join(projectRoot, dir), { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) {
      if (["archive", "release-notes", "api"].includes(e.name)) continue;
      walkDocs(rel, acc);
    } else if (/\.(md|html)$/.test(e.name)) {
      acc.push(rel);
    }
  }
  return acc;
}

const currentStateDocs: DocInput[] = [];
const otherLiveDocs: DocInput[] = [];
const liveDocs = new Set<string>([...CURRENT_STATE_DOCS, ...walkDocs("docs")]);
for (const rel of liveDocs) {
  const c = read(rel);
  if (c === undefined) continue; // la existencia se valida en los pasos previos
  const entry = { rel, content: c };
  (currentStateSet.has(rel) ? currentStateDocs : otherLiveDocs).push(entry);
}
for (const problem of findForbiddenReferences(currentStateDocs, otherLiveDocs)) {
  bad(problem);
}
ok(`docs vivas revisadas (${liveDocs.size} archivos, ${LEVEL_A.length + LEVEL_B.length} reglas)`);

console.log("");
if (problems.length > 0) {
  console.error(`docs:check FALLÓ (${problems.length} problema/s).`);
  process.exit(1);
}
console.log("docs:check OK.");
}

// Solo corre como CLI; importarlo (p. ej. desde el test) no dispara el escaneo.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}