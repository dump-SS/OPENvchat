Add-Type -AssemblyName System.Drawing
$b = [System.Drawing.Bitmap]::FromFile('D:Projectsdreamchatappscriptslogo-src.png')
$pts = @{
  'bg-topleft'  = @(30, 30)
  'bg-topright' = @(970, 30)
  'bg-botleft'  = @(30, 970)
  'bg-botright' = @(970, 970)
  'bg-center'   = @(500, 500)
  'ring-top'    = @(762, 110)
  'ring-left'   = @(640, 240)
  'crescent'    = @(850, 320)
  'circle'      = @(762, 240)
}
foreach ($k in $pts.Keys) {
  $p = $pts[$k]
  $c = $b.GetPixel($p[0], $p[1])
  $hex = '#{0:X2}{1:X2}{2:X2}' -f $c.R, $c.G, $c.B
  Write-Output "$k = $hex"
}
