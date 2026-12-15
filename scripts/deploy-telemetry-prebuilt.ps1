#requires -Version 7.0
<#
Deploy a prebuilt telemetry-ingest EZBR envelope to Supabase through the
Management API prebuilt update route. See docs/telemetry-prebuilt-deploy.md
for the full operator procedure, prerequisites, rollback and known gaps.

Default is a DRY RUN: the envelope file is verified and the exact requests are
printed without any token value; nothing is sent.

The access token is read only from $env:SUPABASE_ACCESS_TOKEN, is used only in
the Authorization header of Management API requests, and is never echoed,
placed on a command line, or written to disk.

This script does not set or delete function secrets, touch the database, or
pause/restore the project. It does not follow redirects on Management API
calls.
#>
[CmdletBinding(DefaultParameterSetName = 'Deploy')]
param(
    [Parameter(Mandatory = $true, ParameterSetName = 'Deploy')]
    [ValidatePattern('^[a-z]{20}$')]
    [string]$ProjectRef,

    [Parameter(Mandatory = $true, ParameterSetName = 'Deploy')]
    [string]$EnvelopePath,

    [Parameter(Mandatory = $true, ParameterSetName = 'Deploy')]
    [ValidatePattern('^[0-9a-fA-F]{64}$')]
    [string]$ExpectedSha256,

    [Parameter(Mandatory = $true, ParameterSetName = 'Deploy')]
    [long]$ExpectedBytes,

    [Parameter(ParameterSetName = 'Deploy')]
    [ValidatePattern('^[0-9a-fA-F]{64}$')]
    [string]$ExpectedBodySha256,

    [Parameter(ParameterSetName = 'Deploy')]
    [switch]$Apply,

    [Parameter(Mandatory = $true, ParameterSetName = 'SelfTest')]
    [switch]$SelfTest
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# --- Pure helpers (no network, exercised by -SelfTest) ----------------------

function Test-ProjectRef {
    param([AllowNull()][string]$Value)
    return ($null -ne $Value) -and ($Value -cmatch '^[a-z]{20}$')
}

function Assert-ProjectRef {
    param([AllowNull()][string]$Value)
    if (-not (Test-ProjectRef $Value)) {
        throw "ProjectRef must match ^[a-z]{20}$ (got '$Value')"
    }
}

function Test-Sha256Hex {
    param([AllowNull()][string]$Value)
    return ($null -ne $Value) -and ($Value -cmatch '^[0-9a-fA-F]{64}$')
}

function Assert-Sha256Hex {
    param([AllowNull()][string]$Value, [string]$Name)
    if (-not (Test-Sha256Hex $Value)) {
        throw "$Name must be 64 hexadecimal characters"
    }
}

function Get-EnvelopeFileInfo {
    param([Parameter(Mandatory = $true)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "Envelope file not found: $Path"
    }
    $full = (Resolve-Path -LiteralPath $Path).Path
    $item = Get-Item -LiteralPath $full
    $sha = (Get-FileHash -LiteralPath $full -Algorithm SHA256).Hash.ToLowerInvariant()
    return [pscustomobject]@{
        Path   = $full
        Bytes  = [long]$item.Length
        Sha256 = $sha
    }
}

function Assert-EnvelopeFile {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$Sha256,
        [Parameter(Mandatory = $true)][long]$Bytes
    )
    Assert-Sha256Hex -Value $Sha256 -Name 'ExpectedSha256'
    if ($Bytes -le 0) { throw 'ExpectedBytes must be a positive integer' }
    $info = Get-EnvelopeFileInfo -Path $Path
    if ($info.Bytes -ne $Bytes) {
        throw "Envelope size mismatch: expected $Bytes bytes, got $($info.Bytes)"
    }
    $expected = $Sha256.ToLowerInvariant()
    if ($info.Sha256 -ne $expected) {
        throw "Envelope SHA-256 mismatch: expected $expected, got $($info.Sha256)"
    }
    return $info
}

function Get-ManagementFunctionsUrl {
    param([Parameter(Mandatory = $true)][string]$Ref)
    Assert-ProjectRef $Ref
    return "https://api.supabase.com/v1/projects/$Ref/functions"
}

function Get-UpdateFunctionUrl {
    param(
        [Parameter(Mandatory = $true)][string]$Ref,
        [Parameter(Mandatory = $true)][string]$EzbrSha256
    )
    Assert-ProjectRef $Ref
    Assert-Sha256Hex -Value $EzbrSha256 -Name 'EzbrSha256'
    $base = Get-ManagementFunctionsUrl $Ref
    $sha = $EzbrSha256.ToLowerInvariant()
    return "${base}?slug=telemetry-ingest&name=telemetry-ingest&verify_jwt=false&entrypoint_path=file:///work/supabase/functions/telemetry-ingest/index.ts&ezbr_sha256=$sha"
}

function Get-FunctionRecordUrl {
    param([Parameter(Mandatory = $true)][string]$Ref)
    return "$(Get-ManagementFunctionsUrl $Ref)/telemetry-ingest"
}

function Get-FunctionBodyUrl {
    param([Parameter(Mandatory = $true)][string]$Ref)
    return "$(Get-FunctionRecordUrl $Ref)/body"
}

function Get-TelemetryFunctionUrl {
    param([Parameter(Mandatory = $true)][string]$Ref)
    Assert-ProjectRef $Ref
    return "https://$Ref.supabase.co/functions/v1/telemetry-ingest"
}

function ConvertTo-OneLine {
    param([AllowNull()][string]$Text)
    if ($null -eq $Text) { return '' }
    $clean = ($Text -replace '\s+', ' ').Trim()
    if ($clean.Length -gt 300) { $clean = $clean.Substring(0, 300) + '...' }
    return $clean
}

# --- Network helpers --------------------------------------------------------

function New-NoRedirectHttpClient {
    $handler = [System.Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.UseCookies = $false
    $client = [System.Net.Http.HttpClient]::new($handler, $true)
    $client.Timeout = [TimeSpan]::FromSeconds(120)
    return $client
}

function Send-ManagementRequest {
    param(
        [Parameter(Mandatory = $true)][System.Net.Http.HttpClient]$Client,
        [Parameter(Mandatory = $true)][System.Net.Http.HttpMethod]$Method,
        [Parameter(Mandatory = $true)][string]$Url,
        [Parameter(Mandatory = $true)][string]$Token,
        [byte[]]$BodyBytes = $null,
        [AllowNull()][string]$ContentType = $null
    )
    $request = [System.Net.Http.HttpRequestMessage]::new($Method, $Url)
    try {
        $request.Headers.TryAddWithoutValidation('Authorization', "Bearer $Token") | Out-Null
        $request.Headers.TryAddWithoutValidation('Accept', 'application/json') | Out-Null
        if ($null -ne $BodyBytes) {
            $content = [System.Net.Http.ByteArrayContent]::new($BodyBytes)
            $content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse($ContentType)
            $request.Content = $content
        }
        $response = $Client.SendAsync($request).GetAwaiter().GetResult()
        try {
            $respBytes = $response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
            $respText = [System.Text.Encoding]::UTF8.GetString($respBytes)
            return [pscustomobject]@{
                StatusCode = [int]$response.StatusCode
                BodyText   = $respText
                BodyBytes  = [byte[]]$respBytes
            }
        }
        finally {
            $response.Dispose()
        }
    }
    finally {
        $request.Dispose()
    }
}

function Send-RuntimeUnauthenticatedProbe {
    param([Parameter(Mandatory = $true)][string]$Url)
    $client = New-NoRedirectHttpClient
    try {
        $request = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Post, $Url)
        try {
            $bytes = [System.Text.Encoding]::UTF8.GetBytes('{}')
            $content = [System.Net.Http.ByteArrayContent]::new($bytes)
            $content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse('application/json')
            $request.Content = $content
            $response = $client.SendAsync($request).GetAwaiter().GetResult()
            try {
                $respBytes = $response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
                $respText = [System.Text.Encoding]::UTF8.GetString($respBytes)
                return [pscustomobject]@{
                    StatusCode = [int]$response.StatusCode
                    BodyText   = $respText
                }
            }
            finally {
                $response.Dispose()
            }
        }
        finally {
            $request.Dispose()
        }
    }
    finally {
        $client.Dispose()
    }
}

# --- Self-test --------------------------------------------------------------

function Invoke-SelfTest {
    $script:SelfTestFailures = 0

    function Assert-Test {
        param([bool]$Condition, [string]$Name, [string]$Detail = '')
        if ($Condition) {
            Write-Host "PASS $Name"
        }
        else {
            if ($Detail) { Write-Host "FAIL $Name : $Detail" } else { Write-Host "FAIL $Name" }
            $script:SelfTestFailures++
        }
    }

    $validRef = 'abcdefghijklmnopqrst'
    Assert-Test (Test-ProjectRef $validRef) 'project ref accepts 20 lowercase letters'
    Assert-Test (-not (Test-ProjectRef 'abcdefghijklmnopqrs')) 'project ref rejects 19 characters'
    Assert-Test (-not (Test-ProjectRef 'abcdefghijklmnopqrstu')) 'project ref rejects 21 characters'
    Assert-Test (-not (Test-ProjectRef 'ABCDEFGHIJKLMNOPQRST')) 'project ref rejects uppercase'
    Assert-Test (-not (Test-ProjectRef 'abcdefghijklmnopqrs1')) 'project ref rejects digit'
    Assert-Test (-not (Test-ProjectRef '')) 'project ref rejects empty string'

    $validSha = '1f059e4051226ff163823c203ad01c175eeab08671ade813385541ee6558f233'
    Assert-Test (Test-Sha256Hex $validSha) 'sha256 accepts 64 lowercase hex'
    Assert-Test (Test-Sha256Hex ($validSha.ToUpperInvariant())) 'sha256 accepts 64 uppercase hex'
    Assert-Test (-not (Test-Sha256Hex $validSha.Substring(0, 63))) 'sha256 rejects 63 characters'
    Assert-Test (-not (Test-Sha256Hex ($validSha.Substring(0, 63) + 'g'))) 'sha256 rejects non-hex'
    Assert-Test (-not (Test-Sha256Hex '')) 'sha256 rejects empty string'

    $base = "https://api.supabase.com/v1/projects/$validRef/functions"
    Assert-Test ((Get-ManagementFunctionsUrl $validRef) -eq $base) 'management functions URL construction'
    $expectedUpdate = "${base}?slug=telemetry-ingest&name=telemetry-ingest&verify_jwt=false&entrypoint_path=file:///work/supabase/functions/telemetry-ingest/index.ts&ezbr_sha256=$validSha"
    $actualUpdate = Get-UpdateFunctionUrl -Ref $validRef -EzbrSha256 $validSha.ToUpperInvariant()
    Assert-Test ($actualUpdate -ceq $expectedUpdate) 'update URL construction is exact'
    Assert-Test (-not $actualUpdate.Contains('token') -and -not $actualUpdate.Contains('Bearer')) 'update URL contains no token'
    Assert-Test ((Get-FunctionRecordUrl $validRef) -ceq "$base/telemetry-ingest") 'function record URL construction'
    Assert-Test ((Get-FunctionBodyUrl $validRef) -ceq "$base/telemetry-ingest/body") 'function body URL construction'
    Assert-Test ((Get-TelemetryFunctionUrl $validRef) -ceq "https://$validRef.supabase.co/functions/v1/telemetry-ingest") 'runtime function URL construction'

    $threw = $false
    try { Get-UpdateFunctionUrl -Ref 'short' -EzbrSha256 $validSha | Out-Null } catch { $threw = $true }
    Assert-Test $threw 'invalid project ref is rejected by URL construction'

    $tempDir = [System.IO.Path]::GetTempPath()
    $tempFile = Join-Path $tempDir ("telemetry-selftest-" + [guid]::NewGuid().ToString('N') + '.bin')
    try {
        $content = [System.Text.Encoding]::UTF8.GetBytes("prebuilt-envelope-selftest`n")
        [System.IO.File]::WriteAllBytes($tempFile, $content)
        $knownSha = '214a096e9527f36504f2f31a3ed1be024bfd70ee9878f76b777ff710d5cb8911'
        $knownBytes = 27

        $info = Assert-EnvelopeFile -Path $tempFile -Sha256 $knownSha -Bytes $knownBytes
        Assert-Test ($info.Bytes -eq $knownBytes) 'file digest check reports byte count'
        Assert-Test ($info.Sha256 -ceq $knownSha) 'file digest check reports sha256'

        $threwBytes = $false
        try { Assert-EnvelopeFile -Path $tempFile -Sha256 $knownSha -Bytes ($knownBytes + 1) | Out-Null } catch { $threwBytes = $true }
        Assert-Test $threwBytes 'file digest check rejects byte count mismatch'

        $threwSha = $false
        try { Assert-EnvelopeFile -Path $tempFile -Sha256 ('0' * 64) -Bytes $knownBytes | Out-Null } catch { $threwSha = $true }
        Assert-Test $threwSha 'file digest check rejects sha256 mismatch'

        $threwMissing = $false
        try { Assert-EnvelopeFile -Path ($tempFile + '.missing') -Sha256 $knownSha -Bytes $knownBytes | Out-Null } catch { $threwMissing = $true }
        Assert-Test $threwMissing 'file digest check rejects missing file'
    }
    finally {
        if (Test-Path -LiteralPath $tempFile) { Remove-Item -LiteralPath $tempFile -Force }
    }

    if ($script:SelfTestFailures -gt 0) {
        Write-Host "SELF-TEST FAILED: $($script:SelfTestFailures) failure(s)."
        return $false
    }
    Write-Host 'SELF-TEST PASSED'
    return $true
}

# --- Main -------------------------------------------------------------------

if ($SelfTest) {
    if (Invoke-SelfTest) { exit 0 } else { exit 1 }
}

try {
    Assert-ProjectRef $ProjectRef
    Assert-Sha256Hex -Value $ExpectedSha256 -Name 'ExpectedSha256'
    if ($ExpectedBytes -le 0) { throw 'ExpectedBytes must be a positive integer' }
    if (-not [string]::IsNullOrWhiteSpace($ExpectedBodySha256)) {
        Assert-Sha256Hex -Value $ExpectedBodySha256 -Name 'ExpectedBodySha256'
    }
    $expectedEnvelopeSha = $ExpectedSha256.ToLowerInvariant()
    $envelope = Assert-EnvelopeFile -Path $EnvelopePath -Sha256 $expectedEnvelopeSha -Bytes $ExpectedBytes
    $envelopeBytes = [System.IO.File]::ReadAllBytes($envelope.Path)

    $functionsUrl = Get-ManagementFunctionsUrl $ProjectRef
    $recordUrl = Get-FunctionRecordUrl $ProjectRef
    $bodyUrl = Get-FunctionBodyUrl $ProjectRef
    $updateUrl = Get-UpdateFunctionUrl -Ref $ProjectRef -EzbrSha256 $expectedEnvelopeSha
    $runtimeUrl = Get-TelemetryFunctionUrl $ProjectRef

    if (-not $Apply) {
        Write-Host 'DRY RUN: no network request sent and no token required.'
        Write-Host "Envelope: $($envelope.Path)"
        Write-Host "Envelope bytes: $($envelope.Bytes) (expected $ExpectedBytes)"
        Write-Host "Envelope SHA-256: $($envelope.Sha256) (expected $expectedEnvelopeSha)"
        Write-Host ''
        Write-Host 'Request 1 (record current function version before deploying):'
        Write-Host "  GET $recordUrl"
        Write-Host '  Authorization: Bearer <from SUPABASE_ACCESS_TOKEN, not printed>'
        Write-Host '  Accept: application/json'
        Write-Host '  Redirects: not followed'
        Write-Host ''
        Write-Host 'Request 2 (upload prebuilt envelope):'
        Write-Host "  POST $updateUrl"
        Write-Host '  Authorization: Bearer <from SUPABASE_ACCESS_TOKEN, not printed>'
        Write-Host '  Accept: application/json'
        Write-Host '  Content-Type: application/vnd.denoland.eszip'
        Write-Host "  Body: $($envelope.Bytes) bytes read from $($envelope.Path)"
        Write-Host '  Redirects: not followed'
        Write-Host ''
        Write-Host 'Request 3 (read back function record):'
        Write-Host "  GET $recordUrl"
        Write-Host '  Authorization: Bearer <from SUPABASE_ACCESS_TOKEN, not printed>'
        Write-Host "  Require: ezbr_sha256 equals $expectedEnvelopeSha"
        Write-Host ''
        Write-Host 'Request 4 (download stored body to a temp file, print byte count and SHA-256, then delete it):'
        Write-Host "  GET $bodyUrl"
        Write-Host '  Authorization: Bearer <from SUPABASE_ACCESS_TOKEN, not printed>'
        if (-not [string]::IsNullOrWhiteSpace($ExpectedBodySha256)) {
            Write-Host "  Require: body SHA-256 equals $($ExpectedBodySha256.ToLowerInvariant())"
        }
        else {
            Write-Host '  Compare: printed body SHA-256 against the recorded raw-bundle digest'
        }
        Write-Host ''
        Write-Host 'Request 5 (unauthenticated runtime refusal check):'
        Write-Host "  POST $runtimeUrl"
        Write-Host '  Content-Type: application/json'
        Write-Host '  Authorization: none (unauthenticated)'
        Write-Host '  Body: {}'
        Write-Host '  Require: HTTP 401 with body {"error":"unauthorized"}'
        Write-Host ''
        Write-Host 'DRY RUN OK: envelope verified; re-run with -Apply and SUPABASE_ACCESS_TOKEN set to deploy.'
        exit 0
    }

    $token = [Environment]::GetEnvironmentVariable('SUPABASE_ACCESS_TOKEN')
    if ([string]::IsNullOrWhiteSpace($token)) {
        throw 'SUPABASE_ACCESS_TOKEN environment variable is required with -Apply'
    }

    Write-Host "Envelope verified: $($envelope.Bytes) bytes, SHA-256 $($envelope.Sha256)"

    $client = New-NoRedirectHttpClient
    try {
        # 1. Record the current function version before changing anything.
        $before = Send-ManagementRequest -Client $client -Method ([System.Net.Http.HttpMethod]::Get) -Url $recordUrl -Token $token
        if ($before.StatusCode -eq 404) {
            Write-Host 'Current function version: none (function absent, HTTP 404)'
        }
        elseif ($before.StatusCode -ge 200 -and $before.StatusCode -lt 300) {
            $beforeRecord = $before.BodyText | ConvertFrom-Json -AsHashtable
            if ($beforeRecord.ContainsKey('version')) {
                Write-Host "Current function version: $($beforeRecord['version'])"
            }
            else {
                Write-Host 'Current function version: present but no version field in record'
            }
        }
        else {
            throw "GET current function record failed: HTTP $($before.StatusCode) $(ConvertTo-OneLine $before.BodyText)"
        }

        # 2. Upload the exact envelope bytes.
        $upload = Send-ManagementRequest -Client $client -Method ([System.Net.Http.HttpMethod]::Post) -Url $updateUrl -Token $token -BodyBytes $envelopeBytes -ContentType 'application/vnd.denoland.eszip'
        if ($upload.StatusCode -lt 200 -or $upload.StatusCode -ge 300) {
            throw "Envelope upload failed: HTTP $($upload.StatusCode) $(ConvertTo-OneLine $upload.BodyText)"
        }
        Write-Host "Envelope upload accepted: HTTP $($upload.StatusCode)"

        # 3. Read back the stored record and require ezbr_sha256 to match.
        $after = Send-ManagementRequest -Client $client -Method ([System.Net.Http.HttpMethod]::Get) -Url $recordUrl -Token $token
        if ($after.StatusCode -lt 200 -or $after.StatusCode -ge 300) {
            throw "GET function record after upload failed: HTTP $($after.StatusCode) $(ConvertTo-OneLine $after.BodyText)"
        }
        $afterRecord = $after.BodyText | ConvertFrom-Json -AsHashtable
        if (-not $afterRecord.ContainsKey('ezbr_sha256')) {
            throw 'Stored record readback has no ezbr_sha256 field'
        }
        $storedEzbrSha = ([string]$afterRecord['ezbr_sha256']).Trim().ToLowerInvariant()
        if ($storedEzbrSha -ne $expectedEnvelopeSha) {
            throw "Stored ezbr_sha256 mismatch: expected $expectedEnvelopeSha, got $storedEzbrSha"
        }
        Write-Host "Record readback: ezbr_sha256=$storedEzbrSha (matches)"
        if ($afterRecord.ContainsKey('version')) {
            Write-Host "Function version after upload: $($afterRecord['version'])"
        }

        # 4. Download the stored body to a temp file and print its digest.
        $body = Send-ManagementRequest -Client $client -Method ([System.Net.Http.HttpMethod]::Get) -Url $bodyUrl -Token $token
        if ($body.StatusCode -lt 200 -or $body.StatusCode -ge 300) {
            throw "GET stored body failed: HTTP $($body.StatusCode) $(ConvertTo-OneLine $body.BodyText)"
        }
        $tempFile = Join-Path ([System.IO.Path]::GetTempPath()) ("telemetry-body-" + [guid]::NewGuid().ToString('N') + '.bin')
        try {
            [System.IO.File]::WriteAllBytes($tempFile, $body.BodyBytes)
            $bodyInfo = Get-EnvelopeFileInfo -Path $tempFile
            Write-Host "Stored body: $($bodyInfo.Bytes) bytes, SHA-256 $($bodyInfo.Sha256)"
            if (-not [string]::IsNullOrWhiteSpace($ExpectedBodySha256)) {
                $expectedBody = $ExpectedBodySha256.ToLowerInvariant()
                if ($bodyInfo.Sha256 -ne $expectedBody) {
                    throw "Stored body SHA-256 mismatch: expected $expectedBody, got $($bodyInfo.Sha256)"
                }
                Write-Host 'Stored body SHA-256 matches -ExpectedBodySha256.'
            }
            else {
                Write-Host 'Compare the stored body SHA-256 above with the recorded raw-bundle digest; pass -ExpectedBodySha256 to enforce it.'
            }
        }
        finally {
            if (Test-Path -LiteralPath $tempFile) { Remove-Item -LiteralPath $tempFile -Force }
        }
    }
    finally {
        $client.Dispose()
    }

    # 5. Unauthenticated runtime refusal check (no Authorization header).
    $probe = Send-RuntimeUnauthenticatedProbe -Url $runtimeUrl
    if ($probe.StatusCode -ne 401) {
        throw "Runtime refusal check failed: expected HTTP 401, got $($probe.StatusCode) $(ConvertTo-OneLine $probe.BodyText)"
    }
    if ($probe.BodyText -cne '{"error":"unauthorized"}') {
        throw "Runtime refusal check body mismatch: expected {""error"":""unauthorized""}, got $(ConvertTo-OneLine $probe.BodyText)"
    }
    Write-Host 'Runtime refusal check passed: HTTP 401 {"error":"unauthorized"}'
    Write-Host 'Done.'
    exit 0
}
catch {
    $reason = ConvertTo-OneLine $_.Exception.Message
    [Console]::Error.WriteLine("deploy-telemetry-prebuilt: $reason")
    exit 1
}
