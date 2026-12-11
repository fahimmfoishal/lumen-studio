# LUMEN Studio - publish an update to GitHub (run through "Publish Update.bat")
$ErrorActionPreference = 'Continue'
$root  = Split-Path -Parent $PSScriptRoot
$panel = Join-Path $root 'LUMEN Studio'
Set-Location $root
$utf8 = New-Object System.Text.UTF8Encoding $false
function Say($t, $c = 'Gray') { Write-Host $t -ForegroundColor $c }
function Fail($t) { Say ''; Say "  X  $t" Red; Say ''; exit 1 }

Say ''
Say '  LUMEN Studio  -  Publish Update' Cyan
Say '  --------------------------------' DarkGray

# 1. Git must be installed
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Fail 'Git is not installed. Install it from https://git-scm.com/download/win (keep all defaults), then run this again.'
}

# 2. Where to publish (asked only the first time, saved in LUMEN Studio\update.json)
$updFile = Join-Path $panel 'update.json'
$upd = $null
if (Test-Path $updFile) { $upd = Get-Content $updFile -Raw | ConvertFrom-Json }
if (-not $upd -or -not $upd.repo) {
  Say ''
  Say '  First-time setup' Yellow
  $url = Read-Host '  Paste your GitHub repo link (example: https://github.com/yourname/lumen-studio)'
  $url = $url.Trim()
  if ($url -notmatch 'github\.com[/:]([^/\s]+)/([^/\s]+?)(\.git)?/?$') { Fail 'That does not look like a GitHub repo link.' }
  $upd = [pscustomobject]@{ repo = "$($Matches[1])/$($Matches[2])"; branch = 'main' }
  [IO.File]::WriteAllText($updFile, ($upd | ConvertTo-Json), $utf8)
}
$repo = $upd.repo
$branch = 'main'; if ($upd.branch) { $branch = $upd.branch }
$first = $false
if (-not (Test-Path (Join-Path $root '.git'))) {
  $first = $true
  git init -q
  git symbolic-ref HEAD "refs/heads/$branch"
}
$remotes = @(git remote)
if ($remotes -contains 'origin') { git remote set-url origin "https://github.com/$repo.git" }
else { git remote add origin "https://github.com/$repo.git" }
if (-not (git config user.name))  { git config user.name 'LUMEN Studio' }
if (-not (git config user.email)) { git config user.email 'lumen-studio@users.noreply.github.com' }

# keep sample videos out, and never change line endings (file checks depend on exact bytes)
$gi = Join-Path $root '.gitignore'
if (-not (Test-Path $gi)) { [IO.File]::WriteAllText($gi, "MATCH CUT/`nTEXT HIGHLIGHTER/`n*.mp4`n*.mov`nThumbs.db`n.DS_Store`n", $utf8) }
[IO.File]::WriteAllText((Join-Path $root '.gitattributes'), "* -text`n", $utf8)

# 3. Version + notes
$verFile = Join-Path $panel 'version.json'
$ver = $null
if (Test-Path $verFile) { $ver = Get-Content $verFile -Raw | ConvertFrom-Json }
if (-not $ver) { $ver = [pscustomobject]@{ version = '1.0.0'; history = @() } }
$p = ($ver.version -split '\.') + @('0','0','0')
$next = "$([int]$p[0]).$([int]$p[1]).$([int]$p[2] + 1)"
if ($first) { $next = $ver.version }
Say ''
Say "  Current version: v$($ver.version)" White
$in = Read-Host "  New version number [press Enter for v$next]"
if ($in) { $next = $in.Trim().TrimStart('v','V') }
$notes = Read-Host '  What changed? (one line - your friend sees this; Enter to skip)'
if (-not $notes) { $notes = 'Improvements and fixes' }
if ($first -and $ver.history -and $next -eq $ver.version -and $notes -eq 'Improvements and fixes') { $notes = $ver.history[0].text }

# 4. Fingerprint every file of the panel
Say ''
Say '  Checking files...' DarkGray
$files = [ordered]@{}
Get-ChildItem $panel -Recurse -File | Where-Object { $_.Name -ne 'version.json' } | Sort-Object FullName | ForEach-Object {
  $rel = $_.FullName.Substring($panel.Length + 1).Replace('\', '/')
  $files[$rel] = [ordered]@{ sha1 = (Get-FileHash $_.FullName -Algorithm SHA1).Hash.ToLower(); size = $_.Length }
}
$today = Get-Date -Format 'yyyy-MM-dd'
$hist = @([ordered]@{ version = $next; date = $today; text = $notes })
foreach ($h in @($ver.history)) { if ($h -and $h.version -ne $next -and $hist.Count -lt 30) { $hist += $h } }
$out = [ordered]@{ version = $next; date = $today; history = $hist; files = $files }
[IO.File]::WriteAllText($verFile, ($out | ConvertTo-Json -Depth 6), $utf8)

# 5. Push to GitHub
Say '  Uploading to GitHub (a sign-in window may open the first time)...' DarkGray
git add -A
git commit -q -m "LUMEN Studio v$next - $notes"
if ($first) { git push -u -f origin $branch } else { git push -u origin $branch }
if ($LASTEXITCODE -ne 0) {
  Fail 'Upload failed. Check your internet and GitHub sign-in, then run Publish Update.bat again.'
}

# 6. Update your own Premiere copy too
$dest = Join-Path $env:APPDATA 'Adobe\CEP\extensions\LUMEN Studio'
if (Test-Path $dest) {
  robocopy "$panel" "$dest" /E /NFL /NDL /NJH /NJS /NP | Out-Null
  Say '  Your own Premiere copy is updated too (reopen the panel).' DarkGray
}

Say ''
Say "  OK  Published v$next" Green
Say "      Everyone with LUMEN Studio gets the bell notification within 30 minutes" Green
Say "      (or right away with Bell > Check for updates)." Green
Say "      Share link: https://github.com/$repo" Cyan
Say ''
