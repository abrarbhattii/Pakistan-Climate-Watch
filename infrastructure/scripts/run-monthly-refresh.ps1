param(
    [string]$RepoRoot = "$(Resolve-Path (Join-Path $PSScriptRoot '..' '..'))"
)

$ErrorActionPreference = 'Stop'

$condaCandidates = @(
    "$env:USERPROFILE\miniconda3\Scripts\conda.exe",
    "$env:USERPROFILE\anaconda3\Scripts\conda.exe",
    "$env:LOCALAPPDATA\Continuum\anaconda3\Scripts\conda.exe",
    "C:\ProgramData\Miniconda3\Scripts\conda.exe",
    "C:\ProgramData\Anaconda3\Scripts\conda.exe"
)

$conda = $condaCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $conda) {
    throw "conda.exe not found. Update run-monthly-refresh.ps1 with your conda path."
}

Set-Location $RepoRoot

& $conda run -n climate-data-portal python -m data_pipeline.jobs.run_monthly_refresh
