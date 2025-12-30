const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
    selectDir: () => ipcRenderer.invoke('select-dir'),
    startDownload: (data) => ipcRenderer.send('start-download', data),
    stopDownload: () => ipcRenderer.send('stop-download'),
    resumeDownload: () => ipcRenderer.send('resume-download'),
    onLog: (callback) => ipcRenderer.on('log', (event, msg) => callback(msg)),
    onError: (callback) => ipcRenderer.on('error', (event, msg) => callback(msg)),
    onDone: (callback) => ipcRenderer.on('done', (event, msg) => callback(msg)),
    onConfirmationNeeded: (callback) => ipcRenderer.on('confirmation-needed', (event, info) => callback(info)),
    onProgress: (callback) => ipcRenderer.on('progress', (event, info) => callback(info)),
    onDownloadStarted: (callback) => ipcRenderer.on('download-started', (event, info) => callback(info)),
    onGlobalProgress: (callback) => ipcRenderer.on('global-progress', (event, info) => callback(info))
});
