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

  5. (from 16 December 2026, the owner's decision) reads, from the owner's
     private notes on GitHub, the list of Continente products the server holds
     with no barcode - the AI connection gives none - opens each one's page
     (at most 200, 1.5 s apart: about 8 minutes) and publishes the barcodes
     it carries beside the list, in continente-barcodes.tsv. The list of step
     4 is published before this starts, so closing the window here loses only
     this run's barcodes.

It never reads a price.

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
  [string]$Work   = (Join-Path $PSScriptRoot 'continente-sitemap-data'),
  # Where the server's list of wanted barcodes is published (the owner's private notes).
  [string]$Notes     = 'https://github.com/andrefcorreiagomes/poupa-facil-private.git',
  [string]$NotesWork = (Join-Path $PSScriptRoot 'continente-barcodes-source'),
  # For tests only: a local list instead of the server's.
  [string]$WantedFile = '',
  # Product pages read for barcodes per run, at most.
  [int]$MaxPages = 200
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # the progress bar slows downloads tenfold in PowerShell 5.1
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Branch   = 'continente-sitemap'
$DataFile = 'continente-sitemap.tsv'
$BarcodeFile = 'continente-barcodes.tsv'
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

# The barcode half (step 4 below). Returns a few words for the commit message
# and the last line, e.g. ", 5 barcodes".
function Read-Barcodes([string]$file) {
  # Git reports on its error stream even when all is well; in Windows
  # PowerShell 5.1 that would stop the script under 'Stop'. Here only.
  $ErrorActionPreference = 'Continue'
  Write-Host ''
  Write-Host 'Barcodes of new Continente products'
  # The list the server asks for: from a test file, or the private notes.
  $wantedText = $null
  if ($WantedFile) {
    $wantedText = [IO.File]::ReadAllText($WantedFile, [Text.Encoding]::UTF8)
  } else {
    if (-not (Test-Path (Join-Path $NotesWork '.git'))) {
      # Only the one file is ever downloaded: no files checked out, contents fetched on demand.
      git clone --quiet --depth 1 --filter=blob:none --no-checkout $Notes $NotesWork 2>$null
    }
    if (Test-Path (Join-Path $NotesWork '.git')) {
      git -C $NotesWork fetch --quiet --depth 1 origin main 2>$null
      $wantedText = (git -C $NotesWork show "FETCH_HEAD:continente-barcodes-wanted.tsv" 2>$null) -join "`n"
    }
    if (-not $wantedText) {
      Write-Host '  the server''s list could not be read (not published yet, or no access to the notes) - skipped' -ForegroundColor Yellow
      return ''
    }
  }
  # Already answered: a barcode found, or a page without one in the last 30 days.
  $known = @{}
  $cutoff = (Get-Date).AddDays(-30).ToString('yyyy-MM-dd')
  if (Test-Path $file) {
    foreach ($line in [IO.File]::ReadAllLines($file)) {
      if ($line.StartsWith('#') -or $line.Length -eq 0) { continue }
      $c = $line -split "`t"
      if ($c[1] -or ($c.Count -gt 2 -and $c[2] -ge $cutoff)) { $known[$c[0]] = 1 }
    }
  }
  $wanted = @()
  foreach ($line in ($wantedText -split "`r?`n")) {
    if ($line.StartsWith('#') -or $line.Length -eq 0) { continue }
    $c = $line -split "`t"
    if ($c.Count -lt 2 -or $known.ContainsKey($c[0])) { continue }
    if ($c[1] -notmatch '^https://www\.continente\.pt/produto/') { continue }   # only Continente's own product pages
    $wanted += ,@($c[0], $c[1])
  }
  if ($wanted.Count -eq 0) { Write-Host '  none wanted'; return '' }
  if ($wanted.Count -gt $MaxPages) { $wanted = $wanted[0..($MaxPages - 1)] }
  Write-Host ("  {0} product page(s) to read, {1:N1} s apart: about {2:N0} minute(s). Leave this window open." -f $wanted.Count, ($Pause / 1000), [Math]::Ceiling($wanted.Count * 2.4 / 60))

  $page = [IO.Path]::GetTempFileName()
  $found = 0; $none = 0; $skipped = 0; $lines = @()
  $done = 0; $failedInARow = 0
  $today = Get-Date -Format 'yyyy-MM-dd'
  foreach ($w in $wanted) {
    if ($done -gt 0 -and $done % 25 -eq 0) { Write-Host ("  {0} of {1} pages" -f $done, $wanted.Count) }
    $done++
    # Each failure can take a minute: with the connection down, 200 would take hours.
    if ($failedInARow -ge 5) {
      Write-Host '  5 pages in a row could not be reached - pages stopped.' -ForegroundColor Yellow
      break
    }
    Start-Sleep -Milliseconds $Pause
    $script:requests++
    $answer = & "$env:SystemRoot\System32\curl.exe" -s -S --compressed --max-time 60 -A $Agent -o $page -w '%{http_code} %{redirect_url}' $w[1]
    if ($LASTEXITCODE -ne 0) { $skipped++; $failedInARow++; continue }
    $failedInARow = 0
    $code, $moved = "$answer" -split ' ', 2
    # A product whose address changed answers 301 with its new one; followed
    # once, and only to the same product number (Continente's moves change the
    # words before the number, never the number).
    if (($code -eq '301' -or $code -eq '302') -and $moved -match ('-' + [regex]::Escape($w[0]) + '\.html$')) {
      Start-Sleep -Milliseconds $Pause
      $script:requests++
      $code = & "$env:SystemRoot\System32\curl.exe" -s -S --compressed --max-time 60 -A $Agent -o $page -w '%{http_code}' $moved
      if ($LASTEXITCODE -ne 0) { $skipped++; continue }
    }
    if ($code -eq '403' -or $code -eq '474' -or $code -eq '429') {
      Write-Host "  Continente refused this computer ($code) - pages stopped; do not retry today." -ForegroundColor Red
      break
    }
    if ($code -ne '200') { $skipped++; continue }   # moved or gone: asked again next time
    $html = [IO.File]::ReadAllText($page, [Text.Encoding]::UTF8)
    # The barcode rides on a nutrition-information address in the page, HTML-escaped
    # ("...?pid=4696048&amp;ean=8435250297955") - as the server's own page reader found it.
    $m = [regex]::Match($html, '[?&](?:amp;)?ean=(\d{8,14})')
    if ($m.Success) { $found++; $lines += "$($w[0])`t$($m.Groups[1].Value)`t$today" }
    else { $none++; $lines += "$($w[0])`t`t$today" }
  }
  Remove-Item $page -ErrorAction SilentlyContinue
  if ($lines.Count -gt 0) {
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    if (-not (Test-Path $file)) {
      [IO.File]::WriteAllText($file, "# Continente barcodes read from product pages by a home computer. Columns: number, barcode (empty: the page showed none), day.`n", $utf8)
    }
    [IO.File]::AppendAllText($file, (($lines -join "`n") + "`n"), $utf8)
  }
  Write-Host ("  {0} barcode(s) found, {1} page(s) without one, {2} not read" -f $found, $none, $skipped)
  return ", $found barcode(s)"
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
  # Published before the barcodes, which take minutes: a window closed during
  # them must not cost the server its list.
  $who = @('-c', 'user.name=Poupa Facil sitemap reader', '-c', 'user.email=andrefcorreiagomes@users.noreply.github.com')
  git @who commit --quiet -m "Continente sitemap: $($rows.Count) products"
  git push --quiet origin $Branch
  if ($LASTEXITCODE -ne 0) { Stop-Here 'GitHub refused the push (signed in?).' }
  Write-Host ''
  Write-Host ("  the list is published: {0:N0} products" -f $rows.Count)

  # 4. Barcodes (the owner's decision, 16 December 2026): the server lists the
  # Continente products it holds with no barcode - its AI connection gives none
  # - in the owner's private notes; this opens each one's page on continente.pt
  # as a browser would and takes the barcode the page carries. At most
  # $MaxPages pages, 1.5 s apart. Never a price. A refusal stops the pages, not
  # the sitemap list above.
  $barcodeNote = Read-Barcodes (Join-Path $Work $BarcodeFile)
  if (Test-Path (Join-Path $Work $BarcodeFile)) { git add $BarcodeFile }
  git diff --cached --quiet
  if ($LASTEXITCODE -ne 0) {
    git @who commit --quiet -m "Continente barcodes: $($barcodeNote.TrimStart(', '))"
    git push --quiet origin $Branch
    if ($LASTEXITCODE -ne 0) {
      Write-Host ''
      Write-Host 'The list was published, but GitHub refused the barcodes. The next run sends them.' -ForegroundColor Yellow
      exit 1
    }
  }
} finally {
  Pop-Location
}
Write-Host ''
Write-Host ("Published: {0:N0} products, {1:N0} new and {2:N0} gone since the last list{3}. The server reads them tonight." -f $rows.Count, $added, $gone, $barcodeNote) -ForegroundColor Green
