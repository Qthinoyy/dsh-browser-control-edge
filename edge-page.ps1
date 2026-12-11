param(
  [string]$Action,
  [string]$Target,
  [string]$WindowId,
  [string]$ProcessId,
  [string]$Origin,
  [string]$Label,
  [string]$Text,
  [string]$Size,
  [string]$Row
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Decode([string]$value, [int]$limit) {
  if (!$value -or $value.Length -gt (4 * $limit + 4) -or $value -cnotmatch '^[A-Za-z0-9+/]+={0,2}$') { throw 'INVALID_ARGUMENT' }
  try { $text = [Text.UTF8Encoding]::new($false, $true).GetString([Convert]::FromBase64String($value)) } catch { throw 'INVALID_ARGUMENT' }
  if (!$text -or $text.Length -gt $limit -or $text -match '[\p{Cc}\p{Cf}]') { throw 'INVALID_ARGUMENT' }
  return $text
}

function HttpsUri([string]$value) {
  [Uri]$uri = $null
  if ($value -notmatch '^https://' -or $value -match '[\p{Cc}\s"\\]' -or ![Uri]::TryCreate($value, [UriKind]::Absolute, [ref]$uri) -or $uri.Scheme -cne 'https' -or !$uri.Host -or $uri.UserInfo) { return $null }
  return $uri
}

function OriginOf([Uri]$uri) { return $uri.GetLeftPart([UriPartial]::Authority) }

function NormalLabel([string]$value) {
  return (($value -replace '^[\s\p{Co}]+', '') -replace '\s+', ' ').Trim()
}

function SafeText([string]$value, [int]$limit = 200) {
  $safe = NormalLabel $value
  if ($safe.Length -gt $limit) { return $safe.Substring(0, $limit) }
  return $safe
}

function EnableAccessibility($window) {
  $point = New-Object System.Windows.Point($script:MidX, $script:MidY)
  try { [void][System.Windows.Automation.AutomationElement]::FromPoint($point) } catch { }
}

function GetEdgeWindows {
  $condition = New-Object System.Windows.Automation.PropertyCondition($script:AE::ClassNameProperty, 'Chrome_WidgetWin_1')
  $script:AE::RootElement.FindAll($script:Scope::Children, $condition) | Where-Object {
    (Get-Process -Id $_.Current.ProcessId -ErrorAction SilentlyContinue).ProcessName -eq 'msedge'
  }
}

function GetAddress($window) {
  $editCondition = New-Object System.Windows.Automation.PropertyCondition($script:AE::ControlTypeProperty, $script:CT::Edit)
  $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $values = @(
    foreach ($edit in $window.FindAll($script:Scope::Descendants, $editCondition)) {
      if ($edit.Current.IsOffscreen) { continue }
      if ($edit.Current.Name -notin @('地址和搜索栏', '地址栏和搜索栏', '地址栏', 'Address and search bar', 'Address bar')) { continue }
      $parent = $walker.GetParent($edit)
      $inToolbar = $false
      $inPage = $false
      while ($parent -and $parent.Current.ControlType -ne $script:CT::Window) {
        if ($parent.Current.ControlType -eq $script:CT::Document) { $inPage = $true; break }
        if ($parent.Current.ControlType -eq $script:CT::ToolBar) { $inToolbar = $true }
        $parent = $walker.GetParent($parent)
      }
      if ($inPage -or !$inToolbar) { continue }
      $pattern = $null
      if ($edit.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) { [string]$pattern.Current.Value }
    }
  )
  if ($values.Count -eq 1) { return $values[0] }
  return $null
}

function GetPage($window) {
  $address = GetAddress $window
  if (!$address) { return $null }
  if ($address -notmatch '^[a-z][a-z0-9+.-]*://') { $address = 'https://' + $address }
  $addressUri = HttpsUri $address
  if (!$addressUri) { return $null }

  $docCondition = New-Object System.Windows.Automation.PropertyCondition($script:AE::ControlTypeProperty, $script:CT::Document)
  $found = @(
    foreach ($doc in $window.FindAll($script:Scope::Descendants, $docCondition)) {
      if ($doc.Current.IsOffscreen) { continue }
      $pattern = $null
      if (!$doc.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) { continue }
      $uri = HttpsUri ([string]$pattern.Current.Value)
      if ($uri -and $uri.AbsoluteUri -ceq $addressUri.AbsoluteUri) { $doc }
    }
  )
  if ($found.Count -ne 1) { return $null }
  return @{ Document = $found[0]; Uri = $addressUri }
}

function WaitPage($window, [int]$seconds = 12) {
  $deadline = (Get-Date).AddSeconds($seconds)
  do {
    EnableAccessibility $window
    $page = GetPage $window
    if ($page) { return $page }
    Start-Sleep -Milliseconds 300
  } while ((Get-Date) -lt $deadline)
  return $null
}

function TestVisible($element) { $rect = $element.Current.BoundingRectangle; if ($rect.Width -gt 0 -and $rect.Height -gt 0) { return $true }; return (-not $element.Current.IsOffscreen) }

function UnnamedLabel([string]$kind, [int]$index) {
  switch ($kind) {
    'check' { return "未命名复选框 #$index" }
    'radio' { return "未命名单选框 #$index" }
    'button' { return "未命名按钮 #$index" }
    'edit' { return "未命名输入框 #$index" }
    default { return "未命名控件 #$index" }
  }
}

function GetItems($document, [switch]$WithFormValues) {
  $all = [System.Windows.Automation.Condition]::TrueCondition
  $items = [Collections.Generic.List[object]]::new()
  $unnamed = @{}
  foreach ($element in $document.FindAll($script:Scope::Descendants, $all)) {
    if (!(TestVisible $element) -or $element.Current.IsPassword) { continue }
    $type = $element.Current.ControlType
    $name = SafeText $element.Current.Name 300
    if (($type -eq $script:CT::Edit -or $type -eq $script:CT::Spinner) -and $WithFormValues) {
      $pattern = $null
      $value = ''
      $readonly = $false
      if ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
        try { $value = [string]$pattern.Current.Value; $readonly = $pattern.Current.IsReadOnly } catch { $value = '' }
      }
      if (!$name) {
        if ($readonly -or !$element.Current.IsEnabled) { continue }
        $unnamed['edit'] = 1 + [int]$unnamed['edit']
        $name = UnnamedLabel 'edit' $unnamed['edit']
      }
      $items.Add(@{ label = $name; kind = 'value'; value = $value })
      continue
    }
    $valueText = ''
    if ($type -eq $script:CT::Hyperlink) { $kind = 'link' }
    elseif ($type -eq $script:CT::TabItem) { $kind = 'tab' }
    elseif ($type -eq $script:CT::Button) { $kind = 'button' }
    elseif ($type -eq $script:CT::CheckBox) { $kind = 'check' }
    elseif ($type -eq $script:CT::RadioButton) { $kind = 'radio' }
    elseif ($type -eq $script:CT::HeaderItem) { $kind = 'heading' }
    elseif ($type -eq $script:CT::Text) { $kind = 'text' }
    else { continue }

    if ($kind -in @('check', 'radio')) {
      $toggle = $null
      $selection = $null
      if ($element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$toggle)) {
        switch ($toggle.Current.ToggleState) {
          'On' { $valueText = '已勾选' }
          'Off' { $valueText = '未勾选' }
          default { $valueText = '部分选中' }
        }
      }
      elseif ($element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selection)) {
        if ($selection.Current.IsSelected) { $valueText = '已选中' } else { $valueText = '未选中' }
      }
    }

    if (!$name) {
      if ($kind -notin @('check', 'radio', 'button')) { continue }
      $unnamed[$kind] = 1 + [int]$unnamed[$kind]
      $name = UnnamedLabel $kind $unnamed[$kind]
    }

    $items.Add(@{ label = $name; kind = $kind; value = $valueText })
    if ($items.Count -ge 600) { break }
  }
  return @($items)
}

function ResolveUnnamed($document, [string]$label) {
  if ($label -cnotmatch '^未命名(复选框|单选框|按钮|输入框) #([1-9][0-9]{0,3})$') { return $null }
  $kindKey = switch ($Matches[1]) {
    '复选框' { 'check' }
    '单选框' { 'radio' }
    '输入框' { 'edit' }
    default { 'button' }
  }
  $wanted = [int]$Matches[2]
  $typeMap = @{ check = $script:CT::CheckBox; radio = $script:CT::RadioButton; button = $script:CT::Button; edit = $script:CT::Edit }
  $type = $typeMap[$kindKey]
  $all = [System.Windows.Automation.Condition]::TrueCondition
  $seen = 0
  foreach ($element in $document.FindAll($script:Scope::Descendants, $all)) {
    try {
      if (!(TestVisible $element) -or !$element.Current.IsEnabled) { continue }
      if ($element.Current.ControlType -ne $type) { continue }
      if ((SafeText $element.Current.Name 300)) { continue }
      $seen++
      if ($seen -eq $wanted) { return $element }
    } catch { continue }
  }
  return $null
}

function Restore-Foreground([int64]$handle) {
  if ($handle -le 0) { return $false }
  for ($attempt = 0; $attempt -lt 3; $attempt++) {
    try {
      if ([EdgeWin32]::GetForegroundWindow().ToInt64() -eq $handle) { return $true }
      $current = [EdgeWin32]::GetForegroundWindow()
      if ($current -eq [IntPtr]::Zero) { break }
      $foreignThread = [EdgeWin32]::GetWindowThreadProcessId($current, [IntPtr]::Zero)
      $ownThread = [EdgeWin32]::GetCurrentThreadId()
      if ($foreignThread -ne 0 -and $foreignThread -ne $ownThread) { [void][EdgeWin32]::AttachThreadInput($ownThread, $foreignThread, $true) }
      [void][EdgeWin32]::BringWindowToTop([IntPtr]$handle)
      [void][EdgeWin32]::SetForegroundWindow([IntPtr]$handle)
      if ($foreignThread -ne 0 -and $foreignThread -ne $ownThread) { [void][EdgeWin32]::AttachThreadInput($ownThread, $foreignThread, $false) }
      Start-Sleep -Milliseconds 150
      if ([EdgeWin32]::GetForegroundWindow().ToInt64() -eq $handle) { return $true }
    } catch { }
  }
  return $false
}

function InvokeChromeButton($window, [string[]]$names) {
  $all = [System.Windows.Automation.Condition]::TrueCondition
  $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $matches = @(
    foreach ($element in $window.FindAll($script:Scope::Descendants, $all)) {
      try {
        if ($element.Current.ControlType -ne $script:CT::Button) { continue }
        $label = NormalLabel $element.Current.Name
        if ($label -cnotin $names) { continue }
        $parent = $walker.GetParent($element)
        $inToolbar = $false
        $inPage = $false
        while ($parent -and $parent.Current.ControlType -ne $script:CT::Window) {
          if ($parent.Current.ControlType -eq $script:CT::Document) { $inPage = $true; break }
          if ($parent.Current.ControlType -eq $script:CT::ToolBar) { $inToolbar = $true }
          $parent = $walker.GetParent($parent)
        }
        if ($inPage -or !$inToolbar) { continue }
        $element
      } catch { continue }
    }
  )
  if ($matches.Count -ne 1) { throw 'HISTORY_NOT_UNIQUE' }
  if (!$matches[0].Current.IsEnabled) { throw 'HISTORY_UNAVAILABLE' }
  $invoke = $null
  if (!$matches[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) { throw 'HISTORY_UNAVAILABLE' }
  $invoke.Invoke()
}

function CleanTabTitle([string]$raw) {
  $title = $raw -replace ' - (内存使用率|Memory usage).*$', ''
  $title = $title -replace ' - (睡眠|休眠|Sleeping|Frozen).*$', ''
  return (NormalLabel $title)
}

function GetTabs($window) {
  $tabCondition = New-Object System.Windows.Automation.PropertyCondition($script:AE::ControlTypeProperty, $script:CT::TabItem)
  $all = @($window.FindAll($script:Scope::Descendants, $tabCondition) | Where-Object { TestVisible $_ })
  $result = [Collections.Generic.List[object]]::new()
  $index = 0
  foreach ($tab in $all) {
    $index++
    $selected = $false
    $selection = $null
    if ($tab.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selection)) { $selected = [bool]$selection.Current.IsSelected }
    $result.Add(@{ Element = $tab; Title = (CleanTabTitle $tab.Current.Name); Index = $index; Selected = $selected })
  }
  return @($result)
}

function SelectTab($window, [string]$wanted) {
  $tabs = GetTabs $window
  if ($tabs.Count -eq 0) { throw 'TAB_NOT_FOUND' }
  $target = $null
  if ($wanted -cmatch '^标签\s*#?\s*([1-9][0-9]{0,2})$') {
    $index = [int]$Matches[1]
    $target = @($tabs | Where-Object { $_.Index -eq $index })[0]
  }
  if (!$target) {
    $exact = @($tabs | Where-Object { $_.Title -ceq $wanted })
    if ($exact.Count -eq 1) { $target = $exact[0] }
  }
  if (!$target) {
    $partial = @($tabs | Where-Object { $_.Title -like ($wanted + '*') })
    if ($partial.Count -eq 1) { $target = $partial[0] }
  }
  if (!$target) { throw 'TAB_NOT_UNIQUE' }
  $selection = $null
  if (!$target.Element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selection)) { throw 'TAB_NOT_SELECTABLE' }
  $selection.Select()
  return $target.Title
}

function Get-RowNumber([string]$className) {
  if ($className -match '(?:^|\s)row-(\d+)(?:\s|$)') { return [int]$Matches[1] }
  return -1
}

function Get-RowLabel($cell) {
  $names = [Collections.Generic.List[string]]::new()
  $element = $cell.Element
  $textName = NormalLabel $element.Current.Name
  if ($textName) { $names.Add($textName) }
  try {
    $all = [System.Windows.Automation.Condition]::TrueCondition
    foreach ($child in $element.FindAll($script:Scope::Descendants, $all)) {
      $childName = NormalLabel $child.Current.Name
      if ($childName) { $names.Add($childName) }
      if ($names.Count -ge 40) { break }
    }
  } catch { }
  return ($names -join " ")
}
function Get-TableRows($document) {
  $all = [System.Windows.Automation.Condition]::TrueCondition
  $order = [Collections.Generic.List[object]]::new()
  $byId = @{}
  foreach ($element in $document.FindAll($script:Scope::Descendants, $all)) {
    try {
      $className = [string]$element.Current.ClassName
      if ($className -notmatch "(?:^|\s)row-\d+(?:\s|$)") { continue }
      if ($className -notmatch "row-id-([0-9a-fA-F-]{8,})") { continue }
      $rowId = $Matches[1]
      $rect = $element.Current.BoundingRectangle
      if ($rect.Width -le 0 -or $rect.Height -le 0) { continue }
      if ($rect.Height -lt 8 -or $rect.Height -gt 140) { continue }
      if ($rect.Width -lt 20) { continue }
      if (!$byId.ContainsKey($rowId)) {
        $entry = @{ RowId = $rowId; Top = [int]$rect.Top; Cells = [Collections.Generic.List[object]]::new() }
        $byId[$rowId] = $entry
        $order.Add($entry)
      }
      $byId[$rowId].Cells.Add(@{ Element = $element; Top = [int]$rect.Top; Left = [int]$rect.Left; Name = (NormalLabel $element.Current.Name) })
    } catch { continue }
  }
  if ($order.Count -eq 0) { return @() }
  foreach ($row in $order) { $row.Cells = @($row.Cells | Sort-Object Left) }
  return @($order)
}
function Test-RecordOpened($document) {
  $all = [System.Windows.Automation.Condition]::TrueCondition
  try {
    foreach ($element in $document.FindAll($script:Scope::Descendants, $all)) {
      $name = NormalLabel $element.Current.Name
      if ($name -ceq "暂无讨论" -or $name -ceq "日志") {
        if (TestVisible $element) { return $true }
      }
    }
  } catch { }
  return $false
}

function Invoke-ByName($document, [string]$name) {
  $all = [System.Windows.Automation.Condition]::TrueCondition
  foreach ($element in $document.FindAll($script:Scope::Descendants, $all)) {
    try {
      if ((NormalLabel $element.Current.Name) -cne $name) { continue }
      if (!(TestVisible $element) -or !$element.Current.IsEnabled) { continue }
      $invoke = $null
      if ($element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) { $invoke.Invoke(); return $true }
    } catch { continue }
  }
  return $false
}

function Close-RecordPanel($document) {
  for ($attempt = 0; $attempt -lt 3; $attempt++) {
    if (!(Test-RecordOpened $document)) { return $true }
    if (Invoke-ByName $document "Close") { Start-Sleep -Milliseconds 1000; continue }
    if (Invoke-ByName $document "取消") { Start-Sleep -Milliseconds 1000; continue }
    break
  }
  return (-not (Test-RecordOpened $document))
}

function Test-RowOpened($document, [string]$token) {
  if (!$token) { return $false }
  $all = [System.Windows.Automation.Condition]::TrueCondition
  $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
  foreach ($element in $document.FindAll($script:Scope::Descendants, $all)) {
    try {
      if (!(TestVisible $element)) { continue }
      $name = NormalLabel $element.Current.Name
      if (!$name -or -not $name.StartsWith($token)) { continue }
      $parent = $walker.GetParent($element)
      $inGrid = $false
      $depth = 0
      while ($parent -and $depth -lt 10) {
        if ($parent.Current.ControlType -eq $script:CT::Window -or $parent.Current.ControlType -eq $script:CT::Document) { break }
        if (([string]$parent.Current.ClassName) -match "(?:^|\s)row-\d+") { $inGrid = $true; break }
        $parent = $walker.GetParent($parent)
        $depth++
      }
      if ($inGrid) { continue }
      return $true
    } catch { continue }
  }
  return $false
}

function ScrollGridToTop($document) {
  $all = [System.Windows.Automation.Condition]::TrueCondition
  $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
  foreach ($element in $document.FindAll($script:Scope::Descendants, $all)) {
    try {
      if (([string]$element.Current.ClassName) -notmatch "(?:^|\s)row-\d+(?:\s|$)") { continue }
      $parent = $walker.GetParent($element)
      $depth = 0
      while ($parent -and $depth -lt 12) {
        if ($parent.Current.ControlType -eq $script:CT::Window -or $parent.Current.ControlType -eq $script:CT::Document) { break }
        $scroll = $null
        if ($parent.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern, [ref]$scroll) -and $scroll.Current.VerticallyScrollable) {
          $scroll.SetScrollPercent([System.Windows.Automation.ScrollPattern]::NoScroll, 0)
          Start-Sleep -Milliseconds 500
          return $true
        }
        $parent = $walker.GetParent($parent)
        $depth++
      }
    } catch { continue }
  }
  return $false
}

function Click-TableRow($document, [string]$rowIndex, [string]$matchText) {
  $rows = Get-TableRows $document
  if ($rows.Count -eq 0) { throw "ROW_NOT_FOUND" }
  $chosen = $null
  if ($rowIndex -and $rowIndex -match "^[1-9][0-9]{0,3}$") {
    $wanted = [int]$rowIndex
    if ($wanted -gt $rows.Count) { throw "ROW_NOT_FOUND" }
    $chosen = $rows[$wanted - 1]
  } elseif ($matchText) {
    foreach ($row in $rows) {
      foreach ($cell in $row.Cells) {
        if ((Get-RowLabel $cell) -like ("*" + $matchText + "*")) { $chosen = $row; break }
      }
      if ($chosen) { break }
    }
    if (!$chosen) { throw "ROW_NOT_FOUND" }
  } else {
    throw "INVALID_ARGUMENT"
  }

  $primary = $null
  $dataCell = $null
  foreach ($cell in $chosen.Cells) {
    $className = [string]$cell.Element.Current.ClassName
    if ($className -match "(?:^|\s)col-1(?:\s|$)") { $primary = $cell.Element; break }
    if ($className -match "(?i)rowHead") { continue }
    if (!$dataCell) { $dataCell = $cell.Element }
  }
  $target = if ($primary) { $primary } elseif ($dataCell) { $dataCell } else { $chosen.Cells[0].Element }
  if (!$target) { throw "ROW_NOT_CLICKABLE" }

  $label = NormalLabel $target.Current.Name
  $token = ($label -split " ")[0]
  if (!$token) { throw "ROW_NOT_CLICKABLE" }

  if (!(Close-RecordPanel $document)) { throw "PANEL_NOT_CLOSED" }

  $invoke = $null
  if (!$target.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) { throw "ROW_NOT_CLICKABLE" }
  try { $invoke.Invoke() } catch { throw "ROW_NOT_CLICKABLE" }
  Start-Sleep -Milliseconds 1700

  if (!(Test-RecordOpened $document)) { throw "ROW_NOT_CLICKABLE" }
  if (!(Test-RowOpened $document $token)) { throw "ROW_MISMATCH" }
  return $chosen.Top
}
function ScrollDocument($document, [string]$direction) {
  $target = $null
  $direct = $null
  if ($document.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern, [ref]$direct) -and $direct.Current.VerticallyScrollable) { $target = $direct }
  if (!$target) {
    $all = [System.Windows.Automation.Condition]::TrueCondition
    foreach ($element in $document.FindAll($script:Scope::Descendants, $all)) {
      try {
        if (!(TestVisible $element)) { continue }
        $candidate = $null
        if ($element.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern, [ref]$candidate) -and $candidate.Current.VerticallyScrollable) { $target = $candidate; break }
      } catch { continue }
    }
  }
  if (!$target) { throw 'SCROLL_UNSUPPORTED' }

  $before = -1
  try { $before = $target.Current.VerticalScrollPercent } catch { $before = -1 }
  $amount = [System.Windows.Automation.ScrollAmount]
  try {
    switch ($direction) {
      'top' { $target.SetScrollPercent([System.Windows.Automation.ScrollPattern]::NoScroll, 0) }
      'bottom' { $target.SetScrollPercent([System.Windows.Automation.ScrollPattern]::NoScroll, 100) }
      'up' { $target.Scroll($amount::NoAmount, $amount::SmallDecrement) }
      'down' { $target.Scroll($amount::NoAmount, $amount::SmallIncrement) }
      'pageup' { $target.Scroll($amount::NoAmount, $amount::LargeDecrement) }
      'pagedown' { $target.Scroll($amount::NoAmount, $amount::LargeIncrement) }
      default { throw 'INVALID_ARGUMENT' }
    }
  } catch { throw 'SCROLL_UNSUPPORTED' }
}

function FindControl($document, [string]$label) {
  $all = [System.Windows.Automation.Condition]::TrueCondition
  $preferred = [Collections.Generic.List[object]]::new()
  $fallback = [Collections.Generic.List[object]]::new()
  foreach ($element in $document.FindAll($script:Scope::Descendants, $all)) {
    try {
      if (!(TestVisible $element) -or !$element.Current.IsEnabled) { continue }
      if ((NormalLabel $element.Current.Name) -cne $label) { continue }
      $type = $element.Current.ControlType
      $probe = $null
      $actionable = $false
      if ($element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$probe)) { $actionable = $true }
      elseif ($element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$probe)) { $actionable = $true }
      elseif ($element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$probe)) { $actionable = $true }
      if (!$actionable) { continue }
      if ($type -in @($script:CT::Hyperlink, $script:CT::Button, $script:CT::TabItem, $script:CT::CheckBox)) { $preferred.Add($element) }
      else { $fallback.Add($element) }
    } catch { continue }
  }
  $final = if ($preferred.Count -gt 0) { @($preferred) } else { @($fallback) }
  if ($final.Count -ne 1) { throw 'CONTROL_NOT_UNIQUE' }
  return $final[0]
}

function InvokeControl($element) {
  $pattern = $null
  if ($element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { $pattern.Invoke(); return }
  if ($element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) { $pattern.Select(); return }
  if ($element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) { $pattern.Toggle(); return }
  throw 'CONTROL_NOT_CLICKABLE'
}

function FindEdit($document, [string]$label) {
  $editCondition = New-Object System.Windows.Automation.PropertyCondition($script:AE::ControlTypeProperty, $script:CT::Edit)
  $spinCondition = New-Object System.Windows.Automation.PropertyCondition($script:AE::ControlTypeProperty, $script:CT::Spinner)
  $fieldFilter = [System.Windows.Automation.OrCondition]::new($editCondition, $spinCondition)
  $walk = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $matches = @(
    foreach ($edit in $document.FindAll($script:Scope::Descendants, $fieldFilter)) {
      if ($edit.Current.IsOffscreen -or !$edit.Current.IsEnabled -or $edit.Current.IsPassword) { continue }
      if ((NormalLabel $edit.Current.Name) -ceq $label) { $edit; continue }
      $parent = $walk.GetParent($edit)
      $depth = 0
      while ($parent -and $depth -lt 4) {
        if ((NormalLabel $parent.Current.Name) -match ('^' + [Regex]::Escape($label) + '[：:]?')) { $edit; break }
        $parent = $walk.GetParent($parent)
        $depth++
      }
    }
  )
  if ($matches.Count -ne 1) { throw 'FIELD_NOT_UNIQUE' }
  return $matches[0]
}

try {
  if ($Action -notin @('Open', 'Read', 'Click', 'Fill', 'Window', 'Scroll', 'Tabs', 'SelectTab', 'Back', 'Forward', 'ClickRow', 'RowUrl')) { throw 'INVALID_ARGUMENT' }

  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
  $script:AE = [System.Windows.Automation.AutomationElement]
  $script:CT = [System.Windows.Automation.ControlType]
  $script:Scope = [System.Windows.Automation.TreeScope]

  $expectedOrigin = ''
  $requested = $null
  $wantedLabel = $null
  $wantedText = $null

  if ($Action -eq 'Open') {
    $requested = HttpsUri (Decode $Target 2048)
    if (!$requested) { throw 'INVALID_ARGUMENT' }
    $expectedOrigin = OriginOf $requested
  } else {
    $originUri = HttpsUri $Origin
    if (!$originUri -or $Origin -cne (OriginOf $originUri)) { throw 'INVALID_ARGUMENT' }
    $expectedOrigin = $Origin
    if ($Action -eq 'Click') { $wantedLabel = Decode $Label 160 }
    if ($Action -eq 'SelectTab') { $wantedLabel = Decode $Label 200 }
    if ($Action -eq 'ClickRow' -and $Label) { $wantedLabel = Decode $Label 200 }
    if ($Action -eq 'RowUrl' -and $Label) { $wantedLabel = Decode $Label 200 }
    if ($Action -eq 'Fill') { $wantedLabel = Decode $Label 160; $wantedText = Decode $Text 2000 }
  }

  if ($Action -eq 'Open') {
    $edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'
    if (!(Test-Path -LiteralPath $edge -PathType Leaf)) { throw 'EDGE_MISSING' }
    $before = @(GetEdgeWindows | ForEach-Object { $_.Current.NativeWindowHandle })
    Start-Process -FilePath $edge -ArgumentList @('--new-window', $requested.AbsoluteUri) -WindowStyle Normal
    $deadline = (Get-Date).AddSeconds(15)
    $window = $null
    do {
      Start-Sleep -Milliseconds 300
      $new = @(GetEdgeWindows | Where-Object { $_.Current.NativeWindowHandle -notin $before })
      if ($new.Count -gt 1) { throw 'AMBIGUOUS_WINDOW' }
      if ($new.Count -eq 1) {
        $address = GetAddress $new[0]
        if ($address -and $address -notmatch '^[a-z][a-z0-9+.-]*://') { $address = 'https://' + $address }
        $uri = HttpsUri $address
        if ($uri -and $uri.AbsoluteUri -ceq $requested.AbsoluteUri) { $window = $new[0]; break }
      }
    } while ((Get-Date) -lt $deadline)
    if (!$window) { throw 'WINDOW_NOT_CONFIRMED' }
  } else {
    [long]$handle = 0
    [long]$procId = 0
    if (![long]::TryParse($WindowId, [ref]$handle) -or ![long]::TryParse($ProcessId, [ref]$procId) -or $handle -le 0 -or $procId -le 0) { throw 'INVALID_ARGUMENT' }
    try { $window = $script:AE::FromHandle([IntPtr]$handle) } catch { throw 'WINDOW_GONE' }
    $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
    if (!$window -or $window.Current.NativeWindowHandle -ne $handle -or $window.Current.ProcessId -ne $procId -or !$proc -or $proc.ProcessName -ne 'msedge') { throw 'WINDOW_GONE' }
  }

  if (!('EdgeRect' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public struct EdgeRect { public int Left, Top, Right, Bottom; }
public struct EdgeMonitorInfo { public int cbSize; public EdgeRect rcMonitor; public EdgeRect rcWork; public uint dwFlags; }
public class EdgeWin32 {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out EdgeRect r);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr monitor, ref EdgeMonitorInfo info);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int command);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint attach, uint attachTo, bool set);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
}
'@
  }
  $rect = New-Object EdgeRect
  $script:MidX = 400
  $script:MidY = 400
  if ([EdgeWin32]::GetWindowRect([IntPtr]$window.Current.NativeWindowHandle, [ref]$rect)) {
    $script:MidX = [int](($rect.Left + $rect.Right) / 2)
    $script:MidY = [int]($rect.Top + (($rect.Bottom - $rect.Top) * 0.45))
  }

  if ($Action -eq 'Window') {
    $handleValue = [IntPtr]$window.Current.NativeWindowHandle
    $noActivateNoZ = 0x0010 -bor 0x0004
    if ($Size -ceq 'max') {
      $monitor = [EdgeWin32]::MonitorFromWindow($handleValue, 2)
      $info = New-Object EdgeMonitorInfo
      $info.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($info)
      if (![EdgeWin32]::GetMonitorInfo($monitor, [ref]$info)) { throw 'WINDOW_MOVE_FAILED' }
      $width = $info.rcWork.Right - $info.rcWork.Left
      $height = $info.rcWork.Bottom - $info.rcWork.Top
      if (![EdgeWin32]::SetWindowPos($handleValue, [IntPtr]::Zero, $info.rcWork.Left, $info.rcWork.Top, $width, $height, $noActivateNoZ)) { throw 'WINDOW_MOVE_FAILED' }
    }
    elseif ($Size -ceq 'restore') {
      if (![EdgeWin32]::SetWindowPos($handleValue, [IntPtr]::Zero, 60, 60, 1280, 800, $noActivateNoZ)) { throw 'WINDOW_MOVE_FAILED' }
    }
    else {
      if ($Size -cnotmatch '^([1-9][0-9]{2,3})x([1-9][0-9]{2,3})$') { throw 'INVALID_ARGUMENT' }
      $width = [int]$Matches[1]
      $height = [int]$Matches[2]
      if ($width -lt 400 -or $height -lt 300 -or $width -gt 4000 -or $height -gt 3000) { throw 'INVALID_ARGUMENT' }
      if (![EdgeWin32]::SetWindowPos($handleValue, [IntPtr]::Zero, $rect.Left, $rect.Top, $width, $height, $noActivateNoZ)) { throw 'WINDOW_MOVE_FAILED' }
    }

    Start-Sleep -Milliseconds 500
    $rect = New-Object EdgeRect
    if ([EdgeWin32]::GetWindowRect($window.Current.NativeWindowHandle, [ref]$rect)) {
      $script:MidX = [int](($rect.Left + $rect.Right) / 2)
      $script:MidY = [int]($rect.Top + (($rect.Bottom - $rect.Top) * 0.45))
    }
  }

  if ($Action -eq 'Tabs') {
    $tabList = GetTabs $window
    $tabItems = @(foreach ($tab in $tabList) { @{ label = $tab.Title; kind = 'tab'; value = $(if ($tab.Selected) { '当前标签' } else { '' }) } })
    $page = WaitPage $window 6
    if (!$page) { throw 'TARGET_NOT_CONFIRMED' }
    @{
      status = 'ok'
      windowId = $window.Current.NativeWindowHandle
      processId = $window.Current.ProcessId
      origin = (OriginOf $page.Uri)
      path = $page.Uri.AbsolutePath
      title = (SafeText $page.Document.Current.Name)
      items = $tabItems
    } | ConvertTo-Json -Depth 4 -Compress
    return
  }

  if ($Action -eq 'SelectTab') {
    [void](SelectTab $window $wantedLabel)
    Start-Sleep -Milliseconds 900
    $page = WaitPage $window 10
    if (!$page) { throw 'TARGET_NOT_CONFIRMED' }
  }

  if ($Action -eq 'Back' -or $Action -eq 'Forward') {
    if ($Action -eq 'Back') { InvokeChromeButton $window @('返回', 'Back') } else { InvokeChromeButton $window @('前进', 'Forward') }
    Start-Sleep -Milliseconds 1200
    $page = WaitPage $window 12
    if (!$page) { throw 'TARGET_NOT_CONFIRMED' }
  }

  $script:ForegroundBeforeAction = 0
  try { $script:ForegroundBeforeAction = [EdgeWin32]::GetForegroundWindow().ToInt64() } catch { $script:ForegroundBeforeAction = 0 }

  $page = WaitPage $window
  if (!$page) { throw 'TARGET_NOT_CONFIRMED' }

  if ($Action -eq 'Click') {
    $deadline = (Get-Date).AddSeconds(6)
    $control = $null
    do {
      try { $control = FindControl $page.Document $wantedLabel } catch { $control = $null }
      if (!$control) { $control = ResolveUnnamed $page.Document $wantedLabel }
      if (!$control) {
        EnableAccessibility $window
        Start-Sleep -Milliseconds 400
        $retryPage = GetPage $window
        if ($retryPage) { $page = $retryPage }
      }
    } while (!$control -and (Get-Date) -lt $deadline)
    if (!$control) { throw 'CONTROL_NOT_UNIQUE' }
    InvokeControl $control
    Start-Sleep -Milliseconds 800
    $page = WaitPage $window 8
    if (!$page) { throw 'TARGET_CHANGED_AFTER_CLICK' }
  }
  if ($Action -eq 'RowUrl') {
    [void](ScrollGridToTop $page.Document)
    $rows = Get-TableRows $page.Document
    if ($rows.Count -eq 0) { throw 'ROW_NOT_FOUND' }
    $chosen = $null
    if ($Row -and $Row -match '^[1-9][0-9]{0,3}$') {
      $wantedIndex = [int]$Row
      if ($wantedIndex -gt $rows.Count) { throw 'ROW_NOT_FOUND' }
      $chosen = $rows[$wantedIndex - 1]
    } elseif ($wantedLabel) {
      foreach ($candidate in $rows) {
        foreach ($cell in $candidate.Cells) {
          if ((Get-RowLabel $cell) -like ("*" + $wantedLabel + "*")) { $chosen = $candidate; break }
        }
        if ($chosen) { break }
      }
      if (!$chosen) { throw 'ROW_NOT_FOUND' }
    } else { throw 'INVALID_ARGUMENT' }

    $rowId = $null
    foreach ($cell in $chosen.Cells) {
      if (([string]$cell.Element.Current.ClassName) -match 'row-id-([0-9a-fA-F-]{8,})') { $rowId = $Matches[1]; break }
    }
    if (!$rowId) { throw 'ROW_ID_NOT_FOUND' }

    $rowLabel = ''
    foreach ($cell in $chosen.Cells) {
      if (([string]$cell.Element.Current.ClassName) -match '(?:^|\s)col-1(?:\s|$)') { $rowLabel = Get-RowLabel $cell; break }
    }

    $recordBase = $page.Uri.GetLeftPart([UriPartial]::Path)
    $recordBase = ($recordBase -replace '/row/[^/]+$', '')
    $recordBase = $recordBase.TrimEnd('/')
    @{
      status = 'ok'
      windowId = $window.Current.NativeWindowHandle
      processId = $window.Current.ProcessId
      origin = (OriginOf $page.Uri)
      path = $page.Uri.AbsolutePath
      title = (SafeText $page.Document.Current.Name)
      items = @()
      rowIndex = ([array]::IndexOf($rows, $chosen) + 1)
      rowId = $rowId
      recordUrl = ($recordBase + '/row/' + $rowId)
      rowLabel = (SafeText $rowLabel 160)
    } | ConvertTo-Json -Depth 4 -Compress
    return
  }

  if ($Action -eq 'ClickRow') {
    $rowArg = $Row
    $textArg = $wantedLabel
    [void](Click-TableRow $page.Document $rowArg $textArg)
    Start-Sleep -Milliseconds 1200
    $page = WaitPage $window 10
    if (!$page) { throw 'TARGET_CHANGED_AFTER_CLICK' }
  }

  if ($Action -eq 'Scroll') {
    ScrollDocument $page.Document $Size
    Start-Sleep -Milliseconds 600
    $page = WaitPage $window 6
    if (!$page) { throw 'TARGET_CHANGED_AFTER_CLICK' }
  }

  if ($Action -eq 'Fill') {
    $edit = $null
    try { $edit = FindEdit $page.Document $wantedLabel } catch { $edit = $null }
    if (!$edit) { $edit = ResolveUnnamed $page.Document $wantedLabel }
    if (!$edit) { throw 'FIELD_NOT_UNIQUE' }
    $pattern = $null
    if ($edit.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
      if ($pattern.Current.IsReadOnly) { throw 'FIELD_NOT_EDITABLE' }
      $pattern.SetValue($wantedText)
    } else {
      $range = $null
      if (!$edit.TryGetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern, [ref]$range)) { throw 'FIELD_NOT_EDITABLE' }
      if ($range.Current.IsReadOnly) { throw 'FIELD_NOT_EDITABLE' }
      [double]$numeric = 0
      if (![double]::TryParse($wantedText, [ref]$numeric)) { throw 'FIELD_NOT_EDITABLE' }
      $range.SetValue($numeric)
    }
    Start-Sleep -Milliseconds 250
    $confirmed = $false
    for ($attempt = 0; $attempt -lt 6; $attempt++) {
      $recheck = WaitPage $window 2
      if (!$recheck) { break }
      $recheckEdit = $null
      try { $recheckEdit = FindEdit $recheck.Document $wantedLabel } catch { $recheckEdit = $null }
      if (!$recheckEdit) { $recheckEdit = ResolveUnnamed $recheck.Document $wantedLabel }
      if (!$recheckEdit) { break }
      $verify = $null
      if ($recheckEdit.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$verify)) {
        if ([string]$verify.Current.Value -ceq $wantedText) { $confirmed = $true; break }
      } else {
        $rangeVerify = $null
        if ($recheckEdit.TryGetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern, [ref]$rangeVerify)) {
          if ([string]$rangeVerify.Current.Value -ceq $wantedText) { $confirmed = $true; break }
        }
      }
      Start-Sleep -Milliseconds 250
    }
    if (!$confirmed) { throw 'FIELD_VALUE_NOT_CONFIRMED' }
  }

  if ($script:ForegroundBeforeAction -gt 0 -and $script:ForegroundBeforeAction -ne [int64]$window.Current.NativeWindowHandle) {
    [void](Restore-Foreground $script:ForegroundBeforeAction)
  }

  $items = GetItems $page.Document -WithFormValues
  $title = SafeText $page.Document.Current.Name
  @{
    status = 'ok'
    windowId = $window.Current.NativeWindowHandle
    processId = $window.Current.ProcessId
    origin = (OriginOf $page.Uri)
    path = $page.Uri.AbsolutePath
    title = $title
    items = $items
  } | ConvertTo-Json -Depth 4 -Compress
} catch {
  $code = $_.Exception.Message
  if ($code -cnotmatch '^(INVALID_ARGUMENT|EDGE_MISSING|AMBIGUOUS_WINDOW|WINDOW_NOT_CONFIRMED|WINDOW_GONE|TARGET_NOT_CONFIRMED|TARGET_CHANGED|TARGET_CHANGED_AFTER_CLICK|CONTROL_NOT_UNIQUE|CONTROL_NOT_CLICKABLE|FIELD_NOT_UNIQUE|FIELD_NOT_EDITABLE|FIELD_VALUE_NOT_CONFIRMED|WINDOW_MOVE_FAILED|SCROLL_UNSUPPORTED|TAB_NOT_FOUND|TAB_NOT_UNIQUE|TAB_NOT_SELECTABLE|HISTORY_NOT_UNIQUE|HISTORY_UNAVAILABLE|ROW_NOT_FOUND|ROW_NOT_CLICKABLE|PANEL_NOT_CLOSED|ROW_MISMATCH|ROW_ID_NOT_FOUND)$') { $code = 'UI_AUTOMATION_FAILED' }
  @{ status = $code; windowId = 0; processId = 0; origin = ''; path = ''; title = ''; items = @() } | ConvertTo-Json -Depth 4 -Compress
}
