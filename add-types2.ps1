$content = Get-Content packages\ai-office-core\src\types.ts -Raw
$idx = $content.LastIndexOf("export class StateCorruptionError")
if ($idx -ge 0) {
  $before = $content.Substring(0, $idx)
  $classDef = $content.Substring($idx)
  $newTypes = @"
// ─────────────────────────────────────────────────────────────────────────────
// Execution Model (Phase 2.1)
// ─────────────────────────────────────────────────────────────────────────────

/** Estados posibles de una ejecución de subagente/tarea. */
export type ExecutionStatus =
  | "queued"
  | "starting"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "timeout";

/** Resultado de una ejecución. */
export interface ExecutionResult {
  /** ID único de esta ejecución (local AI-OFFICE). */
  executionId: string
  /** Estado final de la ejecución. */
  status: ExecutionStatus
  /** Código de salida del proceso (null si timeout/cancelled). */
  exitCode: number | null
  /** Salida combinada stdout/stderr (recortada). */
  output: string
  /** Artefactos generados (paths relativos a office dir). */
  artifacts: string[]
  /** Timestamp de inicio (ISO 8601). */
  startedAt: string
  /** Timestamp de finalización (ISO 8601), null si en curso. */
  completedAt: string | null
  /** Error message si failed/error. */
  error?: string
  /** IDs del host (Claude Code thread, Codex session, etc.) si aplica. */
  hostThreadId?: string
  hostSessionId?: string
  hostExecutionId?: string
}

"
  $newContent = $before + $newTypes + $classDef
  [IO.File]::WriteAllText("packages\ai-office-core\src\types.ts", $newContent)
  echo "Fixed!"
} else {
  echo "Not found"
}