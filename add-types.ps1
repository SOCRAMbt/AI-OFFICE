$content = Get-Content packages\ai-office-core\src\types.ts -Raw
$idx = $content.LastIndexOf("export class StateCorruptionError")
if ($idx -ge 0) {
  $before = $content.Substring(0, $idx)
  $classDef = $content.Substring($idx)
  $newTypes = @"

"@
  $newContent = $before + $newTypes + $classDef
  [IO.File]::WriteAllText("packages\ai-office-core\src\types.ts", $newContent)
  echo "Fixed!"
} else {
  echo "Not found"
}