param(
    [ValidateSet("main", "crew")]
    [string]$Variant = "main"
)

$ErrorActionPreference = "Stop"
$BuildRoot = if ($env:ANTS_ANDROID_BUILD) { $env:ANTS_ANDROID_BUILD } else { "C:\Users\10841\android-build" }
# aapt2 不吃含中文的路径：必须从 ASCII junction（如 android-build\ants-android）打包
$SourceProject = $PSScriptRoot
$Sdk = Join-Path $BuildRoot "sdk"
$BuildTools = Join-Path $Sdk "build-tools\34.0.0"
$AndroidJar = Join-Path $Sdk "platforms\android-34\android.jar"
$Jdk = Join-Path $BuildRoot "jdk-17.0.20.1+1"
$Kotlinc = Join-Path $BuildRoot "kotlinc\bin\kotlinc.bat"
$Stdlib = Join-Path $BuildRoot "kotlinc\lib\kotlin-stdlib.jar"
$Work = Join-Path $BuildRoot "apk-work-$Variant"
$Keystore = Join-Path $BuildRoot "debug.keystore"
$OutDir = if (Test-Path (Join-Path $BuildRoot "ants-android")) { $BuildRoot } else { Split-Path $SourceProject -Parent }
$AppId = if ($Variant -eq "crew") { "com.ants.driver.crew" } else { "com.ants.driver" }
$AppLabel = if ($Variant -eq "crew") { "ANTS 执行" } else { "ANTS 司机" }
$OutName = if ($Variant -eq "crew") { "ANTS-driver-crew.apk" } else { "ANTS-driver.apk" }
$Out = Join-Path $OutDir $OutName
$PkgPath = $AppId.Replace(".", "\")

if (-not (Test-Path $Kotlinc)) { throw "Missing Kotlin compiler: $Kotlinc" }
if (-not (Test-Path $AndroidJar)) { throw "Missing Android platform: $AndroidJar" }

$env:JAVA_HOME = $Jdk
$env:Path = "$(Join-Path $Jdk 'bin');$env:Path"

if (Test-Path $Work) { Remove-Item $Work -Recurse -Force }
$Project = Join-Path $Work "project"
$SrcMain = Join-Path $Project "app\src\main"
New-Item -ItemType Directory -Force -Path (Join-Path $Work "classes"), (Join-Path $Work "dex"), $SrcMain | Out-Null

# 复制源码到 ASCII 工作区，并按变体重写包名 / BuildConfig
Copy-Item -Recurse -Force (Join-Path $SourceProject "app\src\main\*") $SrcMain
$JavaRoot = Join-Path $SrcMain "java"
$OldPkgDir = Join-Path $JavaRoot "com\ants\driver"
$NewPkgDir = Join-Path $JavaRoot $PkgPath
if ($Variant -eq "crew") {
    # 先写到临时目录，再删旧包路径，避免 com/ants/driver/crew 被一并删掉
    $TmpPkgDir = Join-Path $JavaRoot "com\ants\_crew_tmp"
    if (Test-Path $TmpPkgDir) { Remove-Item $TmpPkgDir -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $TmpPkgDir | Out-Null
    Get-ChildItem $OldPkgDir -Filter *.kt | ForEach-Object {
        $text = Get-Content $_.FullName -Raw -Encoding UTF8
        $text = $text -replace "package com\.ants\.driver\b", "package $AppId"
        $text = $text -replace "com\.ants\.driver\.STOP", "$AppId.STOP"
        if ($_.Name -eq "BuildConfig.kt") {
            $text = @"
package $AppId

object BuildConfig {
    const val APP_MODE = "crew"
    const val APPLICATION_ID = "$AppId"
}
"@
        }
        Set-Content -Path (Join-Path $TmpPkgDir $_.Name) -Value $text -Encoding UTF8
    }
    Remove-Item $OldPkgDir -Recurse -Force
    New-Item -ItemType Directory -Force -Path $NewPkgDir | Out-Null
    Copy-Item -Force (Join-Path $TmpPkgDir "*") $NewPkgDir
    Remove-Item $TmpPkgDir -Recurse -Force
} else {
    $buildConfig = @"
package com.ants.driver

object BuildConfig {
    const val APP_MODE = "main"
    const val APPLICATION_ID = "com.ants.driver"
}
"@
    Set-Content -Path (Join-Path $OldPkgDir "BuildConfig.kt") -Value $buildConfig -Encoding UTF8
}

$manifestPath = Join-Path $SrcMain "AndroidManifest.xml"
$manifest = Get-Content $manifestPath -Raw -Encoding UTF8
$manifest = $manifest -replace 'package="com\.ants\.driver"', "package=`"$AppId`""
$manifest = $manifest -replace 'com\.ants\.driver\.STOP', "$AppId.STOP"
Set-Content -Path $manifestPath -Value $manifest -Encoding UTF8

$stringsPath = Join-Path $SrcMain "res\values\strings.xml"
$strings = @"
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">$AppLabel</string>
</resources>
"@
Set-Content -Path $stringsPath -Value $strings -Encoding UTF8

& (Join-Path $BuildTools "aapt2.exe") compile --dir (Join-Path $SrcMain "res") -o (Join-Path $Work "res.zip")
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed" }

& (Join-Path $BuildTools "aapt2.exe") link `
    -o (Join-Path $Work "unsigned.apk") `
    -I $AndroidJar `
    --manifest $manifestPath `
    --java (Join-Path $Work "gen") `
    --min-sdk-version 26 `
    --target-sdk-version 34 `
    (Join-Path $Work "res.zip")
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

$javaFiles = @(Get-ChildItem (Join-Path $Work "gen") -Recurse -Filter *.java | ForEach-Object FullName)
& (Join-Path $Jdk "bin\javac.exe") -encoding UTF-8 -source 17 -target 17 -cp $AndroidJar -d (Join-Path $Work "classes") @javaFiles
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

$kotlinFiles = @(Get-ChildItem (Join-Path $SrcMain "java") -Recurse -Filter *.kt | ForEach-Object FullName)
$kotlinArgs = Join-Path $Work "kotlinc.args"
@(
    "-jvm-target", "17",
    "-classpath", "$AndroidJar;$(Join-Path $Work 'classes')",
    "-d", (Join-Path $Work "classes")
) + $kotlinFiles | Set-Content -Encoding ascii $kotlinArgs
& $Kotlinc "@$kotlinArgs"
if ($LASTEXITCODE -ne 0) { throw "kotlinc failed" }

& (Join-Path $Jdk "bin\jar.exe") --create --file (Join-Path $Work "classes.jar") -C (Join-Path $Work "classes") .
if ($LASTEXITCODE -ne 0) { throw "jar failed" }

& (Join-Path $BuildTools "d8.bat") --min-api 26 --lib $AndroidJar --output (Join-Path $Work "dex") (Join-Path $Work "classes.jar") $Stdlib
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }

Push-Location (Join-Path $Work "dex")
& (Join-Path $Jdk "bin\jar.exe") --update --file (Join-Path $Work "unsigned.apk") classes.dex
$jarCode = $LASTEXITCODE
Pop-Location
if ($jarCode -ne 0) { throw "adding classes.dex failed" }

& (Join-Path $BuildTools "zipalign.exe") -p -f 4 (Join-Path $Work "unsigned.apk") (Join-Path $Work "aligned.apk")
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

if (-not (Test-Path $Keystore)) {
    & (Join-Path $Jdk "bin\keytool.exe") -genkeypair -keystore $Keystore -storepass android -alias androiddebugkey -keypass android -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Android Debug,O=Android,C=US"
    if ($LASTEXITCODE -ne 0) { throw "keytool failed" }
}

& (Join-Path $BuildTools "apksigner.bat") sign --ks $Keystore --ks-key-alias androiddebugkey --ks-pass pass:android --key-pass pass:android --out $Out (Join-Path $Work "aligned.apk")
if ($LASTEXITCODE -ne 0) { throw "apksigner failed" }

Write-Output "APK ($Variant): $Out"
