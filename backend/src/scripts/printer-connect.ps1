param (
    [Parameter(Mandatory = $true)]
    [string]$Ip,

    [Parameter(Mandatory = $false)]
    [string]$RequestedShare = ''
)

$ErrorActionPreference = 'Continue'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-JsonUtf8 {
    param([Parameter(Mandatory = $true)]$Obj)
    [Console]::OutputEncoding = $utf8NoBom
    $OutputEncoding = $utf8NoBom
    $json = $Obj | ConvertTo-Json -Depth 4 -Compress
    [Console]::Out.WriteLine($json)
}

function Invoke-NetCommand {
    param([string[]]$Arguments)
    # net.exe grava na codificação OEM do console (ex.: CP850 em Windows PT-BR)
    $prevEncoding = [Console]::OutputEncoding
    try {
        $oemCp = [System.Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage
        [Console]::OutputEncoding = [System.Text.Encoding]::GetEncoding($oemCp)
    } catch {}
    try {
        $out = & net.exe @Arguments 2>&1
        $code = $LASTEXITCODE
        return [PSCustomObject]@{
            ExitCode = $code
            Lines = @($out | ForEach-Object { [string]$_ })
            Text = ((@($out | ForEach-Object { [string]$_ })) -join ' ').Trim()
        }
    } finally {
        [Console]::OutputEncoding = $prevEncoding
    }
}

$user = 'impressora'
$pass = 'impressora'
$ipc = "\\$Ip\IPC$"
$rootUnc = "\\$Ip"

try {
    # Salva credencial no Gerenciador de Credenciais para o Spooler manter acesso à impressora
    & cmdkey.exe /add:"$Ip" /user:"$Ip\$user" /pass:"$pass" 2>$null | Out-Null

    # Remove eventuais sessões antigas sem falhar caso não existam (NET HELPMSG 2250)
    $null = Invoke-NetCommand -Arguments @('use', $ipc, '/delete', '/y')
    $null = Invoke-NetCommand -Arguments @('use', $rootUnc, '/delete', '/y')

    # Autentica em \\IP\IPC$ com impressora / impressora
    $authRes = Invoke-NetCommand -Arguments @('use', $ipc, $pass, "/user:$Ip\$user", '/persistent:yes')
    if ($authRes.ExitCode -ne 0) {
        $authRes = Invoke-NetCommand -Arguments @('use', $ipc, $pass, "/user:$user", '/persistent:yes')
        if ($authRes.ExitCode -ne 0) {
            Write-JsonUtf8 @{
                ok = $false
                ip = $Ip
                error = "Falha ao autenticar em \\$Ip com usuário 'impressora': $($authRes.Text)"
            }
            exit 0
        }
    }

    $discovered = @()
    if (-not [string]::IsNullOrWhiteSpace($RequestedShare)) {
        $discovered += $RequestedShare.Trim()
    } else {
        # 1. Descobre compartilhamentos de impressão via net view \\IP
        $viewRes = Invoke-NetCommand -Arguments @('view', $rootUnc)
        foreach ($line in $viewRes.Lines) {
            if ($line -match '^(.+?)\s{2,}(Impress[aã]o|Print)\b') {
                $sName = $Matches[1].Trim()
                if ($sName -and ($discovered -notcontains $sName)) {
                    $discovered += $sName
                }
            }
        }

        # 2. Fallback via Get-Printer -ComputerName
        if ($discovered.Count -eq 0) {
            try {
                $remotePrinters = Get-Printer -ComputerName $Ip -ErrorAction SilentlyContinue | Where-Object { $_.Shared -and $_.ShareName }
                foreach ($rp in $remotePrinters) {
                    if ($discovered -notcontains $rp.ShareName) {
                        $discovered += $rp.ShareName
                    }
                }
            } catch {}
        }
    }

    if ($discovered.Count -eq 0) {
        Write-JsonUtf8 @{
            ok = $false
            ip = $Ip
            error = "Nenhuma impressora compartilhada foi encontrada em \\$Ip. Verifique se o compartilhamento está ativo no computador remoto."
        }
        exit 0
    }

    $installed = @()
    $errors = @()
    foreach ($sName in $discovered) {
        $unc = "\\$Ip\$sName"
        try {
            Add-Printer -ConnectionName $unc -ErrorAction Stop
            $installed += [PSCustomObject]@{ shareName = $sName; uncPath = $unc; method = 'Add-Printer' }
        } catch {
            try {
                $proc = Start-Process -FilePath 'rundll32.exe' -ArgumentList "printui.dll,PrintUIEntry /in /q /n `"$unc`"" -Wait -PassThru -ErrorAction Stop
                if ($proc.ExitCode -eq 0) {
                    $installed += [PSCustomObject]@{ shareName = $sName; uncPath = $unc; method = 'PrintUI' }
                } else {
                    $errors += "Erro ao instalar '$unc' (código $($proc.ExitCode))"
                }
            } catch {
                $errors += "Erro ao instalar '$unc': $($_.Exception.Message)"
            }
        }
    }

    Write-JsonUtf8 @{
        ok = ($installed.Count -gt 0)
        ip = $Ip
        discovered = $discovered
        installed = $installed
        errors = $errors
    }
} catch {
    Write-JsonUtf8 @{
        ok = $false
        ip = $Ip
        error = $_.Exception.Message
    }
}
