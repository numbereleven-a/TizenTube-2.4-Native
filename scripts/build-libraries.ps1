param(
    [Parameter(Mandatory = $true)][string]$SdkRoot,
    [Parameter(Mandatory = $true)][string]$MbedTlsRoot,
    [Parameter(Mandatory = $true)][string]$ZlibRoot,
    [string]$PicotlsRoot,
    [string]$PicoquicRoot,
    [switch]$SkipLibraries
)
$ErrorActionPreference = 'Stop'
$projectRoot = Join-Path (Split-Path -Parent $PSScriptRoot) 'native'
$SdkRoot = (Resolve-Path -LiteralPath $SdkRoot).Path
$MbedTlsRoot = (Resolve-Path -LiteralPath $MbedTlsRoot).Path
$ZlibRoot = (Resolve-Path -LiteralPath $ZlibRoot).Path

function Resolve-SiblingTool([string]$Explicit, [string]$Base, [string]$FolderName) {
    if ($Explicit) { return (Resolve-Path -LiteralPath $Explicit).Path }
    $cur = $Base
    for ($i = 0; $i -lt 3; $i++) {
        $parent = Split-Path -Parent $cur
        if (-not $parent) { break }
        $candidate = Join-Path $parent $FolderName
        if (Test-Path -LiteralPath $candidate) { return (Resolve-Path -LiteralPath $candidate).Path }
        $cur = $parent
    }
    throw "Could not locate $FolderName; pass -$($FolderName.Substring(0,1).ToUpper() + $FolderName.Substring(1))Root explicitly."
}

$PicotlsRoot = Resolve-SiblingTool $PicotlsRoot $MbedTlsRoot 'picotls'
$PicoquicRoot = Resolve-SiblingTool $PicoquicRoot $MbedTlsRoot 'picoquic'

$buildRoot = Join-Path $projectRoot 'build'
$srcRoot = Join-Path $projectRoot 'src'
$compatInc = Join-Path $srcRoot 'compat'
$newlibInc = Join-Path $SdkRoot 'include/newlib'
$compilerRoot = Join-Path $SdkRoot 'toolchain/win_arm_newlib/bin'
$cc = Join-Path $compilerRoot 'arm-nacl-gcc.exe'
$cxx = Join-Path $compilerRoot 'arm-nacl-g++.exe'
$ar = Join-Path $compilerRoot 'arm-nacl-ar.exe'
New-Item -ItemType Directory -Path $buildRoot -Force | Out-Null

function Invoke-Compiler([string]$Program, [string[]]$CompilerArguments) {
    & $Program @CompilerArguments
    if ($LASTEXITCODE -ne 0) { throw ('Compilation failed: ' + [IO.Path]::GetFileName($Program)) }
}

function Rebuild-Archive([string]$ArchivePath, [string[]]$Objects) {
    if (Test-Path -LiteralPath $ArchivePath) { Remove-Item -LiteralPath $ArchivePath }
    Invoke-Compiler $ar (@('rcs', $ArchivePath) + $Objects)
}

# Compile C libraries with -O2 -w (without -Wall) to avoid GCC 4.9.2 Windows ICE.
$common = @('-O2', '-g0', '-w', '-DNDEBUG', '-ffunction-sections', '-fdata-sections', '-fno-strict-aliasing')
$mbedDefs = @('-D_GNU_SOURCE', '-D_POSIX_C_SOURCE=200809L', '-DMBEDTLS_USER_CONFIG_FILE=<mbedtls_user_config.h>')
$mbedFlags = $common + $mbedDefs + @('-std=gnu99', '-Iinclude', '-Ilibrary', ('-I' + $srcRoot))
$ppapiFlags = @('-O2', '-g0', '-DNDEBUG', '-ffunction-sections', '-fdata-sections', '-std=gnu++11', '-Iinclude', '-pthread')

if (-not $SkipLibraries) {
    $objects = @()
    Push-Location $MbedTlsRoot
    try {
        foreach ($file in (Get-ChildItem -LiteralPath 'library' -Filter '*.c' -File | Where-Object { $_.Name -notin @('net_sockets.c', 'timing.c') } | Sort-Object Name)) {
            $object = Join-Path $buildRoot ('mbed-' + $file.BaseName + '.o')
            Invoke-Compiler $cc ($mbedFlags + @('-c', ('library/' + $file.Name), '-o', $object))
            $objects += $object
        }
        Rebuild-Archive (Join-Path $buildRoot 'libmbedtls.a') $objects
        Write-Output 'Built Mbed TLS library'
    } finally { Pop-Location }

    $objects = @()
    Push-Location $SdkRoot
    try {
        foreach ($file in Get-ChildItem -LiteralPath 'src/ppapi_cpp' -Filter '*.cc' -File) {
            $object = Join-Path $buildRoot ('ppapi-' + $file.BaseName + '.o')
            Invoke-Compiler $cxx ($ppapiFlags + @('-c', ('src/ppapi_cpp/' + $file.Name), '-o', $object))
            $objects += $object
        }
        Rebuild-Archive (Join-Path $buildRoot 'libppapi_cpp.a') $objects
        Write-Output 'Built PPAPI library'
    } finally { Pop-Location }
}

if (-not $SkipLibraries -or -not (Test-Path -LiteralPath (Join-Path $buildRoot 'libz.a'))) {
    $objects = @()
    Push-Location $ZlibRoot
    try {
        foreach ($name in @('adler32','crc32','inflate','inffast','inftrees','zutil')) {
            $object = Join-Path $buildRoot ('zlib-' + $name + '.o')
            Invoke-Compiler $cc ($common + @('-std=c99', '-I.', '-c', ($name + '.c'), '-o', $object))
            $objects += $object
        }
        Rebuild-Archive (Join-Path $buildRoot 'libz.a') $objects
        Write-Output 'Built zlib inflater'
    } finally { Pop-Location }
}

if (-not $SkipLibraries -or -not (Test-Path -LiteralPath (Join-Path $buildRoot 'libpicotls.a'))) {
    $ptlsFlags = $common + $mbedDefs + @(
        '-std=gnu11', '-DPTLS_WITHOUT_OPENSSL', '-DPTLS_WITHOUT_FUSION',
        ('-I' + $srcRoot),
        ('-I' + (Join-Path $PicotlsRoot 'include')),
        ('-I' + (Join-Path $MbedTlsRoot 'include')),
        ('-I' + $compatInc),
        ('-I' + $newlibInc)
    )
    $objects = @()
    Push-Location $PicotlsRoot
    try {
        foreach ($rel in @('lib/picotls.c', 'lib/pembase64.c', 'lib/asn1.c', 'lib/hpke.c')) {
            $base = [IO.Path]::GetFileNameWithoutExtension($rel)
            $object = Join-Path $buildRoot ('ptls-' + $base + '.o')
            Invoke-Compiler $cc ($ptlsFlags + @('-c', $rel, '-o', $object))
            $objects += $object
        }
        Rebuild-Archive (Join-Path $buildRoot 'libpicotls.a') $objects
        Write-Output 'Built picotls library'
    } finally { Pop-Location }
}

if (-not $SkipLibraries -or -not (Test-Path -LiteralPath (Join-Path $buildRoot 'libpicoquic.a'))) {
    $pqFlags = $common + $mbedDefs + @(
        '-std=gnu11', '-include', 'pthread.h',
        '-DPICOQUIC_WITH_MBEDTLS', '-DPTLS_WITHOUT_OPENSSL', '-DPTLS_WITHOUT_FUSION', '-DDISABLE_DEBUG_PRINTF',
        ('-I' + $srcRoot),
        ('-I' + (Join-Path $PicoquicRoot 'picoquic')),
        ('-I' + (Join-Path $PicoquicRoot 'picoquic_mbedtls')),
        ('-I' + (Join-Path $PicoquicRoot 'picohttp')),
        ('-I' + (Join-Path $PicoquicRoot 'c4/src')),
        ('-I' + (Join-Path $PicotlsRoot 'include')),
        ('-I' + (Join-Path $MbedTlsRoot 'include')),
        ('-I' + $compatInc),
        ('-I' + $newlibInc)
    )
    $pqFiles = @(
        'picoquic/bbr.c','picoquic/bbr1.c','picoquic/bytestream.c','picoquic/cc_common.c',
        'picoquic/cubic.c','picoquic/c4.c','picoquic/dualq_aqm.c','picoquic/ech.c',
        'picoquic/error_names.c','picoquic/fastcc.c','picoquic/frames.c','picoquic/frame_names.c',
        'picoquic/intformat.c','picoquic/logger.c','picoquic/logwriter.c','picoquic/loss_recovery.c',
        'picoquic/newreno.c','picoquic/pacing.c','picoquic/packet.c','picoquic/packet_names.c',
        'picoquic/paths.c','picoquic/performance_log.c','picoquic/picohash.c','picoquic/picoquic_lb.c',
        'picoquic/picoquic_mbedtls.c','picoquic/picosplay.c','picoquic/port_blocking.c',
        'picoquic/prague.c','picoquic/qmux.c','picoquic/quicctx.c','picoquic/register_all_cc_algorithms.c',
        'picoquic/sacks.c','picoquic/scone.c','picoquic/sender.c','picoquic/sim_link.c',
        'picoquic/siphash.c','picoquic/spinbit.c','picoquic/streams.c','picoquic/ticket_store.c',
        'picoquic/timing.c','picoquic/tls_api.c','picoquic/token_store.c','picoquic/tp_names.c',
        'picoquic/transport.c','picoquic/unified_log.c','picoquic/util.c',
        'picoquic_mbedtls/ptls_mbedtls.c','picoquic_mbedtls/ptls_mbedtls_sign.c',
        'picohttp/h3zero.c','picohttp/h3zero_common.c','picohttp/h3zero_client.c',
        'picohttp/h3zero_uri.c','picohttp/h3zero_url_template.c'
    )
    $objects = @()
    Push-Location $PicoquicRoot
    try {
        foreach ($rel in $pqFiles) {
            if (-not (Test-Path -LiteralPath $rel -PathType Leaf)) { throw "Missing picoquic source: $rel. Check -PicoquicRoot and the revision in README." }
            $base = [IO.Path]::GetFileNameWithoutExtension($rel)
            $object = Join-Path $buildRoot ('pq-' + $base + '.o')
            Invoke-Compiler $cc ($pqFlags + @('-c', $rel, '-o', $object))
            $objects += $object
        }
        Rebuild-Archive (Join-Path $buildRoot 'libpicoquic.a') $objects
        Write-Output 'Built picoquic + h3zero library'
    } finally { Pop-Location }
}

$pem = [IO.File]::ReadAllText((Join-Path $projectRoot 'assets/ca-roots.pem')).Replace("`r", '')
$literals = ($pem -split "`n" | ForEach-Object { '"' + $_.Replace('\', '\\').Replace('"', '\"') + '\n"' }) -join "`n"
[IO.File]::WriteAllText((Join-Path $buildRoot 'ca_roots.h'), "static const unsigned char ca_roots[] =`n" + $literals + ";`n")
