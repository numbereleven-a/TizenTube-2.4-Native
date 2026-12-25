param(
    [Parameter(Mandatory=$true)][string]$SdkRoot,
    [Parameter(Mandatory=$true)][string]$MbedTlsRoot,
    [Parameter(Mandatory=$true)][string]$ZlibRoot,
    [string]$PicotlsRoot,
    [string]$PicoquicRoot,
    [switch]$RebuildLibraries,
    [switch]$TestHttpFailures
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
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

if ($RebuildLibraries -or
    -not (Test-Path -LiteralPath (Join-Path $root 'native/build/libmbedtls.a')) -or
    -not (Test-Path -LiteralPath (Join-Path $root 'native/build/libppapi_cpp.a')) -or
    -not (Test-Path -LiteralPath (Join-Path $root 'native/build/libz.a')) -or
    -not (Test-Path -LiteralPath (Join-Path $root 'native/build/libpicotls.a')) -or
    -not (Test-Path -LiteralPath (Join-Path $root 'native/build/libpicoquic.a'))) {
    & (Join-Path $PSScriptRoot 'build-libraries.ps1') -SdkRoot $SdkRoot -MbedTlsRoot $MbedTlsRoot -ZlibRoot $ZlibRoot -PicotlsRoot $PicotlsRoot -PicoquicRoot $PicoquicRoot
}

$cc = Join-Path $SdkRoot 'toolchain/win_arm_newlib/bin/arm-nacl-gcc.exe'
$compiler = Join-Path $SdkRoot 'toolchain/win_arm_newlib/bin/arm-nacl-g++.exe'
Push-Location $root
try {
    $incFlags = @(
        ('-I'+(Join-Path $SdkRoot 'include')),
        ('-I'+(Join-Path $SdkRoot 'include/newlib')),
        ('-I'+(Join-Path $MbedTlsRoot 'include')),
        ('-I'+(Join-Path $PicotlsRoot 'include')),
        ('-I'+(Join-Path $PicoquicRoot 'picoquic')),
        ('-I'+(Join-Path $PicoquicRoot 'picoquic_mbedtls')),
        ('-I'+(Join-Path $PicoquicRoot 'picohttp')),
        ('-I'+$ZlibRoot),
        '-Inative/src',
        '-Inative/src/compat',
        '-Inative/build',
        '-DMBEDTLS_USER_CONFIG_FILE=<mbedtls_user_config.h>',
        '-DPICOQUIC_WITH_MBEDTLS',
        '-DPTLS_WITHOUT_OPENSSL',
        '-DPTLS_WITHOUT_FUSION'
    )
    $flags = @('-O2','-g0','-DNDEBUG','-Wall','-pthread','-ffunction-sections','-fdata-sections') + $incFlags
    if($TestHttpFailures){$flags += '-DTTL_TEST_HTTP_FAILURES'}
    $objects = @()

    $shimObj = 'native/build/nacl_shims.o'
    & $cc -std=gnu11 -O2 -g0 -w -DNDEBUG -ffunction-sections -fdata-sections -D_GNU_SOURCE -D_POSIX_C_SOURCE=200809L @incFlags -c 'native/src/nacl_shims.c' -o $shimObj
    if ($LASTEXITCODE) { throw 'Native compilation failed: nacl_shims.c' }
    $objects += $shimObj

    foreach ($source in @('transport.cc','quic_transport.cc','player.cc','media/demuxer.cpp','media/mp4.cpp','media/webm.cpp')) {
        $object = 'native/build/' + [IO.Path]::GetFileNameWithoutExtension($source) + '.o'
        $standard = if ($source.EndsWith('.cc')) { '-std=gnu++11' } else { '-std=gnu++14' }
        & $compiler @flags $standard -c ('native/src/' + $source) -o $object
        if ($LASTEXITCODE) { throw ('Native compilation failed: ' + $source) }
        $objects += $object
    }
    & $compiler -pthread '-Wl,--gc-sections' -s -o app/player.nexe @objects -Lnative/build '-Wl,--start-group' -lpicoquic -lpicotls -lmbedtls '-Wl,--end-group' -lz -lppapi_cpp -lppapi
    if ($LASTEXITCODE) { throw 'Native linking failed' }
    [IO.File]::WriteAllText((Join-Path $root 'app/player.nmf'), '{"program":{"arm":{"url":"player.nexe"}}}')
} finally { Pop-Location }
