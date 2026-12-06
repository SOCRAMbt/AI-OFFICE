/**
 * Test del checker de docs (scripts/check-docs.ts).
 *
 * Demuestra que el escaneo de referencias prohibidas FALLA A PROPÓSITO si se
 * reintroduce una referencia vetada en una doc viva. Si el checker dejara de
 * detectar "dashboard", "npx ai-office", "oficina-opencode" o versiones viejas,
 * este test se pondría rojo: es la red de seguridad que impide que la landing
 * y los READMEs vuelvan a mentir sobre el panel retirado o el paquete viejo.
 */
import { describe, it, expect } from "vitest";
import {
  findForbiddenReferences,
  LEVEL_A,
  LEVEL_B,
  type DocInput,
} from "../../../scripts/check-docs";

describe("findForbiddenReferences (checker de docs vivas)", () => {
  it("no reporta nada en docs de estado actual ya limpiadas", () => {
    const current: DocInput[] = [
      {
        rel: "README.md",
        content:
          "# AI-OFFICE\n\nInstalá con `npx ai-office-cli install`. Versión 5.0.x. Hosts nativos: OpenCode, Claude Code, Codex, Antigravity.",
      },
    ];
    const other: DocInput[] = [
      {
        rel: "docs/migration-guide.md",
        // Guía histórica: puede nombrar el paquete viejo legítimamente.
        content: 'Migrá desde "oficina-opencode": "^3.x" con `npm install oficina-opencode@3.x`.',
      },
    ];
    expect(findForbiddenReferences(current, other)).toEqual([]);
  });

  it("FALLA si se reintroduce 'dashboard' en una doc viva (nivel A)", () => {
    const current: DocInput[] = [
      { rel: "docs/QUE-ES.md", content: "Tenemos un dashboard SSE en vivo." },
    ];
    const problems = findForbiddenReferences(current, []);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.some((p) => p.includes("panel retirado"))).toBe(true);
  });

  it("FALLA si se reintroduce el comando inexistente 'npx ai-office'", () => {
    const current: DocInput[] = [
      { rel: "README.es.md", content: "Ejecutá `npx ai-office install` para empezar." },
    ];
    const problems = findForbiddenReferences(current, []);
    expect(problems.some((p) => p.includes("npx ai-office"))).toBe(true);
  });

  it("no confunde 'npx ai-office-cli' (válido) con 'npx ai-office' (vetado)", () => {
    const current: DocInput[] = [
      { rel: "README.md", content: "Corré `npx ai-office-cli install --platform codex`." },
    ];
    expect(findForbiddenReferences(current, [])).toEqual([]);
  });

  it("FALLA si se reintroduce el paquete viejo 'oficina-opencode' en estado actual", () => {
    const current: DocInput[] = [
      { rel: "docs/index.html", content: "<code>npm install -g oficina-opencode</code>" },
    ];
    const problems = findForbiddenReferences(current, []);
    expect(problems.some((p) => p.includes("oficina-opencode"))).toBe(true);
  });

  it("FALLA si se reintroduce una versión vieja v3.x en estado actual", () => {
    const current: DocInput[] = [
      { rel: "AGENTS.md", content: "La serie actual es la v3.2 del producto." },
    ];
    const problems = findForbiddenReferences(current, []);
    expect(problems.some((p) => p.includes("v3.x"))).toBe(true);
  });

  it("tiene reglas cargadas en ambos niveles", () => {
    expect(LEVEL_A.length).toBeGreaterThan(0);
    expect(LEVEL_B.length).toBeGreaterThan(0);
  });
});