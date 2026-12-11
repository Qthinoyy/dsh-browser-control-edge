param(
  [string]$WindowId,
  [string]$ProcessId,
  [string]$Origin,
  [string]$Pattern,
  [int]$MaxPages = 15,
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

if (!('PageWin32' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public struct PagePoint { public int X; public int Y; }
public class PageWin32 {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool set);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out PagePoint p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, int data, IntPtr extra);
}
'@
}

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
$AE = [System.Windows.Automation.AutomationElement]
$CT = [System.Windows.Automation.ControlType]
$SC = [System.Windows.Automation.TreeScope]
$ALL = [System.Windows.Automation.Condition]::TrueCondition
$tableScript = Join-Path $PSScriptRoot 'table-read.ps1'
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$utf8NoBom = [Text.UTF8Encoding]::new($false)

function VisibleEl($element) {
  try {
    $rect = $element.Current.BoundingRectangle
    if ([double]::IsInfinity($rect.Width) -or [double]::IsInfinity($rect.Left)) { return $false }
    return ($rect.Width -gt 0 -and $rect.Height -gt 0 -and -not $element.Current.IsOffscreen)
  } catch { return $false }
}

function Invoke-TableScript([string]$action, [string]$patternB64) {
  $arguments = @{ Action = $action; WindowId = $WindowId; ProcessId = $ProcessId; Origin = $Origin; MaxRows = 200 }
  if ($patternB64) { $arguments['Pattern'] = $patternB64 }
  try { $stdout = & $tableScript @arguments } catch { return $null }
  try { return ($stdout | ConvertFrom-Json) } catch { return $null }
}

function ActivateWindow([IntPtr]$handle) {
  if ($FocusMode -eq 'strict') { throw 'NEEDS_REAL_CLICK' }
  if ([PageWin32]::GetForegroundWindow() -eq $handle) { return }
  $current = [PageWin32]::GetForegroundWindow()
  $foreign = [PageWin32]::GetWindowThreadProcessId($current, [IntPtr]::Zero)
  $own = [PageWin32]::GetCurrentThreadId()
  if ($foreign -ne 0 -and $foreign -ne $own) { [void][PageWin32]::AttachThreadInput($own, $foreign, $true) }
  [void][PageWin32]::BringWindowToTop($handle)
  [void][PageWin32]::SetForegroundWindow($handle)
  if ($foreign -ne 0 -and $foreign -ne $own) { [void][PageWin32]::AttachThreadInput($own, $foreign, $false) }
  Start-Sleep -Milliseconds 250
}

function RestoreForeground([IntPtr]$handle) {
  if ($handle -eq [IntPtr]::Zero) { return }
  if ([PageWin32]::GetForegroundWindow() -eq $handle) { return }
  $current = [PageWin32]::GetForegroundWindow()
  $foreign = [PageWin32]::GetWindowThreadProcessId($current, [IntPtr]::Zero)
  $own = [PageWin32]::GetCurrentThreadId()
  if ($foreign -ne 0 -and $foreign -ne $own) { [void][PageWin32]::AttachThreadInput($own, $foreign, $true) }
  [void][PageWin32]::SetForegroundWindow($handle)
  if ($foreign -ne 0 -and $foreign -ne $own) { [void][PageWin32]::AttachThreadInput($own, $foreign, $false) }
}

function ClickAt([int]$x, [int]$y) {
  $cursor = New-Object PagePoint
  [void][PageWin32]::GetCursorPos([ref]$cursor)
  [void][PageWin32]::SetCursorPos($x, $y)
  Start-Sleep -Milliseconds 140
  [PageWin32]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 70
  [PageWin32]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 450
  [void][PageWin32]::SetCursorPos($cursor.X, $cursor.Y)
}

try {
  $patternText = Decode $Pattern 200
  if (!$patternText) { throw 'INVALID_ARGUMENT' }
  [Int64]$handle = 0
  [Int64]$procId = 0
  if (![Int64]::TryParse($WindowId, [ref]$handle) -or ![Int64]::TryParse($ProcessId, [ref]$procId)) { throw 'INVALID_ARGUMENT' }

  try { $windowElement = $AE::FromHandle([IntPtr]$handle) } catch { throw 'WINDOW_GONE' }
  $process = Get-Process -Id $procId -ErrorAction SilentlyContinue
  if (!$windowElement -or !$process -or $process.ProcessName -ne 'msedge') { throw 'WINDOW_GONE' }

  $activated = $false
  $previousForeground = [PageWin32]::GetForegroundWindow()
  for ($page = 1; $page -le $MaxPages; $page++) {
    $result = Invoke-TableScript 'Find' $Pattern
    if ($result -and $result.status -eq 'ok' -and $result.found -eq $true) {
      if ($activated) { RestoreForeground $previousForeground }
      @{ status = 'ok'; page = $page; row = $result.rows[0].row; text = $result.rows[0].text } | ConvertTo-Json -Depth 3 -Compress
      return
    }
    if ($page -eq $MaxPages) { break }

    $docCondition = New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, $CT::Document)
    $document = $null
    foreach ($doc in $windowElement.FindAll($SC::Descendants, $docCondition)) {
      $valuePattern = $null
      if (!$doc.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valuePattern)) { continue }
      if (([string]$valuePattern.Current.Value) -like "$Origin/*") { $document = $doc; break }
    }
    if (!$document) { throw 'TARGET_NOT_CONFIRMED' }

    $nextButton = $null
    foreach ($element in $document.FindAll($SC::Descendants, $ALL)) {
      try {
        if (!(VisibleEl $element)) { continue }
        if ((NormalLabel $element.Current.Name) -cne '下一页') { continue }
        $nextButton = $element
        break
      } catch { continue }
    }
    if (!$nextButton) { throw 'NEXT_PAGE_NOT_FOUND' }

    if (!$activated) {
      ActivateWindow ([IntPtr]$handle)
      $activated = $true
      Start-Sleep -Milliseconds 150
    }
    $buttonRect = $nextButton.Current.BoundingRectangle
    if ($buttonRect.Width -le 0 -or $buttonRect.Height -le 0) { throw 'NEXT_PAGE_NOT_FOUND' }
    ClickAt ([int]($buttonRect.Left + $buttonRect.Width / 2)) ([int]($buttonRect.Top + $buttonRect.Height / 2))
    Start-Sleep -Milliseconds 1200
  }

  if ($activated) { RestoreForeground $previousForeground }
  @{ status = 'ok'; found = $false; page = $MaxPages; row = 0; text = '' } | ConvertTo-Json -Depth 3 -Compress
} catch {
  if ($activated -and $previousForeground -ne [IntPtr]::Zero) { RestoreForeground $previousForeground }
  $code = $_.Exception.Message
  if ($code -cnotmatch '^(NEEDS_REAL_CLICK|INVALID_ARGUMENT|WINDOW_GONE|TARGET_NOT_CONFIRMED|NEXT_PAGE_NOT_FOUND)$') { $code = 'UI_AUTOMATION_FAILED' }
  @{ status = $code; found = $false; page = 0; row = 0; text = '' } | ConvertTo-Json -Depth 3 -Compress
}