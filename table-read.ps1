param(
  [string]$Action = 'Read',
  [string]$WindowId,
  [string]$ProcessId,
  [string]$Origin,
  [string]$Pattern,
  [int]$MaxRows = 30
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Decode([string]$value, [int]$limit) {
  if (!$value) { return '' }
  if ($value.Length -gt (4 * $limit + 4) -or $value -cnotmatch '^[A-Za-z0-9+/]+={0,2}$') { throw 'INVALID_ARGUMENT' }
  try { $text = [Text.UTF8Encoding]::new($false, $true).GetString([Convert]::FromBase64String($value)) } catch { throw 'INVALID_ARGUMENT' }
  if ($text.Length -gt $limit) { throw 'INVALID_ARGUMENT' }
  return $text
}

function NormalLabel([string]$value) { return (($value -replace '^[\s\p{Co}]+', '') -replace '\s+', ' ').Trim() }

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
$AE = [System.Windows.Automation.AutomationElement]
$CT = [System.Windows.Automation.ControlType]
$SC = [System.Windows.Automation.TreeScope]
$ALL = [System.Windows.Automation.Condition]::TrueCondition

function VisibleEl($element) {
  try {
    $rect = $element.Current.BoundingRectangle
    if ([double]::IsInfinity($rect.Width) -or [double]::IsInfinity($rect.Left)) { return $false }
    return ($rect.Width -gt 0 -and $rect.Height -gt 0 -and -not $element.Current.IsOffscreen)
  } catch { return $false }
}

try {
  if ($Action -cne 'Read' -and $Action -cne 'Find') { throw 'INVALID_ARGUMENT' }
  $patternText = Decode $Pattern 200
  if ($Action -ceq 'Find' -and !$patternText) { throw 'INVALID_ARGUMENT' }

  [Int64]$handle = 0
  [Int64]$procId = 0
  if (![Int64]::TryParse($WindowId, [ref]$handle) -or ![Int64]::TryParse($ProcessId, [ref]$procId)) { throw 'INVALID_ARGUMENT' }

  try { $windowElement = $AE::FromHandle([IntPtr]$handle) } catch { throw 'WINDOW_GONE' }
  $process = Get-Process -Id $procId -ErrorAction SilentlyContinue
  if (!$windowElement -or !$process -or $process.ProcessName -ne 'msedge') { throw 'WINDOW_GONE' }

  $docCondition = New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, $CT::Document)
  $document = $null
  foreach ($doc in $windowElement.FindAll($SC::Descendants, $docCondition)) {
    $valuePattern = $null
    if (!$doc.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valuePattern)) { continue }
    if (([string]$valuePattern.Current.Value) -like "$Origin/*") { $document = $doc; break }
  }
  if (!$document) { throw 'TARGET_NOT_CONFIRMED' }

  # text nodes and cell rectangles, collected once
  $textNodes = [Collections.Generic.List[object]]::new()
  $anchorNodes = [Collections.Generic.List[object]]::new()
  $cellNodes = [Collections.Generic.List[object]]::new()
  foreach ($element in $document.FindAll($SC::Descendants, $ALL)) {
    try {
      if (!(VisibleEl $element)) { continue }
      $rect = $element.Current.BoundingRectangle
      if ($rect.Width -lt 8 -or $rect.Height -lt 8) { continue }
      $type = $element.Current.ControlType
      if ($type -eq $CT::CheckBox -and $rect.Width -le 30 -and $rect.Height -le 30) {
        $anchorNodes.Add(@{ Top = [int]$rect.Top; Left = [int]$rect.Left })
        continue
      }
      if ($type -eq $CT::DataItem) {
        if ($rect.Width -ge 20 -and $rect.Height -le 140) {
          $cellNodes.Add(@{ Name = (NormalLabel $element.Current.Name); Left = [int]$rect.Left; Top = [int]$rect.Top; Width = [int]$rect.Width; Height = [int]$rect.Height })
        }
        continue
      }
      if ($type -ne $CT::Text -and $type -ne $CT::Hyperlink) { continue }
      $name = NormalLabel $element.Current.Name
      if (!$name) { continue }
      if ($rect.Height -gt 90) { continue }
      $textNodes.Add(@{ Name = $name; Left = [int]$rect.Left; Top = [int]$rect.Top; Width = [int]$rect.Width; Height = [int]$rect.Height })
    } catch { continue }
  }
  if ($cellNodes.Count -eq 0 -or $textNodes.Count -eq 0) { throw 'TABLE_NOT_FOUND' }

  # row bands come from the wide row containers (one per table row)
  $bandTops = @()
  foreach ($element in $document.FindAll($SC::Descendants, $ALL)) {
    try {
      if (!(VisibleEl $element)) { continue }
      if ($element.Current.ControlType -ne $CT::DataItem) { continue }
      $rect = $element.Current.BoundingRectangle
      if ($rect.Width -lt 500) { continue }
      if ($rect.Height -lt 18 -or $rect.Height -gt 120) { continue }
      $bandTops += [int]$rect.Top
    } catch { continue }
  }
  $bandTops = @($bandTops | Sort-Object -Unique)

  $rowGroups = [Collections.Generic.List[object]]::new()
  if ($bandTops.Count -ge 2) {
    for ($bandIndex = 0; $bandIndex -lt $bandTops.Count; $bandIndex++) {
      $bandTop = [int]$bandTops[$bandIndex] - 6
      $bandBottom = if ($bandIndex -lt ($bandTops.Count - 1)) { [int]$bandTops[$bandIndex + 1] - 6 } else { [int]$bandTops[$bandIndex] + 200 }
      $cellsInBand = [Collections.Generic.List[object]]::new()
      foreach ($cell in $cellNodes) {
        $center = $cell.Top + [Math]::Floor($cell.Height / 2)
        if ($center -ge $bandTop -and $center -lt $bandBottom) { $cellsInBand.Add($cell) }
      }
      if ($cellsInBand.Count -gt 0) { $rowGroups.Add(@{ Top = $bandTop; Cells = $cellsInBand }) }
    }
  } else {
    foreach ($cell in ($cellNodes | Sort-Object Top, Left)) {
      if ($rowGroups.Count -eq 0 -or [Math]::Abs([int]$rowGroups[$rowGroups.Count - 1].Top - [int]$cell.Top) -gt 14) {
        $rowGroups.Add(@{ Top = [int]$cell.Top; Cells = [Collections.Generic.List[object]]::new() })
      }
      $rowGroups[$rowGroups.Count - 1].Cells.Add($cell)
    }
  }
  $result = [Collections.Generic.List[object]]::new()
  $rowIndex = 0
  foreach ($group in ($rowGroups | Sort-Object Top)) {
    $cellTexts = [Collections.Generic.List[string]]::new()
    foreach ($cell in ($group.Cells | Sort-Object Left)) {
      $parts = [Collections.Generic.List[string]]::new()
      if ($cell.Name) { $parts.Add($cell.Name) }
      foreach ($node in $textNodes) {
        $centerY = $node.Top + [Math]::Floor($node.Height / 2)
        if ($centerY -lt $cell.Top -or $centerY -gt ($cell.Top + $cell.Height)) { continue }
        $centerX = $node.Left + [Math]::Floor($node.Width / 2)
        if ($centerX -lt $cell.Left -or $centerX -gt ($cell.Left + $cell.Width)) { continue }
        if ($parts.Contains($node.Name)) { continue }
        $parts.Add($node.Name)
      }
      $text = ($parts -join ' ')
      if ($text.Length -gt 120) { $text = $text.Substring(0, 120) }
      $cellTexts.Add($text)
    }
    $nonEmpty = @($cellTexts | Where-Object { $_ })
    if ($nonEmpty.Count -lt 3) { continue }
    $rowIndex++
    $joined = ($nonEmpty -join ' | ')
    $entry = @{ row = $rowIndex; top = [int]$group.Top; text = $joined }
    if ($Action -ceq 'Find') {
      if ($joined.IndexOf($patternText) -ge 0) { $result.Add($entry); break }
    } elseif ($result.Count -lt $MaxRows) {
      $result.Add($entry)
    }
  }

  $found = ($Action -cne 'Find') -or ($result.Count -gt 0)
  @{ status = 'ok'; found = $found; totalRows = $rowIndex; rows = @($result) } | ConvertTo-Json -Depth 4 -Compress
} catch {
  $code = $_.Exception.Message
  if ($code -cnotmatch '^(INVALID_ARGUMENT|WINDOW_GONE|TARGET_NOT_CONFIRMED|TABLE_NOT_FOUND)$') { $code = 'UI_AUTOMATION_FAILED' }
  @{ status = $code; found = $false; totalRows = 0; rows = @() } | ConvertTo-Json -Depth 4 -Compress
}