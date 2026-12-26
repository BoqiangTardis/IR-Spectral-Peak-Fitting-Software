# Run from PowerShell with an existing .venv. For a fresh checkout, first run
# py -3.13 -m venv .venv
# .\.venv\Scripts\python.exe -m pip install -r requirements.txt
[CmdletBinding()]
# -Share leaves out library.txt, the local folder of historical workbooks.
param([switch] $Trial, [switch] $Share)

$ErrorActionPreference = 'Stop'
$python = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
    throw 'Missing .venv. See the first lines of build.ps1 for setup commands.'
}

# Render the two curves in the index.html brand mark at native icon sizes.
function New-IRFitIcon {
    param([string] $Path)
    Add-Type -AssemblyName System.Drawing
    $sizes = @(16, 24, 32, 48, 64, 128, 256)
    $background = [Drawing.Drawing2D.GraphicsPath]::new()
    $background.AddArc(0, 0, 20, 20, 180, 90)
    $background.AddArc(16, 0, 20, 20, 270, 90)
    $background.AddArc(16, 16, 20, 20, 0, 90)
    $background.AddArc(0, 16, 20, 20, 90, 90)
    $background.CloseFigure()
    $fill = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#087f78'))
    $low = [Drawing.Pen]::new([Drawing.ColorTranslator]::FromHtml('#87e1cd'), 2.1)
    $high = [Drawing.Pen]::new([Drawing.Color]::White, 2.2)
    $high.StartCap = $high.EndCap = [Drawing.Drawing2D.LineCap]::Round
    $writer = [IO.BinaryWriter]::new([IO.File]::Create($Path))
    try {
        $writer.Write([uint16]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]$sizes.Count)
        $offset = 6 + 16 * $sizes.Count
        $images = [Collections.Generic.List[byte[]]]::new()
        foreach ($size in $sizes) {
            $bitmap = [Drawing.Bitmap]::new($size, $size)
            $graphics = [Drawing.Graphics]::FromImage($bitmap)
            $stream = [IO.MemoryStream]::new()
            try {
                $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
                $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::Half
                $graphics.ScaleTransform($size / 36.0, $size / 36.0)
                $graphics.FillPath($fill, $background)
                $graphics.DrawBezier($low, 5, 25, 8.333, 25, 10.667, 24, 12, 22)
                $graphics.DrawBezier($low, 12, 22, 13.333, 20, 16, 18, 20, 16)
                $graphics.DrawBezier($low, 20, 16, 23, 16, 24, 25, 31, 25)
                $graphics.DrawBezier($high, 5, 21, 11, 21, 11, 9, 15, 9)
                $graphics.DrawBezier($high, 15, 9, 19, 9, 20, 26, 24, 21)
                $graphics.DrawBezier($high, 24, 21, 28, 16, 27, 17, 31, 17)
                $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
                $images.Add($stream.ToArray())
                $writer.Write([byte]($size % 256))
                $writer.Write([byte]($size % 256))
                $writer.Write([uint16]0)
                $writer.Write([uint16]1)
                $writer.Write([uint16]32)
                $writer.Write([uint32]$stream.Length)
                $writer.Write([uint32]$offset)
                $offset += $stream.Length
            } finally {
                $stream.Dispose()
                $graphics.Dispose()
                $bitmap.Dispose()
            }
        }
        foreach ($image in $images) { $writer.Write($image) }
    } finally {
        $writer.Dispose()
        $background.Dispose()
        $fill.Dispose()
        $low.Dispose()
        $high.Dispose()
    }
}

Push-Location -LiteralPath $PSScriptRoot
try {
    $work = Join-Path $PSScriptRoot 'build'
    $output = Join-Path $PSScriptRoot 'dist\IRFit-2.1'
    if ($Share) { $output = Join-Path $work 'share' }
    $icon = Join-Path $work 'IRFit.ico'
    $notices = Join-Path $work 'THIRD_PARTY_NOTICES.txt'
    New-Item -ItemType Directory -Path $work, $output -Force | Out-Null
    New-IRFitIcon -Path $icon

    # Collect notices from the same Python installation and wheels that are frozen.
    @'
from importlib.metadata import distribution
from pathlib import Path
import sys

def read(path):
    return path.read_text(encoding="utf-8", errors="replace")

items = ["IRFit - Third-party notices", "Python " + sys.version.split()[0],
         read(Path(sys.base_prefix) / "LICENSE.txt"),
         "Lucide", read(Path("web/icons-LICENSE.txt"))]
for name in ("numpy", "scipy", "threadpoolctl", "openpyxl", "et-xmlfile", "defusedxml", "pyinstaller"):
    pkg = distribution(name)
    notices = [p for p in pkg.files or ()
               if any(s in p.name.lower() for s in ("licence", "license", "copying", "authors", "notice"))
               and p.suffix not in (".py", ".pyc")]
    if not notices:
        raise RuntimeError("Missing license file for " + name)
    items.append(name + " " + pkg.version)
    for entry in notices:
        items.extend([str(entry), read(pkg.locate_file(entry))])
Path(sys.argv[1]).write_text("\n\n".join(items), encoding="utf-8")
'@ | & $python - $notices
    if ($LASTEXITCODE -ne 0) { throw 'Could not collect dependency notices.' }

    # Do not collect the project directory, hidden files, or local measurements.
    $options = @(
        '-m', 'PyInstaller', '--name', 'IRFit', '--onefile', '--windowed', '--noupx',
        '--workpath', $work, '--specpath', $work, '--distpath', $output,
        '--log-level', 'WARN', '--icon', $icon, '--add-data', "$($notices):web"
    )
    $library = Join-Path $PSScriptRoot 'library.txt'
    if (-not $Share -and (Test-Path -LiteralPath $library)) { $options += @('--add-data', "$($library):.") }
    $assets = @('index.html', 'app.css', 'analysis.css', 'app.js', 'analysis.js',
                'plots.js', 'icons.js', 'icons-LICENSE.txt', 'compare.js', 'compare.css',
                'raw.js', 'raw.css', 'parameters.js', 'mapping.js', 'mapping.css')
    foreach ($asset in $assets) {
        $source = Join-Path $PSScriptRoot "web\$asset"
        if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
            if ($Trial) { Write-Warning "Trial build missing $asset"; continue }
            throw "Missing web asset $asset"
        }
        $options += @('--add-data', "$($source):web")
    }
    & $python @options 'app.py'
    if ($LASTEXITCODE -ne 0) { throw 'PyInstaller failed.' }
    Get-Item -LiteralPath (Join-Path $output 'IRFit.exe') | Select-Object FullName, Length
} finally {
    Pop-Location
}
