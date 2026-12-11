param(
  [string]$Action = 'Click',
  [string]$WindowId,
  [string]$ProcessId,
  [string]$Origin,
  [string]$RowText,
  [string]$RowIndex,
  [string]$Button,
  [string]$FocusMode = 'balanced'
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

if (!('RowWin32' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public struct RowPoint { public int X; public int Y; }
public class RowWin32 {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool set);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out RowPoint p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, int data, IntPtr extra);
}
'@
}

function ActivateWindow([IntPtr]$handle) {
  if ($FocusMode -eq 'strict') { throw 'NEEDS_REAL_CLICK' }
  if ([RowWin32]::GetForegroundWindow() -eq $handle) { return }
  $current = [RowWin32]::GetForegroundWindow()
  $foreign = [RowWin32]::GetWindowThreadProcessId($current, [IntPtr]::Zero)
  $own = [RowWin32]::GetCurrentThreadId()
  if ($foreign -ne 0 -and $foreign -ne $own) { [void][RowWin32]::AttachThreadInput($own, $foreign, $true) }
  [void][RowWin32]::BringWindowToTop($handle)
  [void][RowWin32]::SetForegroundWindow($handle)
  if ($foreign -ne 0 -and $foreign -ne $own) { [void][RowWin32]::AttachThreadInput($own, $foreign, $false) }
  Start-Sleep -Milliseconds 250
}

function RestoreForeground([IntPtr]$handle) {
  if ($handle -eq [IntPtr]::Zero) { return }
  if ([RowWin32]::GetForegroundWindow() -eq $handle) { return }
  $current = [RowWin32]::GetForegroundWindow()
  $foreign = [RowWin32]::GetWindowThreadProcessId($current, [IntPtr]::Zero)
  $own = [RowWin32]::GetCurrentThreadId()
  if ($foreign -ne 0 -and $foreign -ne $own) { [void][RowWin32]::AttachThreadInput($own, $foreign, $true) }
  [void][RowWin32]::SetForegroundWindow($handle)
  if ($foreign -ne 0 -and $foreign -ne $own) { [void][RowWin32]::AttachThreadInput($own, $foreign, $false) }
}

function RealClickAt([int]$x, [int]$y) {
  $cursor = New-Object RowPoint
  [void][RowWin32]::GetCursorPos([ref]$cursor)
  [void][RowWin32]::SetCursorPos($x, $y)
  Start-Sleep -Milliseconds 160
  [RowWin32]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 70
  [RowWin32]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 500
  [void][RowWin32]::SetCursorPos($cursor.X, $cursor.Y)
}

function Test-ModalOpen($document) {
  foreach ($element in $document.FindAll($SC::Descendants, $ALL)) {
    try {
      if (!(VisibleEl $element)) { continue }
      $className = [string]$element.Current.ClassName
      if ($className -match "modal|layui-layer") { return $true }
      $name = NormalLabel $element.Current.Name
      if ($name -eq "确定" -or $name -eq "取消") { return $true }
    } catch { continue }
  }
  return $false
}


function VisibleEl($element) {
  try {
    $rect = $element.Current.BoundingRectangle
    if ([double]::IsInfinity($rect.Width) -or [double]::IsInfinity($rect.Left)) { return $false }
    return ($rect.Width -gt 0 -and $rect.Height -gt 0 -and -not $element.Current.IsOffscreen)
  } catch { return $false }
}

try {
  if ($Action -cne 'Click') { throw 'INVALID_ARGUMENT' }
  $rowTextPattern = Decode $RowText 200
  $buttonName = Decode $Button 60
  if (!$buttonName) { throw 'INVALID_ARGUMENT' }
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

  # row containers: wide data items, one per table row
  $rows = [Collections.Generic.List[object]]::new()
  foreach ($element in $document.FindAll($SC::Descendants, $ALL)) {
    try {
      if (!(VisibleEl $element)) { continue }
      if ($element.Current.ControlType -ne $CT::DataItem) { continue }
      $rect = $element.Current.BoundingRectangle
      if ($rect.Width -lt 500) { continue }
      if ($rect.Height -lt 18 -or $rect.Height -gt 120) { continue }
      $rows.Add(@{ Top = [int]$rect.Top; Height = [int]$rect.Height; Element = $element; Name = (NormalLabel $element.Current.Name) })
    } catch { continue }
  }
  if ($rows.Count -eq 0) { throw 'TABLE_NOT_FOUND' }
  $ordered = @($rows | Sort-Object Top)

  # pick the row: by text anywhere inside the row band, or by index
  $chosen = $null
  $chosenIndex = 0
  if ($rowTextPattern) {
    foreach ($row in $ordered) {
      $bandTop = [int]$row.Top - 4
      $bandBottom = [int]$row.Top + [int]$row.Height + 4
      $found = $false
      if ($row.Name -and $row.Name.IndexOf($rowTextPattern) -ge 0) { $found = $true }
      if (!$found) {
        foreach ($element in $document.FindAll($SC::Descendants, $ALL)) {
          try {
            if (!(VisibleEl $element)) { continue }
            $name = NormalLabel $element.Current.Name
            if (!$name -or $name.IndexOf($rowTextPattern) -lt 0) { continue }
            $rect = $element.Current.BoundingRectangle
            $center = [int]$rect.Top + [Math]::Floor($rect.Height / 2)
            if ($center -ge $bandTop -and $center -le $bandBottom) { $found = $true; break }
          } catch { continue }
        }
      }
      if ($found) { $chosen = $row; break }
    }
  } elseif ($RowIndex -match '^[1-9][0-9]{0,2}$') {
    $wanted = [int]$RowIndex
    if ($wanted -gt $ordered.Count) { throw 'ROW_NOT_FOUND' }
    $chosen = $ordered[$wanted - 1]
  } else {
    throw 'INVALID_ARGUMENT'
  }
  if (!$chosen) { throw 'ROW_NOT_FOUND' }
  $chosenIndex = [array]::IndexOf($ordered, $chosen) + 1

  $bandTop = [int]$chosen.Top - 6
  $bandBottom = [int]$chosen.Top + [int]$chosen.Height + 6

  # find the requested button inside that row band, preferring a unique match with Invoke
  $candidates = [Collections.Generic.List[object]]::new()
  foreach ($element in $document.FindAll($SC::Descendants, $ALL)) {
    try {
      if (!(VisibleEl $element)) { continue }
      $name = NormalLabel $element.Current.Name
      if ($name -cne $buttonName) { continue }
      $rect = $element.Current.BoundingRectangle
      $center = [int]$rect.Top + [Math]::Floor($rect.Height / 2)
      if ($center -lt $bandTop -or $center -gt $bandBottom) { continue }
      $invokePattern = $null
      $selectionPattern = $null
      $hasInvoke = $element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invokePattern)
      $hasSelection = $element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selectionPattern)
      if (!$hasInvoke -and !$hasSelection) { continue }
      $candidates.Add(@{ Element = $element; Center = $center; Width = [int]$rect.Width; Invoke = $invokePattern; Selection = $selectionPattern })
    } catch { continue }
  }
  if ($candidates.Count -eq 0) { throw 'BUTTON_NOT_FOUND' }
  if ($candidates.Count -gt 1) {
    $candidates = @($candidates | Sort-Object Width | Select-Object -First 1)
  }
  $target = $candidates[0]
  $modalBefore = Test-ModalOpen $document
  if ($target.Invoke) { $target.Invoke.Invoke() }
  elseif ($target.Selection) { $target.Selection.Select() }
  Start-Sleep -Milliseconds 1200
  $modalOpened = (Test-ModalOpen $document)
  if (!$modalOpened) {
    $previousForeground = [RowWin32]::GetForegroundWindow()
    ActivateWindow ([IntPtr]$handle)
    $buttonRect = $target.Element.Current.BoundingRectangle
    if ($buttonRect.Width -gt 0 -and $buttonRect.Height -gt 0) {
      RealClickAt ([int]($buttonRect.Left + $buttonRect.Width / 2)) ([int]($buttonRect.Top + $buttonRect.Height / 2))
      Start-Sleep -Milliseconds 500
      if (!(Test-ModalOpen $document)) {
        RealClickAt ([int]($buttonRect.Left + $buttonRect.Width / 2)) ([int]($buttonRect.Top + $buttonRect.Height / 2))
      }
      Start-Sleep -Milliseconds 1200
      $modalOpened = (Test-ModalOpen $document)
    }
    RestoreForeground $previousForeground
  }

  @{ status = 'ok'; rowIndex = $chosenIndex; rowName = (NormalLabel $chosen.Name); button = $buttonName } | ConvertTo-Json -Depth 3 -Compress
} catch {
  $code = $_.Exception.Message
  if ($code -cnotmatch '^(NEEDS_REAL_CLICK|INVALID_ARGUMENT|WINDOW_GONE|TARGET_NOT_CONFIRMED|TABLE_NOT_FOUND|ROW_NOT_FOUND|BUTTON_NOT_FOUND)$') { $code = 'UI_AUTOMATION_FAILED' }
  @{ status = $code; rowIndex = 0; rowName = ''; button = '' } | ConvertTo-Json -Depth 3 -Compress
}
