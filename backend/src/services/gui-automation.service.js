'use strict';

const { exec } = require('node:child_process');
const { promisify } = require('node:util');

const execAsync = promisify(exec);

function runEncodedPs(script, timeout = 15000) {
  const full = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n${script}`;
  const encoded = Buffer.from(full, 'utf16le').toString('base64');
  return execAsync(`powershell -NoProfile -NonInteractive -STA -EncodedCommand ${encoded}`, {
    timeout,
    maxBuffer: 1024 * 1024 * 4
  });
}

class GuiAutomationService {
  async getScreenElements(maxElements = 45) {
    if (process.platform !== 'win32') {
      return { success: false, error: 'Automação GUI disponível apenas no Windows.' };
    }

    const limit = Math.min(Math.max(parseInt(maxElements, 10) || 45, 5), 100);
    const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class WinFocus {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
"@

[void][WinFocus]::SetProcessDPIAware()
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$cursor = [System.Windows.Forms.Cursor]::Position

$hwnd = [WinFocus]::GetForegroundWindow()
$sb = New-Object System.Text.StringBuilder 512
[void][WinFocus]::GetWindowText($hwnd, $sb, $sb.Capacity)
$windowTitle = $sb.ToString()
$wRect = New-Object WinFocus+RECT
[void][WinFocus]::GetWindowRect($hwnd, [ref]$wRect)

$elements = @()
try {
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if ($root -ne $null) {
    $cond = [System.Windows.Automation.Condition]::TrueCondition
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
    foreach ($el in $all) {
      if ($elements.Count -ge ${limit}) { break }
      try {
        $rect = $el.Current.BoundingRectangle
        if ($rect.Width -le 2 -or $rect.Height -le 2 -or [double]::IsInfinity($rect.X)) { continue }
        $ctrlType = $el.Current.ControlType.ProgrammaticName -replace '^ControlType\\.', ''
        if ($ctrlType -notin @('Button','Edit','CheckBox','RadioButton','MenuItem','TabItem','ComboBox','ListItem','Hyperlink','Document')) { continue }
        $name = ($el.Current.Name -replace '[\\r\\n]+', ' ').Trim()
        if (-not $name -and $ctrlType -notin @('Edit','Document')) { continue }
        $cx = [int][Math]::Round($rect.X + ($rect.Width / 2))
        $cy = [int][Math]::Round($rect.Y + ($rect.Height / 2))
        $elements += [PSCustomObject]@{
          type = $ctrlType
          name = $name
          x = $cx
          y = $cy
          enabled = $el.Current.IsEnabled
        }
      } catch {}
    }
  }
} catch {}

[PSCustomObject]@{
  success = $true
  screen_width = $bounds.Width
  screen_height = $bounds.Height
  cursor_x = $cursor.X
  cursor_y = $cursor.Y
  active_window = $windowTitle
  window_rect = [PSCustomObject]@{
    left = $wRect.Left
    top = $wRect.Top
    right = $wRect.Right
    bottom = $wRect.Bottom
    width = ($wRect.Right - $wRect.Left)
    height = ($wRect.Bottom - $wRect.Top)
  }
  elements = $elements
} | ConvertTo-Json -Depth 4 -Compress
`;

    try {
      const { stdout } = await runEncodedPs(script, 15000);
      return JSON.parse(stdout.trim() || '{}');
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  async mouseMove(x, y) {
    if (process.platform !== 'win32') return { success: false, error: 'Disponível apenas no Windows.' };
    const nx = Math.round(Number(x) || 0);
    const ny = Math.round(Number(y) || 0);
    const script = `
Add-Type @"
using System.Runtime.InteropServices;
public class WinMouse {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
}
"@
[void][WinMouse]::SetProcessDPIAware()
[void][WinMouse]::SetCursorPos(${nx}, ${ny})
"OK"
`;
    try {
      await runEncodedPs(script, 8000);
      return { success: true, x: nx, y: ny };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  async mouseClick({ x, y, button = 'left' } = {}) {
    if (process.platform !== 'win32') return { success: false, error: 'Disponível apenas no Windows.' };
    const hasCoords = x !== undefined && x !== null && y !== undefined && y !== null;
    const nx = hasCoords ? Math.round(Number(x)) : null;
    const ny = hasCoords ? Math.round(Number(y)) : null;
    const btn = ['left', 'right', 'double'].includes(button) ? button : 'left';

    const moveLine = hasCoords ? `[void][WinMouseClick]::SetCursorPos(${nx}, ${ny}); Start-Sleep -Milliseconds 60;` : '';
    let clickCode = '';
    if (btn === 'right') {
      clickCode = `[WinMouseClick]::mouse_event(0x0008,0,0,0,0); [WinMouseClick]::mouse_event(0x0010,0,0,0,0);`;
    } else if (btn === 'double') {
      clickCode = `[WinMouseClick]::mouse_event(0x0002,0,0,0,0); [WinMouseClick]::mouse_event(0x0004,0,0,0,0); Start-Sleep -Milliseconds 70; [WinMouseClick]::mouse_event(0x0002,0,0,0,0); [WinMouseClick]::mouse_event(0x0004,0,0,0,0);`;
    } else {
      clickCode = `[WinMouseClick]::mouse_event(0x0002,0,0,0,0); [WinMouseClick]::mouse_event(0x0004,0,0,0,0);`;
    }

    const script = `
Add-Type @"
using System.Runtime.InteropServices;
public class WinMouseClick {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, int dwExtraInfo);
}
"@
[void][WinMouseClick]::SetProcessDPIAware()
${moveLine}
${clickCode}
"OK"
`;
    try {
      await runEncodedPs(script, 8000);
      return { success: true, button: btn, x: nx, y: ny };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  async mouseDrag({ points, from_x, from_y, to_x, to_y } = {}) {
    if (process.platform !== 'win32') return { success: false, error: 'Disponível apenas no Windows.' };

    let pts = Array.isArray(points) ? points : [];
    if (pts.length === 0 && from_x !== undefined && from_y !== undefined && to_x !== undefined && to_y !== undefined) {
      pts = [{ x: from_x, y: from_y }, { x: to_x, y: to_y }];
    }

    const cleanPts = pts
      .filter(p => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
      .map(p => ({ x: Math.round(Number(p.x)), y: Math.round(Number(p.y)) }));

    if (cleanPts.length < 2) {
      return { success: false, error: 'mouse_drag requer pelo menos 2 pontos (x, y) válidos para arrastar/desenhar.' };
    }

    const ptsJson = JSON.stringify(cleanPts);
    const script = `
Add-Type @"
using System.Runtime.InteropServices;
public class WinMouseDrag {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, int dwExtraInfo);
}
"@
[void][WinMouseDrag]::SetProcessDPIAware()
$pts = '${ptsJson.replace(/'/g, "''")}' | ConvertFrom-Json
[void][WinMouseDrag]::SetCursorPos([int]$pts[0].x, [int]$pts[0].y)
Start-Sleep -Milliseconds 60
[WinMouseDrag]::mouse_event(0x0002, 0, 0, 0, 0)
Start-Sleep -Milliseconds 40
for ($i = 0; $i -lt ($pts.Count - 1); $i++) {
  $x1 = [double]$pts[$i].x
  $y1 = [double]$pts[$i].y
  $x2 = [double]$pts[$i + 1].x
  $y2 = [double]$pts[$i + 1].y
  $steps = 12
  for ($s = 1; $s -le $steps; $s++) {
    $t = $s / $steps
    $nx = [int][Math]::Round($x1 + ($x2 - $x1) * $t)
    $ny = [int][Math]::Round($y1 + ($y2 - $y1) * $t)
    [void][WinMouseDrag]::SetCursorPos($nx, $ny)
    Start-Sleep -Milliseconds 8
  }
}
Start-Sleep -Milliseconds 30
[WinMouseDrag]::mouse_event(0x0004, 0, 0, 0, 0)
"OK"
`;
    try {
      await runEncodedPs(script, 25000);
      return { success: true, points_count: cleanPts.length, start: cleanPts[0], end: cleanPts[cleanPts.length - 1] };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  async mouseScroll(delta = -3) {
    if (process.platform !== 'win32') return { success: false, error: 'Disponível apenas no Windows.' };
    const clicks = Math.round(Number(delta) || -3) * 120;
    const script = `
Add-Type @"
using System.Runtime.InteropServices;
public class WinScroll {
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, int dwExtraInfo);
}
"@
[WinScroll]::mouse_event(0x0800, 0, 0, ${clicks}, 0)
"OK"
`;
    try {
      await runEncodedPs(script, 8000);
      return { success: true, delta: Number(delta) || -3 };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  async typeText(text = '', pressEnter = false) {
    if (process.platform !== 'win32') return { success: false, error: 'Disponível apenas no Windows.' };
    const safeB64 = Buffer.from(String(text), 'utf8').toString('base64');
    const enterLine = pressEnter ? `[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')` : '';
    const script = `
Add-Type -AssemblyName System.Windows.Forms
$bytes = [System.Convert]::FromBase64String('${safeB64}')
$txt = [System.Text.Encoding]::UTF8.GetString($bytes)
[System.Windows.Forms.Clipboard]::SetText($txt)
Start-Sleep -Milliseconds 50
[System.Windows.Forms.SendKeys]::SendWait('^v')
Start-Sleep -Milliseconds 50
${enterLine}
"OK"
`;
    try {
      await runEncodedPs(script, 10000);
      return { success: true, length: String(text).length, press_enter: Boolean(pressEnter) };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  async pressHotkey(keys = []) {
    if (process.platform !== 'win32') return { success: false, error: 'Disponível apenas no Windows.' };
    const normalized = (Array.isArray(keys) ? keys : []).map(k => String(k).trim().toLowerCase()).filter(Boolean);
    if (normalized.length === 0) {
      return { success: false, error: 'Nenhuma tecla informada.' };
    }

    const vkMap = {
      ctrl: 0x11, control: 0x11,
      alt: 0x12, menu: 0x12,
      shift: 0x10,
      win: 0x5B, lwin: 0x5B,
      enter: 0x0D, return: 0x0D,
      tab: 0x09,
      esc: 0x1B, escape: 0x1B,
      space: 0x20,
      backspace: 0x08,
      del: 0x2E, delete: 0x2E,
      up: 0x26, down: 0x28, left: 0x25, right: 0x27,
      f1: 0x70, f2: 0x71, f3: 0x72, f4: 0x73, f5: 0x74, f6: 0x75,
      f7: 0x76, f8: 0x77, f9: 0x78, f10: 0x79, f11: 0x7A, f12: 0x7B
    };

    const vks = [];
    for (const k of normalized) {
      if (vkMap[k] !== undefined) {
        vks.push(vkMap[k]);
      } else if (k.length === 1) {
        vks.push(k.toUpperCase().charCodeAt(0));
      } else {
        return { success: false, error: `Tecla não suportada: ${k}` };
      }
    }

    const downLines = vks.map(vk => `[WinKey]::keybd_event(${vk}, 0, 0, 0)`).join('\n');
    const upLines = [...vks].reverse().map(vk => `[WinKey]::keybd_event(${vk}, 0, 2, 0)`).join('\n');

    const script = `
Add-Type @"
using System.Runtime.InteropServices;
public class WinKey {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, int dwExtraInfo);
}
"@
${downLines}
Start-Sleep -Milliseconds 40
${upLines}
"OK"
`;
    try {
      await runEncodedPs(script, 8000);
      return { success: true, keys: normalized };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }
}

const guiAutomationService = new GuiAutomationService();

module.exports = { GuiAutomationService, guiAutomationService };
