const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const RagtagScraper = require('../scraper');

let mainWindow;
let scraper;

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1200,
        height: 1000,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            nodeIntegration: false,
            contextIsolation: true
        },
        autoHideMenuBar: true
    });

    mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(() => {
    createWindow();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('select-dir', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
        properties: ['openDirectory']
    });
    return result.canceled ? null : result.filePaths[0];
});

ipcMain.on('start-download', (event, { url, outputDir, useChannelId, useVideoId, concurrency, speedLimit }) => {
    if (scraper) {
        // scraper.cancel(); // If we had a running one, ideally we cancel it.
        // We will just create a new one, but let's make sure the old one doesn't emit valid events if possible.
        // The Scraper class has a cancel method.
        scraper.cancel();
        scraper.removeAllListeners();
    }

    scraper = new RagtagScraper({ outputDir, useChannelId, useVideoId, concurrency, speedLimit });

    scraper.on('log', (msg) => {
        if (!mainWindow.isDestroyed()) mainWindow.webContents.send('log', msg);
    });
    scraper.on('error', (msg) => {
        if (!mainWindow.isDestroyed()) mainWindow.webContents.send('error', msg);
    });
    scraper.on('done', (msg) => {
        if (!mainWindow.isDestroyed()) mainWindow.webContents.send('done', msg);
    });
    
    scraper.on('confirmation-needed', (info) => {
        if (!mainWindow.isDestroyed()) mainWindow.webContents.send('confirmation-needed', info);
    });

    scraper.on('progress', (info) => {
        if (!mainWindow.isDestroyed()) mainWindow.webContents.send('progress', info);
    });

    scraper.on('download-started', (info) => {
        if (!mainWindow.isDestroyed()) mainWindow.webContents.send('download-started', info);
    });

    scraper.on('global-progress', (info) => {
        if (!mainWindow.isDestroyed()) mainWindow.webContents.send('global-progress', info);
    });

    scraper.start(url);
});

ipcMain.on('resume-download', () => {
    if (scraper) {
        scraper.resumeDownload();
    }
});

ipcMain.on('stop-download', () => {
    stopScraper();
    if (!mainWindow.isDestroyed()) mainWindow.webContents.send('log', 'Download cancelled by user.');
});

function stopScraper() {
    if (scraper) {
        scraper.cancel();
        // Remove listeners to prevent zombie events
        scraper.removeAllListeners();
    }
}

app.on('before-quit', () => {
    stopScraper();
});

