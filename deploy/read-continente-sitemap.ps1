<#
Reads Continente's public sitemap - the list of every product address the
website publishes - and publishes the product numbers on GitHub, where the
server picks them up at night to look for new products.

Why from a personal computer: since 13 December 2026 Continente's website
refuses the rented server, so the server reads prices through Continente's
own AI connection instead, and that connection has no list of products. The
owner decided on 14 December 2026 that his own computers may read the
sitemap, the file Continente's robots.txt points programs to.

What it does, in order (about 7 requests to Continente, 1.5 s apart):
  1. reads robots.txt and stops if it no longer points to the sitemap or
     forbids it;
  2. reads the sitemap's index and each of its product files (4 in December
     2026, about 67,000 addresses);
  3. stops, publishing nothing, if any file fails or the list shrank by more
     than a tenth since the last one published (a broken read must never look
     like a smaller shop);
  4. writes one line per product - number and address - sorted by number,
     under a first line saying when it was read and the newest day Continente
     changed anything in it, and pushes it to GitHub. (The per-product date
     was dropped on 15 December 2026: it moves for tens of thousands of
     products a day, so every list would have re-sent most of its lines.)

It never opens a product page and never reads a price.

Run it by double-clicking "Read Continente sitemap.cmd" next to this file.
Needs: Windows PowerShell 5.1 (built in) and Git, signed in to GitHub (the
first push opens GitHub's sign-in page in the browser).
#>
param(
  # Read and check only; publish nothing.
  [switch]$NoPublish,
  # For tests only: another sitemap, repository or folder.
  [string]$Robots = 'https://www.continente.pt/robots.txt',
  [string]$Index  = 'https://www.continente.pt/sitemap_index.xml',
  [string]$Repo   = 'https://github.com/andrefcorreiagomes/grocery-price-tracker.git',
  [string]$Work   = (Join-Path $PSScriptRoot 'continente-sitemap-data')
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # the progress bar slows downloads tenfold in PowerShell 5.1
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Branch   = 'continente-sitemap'
$DataFile = 'continente-sitemap.tsv'
$Agent    = 'grocery-price-tracker/1.0 (contact: https://github.com/andrefcorreiagomes/grocery-price-tracker)'
$Pause    = 1500   # milliseconds between requests, the nightly's own pace

function Stop-Here([string]$why) {
  Write-Host ''
  Write-Host "STOPPED: $why" -ForegroundColor Red
  Write-Host 'Nothing was published.'
  exit 1
}

# Downloads go through curl.exe, built into Windows 10 and 11, with the same
# name for our program. PowerShell's own Invoke-WebRequest was refused (403)
# on 14 December 2026 where curl, from the same computer a minute later, was
# not.
if (-not (Test-Path "$env:SystemRoot\System32\curl.exe")) { Stop-Here 'curl.exe is missing (it comes with Windows 10 and 11).' }
$script:requests = 0
$tmp = [IO.Path]::GetTempFileName()
function Get-Text([string]$url) {
  if ($script:requests -gt 0) { Start-Sleep -Milliseconds $Pause }
  $script:requests++
  $code = & "$env:SystemRoot\System32\curl.exe" -s -S --compressed --max-time 120 -A $Agent -o $tmp -w '%{http_code}' $url
  if ($LASTEXITCODE -ne 0) { Stop-Here "could not read $url (curl error $LASTEXITCODE)" }
  if ($code -eq '403' -or $code -eq '474' -or $code -eq '429') {
    Stop-Here "Continente refused this computer ($code) at $url. Do not retry today."
  }
  if ($code -ne '200') { Stop-Here "$url answered $code" }
  return [IO.File]::ReadAllText($tmp, [Text.Encoding]::UTF8)
}

Write-Host "Reading Continente's sitemap - $(Get-Date -Format 'yyyy-MM-dd HH:mm')"

# 1. The rules first.
$rules = Get-Text $Robots
if ($rules -notmatch '(?im)^\s*Sitemap:\s*https://www\.continente\.pt/sitemap_index\.xml\s*$') {
  Stop-Here 'robots.txt no longer points to https://www.continente.pt/sitemap_index.xml - the rules changed; look at them before reading anything.'
}
if ($rules -match '(?im)^\s*Disallow:\s*/sitemap') {
  Stop-Here 'robots.txt now forbids the sitemap.'
}

# 2. The index, then each product file.
$indexXml = Get-Text $Index
$files = @([regex]::Matches($indexXml, '<loc>([^<]+)</loc>') | ForEach-Object { $_.Groups[1].Value } | Where-Object { $_ -like '*product*' })
if ($files.Count -eq 0) { Stop-Here 'the sitemap index lists no product files - its shape changed.' }

$entry = [regex]'<loc>(https://www\.continente\.pt/produto/[^<]+)</loc>(?:\s*<lastmod>([^<]*)</lastmod>)?'
$tail  = [regex]'-([^-/]+)\.html$'
$rows  = @{}
$noId  = 0
$days  = @{}
$perFile = @()
foreach ($f in $files) {
  $xml = Get-Text $f
  $n = 0
  foreach ($m in $entry.Matches($xml)) {
    $n++
    $url = $m.Groups[1].Value
    $t = $tail.Match($url)
    if (-not $t.Success) { $noId++; continue }
    $id = [Uri]::UnescapeDataString($t.Groups[1].Value)
    $rows[$id] = "$id`t$url"
    $day = $m.Groups[2].Value
    if ($day.Length -ge 10) { $day = $day.Substring(0, 10); $days[$day] = 1 + [int]$days[$day] }
  }
  $perFile += ('{0}:{1}' -f ($f -split '/')[-1], $n)
  Write-Host ("  {0}: {1:N0} addresses" -f ($f -split '/')[-1], $n)
  if ($n -eq 0) { Stop-Here "$f had no product addresses - a broken read." }
}
Remove-Item $tmp -ErrorAction SilentlyContinue
Write-Host ("  {0:N0} products in {1} files, {2} addresses with no number, {3} requests" -f $rows.Count, $files.Count, $noId, $script:requests)

# Numbers sort as numbers where they are numbers, so a day's changes stay
# together in the file and GitHub stores only them.
$sorted = $rows.Keys | Sort-Object { $v = 0L; if ([long]::TryParse($_, [ref]$v)) { $v } else { [long]::MaxValue } }, { $_ } | ForEach-Object { $rows[$_] }
$readAt = Get-Date -Format 'yyyy-MM-ddTHH:mm:sszzz'
$newest = ($days.Keys | Sort-Object | Select-Object -Last 1)
$changed = if ($newest) { $days[$newest] } else { 0 }
$header = "# Continente sitemap read ${readAt}: $($rows.Count) products in $($files.Count) files, $noId without a number; newest change $newest ($changed products that day). Columns: number, address.`n" +
          "#! read=$readAt files=$($perFile -join ',') noid=$noId newest-change=$newest changed-newest-day=$changed"
Write-Host ("  newest change Continente made: {0} ({1:N0} products that day)" -f $newest, $changed)

if ($NoPublish) {
  Write-Host ''
  Write-Host 'Read only (-NoPublish): nothing published.' -ForegroundColor Yellow
  exit 0
}

# 3. Publish: a separate branch of the project, so the code's history stays clean.
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Stop-Here 'Git is not installed on this computer (https://git-scm.com/download/win).' }
if (-not (Test-Path (Join-Path $Work '.git'))) {
  Write-Host "  first run: copying the '$Branch' branch into $Work"
  git clone --quiet --single-branch --branch $Branch $Repo $Work
  if ($LASTEXITCODE -ne 0) { Stop-Here "could not copy the '$Branch' branch from GitHub." }
}
Push-Location $Work
try {
  git pull --quiet --ff-only origin $Branch
  if ($LASTEXITCODE -ne 0) { Stop-Here 'could not bring the published list up to date from GitHub.' }

  $target = Join-Path $Work $DataFile
  $added = $rows.Count
  $gone = 0
  if (Test-Path $target) {
    $old = @{}
    foreach ($line in [IO.File]::ReadAllLines($target)) {
      if ($line.StartsWith('#') -or $line.Length -eq 0) { continue }
      $old[($line -split "`t")[0]] = 1
    }
    if ($old.Count -gt 0 -and $rows.Count -lt 0.9 * $old.Count) {
      Stop-Here ("the list shrank from {0:N0} to {1:N0} products since the last one published - more likely a broken read than a smaller shop." -f $old.Count, $rows.Count)
    }
    $added = @($rows.Keys | Where-Object { -not $old.ContainsKey($_) }).Count
    $gone = @($old.Keys | Where-Object { -not $rows.ContainsKey($_) }).Count
  }
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [IO.File]::WriteAllText($target, ($header + "`n" + ($sorted -join "`n") + "`n"), $utf8)

  git add $DataFile
  git -c user.name='Poupa Facil sitemap reader' -c user.email='andrefcorreiagomes@users.noreply.github.com' commit --quiet -m "Continente sitemap: $($rows.Count) products"
  git push --quiet origin $Branch
  if ($LASTEXITCODE -ne 0) { Stop-Here 'GitHub refused the push (signed in?).' }
} finally {
  Pop-Location
}
Write-Host ''
Write-Host ("Published: {0:N0} products, {1:N0} new and {2:N0} gone since the last list. The server reads them tonight." -f $rows.Count, $added, $gone) -ForegroundColor Green
