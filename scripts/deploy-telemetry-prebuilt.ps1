#requires -Version 7.0
<#
Deploy a prebuilt telemetry-ingest EZBR envelope to Supabase through the
Management API prebuilt deploy route (POST create when the function is absent,
PATCH update when it exists). See docs/telemetry-prebuilt-deploy.md for the
full operator procedure, prerequisites, rollback and known gaps.

Default is a DRY RUN: the envelope file is verified and the exact candidate
requests (both create and update) are printed without any token value; nothing
is sent.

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
    [ValidatePattern('\A[a-z]{20}\z')]
    [string]$ProjectRef,

    [Parameter(Mandatory = $true, ParameterSetName = 'Deploy')]
    [string]$EnvelopePath,

    [Parameter(Mandatory = $true, ParameterSetName = 'Deploy')]
    [ValidatePattern('\A[0-9a-fA-F]{64}\z')]
    [string]$ExpectedSha256,

    [Parameter(Mandatory = $true, ParameterSetName = 'Deploy')]
    [long]$ExpectedBytes,

    [Parameter(Mandatory = $true, ParameterSetName = 'Deploy')]
    [ValidatePattern('\A[0-9a-fA-F]{64}\z')]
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
    return ($null -ne $Value) -and ($Value -cmatch '\A[a-z]{20}\z')
}

function Assert-ProjectRef {
    param([AllowNull()][string]$Value)
    if (-not (Test-ProjectRef $Value)) {
        throw "ProjectRef must match \A[a-z]{20}\z (got '$Value')"
    }
}

function Test-Sha256Hex {
    param([AllowNull()][string]$Value)
    return ($null -ne $Value) -and ($Value -cmatch '\A[0-9a-fA-F]{64}\z')
}

function Assert-Sha256Hex {
    param([AllowNull()][string]$Value, [string]$Name)
    if (-not (Test-Sha256Hex $Value)) {
        throw "$Name must be 64 hexadecimal characters"
    }
}

function Get-BytesSha256 {
    param([AllowNull()][AllowEmptyCollection()][byte[]]$Bytes)
    if ($null -eq $Bytes) { throw 'Cannot hash a null byte buffer' }
    $hash = [System.Security.Cryptography.SHA256]::HashData($Bytes)
    return [Convert]::ToHexString($hash).ToLowerInvariant()
}

function Assert-EnvelopeFile {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$Sha256,
        [Parameter(Mandatory = $true)][long]$Bytes
    )
    Assert-Sha256Hex -Value $Sha256 -Name 'ExpectedSha256'
    if ($Bytes -le 0) { throw 'ExpectedBytes must be a positive integer' }
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "Envelope file not found: $Path"
    }
    $full = (Resolve-Path -LiteralPath $Path).Path
    try {
        $content = [System.IO.File]::ReadAllBytes($full)
    }
    catch {
        throw "Envelope file could not be read: $full"
    }
    $length = [long]$content.LongLength
    $actualSha = Get-BytesSha256 -Bytes $content
    if ($length -ne $Bytes) {
        throw "Envelope size mismatch: expected $Bytes bytes, got $length"
    }
    $expected = $Sha256.ToLowerInvariant()
    if ($actualSha -cne $expected) {
        throw "Envelope SHA-256 mismatch: expected $expected, got $actualSha"
    }
    return [pscustomobject]@{
        Path      = $full
        Content   = [byte[]]$content
        ByteCount = $length
        Sha256    = $actualSha
    }
}

function Get-ManagementFunctionsUrl {
    param([Parameter(Mandatory = $true)][string]$Ref)
    Assert-ProjectRef $Ref
    return "https://api.supabase.com/v1/projects/$Ref/functions"
}

function Get-CreateFunctionUrl {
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

function Get-UpdateFunctionUrl {
    param(
        [Parameter(Mandatory = $true)][string]$Ref,
        [Parameter(Mandatory = $true)][string]$EzbrSha256
    )
    Assert-ProjectRef $Ref
    Assert-Sha256Hex -Value $EzbrSha256 -Name 'EzbrSha256'
    $base = Get-ManagementFunctionsUrl $Ref
    $sha = $EzbrSha256.ToLowerInvariant()
    return "$base/telemetry-ingest?name=telemetry-ingest&verify_jwt=false&entrypoint_path=file:///work/supabase/functions/telemetry-ingest/index.ts&ezbr_sha256=$sha"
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

function ConvertFrom-JsonObject {
    param([AllowNull()][string]$Json, [Parameter(Mandatory = $true)][string]$Context)
    if ([string]::IsNullOrWhiteSpace($Json)) {
        throw "$Context returned an empty response body"
    }
    try {
        $parsed = $Json | ConvertFrom-Json -AsHashtable
    }
    catch {
        throw "$Context returned invalid JSON"
    }
    if (-not ($parsed -is [System.Collections.IDictionary])) {
        throw "$Context did not return a JSON object"
    }
    return $parsed
}

function Test-RecordVersion {
    param([AllowNull()][object]$Value)
    # Only a numeric JSON version can be included in audit output.
    return (($Value -is [int] -or $Value -is [long]) -and $Value -ge 0)
}

function Assert-StoredRecordDigest {
    param(
        [AllowNull()][string]$Json,
        [Parameter(Mandatory = $true)][string]$ExpectedSha256,
        [string]$Context = 'Stored record readback'
    )
    Assert-Sha256Hex -Value $ExpectedSha256 -Name 'ExpectedSha256'
    $record = ConvertFrom-JsonObject -Json $Json -Context $Context
    if (-not $record.ContainsKey('ezbr_sha256')) {
        throw "$Context has no ezbr_sha256 field"
    }
    $storedValue = $record['ezbr_sha256']
    if ($null -eq $storedValue) {
        throw "$Context has no ezbr_sha256 field"
    }
    $stored = ([string]$storedValue).Trim().ToLowerInvariant()
    $expected = $ExpectedSha256.ToLowerInvariant()
    if ($stored -cne $expected) {
        throw "$Context ezbr_sha256 mismatch: response value did not equal expected $expected"
    }
    return $stored
}

function Assert-BodyDigest {
    param(
        [AllowNull()][AllowEmptyCollection()][byte[]]$Bytes,
        [Parameter(Mandatory = $true)][string]$ExpectedSha256
    )
    Assert-Sha256Hex -Value $ExpectedSha256 -Name 'ExpectedBodySha256'
    $actual = Get-BytesSha256 -Bytes $Bytes
    $expected = $ExpectedSha256.ToLowerInvariant()
    if ($actual -cne $expected) {
        throw "Stored body SHA-256 mismatch: expected $expected, got $actual"
    }
    return $actual
}

function Assert-HttpSuccess {
    param(
        [Parameter(Mandatory = $true)][int]$StatusCode,
        [Parameter(Mandatory = $true)][string]$Operation
    )
    if ($StatusCode -lt 200 -or $StatusCode -gt 299) {
        throw "$Operation failed: HTTP $StatusCode"
    }
}

function Select-DeployRoute {
    param([Parameter(Mandatory = $true)][int]$CurrentFunctionStatus)
    if ($CurrentFunctionStatus -eq 404) { return 'Create' }
    if ($CurrentFunctionStatus -ge 200 -and $CurrentFunctionStatus -le 299) { return 'Update' }
    throw "GET current function record failed: HTTP $CurrentFunctionStatus (expected 2xx for update or 404 for create)"
}

function Assert-RuntimeProbeResult {
    param(
        [Parameter(Mandatory = $true)][int]$StatusCode,
        [AllowNull()][string]$BodyText
    )
    if ($StatusCode -ne 401) {
        throw "Runtime refusal check failed: expected HTTP 401, got HTTP $StatusCode"
    }
    if ($BodyText -cne '{"error":"unauthorized"}') {
        throw "Runtime refusal check body mismatch: HTTP 401 response body did not equal the exact expected body {""error"":""unauthorized""}"
    }
}

function Test-AccessToken {
    param([AllowNull()][string]$Value)
    if ([string]::IsNullOrEmpty($Value)) { return $false }
    return [regex]::IsMatch($Value, '\A[^\s\u0000-\u001F\u007F-\u009F]+\z')
}

function Get-RequiredAccessToken {
    param([AllowNull()][string]$Value)
    if ([string]::IsNullOrEmpty($Value)) {
        throw 'SUPABASE_ACCESS_TOKEN environment variable is required with -Apply'
    }
    if (-not (Test-AccessToken $Value)) {
        throw 'SUPABASE_ACCESS_TOKEN contains whitespace or control characters'
    }
    return $Value
}

function New-BearerAuthHeader {
    param([Parameter(Mandatory = $true)][string]$Token)
    if (-not (Test-AccessToken $Token)) {
        throw 'Access token contains whitespace or control characters'
    }
    return [System.Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $Token)
}

function Protect-ErrorText {
    param([AllowNull()][string]$Text, [AllowNull()][string]$Token)
    if ($null -eq $Text) { return '' }
    if ([string]::IsNullOrEmpty($Token)) { return $Text }
    return $Text.Replace($Token, '<redacted>')
}

function Format-ErrorLine {
    param([AllowNull()][string]$Text, [AllowNull()][string]$Token)
    # Redact before truncating so the 300-character cutoff cannot leave a token
    # prefix behind. Inner errors never embed untrusted response body excerpts.
    return ConvertTo-OneLine (Protect-ErrorText -Text $Text -Token $Token)
}

# --- Network helpers --------------------------------------------------------

function New-NoRedirectHttpHandler {
    $handler = [System.Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.UseCookies = $false
    return $handler
}

function New-NoRedirectHttpClient {
    $handler = New-NoRedirectHttpHandler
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
        [string]$Accept = 'application/json',
        [byte[]]$BodyBytes = $null,
        [AllowNull()][string]$ContentType = $null,
        [switch]$BinaryResponse
    )
    $request = [System.Net.Http.HttpRequestMessage]::new($Method, $Url)
    try {
        $request.Headers.Authorization = New-BearerAuthHeader -Token $Token
        [void]$request.Headers.Accept.Add([System.Net.Http.Headers.MediaTypeWithQualityHeaderValue]::Parse($Accept))
        if ($null -ne $BodyBytes) {
            if ([string]::IsNullOrWhiteSpace($ContentType)) {
                throw 'ContentType is required when BodyBytes is supplied'
            }
            $content = [System.Net.Http.ByteArrayContent]::new($BodyBytes)
            $content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse($ContentType)
            $request.Content = $content
        }
        $response = $Client.SendAsync($request).GetAwaiter().GetResult()
        try {
            $respBytes = $response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
            $respText = $null
            if (-not $BinaryResponse) {
                $respText = [System.Text.Encoding]::UTF8.GetString($respBytes)
            }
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

# --- Dry run ----------------------------------------------------------------

function Get-DryRunLines {
    param(
        [Parameter(Mandatory = $true)][string]$EnvelopeFilePath,
        [Parameter(Mandatory = $true)][long]$EnvelopeByteCount,
        [Parameter(Mandatory = $true)][string]$EnvelopeSha256,
        [Parameter(Mandatory = $true)][string]$ExpectedBodySha256,
        [Parameter(Mandatory = $true)][string]$Ref
    )
    Assert-ProjectRef $Ref
    Assert-Sha256Hex -Value $EnvelopeSha256 -Name 'EnvelopeSha256'
    Assert-Sha256Hex -Value $ExpectedBodySha256 -Name 'ExpectedBodySha256'
    $envSha = $EnvelopeSha256.ToLowerInvariant()
    $bodySha = $ExpectedBodySha256.ToLowerInvariant()
    $recordUrl = Get-FunctionRecordUrl $Ref
    $createUrl = Get-CreateFunctionUrl -Ref $Ref -EzbrSha256 $envSha
    $updateUrl = Get-UpdateFunctionUrl -Ref $Ref -EzbrSha256 $envSha
    $bodyUrl = Get-FunctionBodyUrl $Ref
    $runtimeUrl = Get-TelemetryFunctionUrl $Ref
    return @(
        'DRY RUN: no network request sent and no token required.'
        "Envelope: $EnvelopeFilePath"
        "Envelope bytes: $EnvelopeByteCount"
        "Envelope SHA-256: $envSha"
        ''
        'Request 1 (GET current function record; its status chooses the deploy route only with -Apply):'
        "  GET $recordUrl"
        '  Authorization: Bearer <from SUPABASE_ACCESS_TOKEN, not printed>'
        '  Accept: application/json'
        '  Redirects: not followed'
        ''
        'Request 2a (CREATE candidate, chosen only with -Apply and only if Request 1 returns HTTP 404; proven on a personal test project):'
        "  POST $createUrl"
        '  Authorization: Bearer <from SUPABASE_ACCESS_TOKEN, not printed>'
        '  Accept: application/json'
        '  Content-Type: application/vnd.denoland.eszip'
        "  Body: $EnvelopeByteCount bytes read from $EnvelopeFilePath"
        '  Redirects: not followed'
        ''
        'Request 2b (UPDATE candidate, chosen only with -Apply and only if Request 1 returns 2xx; proven with an identical envelope only):'
        "  PATCH $updateUrl"
        '  Authorization: Bearer <from SUPABASE_ACCESS_TOKEN, not printed>'
        '  Accept: application/json'
        '  Content-Type: application/vnd.denoland.eszip'
        "  Body: $EnvelopeByteCount bytes read from $EnvelopeFilePath"
        '  Redirects: not followed'
        ''
        'Request 3 (read back function record after upload):'
        "  GET $recordUrl"
        '  Authorization: Bearer <from SUPABASE_ACCESS_TOKEN, not printed>'
        '  Accept: application/json'
        '  Redirects: not followed'
        "  Require: ezbr_sha256 equals $envSha"
        ''
        'Request 4 (download stored body into memory, print byte count and SHA-256, no temp file):'
        "  GET $bodyUrl"
        '  Authorization: Bearer <from SUPABASE_ACCESS_TOKEN, not printed>'
        '  Accept: application/octet-stream'
        '  Redirects: not followed'
        "  Require: body SHA-256 equals $bodySha"
        ''
        'Request 5 (unauthenticated runtime refusal check):'
        "  POST $runtimeUrl"
        '  Content-Type: application/json'
        '  Authorization: none (unauthenticated)'
        '  Body: {}'
        '  Redirects: not followed'
        '  Require: HTTP 401 with body {"error":"unauthorized"}'
        ''
        'DRY RUN OK: envelope verified; re-run the same command with -Apply and SUPABASE_ACCESS_TOKEN set to deploy.'
    )
}

function Show-DryRun {
    param(
        [Parameter(Mandatory = $true)][string]$EnvelopeFilePath,
        [Parameter(Mandatory = $true)][long]$EnvelopeByteCount,
        [Parameter(Mandatory = $true)][string]$EnvelopeSha256,
        [Parameter(Mandatory = $true)][string]$ExpectedBodySha256,
        [Parameter(Mandatory = $true)][string]$Ref
    )
    $lines = Get-DryRunLines -EnvelopeFilePath $EnvelopeFilePath -EnvelopeByteCount $EnvelopeByteCount -EnvelopeSha256 $EnvelopeSha256 -ExpectedBodySha256 $ExpectedBodySha256 -Ref $Ref
    foreach ($line in $lines) {
        Write-Host $line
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

    function Test-Throws {
        param([scriptblock]$Action)
        try {
            & $Action | Out-Null
            return $false
        }
        catch {
            return $true
        }
    }

    function Get-SyntheticLoggedError {
        param([scriptblock]$Action, [AllowNull()][string]$Token)
        try {
            & $Action | Out-Null
            return ''
        }
        catch {
            return "deploy-telemetry-prebuilt: $(Format-ErrorLine -Text $_.Exception.Message -Token $Token)"
        }
    }

    $validRef = 'abcdefghijklmnopqrst'
    Assert-Test (Test-ProjectRef $validRef) 'project ref accepts 20 lowercase letters'
    Assert-Test (-not (Test-ProjectRef 'abcdefghijklmnopqrs')) 'project ref rejects 19 characters'
    Assert-Test (-not (Test-ProjectRef 'abcdefghijklmnopqrstu')) 'project ref rejects 21 characters'
    Assert-Test (-not (Test-ProjectRef 'ABCDEFGHIJKLMNOPQRST')) 'project ref rejects uppercase'
    Assert-Test (-not (Test-ProjectRef 'abcdefghijklmnopqrs1')) 'project ref rejects digit'
    Assert-Test (-not (Test-ProjectRef '')) 'project ref rejects empty string'
    Assert-Test (-not (Test-ProjectRef ($validRef + "`n"))) 'project ref rejects trailing newline'
    Assert-Test (-not (Test-ProjectRef ($validRef + "`r`n"))) 'project ref rejects trailing CRLF'

    $validSha = '1f059e4051226ff163823c203ad01c175eeab08671ade813385541ee6558f233'
    $validBodySha = '5c79941267241b77577a0a00b59fce2ce89a88db546f9246c39ecfdd06d151dd'
    Assert-Test (Test-Sha256Hex $validSha) 'sha256 accepts 64 lowercase hex'
    Assert-Test (Test-Sha256Hex ($validSha.ToUpperInvariant())) 'sha256 accepts 64 uppercase hex'
    Assert-Test (-not (Test-Sha256Hex $validSha.Substring(0, 63))) 'sha256 rejects 63 characters'
    Assert-Test (-not (Test-Sha256Hex ($validSha.Substring(0, 63) + 'g'))) 'sha256 rejects non-hex'
    Assert-Test (-not (Test-Sha256Hex '')) 'sha256 rejects empty string'
    Assert-Test (-not (Test-Sha256Hex ($validSha + "`n"))) 'sha256 rejects trailing newline'

    $base = "https://api.supabase.com/v1/projects/$validRef/functions"
    Assert-Test ((Get-ManagementFunctionsUrl $validRef) -ceq $base) 'management functions URL construction'
    $expectedCreate = "${base}?slug=telemetry-ingest&name=telemetry-ingest&verify_jwt=false&entrypoint_path=file:///work/supabase/functions/telemetry-ingest/index.ts&ezbr_sha256=$validSha"
    $actualCreate = Get-CreateFunctionUrl -Ref $validRef -EzbrSha256 $validSha.ToUpperInvariant()
    Assert-Test ($actualCreate -ceq $expectedCreate) 'create URL construction is exact'
    $expectedUpdate = "$base/telemetry-ingest?name=telemetry-ingest&verify_jwt=false&entrypoint_path=file:///work/supabase/functions/telemetry-ingest/index.ts&ezbr_sha256=$validSha"
    $actualUpdate = Get-UpdateFunctionUrl -Ref $validRef -EzbrSha256 $validSha.ToUpperInvariant()
    Assert-Test ($actualUpdate -ceq $expectedUpdate) 'update URL construction is exact'
    Assert-Test (-not $actualCreate.Contains('token') -and -not $actualCreate.Contains('Bearer')) 'create URL contains no token'
    Assert-Test (-not $actualUpdate.Contains('token') -and -not $actualUpdate.Contains('Bearer')) 'update URL contains no token'
    Assert-Test ((Get-FunctionRecordUrl $validRef) -ceq "$base/telemetry-ingest") 'function record URL construction'
    Assert-Test ((Get-FunctionBodyUrl $validRef) -ceq "$base/telemetry-ingest/body") 'function body URL construction'
    Assert-Test ((Get-TelemetryFunctionUrl $validRef) -ceq "https://$validRef.supabase.co/functions/v1/telemetry-ingest") 'runtime function URL construction'

    Assert-Test (Test-Throws { Get-CreateFunctionUrl -Ref 'short' -EzbrSha256 $validSha }) 'invalid project ref is rejected by create URL construction'
    Assert-Test (Test-Throws { Get-UpdateFunctionUrl -Ref 'short' -EzbrSha256 $validSha }) 'invalid project ref is rejected by update URL construction'

    Assert-Test ((Select-DeployRoute -CurrentFunctionStatus 404) -ceq 'Create') 'route selects create on 404'
    Assert-Test ((Select-DeployRoute -CurrentFunctionStatus 200) -ceq 'Update') 'route selects update on 200'
    Assert-Test ((Select-DeployRoute -CurrentFunctionStatus 201) -ceq 'Update') 'route selects update on 201'
    Assert-Test ((Select-DeployRoute -CurrentFunctionStatus 204) -ceq 'Update') 'route selects update on 204'
    Assert-Test (Test-Throws { Select-DeployRoute -CurrentFunctionStatus 301 }) 'route rejects 3xx status'
    Assert-Test (Test-Throws { Select-DeployRoute -CurrentFunctionStatus 302 }) 'route rejects 302 status'
    Assert-Test (Test-Throws { Select-DeployRoute -CurrentFunctionStatus 403 }) 'route rejects 4xx status other than 404'
    Assert-Test (Test-Throws { Select-DeployRoute -CurrentFunctionStatus 500 }) 'route rejects 5xx status'

    Assert-Test (-not (Test-Throws { Assert-HttpSuccess -StatusCode 200 -Operation 'test' })) 'http success accepts 200'
    Assert-Test (-not (Test-Throws { Assert-HttpSuccess -StatusCode 204 -Operation 'test' })) 'http success accepts 204'
    Assert-Test (Test-Throws { Assert-HttpSuccess -StatusCode 301 -Operation 'test' }) 'http success refuses 3xx redirect'
    Assert-Test (Test-Throws { Assert-HttpSuccess -StatusCode 302 -Operation 'test' }) 'http success refuses 302 redirect'
    Assert-Test (Test-Throws { Assert-HttpSuccess -StatusCode 404 -Operation 'test' }) 'http success refuses 404'
    Assert-Test (Test-Throws { Assert-HttpSuccess -StatusCode 500 -Operation 'test' }) 'http success refuses 500'

    $recordJson = '{"ezbr_sha256":"' + $validSha + '"}'
    Assert-Test ((Assert-StoredRecordDigest -Json $recordJson -ExpectedSha256 $validSha.ToUpperInvariant()) -ceq $validSha) 'record digest readback accepts matching digest'
    Assert-Test (Test-Throws { Assert-StoredRecordDigest -Json '{"name":"telemetry-ingest"}' -ExpectedSha256 $validSha }) 'record digest readback rejects missing ezbr_sha256'
    Assert-Test (Test-Throws { Assert-StoredRecordDigest -Json ('{"ezbr_sha256":"' + ('0' * 64) + '"}') -ExpectedSha256 $validSha }) 'record digest readback rejects mismatch'
    Assert-Test (Test-Throws { Assert-StoredRecordDigest -Json 'null' -ExpectedSha256 $validSha }) 'record digest readback rejects non-object JSON'
    Assert-Test (Test-Throws { Assert-StoredRecordDigest -Json '' -ExpectedSha256 $validSha }) 'record digest readback rejects empty body'

    $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes('stored-body-selftest')
    $bodySha = Get-BytesSha256 -Bytes $bodyBytes
    Assert-Test ((Assert-BodyDigest -Bytes $bodyBytes -ExpectedSha256 $bodySha.ToUpperInvariant()) -ceq $bodySha) 'body digest accepts matching digest'
    Assert-Test (Test-Throws { Assert-BodyDigest -Bytes $bodyBytes -ExpectedSha256 ('0' * 64) }) 'body digest rejects mismatch'
    Assert-Test (Test-Throws { Assert-BodyDigest -Bytes $bodyBytes -ExpectedSha256 ($bodySha + "`n") }) 'body digest rejects invalid expected digest'

    Assert-Test (-not (Test-Throws { Assert-RuntimeProbeResult -StatusCode 401 -BodyText '{"error":"unauthorized"}' })) 'runtime probe accepts 401 unauthorized body'
    Assert-Test (Test-Throws { Assert-RuntimeProbeResult -StatusCode 200 -BodyText '{"error":"unauthorized"}' }) 'runtime probe rejects non-401 status'
    Assert-Test (Test-Throws { Assert-RuntimeProbeResult -StatusCode 401 -BodyText '{"code":401,"message":"Missing authorization header"}' }) 'runtime probe rejects gateway 401 body mismatch'
    Assert-Test (Test-Throws { Assert-RuntimeProbeResult -StatusCode 401 -BodyText '{"error":"other"}' }) 'runtime probe rejects handler body mismatch'
    Assert-Test (Test-Throws { Assert-RuntimeProbeResult -StatusCode 301 -BodyText '' }) 'runtime probe refuses 3xx'

    $sendToken = 'sentinel-token-value-for-selftest-9f3a'
    Assert-Test (Test-AccessToken $sendToken) 'token accepts value without whitespace or controls'
    Assert-Test (-not (Test-AccessToken ($sendToken + "`n"))) 'token rejects trailing newline'
    Assert-Test (-not (Test-AccessToken ($sendToken + "`r`nX-Injected: 1"))) 'token rejects CRLF injection'
    Assert-Test (-not (Test-AccessToken 'has space')) 'token rejects whitespace'
    Assert-Test (-not (Test-AccessToken "tab`there")) 'token rejects tab'
    Assert-Test (-not (Test-AccessToken ('ctrl' + [char]1 + 'char'))) 'token rejects control character'
    Assert-Test ((Get-RequiredAccessToken $sendToken) -ceq $sendToken) 'required token returns valid token'
    Assert-Test (Test-Throws { Get-RequiredAccessToken $null }) 'missing token refused for -Apply (null)'
    Assert-Test (Test-Throws { Get-RequiredAccessToken '' }) 'missing token refused for -Apply (empty)'
    Assert-Test (Test-Throws { Get-RequiredAccessToken ($sendToken + "`n") }) 'invalid token refused for -Apply'
    $authHeader = New-BearerAuthHeader -Token $sendToken
    Assert-Test (($authHeader.Scheme -ceq 'Bearer') -and ($authHeader.Parameter -ceq $sendToken)) 'bearer header uses AuthenticationHeaderValue'
    Assert-Test (Test-Throws { New-BearerAuthHeader -Token ($sendToken + "`r`nX-Injected: 1") }) 'bearer header rejects CRLF injection'
    Assert-Test ((Protect-ErrorText -Text "failed with token $sendToken here" -Token $sendToken) -ceq 'failed with token <redacted> here') 'error text redacts token'
    Assert-Test ((Protect-ErrorText -Text 'plain error' -Token $null) -ceq 'plain error') 'error text redaction handles null token'

    # Offline synthetic error-handling tests: no network and no real secrets.
    Assert-Test (Test-RecordVersion -Value ([long]3)) 'audit accepts numeric version'
    Assert-Test (-not (Test-RecordVersion -Value "3`ncanary")) 'audit refuses untrusted version text'
    Assert-Test (-not (Test-RecordVersion -Value @(1, 2))) 'audit refuses version arrays'
    $boundaryPrefix = 'canary-7f3a9c2e'
    $boundaryToken = $boundaryPrefix + ('Q' * 64)
    $routeErrorLogged = Get-SyntheticLoggedError -Action { Select-DeployRoute -CurrentFunctionStatus 403 } -Token $boundaryToken
    Assert-Test ($routeErrorLogged.Contains('GET current function record failed: HTTP 403')) 'route failure keeps operation and status'
    $uploadErrorLogged = Get-SyntheticLoggedError -Action { Assert-HttpSuccess -StatusCode 500 -Operation 'Envelope upload (update (PATCH))' } -Token $boundaryToken
    Assert-Test ($uploadErrorLogged.Contains('Envelope upload (update (PATCH)) failed: HTTP 500')) 'http failure keeps operation and status'

    $boundaryBody = ('A' * 180) + ' ' + $boundaryToken + ' trailer'
    $probeStatusLogged = Get-SyntheticLoggedError -Action { Assert-RuntimeProbeResult -StatusCode 200 -BodyText $boundaryBody } -Token $boundaryToken
    Assert-Test ((-not $probeStatusLogged.Contains($boundaryToken)) -and (-not $probeStatusLogged.Contains($boundaryPrefix))) 'boundary canary in runtime probe status error is not logged' "logged: $probeStatusLogged"
    Assert-Test ($probeStatusLogged.Contains('Runtime refusal check failed') -and $probeStatusLogged.Contains('HTTP 401') -and $probeStatusLogged.Contains('HTTP 200')) 'runtime probe status error keeps operation and status codes'

    $probeBodyLogged = Get-SyntheticLoggedError -Action { Assert-RuntimeProbeResult -StatusCode 401 -BodyText $boundaryBody } -Token $boundaryToken
    Assert-Test ((-not $probeBodyLogged.Contains($boundaryToken)) -and (-not $probeBodyLogged.Contains($boundaryPrefix))) 'boundary canary in runtime probe body mismatch is not logged' "logged: $probeBodyLogged"
    Assert-Test ($probeBodyLogged.Contains('Runtime refusal check body mismatch') -and $probeBodyLogged.Contains('HTTP 401')) 'runtime probe body mismatch keeps operation name and status'

    $boundaryRecordJson = '{"ezbr_sha256":"' + $boundaryToken + '"}'
    $recordMismatchLogged = Get-SyntheticLoggedError -Action { Assert-StoredRecordDigest -Json $boundaryRecordJson -ExpectedSha256 $validSha } -Token $boundaryToken
    Assert-Test ((-not $recordMismatchLogged.Contains($boundaryToken)) -and (-not $recordMismatchLogged.Contains($boundaryPrefix))) 'boundary canary in stored record mismatch is not logged' "logged: $recordMismatchLogged"
    Assert-Test ($recordMismatchLogged.Contains('ezbr_sha256 mismatch') -and $recordMismatchLogged.Contains($validSha)) 'stored record mismatch keeps reason and expected digest'

    $uploadErrorMessage = 'Envelope upload (update (PATCH)) failed: HTTP 500 '
    $nestedBoundaryText = $uploadErrorMessage + ('B' * (300 - $uploadErrorMessage.Length - 20)) + $boundaryToken + ' trailer'
    $nestedBoundaryLogged = Get-SyntheticLoggedError -Action { throw $nestedBoundaryText } -Token $boundaryToken
    Assert-Test ($nestedBoundaryLogged.Contains('<redacted>')) 'nested error crossing old cutoff redacts token before truncation'
    Assert-Test ((-not $nestedBoundaryLogged.Contains($boundaryToken)) -and (-not $nestedBoundaryLogged.Contains($boundaryPrefix))) 'nested error crossing old cutoff logs no canary or prefix' "logged: $nestedBoundaryLogged"
    Assert-Test ($nestedBoundaryLogged.Contains('Envelope upload (update (PATCH)) failed: HTTP 500')) 'nested error keeps operation and status after redaction'

    $shortTokenPrefix = 's3cr3t'
    $shortToken = $shortTokenPrefix + 'X9'
    $shortProbeLogged = Get-SyntheticLoggedError -Action { Assert-RuntimeProbeResult -StatusCode 401 -BodyText ('{"error":"' + $shortToken + '"}') } -Token $shortToken
    Assert-Test ((-not $shortProbeLogged.Contains($shortToken)) -and (-not $shortProbeLogged.Contains($shortTokenPrefix))) 'short token in runtime probe body mismatch is not logged' "logged: $shortProbeLogged"
    $shortNestedLogged = Get-SyntheticLoggedError -Action { throw "GET current function record failed: HTTP 403: upstream said $shortToken" } -Token $shortToken
    Assert-Test ((-not $shortNestedLogged.Contains($shortToken)) -and (-not $shortNestedLogged.Contains($shortTokenPrefix))) 'short token in nested error is not logged' "logged: $shortNestedLogged"
    Assert-Test ($shortNestedLogged.Contains('<redacted>') -and $shortNestedLogged.Contains('HTTP 403')) 'short token nested error keeps redaction marker and status'

    $handler = New-NoRedirectHttpHandler
    try {
        Assert-Test ($handler.AllowAutoRedirect -eq $false) 'HTTP handler disables auto redirect'
        Assert-Test ($handler.UseCookies -eq $false) 'HTTP handler disables cookies'
    }
    finally {
        $handler.Dispose()
    }

    $tempDir = [System.IO.Path]::GetTempPath()
    $tempFile = Join-Path $tempDir ("telemetry-selftest-" + [guid]::NewGuid().ToString('N') + '.bin')
    try {
        $content = [System.Text.Encoding]::UTF8.GetBytes("prebuilt-envelope-selftest`n")
        [System.IO.File]::WriteAllBytes($tempFile, $content)
        $knownSha = '214a096e9527f36504f2f31a3ed1be024bfd70ee9878f76b777ff710d5cb8911'
        $knownBytes = 27

        $info = Assert-EnvelopeFile -Path $tempFile -Sha256 $knownSha -Bytes $knownBytes
        Assert-Test ($info.ByteCount -eq $knownBytes) 'file digest check reports byte count'
        Assert-Test ($info.Sha256 -ceq $knownSha) 'file digest check reports sha256'
        Assert-Test (([Convert]::ToHexString($info.Content)) -ceq ([Convert]::ToHexString($content))) 'file digest check returns exact in-memory buffer'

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

    $previousToken = [Environment]::GetEnvironmentVariable('SUPABASE_ACCESS_TOKEN', 'Process')
    try {
        [Environment]::SetEnvironmentVariable('SUPABASE_ACCESS_TOKEN', $sendToken, 'Process')
        $captured = @(& {
                Show-DryRun -EnvelopeFilePath 'C:\temp\telemetry.ezbr' -EnvelopeByteCount 825942 -EnvelopeSha256 $validSha -ExpectedBodySha256 $validBodySha -Ref $validRef
            } 6>&1)
        $dryRunText = ($captured | ForEach-Object { $_.ToString() }) -join "`n"
        Assert-Test ($dryRunText -cnotmatch [regex]::Escape($sendToken)) 'dry run prints no token when SUPABASE_ACCESS_TOKEN is set'
        Assert-Test ($dryRunText.Contains("POST ${base}?slug=telemetry-ingest&name=telemetry-ingest")) 'dry run prints create candidate request'
        Assert-Test ($dryRunText.Contains("PATCH ${base}/telemetry-ingest?name=telemetry-ingest")) 'dry run prints update candidate request'
        Assert-Test ($dryRunText.Contains('chosen only with -Apply')) 'dry run says route is chosen only with -Apply'
        Assert-Test ($dryRunText.Contains('Accept: application/octet-stream')) 'dry run prints binary Accept header'
    }
    finally {
        [Environment]::SetEnvironmentVariable('SUPABASE_ACCESS_TOKEN', $previousToken, 'Process')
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

$token = $null
try {
    Assert-ProjectRef $ProjectRef
    Assert-Sha256Hex -Value $ExpectedSha256 -Name 'ExpectedSha256'
    Assert-Sha256Hex -Value $ExpectedBodySha256 -Name 'ExpectedBodySha256'
    if ($ExpectedBytes -le 0) { throw 'ExpectedBytes must be a positive integer' }
    $expectedEnvelopeSha = $ExpectedSha256.ToLowerInvariant()
    $expectedBodySha = $ExpectedBodySha256.ToLowerInvariant()
    $envelope = Assert-EnvelopeFile -Path $EnvelopePath -Sha256 $expectedEnvelopeSha -Bytes $ExpectedBytes

    $recordUrl = Get-FunctionRecordUrl $ProjectRef
    $createUrl = Get-CreateFunctionUrl -Ref $ProjectRef -EzbrSha256 $expectedEnvelopeSha
    $updateUrl = Get-UpdateFunctionUrl -Ref $ProjectRef -EzbrSha256 $expectedEnvelopeSha
    $bodyUrl = Get-FunctionBodyUrl $ProjectRef
    $runtimeUrl = Get-TelemetryFunctionUrl $ProjectRef

    if (-not $Apply) {
        Show-DryRun -EnvelopeFilePath $envelope.Path -EnvelopeByteCount $envelope.ByteCount -EnvelopeSha256 $envelope.Sha256 -ExpectedBodySha256 $expectedBodySha -Ref $ProjectRef
        exit 0
    }

    $token = [Environment]::GetEnvironmentVariable('SUPABASE_ACCESS_TOKEN')
    $token = Get-RequiredAccessToken -Value $token

    Write-Host "Envelope verified: $($envelope.ByteCount) bytes, SHA-256 $($envelope.Sha256)"

    $client = New-NoRedirectHttpClient
    try {
        # 1. Record the current function record/version, and choose create vs update.
        $before = Send-ManagementRequest -Client $client -Method ([System.Net.Http.HttpMethod]::Get) -Url $recordUrl -Token $token -Accept 'application/json'
        $route = Select-DeployRoute -CurrentFunctionStatus $before.StatusCode
        if ($route -ceq 'Create') {
            Write-Host 'Current function version: none (function absent, HTTP 404)'
            $deployMethod = [System.Net.Http.HttpMethod]::Post
            $deployUrl = $createUrl
            $routeName = 'create (POST)'
        }
        else {
            $beforeRecord = ConvertFrom-JsonObject -Json $before.BodyText -Context 'GET current function record'
            if ($beforeRecord.ContainsKey('version') -and (Test-RecordVersion -Value $beforeRecord['version'])) {
                Write-Host "Current function version: $($beforeRecord['version']) (recorded for the audit trail only)"
            }
            else {
                Write-Host 'Current function version: unavailable or invalid (recorded for the audit trail only)'
            }
            $deployMethod = [System.Net.Http.HttpMethod]::Patch
            $deployUrl = $updateUrl
            $routeName = 'update (PATCH)'
        }

        # 2. Upload the exact in-memory envelope buffer using the selected route.
        $upload = Send-ManagementRequest -Client $client -Method $deployMethod -Url $deployUrl -Token $token -Accept 'application/json' -BodyBytes $envelope.Content -ContentType 'application/vnd.denoland.eszip'
        Assert-HttpSuccess -StatusCode $upload.StatusCode -Operation "Envelope upload ($routeName)"
        Write-Host "Envelope upload accepted via ${routeName}: HTTP $($upload.StatusCode)"

        # 3. Read back the stored record and require ezbr_sha256 to match.
        $after = Send-ManagementRequest -Client $client -Method ([System.Net.Http.HttpMethod]::Get) -Url $recordUrl -Token $token -Accept 'application/json'
        Assert-HttpSuccess -StatusCode $after.StatusCode -Operation 'GET function record after upload'
        $storedEzbrSha = Assert-StoredRecordDigest -Json $after.BodyText -ExpectedSha256 $expectedEnvelopeSha -Context 'Stored record readback'
        Write-Host "Record readback: ezbr_sha256=$storedEzbrSha (matches)"
        $afterRecord = ConvertFrom-JsonObject -Json $after.BodyText -Context 'Stored record readback'
        if ($afterRecord.ContainsKey('version') -and (Test-RecordVersion -Value $afterRecord['version'])) {
            Write-Host "Function version after upload: $($afterRecord['version']) (audit trail only)"
        }

        # 4. Download the stored body in memory and require -ExpectedBodySha256.
        $body = Send-ManagementRequest -Client $client -Method ([System.Net.Http.HttpMethod]::Get) -Url $bodyUrl -Token $token -Accept 'application/octet-stream' -BinaryResponse
        if ($body.StatusCode -lt 200 -or $body.StatusCode -gt 299) {
            throw "GET stored body failed: HTTP $($body.StatusCode)"
        }
        $actualBodySha = Assert-BodyDigest -Bytes $body.BodyBytes -ExpectedSha256 $expectedBodySha
        Write-Host "Stored body: $($body.BodyBytes.LongLength) bytes, SHA-256 $actualBodySha"
        Write-Host 'Stored body SHA-256 matches -ExpectedBodySha256.'
    }
    finally {
        $client.Dispose()
    }

    # 5. Unauthenticated runtime refusal check (no Authorization header).
    $probe = Send-RuntimeUnauthenticatedProbe -Url $runtimeUrl
    Assert-RuntimeProbeResult -StatusCode $probe.StatusCode -BodyText $probe.BodyText
    Write-Host 'Runtime refusal check passed: HTTP 401 {"error":"unauthorized"}'
    Write-Host 'Done.'
    exit 0
}
catch {
    $reason = Format-ErrorLine -Text $_.Exception.Message -Token $token
    [Console]::Error.WriteLine("deploy-telemetry-prebuilt: $reason")
    exit 1
}
