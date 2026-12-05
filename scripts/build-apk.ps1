$ErrorActionPreference = 'Stop'

$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$androidRoot = Join-Path $projectRoot 'android'
$apkPath = Join-Path $androidRoot 'app\build\outputs\apk\release\app-release.apk'
$packagePath = Join-Path $projectRoot 'package.json'
$cmakePath = Join-Path $androidRoot 'app\build\generated\autolinking\src\main\jni\Android-autolinking.cmake'
$gradlePath = Join-Path $androidRoot 'app\build.gradle'
$virtualRoot = 'U:\'
$previousApk = $null
$completed = $false

if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'node_modules'))) {
    throw 'Run npm ci in uninest-app before building.'
}

if (-not (Test-Path -LiteralPath (Join-Path $projectRoot '.env'))) {
    throw 'Create uninest-app/.env with EXPO_PUBLIC_API_URL and EXPO_PUBLIC_WS_URL before building.'
}

if (Test-Path -LiteralPath $virtualRoot) {
    throw 'Drive U is already in use. Free drive U before building.'
}

$packageBytes = [System.IO.File]::ReadAllBytes($packagePath)

if (Test-Path -LiteralPath $apkPath) {
    $previousApk = Join-Path $env:TEMP ('uninest-previous-' + [guid]::NewGuid().ToString() + '.apk')
    Copy-Item -LiteralPath $apkPath -Destination $previousApk
}

subst U: $projectRoot

if ($LASTEXITCODE -ne 0) {
    throw 'Could not create temporary drive U for short CMake paths.'
}

try {
    Push-Location $projectRoot

    try {
        npx expo prebuild --platform android --no-install

        if ($LASTEXITCODE -ne 0) {
            throw 'Expo prebuild failed.'
        }
    } finally {
        Pop-Location
    }

    $androidPackage = (Get-Content -Raw -LiteralPath (Join-Path $projectRoot 'app.json') | ConvertFrom-Json).expo.android.package
    $gradleText = [System.IO.File]::ReadAllText($gradlePath)
    $newline = if ($gradleText.Contains("`r`n")) { "`r`n" } else { "`n" }
    $namespaceAnchor = "    namespace '$androidPackage'"
    $applicationAnchor = "        applicationId '$androidPackage'"

    if (-not $gradleText.Contains($namespaceAnchor) -or -not $gradleText.Contains($applicationAnchor)) {
        throw 'Could not locate CMake configuration in android/app/build.gradle.'
    }

    $stagingLines = @(
        '    externalNativeBuild {'
        '        cmake {'
        "            buildStagingDirectory file('U:/android/b')"
        '        }'
        '    }'
    )
    $argumentLines = @(
        '        externalNativeBuild {'
        '            cmake {'
        "                arguments '-DCMAKE_OBJECT_PATH_MAX=128'"
        '            }'
        '        }'
    )

    $gradleText = $gradleText.Replace($namespaceAnchor, $namespaceAnchor + $newline + ($stagingLines -join $newline))
    $gradleText = $gradleText.Replace($applicationAnchor, $applicationAnchor + $newline + ($argumentLines -join $newline))
    [System.IO.File]::WriteAllText($gradlePath, $gradleText, [System.Text.UTF8Encoding]::new($false))

    Push-Location $androidRoot

    try {
        .\gradlew.bat :app:generateAutolinkingNewArchitectureFiles '-PreactNativeArchitectures=arm64-v8a,x86_64' --no-daemon --console=plain

        if ($LASTEXITCODE -ne 0) {
            throw 'Could not generate Android autolinking files.'
        }

        if (-not (Test-Path -LiteralPath $cmakePath)) {
            throw 'Android-autolinking.cmake was not generated.'
        }

        $cmakeText = [System.IO.File]::ReadAllText($cmakePath)
        $shortened = $cmakeText.Replace($projectRoot.Replace('\', '/'), 'U:')

        if ($shortened -eq $cmakeText) {
            throw 'Could not shorten paths in Android-autolinking.cmake.'
        }

        [System.IO.File]::WriteAllText($cmakePath, $shortened, [System.Text.UTF8Encoding]::new($false))

        .\gradlew.bat app:assembleRelease '-PreactNativeArchitectures=arm64-v8a,x86_64' -x :app:generateAutolinkingNewArchitectureFiles --no-daemon --console=plain

        if ($LASTEXITCODE -ne 0) {
            throw 'APK build failed.'
        }
    } finally {
        Pop-Location
    }

    if (-not (Test-Path -LiteralPath $apkPath)) {
        throw 'Gradle completed without an APK output.'
    }

    $completed = $true
    Write-Output "APK: $apkPath"
} finally {
    [System.IO.File]::WriteAllBytes($packagePath, $packageBytes)
    subst U: /D

    if (-not $completed -and $previousApk) {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $apkPath) | Out-Null
        Copy-Item -LiteralPath $previousApk -Destination $apkPath -Force
    }

    if ($previousApk) {
        Remove-Item -LiteralPath $previousApk
    }
}
