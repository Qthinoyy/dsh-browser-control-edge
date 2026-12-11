param(
  [string]$Action = 'Select',
  [string]$WindowId,
  [string]$ProcessId,
  [string]$Origin,
  [string]$Trigger,
  [string]$Option,
  [string]$FocusMode = 'balanced'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Decode([string]$value, [int]$limit) {
  if (!$value -or $value.Length -gt (4 * $limit + 4) -or $value -cnotmatch '^[A-Za-z0-9+/]+={0,2}$') { throw 'INVALID_ARGUMENT' }
  try { $text = [Text.UTF8Encoding]::new($false, $true).GetString([Convert]::FromBase64String($value)) } catch { throw 'INVALID_ARGUMENT' }
  if (!$text -or $text.Length -gt $limit) { throw 'INVALID_ARGUMENT' }
  return $text
}

function NormalLabel([string]$value) { return (($value -replace '^[\s\p{Co}]+', '') -replace '\s+', ' ').Trim() }

if (!('DropWin32' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public struct DropPoint { public int X; public int Y; }
public class DropWin32 {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool set);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out DropPoint p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, int data, IntPtr extra);
}
'@
}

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

function RestoreFocus([Int64]$handle) {
  if ($handle -le 0) { return }
  for ($attempt = 0; $attempt -lt 3; $attempt++) {
    if ([DropWin32]::GetForegroundWindow().ToInt64() -eq $handle) { return }
    $currentElement = [DropWin32]::GetForegroundWindow()
    if ($currentElement -eq [IntPtr]::Zero) { return }
    $foreign = [DropWin32]::GetWindowThreadProcessId($currentElement, [IntPtr]::Zero)
    $own = [DropWin32]::GetCurrentThreadId()
    if ($foreign -ne 0 -and $foreign -ne $own) { [void][DropWin32]::AttachThreadInput($own, $foreign, $true) }
    [void][DropWin32]::BringWindowToTop([IntPtr]$handle)
    [void][DropWin32]::SetForegroundWindow([IntPtr]$handle)
    if ($foreign -ne 0 -and $foreign -ne $own) { [void][DropWin32]::AttachThreadInput($own, $foreign, $false) }
    Start-Sleep -Milliseconds 150
    if ([DropWin32]::GetForegroundWindow().ToInt64() -eq $handle) { return }
  }
}

function ClickPoint([int]$x, [int]$y) {
  if ($FocusMode -eq 'strict') { throw 'NEEDS_REAL_CLICK' }
  [void][DropWin32]::SetCursorPos($x, $y)
  Start-Sleep -Milliseconds 130
  [DropWin32]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 70
  [DropWin32]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 400
}

function FindOptionRow($root, [string]$text) {
  $best = $null
  $bestScore = -1
  foreach ($element in $root.FindAll($SC::Descendants, $ALL)) {
    try {
      if (!(VisibleEl $element)) { continue }
      $name = NormalLabel $element.Current.Name
      if (!$name -or $name.IndexOf($text) -lt 0) { continue }
      $rect = $element.Current.BoundingRectangle
      if ($rect.Width -lt 80) { continue }
      if ($rect.Height -lt 16 -or $rect.Height -gt 60) { continue }
      $score = 0
      if ($name -ceq $text) { $score += 8 } elseif ($name.StartsWith($text)) { $score += 6 } else { $score += 2 }
      if ($element.Current.ControlType -eq $CT::ListItem) { $score += 5 }
      if ($rect.Height -le 42) { $score += 3 }
      if ($score -gt $bestScore) { $bestScore = $score; $best = $element }
    } catch { continue }
  }
  return $best
}

function IsOptionLike($element) {
  try {
    $ct = $element.Current.ControlType
    if ($ct -eq $CT::ListItem -or $ct -eq $CT::MenuItem -or $ct -eq $CT::DataItem) { return $true }
    $cls = [string]$element.Current.ClassName
    if ($cls -match 'option|item|choice|dropdown') { return $true }
  } catch { }
  return $false
}

function FirstOptionAnchor($root, [string]$marker) {
  foreach ($element in $root.FindAll($SC::Descendants, $ALL)) {
    try {
      if (!(VisibleEl $element)) { continue }
      $name = NormalLabel $element.Current.Name
      if (!$name) { continue }
      if ($marker) { if ($name.IndexOf($marker) -ge 0) { return $element } }
      elseif (IsOptionLike $element) { return $element }
    } catch { continue }
  }
  return $null
}

function CountOptions($root, [string]$marker) {
  $count = 0
  foreach ($element in $root.FindAll($SC::Descendants, $ALL)) {
    try {
      if (!(VisibleEl $element)) { continue }
      $name = NormalLabel $element.Current.Name
      if (!$name) { continue }
      if ($marker) { if ($name.IndexOf($marker) -ge 0) { $count++ } }
      elseif (IsOptionLike $element) { $count++ }
      if ($count -ge 2) { return $count }
    } catch { continue }
  }
  return $count
}

function GetScrollPattern($element) {
  $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $probe = $element
  $depth = 0
  while ($probe -and $depth -lt 14) {
    try {
      $pattern = $null
      if ($probe.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern, [ref]$pattern)) {
        if ($pattern.Current.VerticallyScrollable) { return $pattern }
      }
    } catch { }
    $probe = $walker.GetParent($probe)
    $depth++
  }
  return $null
}

function ScrollOneStep($pattern) {
  if (!$pattern) { return $false }
  $before = -1
  try { $before = $pattern.Current.VerticalScrollPercent } catch { $before = -1 }
  try {
    $pattern.Scroll([System.Windows.Automation.ScrollAmount]::NoAmount, [System.Windows.Automation.ScrollAmount]::LargeIncrement)
  } catch {
    try {
      if ($before -ge 0) {
        $next = [Math]::Min(100, $before + 20)
        $pattern.SetScrollPercent([System.Windows.Automation.ScrollPattern]::NoScroll, $next)
      } else { return $false }
    } catch { return $false }
  }
  Start-Sleep -Milliseconds 250
  $after = -1
  try { $after = $pattern.Current.VerticalScrollPercent } catch { $after = -1 }
  if ($before -lt 0 -or $after -lt 0) { return $true }
  return ($after -ne $before)
}

function ClickRowElement($row) {
  $rowRect = $row.Current.BoundingRectangle
  $rowIds = @(($row.Current.RuntimeId -join ','))
  try {
    $parentElement = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($row)
    $parentDepth = 0
    while ($parentElement -and $parentDepth -lt 2) {
      $rowIds += ($parentElement.Current.RuntimeId -join ',')
      $parentElement = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($parentElement)
      $parentDepth++
    }
  } catch { }
  foreach ($ratio in @(0.50, 0.35, 0.20)) {
    $px = [int]($rowRect.Left + ($rowRect.Width * $ratio))
    $py = [int]($rowRect.Top + ($rowRect.Height / 2))
    try {
      $hit = $AE::FromPoint((New-Object System.Windows.Point($px, $py)))
      $probe = $hit
      $probeDepth = 0
      while ($probe -and $probeDepth -lt 4) {
        if ($rowIds -contains ($probe.Current.RuntimeId -join ',')) {
          ClickPoint $px $py
          Start-Sleep -Milliseconds 450
          return $true
        }
        $probe = [System.Windows.Automation.TreeWalker]::RawViewWalker.GetParent($probe)
        $probeDepth++
      }
    } catch { continue }
  }
  return $false
}

function GetChoiceText($root) {
  foreach ($element in $root.FindAll($SC::Descendants, $ALL)) {
    try {
      if (([string]$element.Current.ClassName) -notlike '*ms-choice*') { continue }
      return (NormalLabel $element.Current.Name)
    } catch { continue }
  }
  return ''
}

try {
  if ($Action -cne 'Select') { throw 'INVALID_ARGUMENT' }
  $triggerText = Decode $Trigger 200
  $optionText = Decode $Option 300
  # 通用包不再写死业务列的文本特征：默认按控件类型判定选项行；
  # 确需特定文本特征时由调用方显式传入。
  $marker = ''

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

  $focusBefore = [DropWin32]::GetForegroundWindow()
  $cursor = New-Object DropPoint
  [void][DropWin32]::GetCursorPos([ref]$cursor)

  $choiceText = GetChoiceText $document
  if ($choiceText -and $choiceText.IndexOf($optionText) -ge 0) {
    @{ status = 'ok'; trigger = $triggerText; option = $optionText; confirmed = $true; currentText = $choiceText } | ConvertTo-Json -Depth 3 -Compress
    return
  }

  $triggerEl = $null
  $bestScore = 0
  foreach ($element in $document.FindAll($SC::Descendants, $ALL)) {
    try {
      if (!(VisibleEl $element)) { continue }
      $name = NormalLabel $element.Current.Name
      if (!$name -or $name.IndexOf($triggerText) -lt 0) { continue }
      $className = [string]$element.Current.ClassName
      $invokePattern = $null
      $expandPattern = $null
      $hasInvoke = $element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invokePattern)
      $hasExpand = $element.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$expandPattern)
      if (!$hasInvoke -and !$hasExpand) { continue }
      $score = 1
      if ($name -ceq $triggerText) { $score = 6 }
      if ($hasExpand) { $score = 8 }
      if ($className -like '*ms-choice*') { $score = 10 }
      if ($score -gt $bestScore) { $bestScore = $score; $triggerEl = $element }
    } catch { continue }
  }
  if (!$triggerEl) {
    [void][DropWin32]::SetCursorPos($cursor.X, $cursor.Y)
    throw 'TRIGGER_NOT_FOUND'
  }

  $openNow = (CountOptions $document $marker) -ge 2
  for ($attempt = 0; $attempt -lt 5 -and !$openNow; $attempt++) {
    if ($attempt -eq 0) {
      $expandPattern = $null
      $invokePattern = $null
      if ($triggerEl.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$expandPattern)) {
        $expandPattern.Expand()
      } elseif ($triggerEl.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invokePattern)) {
        $invokePattern.Invoke()
      }
    } else {
      $triggerRect = $triggerEl.Current.BoundingRectangle
      if ($triggerRect.Width -gt 0 -and $triggerRect.Height -gt 0) {
        ClickPoint ([int]($triggerRect.Left + $triggerRect.Width / 2)) ([int]($triggerRect.Top + $triggerRect.Height / 2))
      }
    }
    Start-Sleep -Milliseconds 900
    $openNow = (CountOptions $document $marker) -ge 2
  }
  if (!$openNow) {
    [void][DropWin32]::SetCursorPos($cursor.X, $cursor.Y)
    RestoreFocus $focusBefore.ToInt64()
    throw 'TRIGGER_NOT_OPENED'
  }

  $scrollPattern = $null
  $anchor = FirstOptionAnchor $document $marker
  if ($anchor) { $scrollPattern = GetScrollPattern $anchor }

  $selected = $false
  for ($round = 0; $round -lt 45 -and !$selected; $round++) {
    if (!$scrollPattern) {
      $anchor = FirstOptionAnchor $document $marker
      if ($anchor) { $scrollPattern = GetScrollPattern $anchor }
    }
    $row = FindOptionRow $document $optionText
    if ($row) {
      if (ClickRowElement $row) {
        Start-Sleep -Milliseconds 450
        $choiceText = GetChoiceText $document
        if ($choiceText.IndexOf($optionText) -ge 0) { $selected = $true; break }
        [void](ClickRowElement $row)
        Start-Sleep -Milliseconds 300
        continue
      }
    }
    if ($scrollPattern) {
      if (!(ScrollOneStep $scrollPattern)) { break }
      continue
    }
    $anchor = FirstOptionAnchor $document $marker
    if ($anchor) { $scrollPattern = GetScrollPattern $anchor; continue }
    $reopenInvoke = $null
    $reopenExpand = $null
    if ($triggerEl.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$reopenExpand)) { $reopenExpand.Expand() }
    elseif ($triggerEl.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$reopenInvoke)) { $reopenInvoke.Invoke() }
    Start-Sleep -Milliseconds 900
  }

  [void][DropWin32]::SetCursorPos($cursor.X, $cursor.Y)
  RestoreFocus $focusBefore.ToInt64()

  $finalChoice = GetChoiceText $document
  $confirmed = $false
  if ($finalChoice -and $finalChoice.IndexOf($optionText) -ge 0) { $confirmed = $true }
  if (!$confirmed) {
    @{ status = 'OPTION_NOT_CLICKABLE'; trigger = $triggerText; option = $optionText; confirmed = $false; currentText = $finalChoice } | ConvertTo-Json -Depth 3 -Compress
    return
  }
  @{ status = 'ok'; trigger = $triggerText; option = $optionText; confirmed = $true; currentText = $finalChoice } | ConvertTo-Json -Depth 3 -Compress
} catch {
  $code = $_.Exception.Message
  if ($code -cnotmatch '^(NEEDS_REAL_CLICK|INVALID_ARGUMENT|WINDOW_GONE|TARGET_NOT_CONFIRMED|TRIGGER_NOT_FOUND|TRIGGER_NOT_OPENED|OPTION_NOT_FOUND|OPTION_NOT_CLICKABLE)$') { $code = 'UI_AUTOMATION_FAILED' }
  @{ status = $code; trigger = ''; option = ''; confirmed = $false; currentText = '' } | ConvertTo-Json -Depth 3 -Compress
}