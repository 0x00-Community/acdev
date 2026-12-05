#Requires -Version 5.1
[CmdletBinding()]
param(
    [Alias('y')]
    [switch]$Yes,
    [string]$Version
)

function Install-Acde {
    [CmdletBinding()]
    param(
        [switch]$Yes,
        [string]$Version
    )

    Set-StrictMode -Version 3.0
    $ErrorActionPreference = 'Stop'
    $nodeMinimum = [version]'22.3'
    $installer = 'https://dl.0x00.community/agentcomputer/acdev/install.ps1'

    function Say([string]$line) { Write-Host "acde-install: $line" }
    function Fail([string]$line) { [Console]::Error.WriteLine("acde-install: $line") }
    function ByHand([string]$spec) {
        Fail "install Node.js $nodeMinimum or newer (winget install OpenJS.NodeJS.LTS, or the installer from https://nodejs.org), then run this again, or run npm install -g $spec"
    }

    if ($PSVersionTable.PSEdition -eq 'Core' -and -not $IsWindows) {
        Fail 'install.ps1 is for Windows; on macOS and Linux run: curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh'
        return 2
    }
    if ($Version -and $Version -notmatch '^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$') {
        Fail "-Version ${Version}: not a version such as 1.3.0"
        return 2
    }
    $spec = if ($Version) { "acde@$Version" } else { 'acde' }

    function Run([string]$exe, [string[]]$arguments) {
        $ErrorActionPreference = 'Continue'
        $said = & $exe @arguments 2>&1 | Out-String
        return [pscustomobject]@{ Code = $LASTEXITCODE; Said = $said.Trim() }
    }

    function Shown([string]$exe, [string[]]$arguments) {
        $ErrorActionPreference = 'Continue'
        & $exe @arguments 2>&1 | Out-Host
        return $LASTEXITCODE
    }

    function FirstLine([string]$text) {
        return ($text -split "`r?`n" | Select-Object -First 1)
    }

    function LastLines([string]$text) {
        return (($text -split "`r?`n" | Select-Object -Last 20) -join "`n")
    }

    function NodeVersion {
        if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) { return $null }
        if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return $null }
        if ((Run 'npm.cmd' @('--version')).Code -ne 0) { return $null }
        $node = Run 'node.exe' @('--version')
        if ($node.Code -ne 0 -or -not $node.Said) { return $null }
        return (FirstLine $node.Said).Trim().TrimStart('v')
    }

    function NewEnough([string]$found) {
        if (-not $found) { return $false }
        $parts = $found.Split('.')
        if ($parts.Count -lt 2) { return $false }
        $major = 0
        $minor = 0
        if (-not [int]::TryParse($parts[0], [ref]$major) -or -not [int]::TryParse($parts[1], [ref]$minor)) { return $false }
        return ([version]"$major.$minor") -ge $nodeMinimum
    }

    function RefreshPath {
        $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
        $user = [Environment]::GetEnvironmentVariable('Path', 'User')
        $env:Path = (@($machine, $user) | Where-Object { $_ }) -join ';'
    }

    function Terminal {
        return [Environment]::UserInteractive -and -not [Console]::IsInputRedirected -and -not [Console]::IsOutputRedirected
    }

    $originalPath = $env:Path
    $found = NodeVersion
    if (NewEnough $found) {
        Say "using Node.js $found and npm $(FirstLine (Run 'npm.cmd' @('--version')).Said)"
    } else {
        $why = if ($found) { "Node.js $found is older than $nodeMinimum" } else { 'npm (Node.js) is not installed' }
        if ($Yes) {
            Say "$why; installing it (-Yes)"
        } elseif (Terminal) {
            $answer = Read-Host "$why. Install Node.js $nodeMinimum or newer now? (Y/n)"
            if ($answer -and $answer.Trim() -notmatch '^(y|yes)$') {
                Say 'installed nothing'
                ByHand $spec
                return 1
            }
        } else {
            Fail "$why, and this is not a terminal to ask in: pass -Yes to install Node.js without asking"
            ByHand $spec
            return 1
        }
        if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) {
            Fail 'there is no winget here to install Node.js with: get the installer from https://nodejs.org, then run this again'
            return 1
        }
        Say 'installing Node.js with winget (winget install OpenJS.NodeJS.LTS)'
        $winget = Shown 'winget.exe' @('install', '--id', 'OpenJS.NodeJS.LTS', '--exact', '--silent', '--accept-package-agreements', '--accept-source-agreements')
        if ($winget -ne 0) {
            Fail "installing Node.js failed (winget exited with code $winget)"
            ByHand $spec
            return 1
        }
        RefreshPath
        $found = NodeVersion
        if (-not (NewEnough $found)) {
            Fail "installing Node.js did not give a working npm with Node.js $nodeMinimum or newer"
            ByHand $spec
            return 1
        }
        Say "installed Node.js $found; new terminals find it, this one may not"
    }

    Say "installing acde (npm install -g $spec)"
    $npm = Run 'npm.cmd' @('install', '-g', $spec)
    if ($npm.Code -eq 0) {
        $bin = (FirstLine (Run 'npm.cmd' @('prefix', '-g')).Said).Trim()
    } elseif ($npm.Said -match 'EACCES|EPERM') {
        $prefix = Join-Path $env:LOCALAPPDATA 'npm'
        Say "npm's global directory is not writable; installing into $prefix instead (npm install -g --prefix $prefix $spec)"
        $npm = Run 'npm.cmd' @('install', '-g', '--prefix', $prefix, $spec)
        if ($npm.Code -ne 0) {
            Fail "installing acde into $prefix failed:"
            Fail (LastLines $npm.Said)
            Fail "finish by hand: npm install -g --prefix $prefix $spec"
            return 1
        }
        $bin = $prefix
    } else {
        Fail 'installing acde failed:'
        Fail (LastLines $npm.Said)
        Fail "finish by hand: npm install -g $spec"
        return 1
    }

    $acde = Join-Path $bin 'acde.cmd'
    $version = Run $acde @('--version')
    if ($version.Code -ne 0) {
        Fail "acde was installed, but $acde --version failed:"
        Fail (LastLines $version.Said)
        return 1
    }
    Say "installed acde $(FirstLine $version.Said) in $bin"
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $known = (@($originalPath, $userPath) -join ';').Split(';') | ForEach-Object { $_.TrimEnd('\') }
    if ($known -notcontains $bin.TrimEnd('\')) {
        Say "$bin is not on Path; add it to your user Path (Settings, System, About, Advanced system settings, Environment Variables), or run: [Environment]::SetEnvironmentVariable('Path', `"$bin;`" + [Environment]::GetEnvironmentVariable('Path', 'User'), 'User')"
    }
    Say 'done: run acde --help, or acde new my-app'
    return 0
}

$code = Install-Acde -Yes:$Yes -Version $Version
if ($MyInvocation.MyCommand.Path) {
    exit $code
}
$global:LASTEXITCODE = $code
