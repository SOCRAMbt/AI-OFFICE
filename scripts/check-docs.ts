/**
 * Verificación de documentación para `docs:check`.
 *
 * Cubre lo que un README suelto no cubre:
 *   - README.md y README.es.md existen y no están vacíos.
 *   - Cada paquete público tiene README.md, LICENSE y un package.json con
 *     license MIT, engines.node, repository y (para la CLI) bin.
 *   - Ningún manifest público arrastra `workspace:*` (defecto de empaquetado).
 *   - Los workflows de CI/publicación existen y declaran los jobs esperados.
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

console.log("");
if (problems.length > 0) {
  console.error(`docs:check FALLÓ (${problems.length} problema/s).`);
  process.exit(1);
}
console.log("docs:check OK.");