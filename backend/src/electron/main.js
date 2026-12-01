'use strict';

const { app, BrowserWindow, dialog, Menu } = require('electron');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { adminElevationService } = require('../services/admin-elevation.service');

function ensureElevatedOrRelaunch() {
  if (process.platform !== 'win32') return true;
  if (adminElevationService.isProcessElevated()) {
    adminElevationService.confirmElevation();
    return true;
  }

  // Evita loop infinito caso já tenha sido relançado
  if (process.argv.includes('--elevated-relaunch')) {
    return true;
  }

  const exePath = process.execPath;
  const backendDir = path.resolve(__dirname, '..', '..');
  const args = app.isPackaged
    ? ['--elevated-relaunch']
    : [backendDir, '--elevated-relaunch'];

  const argListPs = args.map(a => `'${a.replace(/'/g, "''")}'`).join(', ');
  const psScript = `Start-Process -FilePath '${exePath.replace(/'/g, "''")}' -ArgumentList @(${argListPs}) -WorkingDirectory '${backendDir.replace(/'/g, "''")}' -Verb RunAs`;
  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');

  try {
    const child = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.unref();
    app.exit(0);
    return false;
  } catch (e) {
    console.error('[Elevation] Falha ao elevar para Administrador:', e.message);
    dialog.showErrorBox(
      'Privilégios de Administrador Necessários',
      'O Sistema de manutenção - DC - TI requer execução como Administrador para operar corretamente.'
    );
    app.exit(1);
    return false;
  }
}

// Garante elevação antes de inicializar o servidor e a janela
if (!ensureElevatedOrRelaunch()) {
  // O processo filho elevado foi iniciado ou o usuário cancelou o UAC
} else {
  const { startServer, bridge } = require('../index');
  const { sessionStore } = require('../services/session.service');
  const { knownFoldersService } = require('../services/known-folders.service');

  let mainWindow;

  knownFoldersService.setNativeFolderPicker(async (initialPath) => {
    const res = await dialog.showOpenDialog(mainWindow || undefined, {
      title: 'Selecionar Diretório Base de Destino',
      defaultPath: initialPath || undefined,
      properties: ['openDirectory', 'createDirectory']
    });
    return {
      cancelled: Boolean(res.canceled || !res.filePaths || res.filePaths.length === 0),
      path: res.canceled || !res.filePaths?.length ? null : res.filePaths[0]
    };
  });

  async function createWindow() {
    const server = await startServer(process.env.PORT ? Number(process.env.PORT) : 0);
    const actualPort = server.address()?.port || 3000;

    Menu.setApplicationMenu(null);

    mainWindow = new BrowserWindow({
      width: 1200,
      height: 800,
      minWidth: 1000,
      minHeight: 680,
      title: 'Sistema de manutenção - DC - TI',
      icon: path.join(__dirname, '..', '..', 'assets', 'icon.ico'),
      backgroundColor: '#f8fafc',
      autoHideMenuBar: true,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true
      }
    });

    mainWindow.setMenuBarVisibility(false);
    mainWindow.removeMenu();

    mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
      console.log(`[Renderer Console] ${message} (${sourceId}:${line})`);
    });

    const url = process.env.ELECTRON_START_URL || `http://127.0.0.1:${actualPort}`;
    mainWindow.loadURL(url);

    let forceClose = false;
    mainWindow.on('close', async (e) => {
      if (forceClose) return;
      e.preventDefault();

      try {
        const activeTasks = await mainWindow.webContents.executeJavaScript('window.__dcTiActiveTasks || []');
        if (Array.isArray(activeTasks) && activeTasks.length > 0) {
          const listText = activeTasks
            .map((t) => {
              const pct = typeof t.progress === 'number' ? ` (${Math.round(t.progress)}%)` : '';
              return `• ${t.label || 'Operação em andamento'}${pct}`;
            })
            .join('\n');

          const { response } = await dialog.showMessageBox(mainWindow, {
            type: 'warning',
            buttons: ['Continuar executando', 'Fechar mesmo assim'],
            defaultId: 0,
            cancelId: 0,
            title: 'Processo em execução',
            message: 'Deseja realmente fechar o sistema?',
            detail: `Os seguintes processos estão sendo executados no momento:\n\n${listText}\n\nSe fechar agora, essas operações serão interrompidas.`
          });

          if (response !== 1) {
            return;
          }
        }
      } catch {
        // Se o renderer não responder, permite o fechamento normal
      }

      forceClose = true;
      mainWindow.close();
    });

    mainWindow.on('closed', () => {
      mainWindow = null;
    });
  }

  function cleanupOnExit() {
    try {
      sessionStore.clear();
      console.log('[SessionStore] Sessão limpa com sucesso no encerramento da aplicação.');
    } catch (e) {
      console.error('[SessionStore] Erro ao limpar sessão ao sair:', e.message);
    }
  }

  app.whenReady().then(createWindow);

  app.on('before-quit', () => {
    cleanupOnExit();
  });

  app.on('window-all-closed', () => {
    cleanupOnExit();
    bridge.stop();
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    if (mainWindow === null) {
      createWindow();
    }
  });

  process.on('exit', () => {
    cleanupOnExit();
  });

  process.on('SIGINT', () => {
    cleanupOnExit();
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    cleanupOnExit();
    process.exit(0);
  });
}
