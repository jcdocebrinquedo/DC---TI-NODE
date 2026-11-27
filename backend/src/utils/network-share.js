'use strict';

const { exec } = require('node:child_process');
const { promisify } = require('node:util');

const execAsync = promisify(exec);

const KRYPTO_SHARE_PATH = '\\\\192.168.13.10\\12-INFORMATICA';
const KRYPTO_SHARE_USER = 'instalador.krypto';
const KRYPTO_SHARE_PASS = '@cdbmaster123';

function runPowerShell(script, timeout = 20000) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return execAsync(`powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`, {
    windowsHide: true,
    timeout,
    maxBuffer: 1024 * 1024 * 5
  });
}

/**
 * Autentica temporariamente no compartilhamento de rede \\192.168.13.10\12-INFORMATICA
 * usando as credenciais padrão e executa um arquivo ou abre uma pasta no Explorer.
 * @param {string} targetUncPath
 * @param {boolean} [openFolderOnly=false]
 */
async function runWithKryptoShare(targetUncPath, openFolderOnly = false) {
  if (process.platform !== 'win32') {
    throw new Error('Acesso ao compartilhamento de rede disponível apenas no Windows.');
  }

  const userB64 = Buffer.from(KRYPTO_SHARE_USER, 'utf8').toString('base64');
  const passB64 = Buffer.from(KRYPTO_SHARE_PASS, 'utf8').toString('base64');
  const shareB64 = Buffer.from(KRYPTO_SHARE_PATH, 'utf8').toString('base64');
  const targetB64 = Buffer.from(targetUncPath, 'utf8').toString('base64');

  const ps = `
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $share = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${shareB64}'))
    $target = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${targetB64}'))
    $user = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${userB64}'))
    $pass = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${passB64}'))

    if (-not (Test-Path -LiteralPath $share)) {
      # Remove eventual conexão antiga para evitar erro 1219 (conflito de credenciais)
      & net.exe use "$share" /delete /y 2>$null | Out-Null
      $netOut = (& net.exe use "$share" "$pass" /user:"$user" /persistent:no 2>&1) -join ' '
      if ($LASTEXITCODE -ne 0) {
        $serverRoot = ($share -replace '^(\\\\[^\\]+).*$', '$1')
        & net.exe use "$serverRoot\\IPC$" /delete /y 2>$null | Out-Null
        & net.exe use "$serverRoot" /delete /y 2>$null | Out-Null
        $netOut = (& net.exe use "$share" "$pass" /user:"$user" /persistent:no 2>&1) -join ' '
        if ($LASTEXITCODE -ne 0 -and -not (Test-Path -LiteralPath $share)) {
          [PSCustomObject]@{ ok = $false; error = "Falha ao autenticar no compartilhamento ($share): $netOut" } | ConvertTo-Json -Compress
          exit 0
        }
      }
    }

    if (-not (Test-Path -LiteralPath $target)) {
      [PSCustomObject]@{ ok = $false; error = "Arquivo ou pasta não encontrado na rede: $target" } | ConvertTo-Json -Compress
      exit 0
    }

    try {
      $proc = ${openFolderOnly
        ? 'Start-Process -FilePath "explorer.exe" -ArgumentList $target -PassThru'
        : 'Start-Process -FilePath $target -Verb RunAs -PassThru'}
      $launchedPid = if ($proc -and $proc.Id) { $proc.Id } else { 0 }
      [PSCustomObject]@{
        ok = $true
        target_path = $target
        pid = $launchedPid
        message = ${openFolderOnly
          ? '"Pasta aberta no Explorer com credencial temporária."'
          : '"Instalador iniciado com credenciais temporárias e privilégios de Administrador."'}
      } | ConvertTo-Json -Compress
    } catch {
      [PSCustomObject]@{ ok = $false; error = "Falha ao abrir/executar ($target): $($_.Exception.Message)" } | ConvertTo-Json -Compress
    }
  `;

  const { stdout } = await runPowerShell(ps, 30000);
  const parsed = JSON.parse(stdout.trim());
  if (!parsed.ok) {
    throw new Error(parsed.error || 'Não foi possível acessar o arquivo na rede.');
  }
  return parsed;
}

/**
 * Garante conexão autenticada ao compartilhamento de rede \\192.168.13.10\12-INFORMATICA.
 */
async function ensureKryptoShareConnection() {
  if (process.platform !== 'win32') {
    throw new Error('Acesso ao compartilhamento de rede disponível apenas no Windows.');
  }

  const userB64 = Buffer.from(KRYPTO_SHARE_USER, 'utf8').toString('base64');
  const passB64 = Buffer.from(KRYPTO_SHARE_PASS, 'utf8').toString('base64');
  const shareB64 = Buffer.from(KRYPTO_SHARE_PATH, 'utf8').toString('base64');

  const ps = `
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $share = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${shareB64}'))
    $user = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${userB64}'))
    $pass = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${passB64}'))

    if (-not (Test-Path -LiteralPath $share)) {
      & net.exe use "$share" /delete /y 2>$null | Out-Null
      $netOut = (& net.exe use "$share" "$pass" /user:"$user" /persistent:no 2>&1) -join ' '
      if ($LASTEXITCODE -ne 0) {
        $serverRoot = ($share -replace '^(\\\\[^\\]+).*$', '$1')
        & net.exe use "$serverRoot\\IPC$" /delete /y 2>$null | Out-Null
        & net.exe use "$serverRoot" /delete /y 2>$null | Out-Null
        $netOut = (& net.exe use "$share" "$pass" /user:"$user" /persistent:no 2>&1) -join ' '
        if ($LASTEXITCODE -ne 0 -and -not (Test-Path -LiteralPath $share)) {
          [PSCustomObject]@{ ok = $false; error = "Falha ao autenticar em ($share): $netOut" } | ConvertTo-Json -Compress
          exit 0
        }
      }
    }
    [PSCustomObject]@{ ok = $true } | ConvertTo-Json -Compress
  `;

  const { stdout } = await runPowerShell(ps, 20000);
  const parsed = JSON.parse(stdout.trim());
  if (!parsed.ok) {
    throw new Error(parsed.error || 'Falha ao autenticar no compartilhamento de rede.');
  }
}

module.exports = {
  KRYPTO_SHARE_PATH,
  ensureKryptoShareConnection,
  runWithKryptoShare
};
