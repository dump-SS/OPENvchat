Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class W6 {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
[W6]::SetProcessDPIAware() | Out-Null
$p = Get-Process dreamchat | Select-Object -First 1
$r = New-Object W6+RECT
[W6]::GetWindowRect($p.MainWindowHandle, [ref]$r) | Out-Null
Write-Output "rect: $($r.Left),$($r.Top) - $($r.Right),$($r.Bottom)"
$b = New-Object System.Drawing.Bitmap([System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Width, [System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Height)
$g = [System.Drawing.Graphics]::FromImage($b)
$g.CopyFromScreen(0, 0, 0, 0, $b.Size)
$tb1 = $b.GetPixel($r.Right - 300, $r.Top + 20)
$tb2 = $b.GetPixel($r.Right - 500, $r.Top + 20)
$ct = $b.GetPixel($r.Right - 300, $r.Top + 400)
Write-Output "titlebar1: $($tb1.R),$($tb1.G),$($tb1.B)"
Write-Output "titlebar2: $($tb2.R),$($tb2.G),$($tb2.B)"
Write-Output "chatright: $($ct.R),$($ct.G),$($ct.B)"
