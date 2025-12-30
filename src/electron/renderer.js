const urlInput = document.getElementById('url');
const outputInput = document.getElementById('output');
const browseBtn = document.getElementById('browseBtn');
const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const statusBar = document.getElementById('statusBar');
const confirmationArea = document.getElementById('confirmationArea');
const progressContainer = document.getElementById('progressContainer');
const toggleLogBtn = document.getElementById('toggleLogBtn');
const logHistory = document.getElementById('logHistory');
const hideCompletedCheckbox = document.getElementById('hideCompleted');

// Progress Tracking Map
const progressMap = new Map();

// --- Event Listeners ---

browseBtn.addEventListener('click', async () => {
    const path = await window.api.selectDir();
    if (path) {
        outputInput.value = path;
    }
});

// Toggle Log Visibility
toggleLogBtn.addEventListener('click', () => {
    if (logHistory.style.display === 'none') {
        logHistory.style.display = 'block';
        toggleLogBtn.textContent = 'Hide Logs';
    } else {
        logHistory.style.display = 'none';
        toggleLogBtn.textContent = 'Show Logs';
    }
});

// Toggle Hide Completed Visibility
hideCompletedCheckbox.addEventListener('change', () => {
    const shouldHide = hideCompletedCheckbox.checked;
    const completedCards = document.querySelectorAll('.completed-card');
    
    completedCards.forEach(card => {
        card.style.display = shouldHide ? 'none' : 'flex';
    });
});

startBtn.addEventListener('click', () => {
    const url = urlInput.value.trim();
    const outputDir = outputInput.value.trim();

    if (!url) {
        updateStatus('Please enter a Channel URL or ID.', 'error');
        return;
    }

    if (!outputDir) {
        updateStatus('Please select an output directory.', 'error');
        return;
    }

    setRunningState(true);
    updateStatus('Starting download process...', 'process');
    
    // Clear previous runs
    progressContainer.innerHTML = '';
    progressMap.clear();
    confirmationArea.innerHTML = '';
    logHistory.innerHTML = ''; // Clear logs
    
    document.getElementById('totalSpeed').style.display = 'none';
    document.getElementById('totalSpeed').textContent = 'Total: 0 B/s';
    
    const useChannelId = document.getElementById('useChannelId').checked;
    const useVideoId = document.getElementById('useVideoId').checked;
    const concurrency = parseInt(document.getElementById('concurrency').value, 10) || 3;
    const speedLimit = parseFloat(document.getElementById('speedLimit').value) || 0;

    window.api.startDownload({ url, outputDir, useChannelId, useVideoId, concurrency, speedLimit });
});

stopBtn.addEventListener('click', () => {
    window.api.stopDownload();
    updateStatus('Cancellation requested...', 'error');
    setRunningState(false);
    document.getElementById('totalSpeed').style.display = 'none';
});

// --- IPC Listeners ---

window.api.onLog((msg) => updateStatus(msg));

window.api.onError((msg) => {
    updateStatus(msg, 'error');
});

window.api.onDone((msg) => {
    updateStatus(msg, 'done');
    setRunningState(false);
    document.getElementById('totalSpeed').style.display = 'none';
});

window.api.onConfirmationNeeded((info) => {
    const div = document.createElement('div');
    div.className = 'confirmation-box';

    let html = `<h3>다운로드 확인</h3>`;
    html += `<p>총 <strong>${info.videoCount}</strong>개의 영상을 발견했습니다.</p>`;
    html += `<p>총 다운로드 용량: <span style="color: #69f0ae">${info.totalSizeStr}</span></p>`;
    html += `<p>현재 사용 가능한 용량: <span style="color: #448aff">${info.freeSpaceStr}</span></p>`;
    
    // Calculate estimated remaining space
    const estimatedFree = info.freeSpaceBytes - info.totalSizeBytes;
    const estimatedFreeStr = estimatedFree > 0 ? formatSize(estimatedFree) : '0 B';
    
    if (estimatedFree > 0) {
         html += `<p>다운로드 후 예상 잔여 용량: <span style="color: #bbb">${estimatedFreeStr}</span></p>`;
    } else {
         html += `<p style="color: #ff5252; font-weight: bold;">경고: 저장 공간이 부족합니다! (부족: ${formatSize(Math.abs(estimatedFree))})</p>`;
    }

    html += `<div class="video-list">`;
    html += `<strong>영상 목록:</strong><ul>`;
    info.videoList.forEach(v => {
        html += `<li>[${v.size}] ${v.name}</li>`;
    });
    html += `</ul></div>`;

    div.innerHTML = html;

    const btnRow = document.createElement('div');
    btnRow.style.marginTop = '20px';
    btnRow.style.display = 'flex';
    btnRow.style.gap = '15px';
    btnRow.style.justifyContent = 'flex-end'; 

    const yesBtn = document.createElement('button');
    yesBtn.textContent = '다운로드 시작';
    yesBtn.classList.add('primary');
    yesBtn.onclick = () => {
        div.remove();
        updateStatus('다운로드 중...', 'process');
        window.api.resumeDownload();
    };

    const noBtn = document.createElement('button');
    noBtn.textContent = '취소';
    noBtn.classList.add('danger');
    noBtn.onclick = () => {
        div.remove();
        window.api.stopDownload();
        updateStatus('다운로드가 취소되었습니다.', 'error');
        setRunningState(false);
    };

    btnRow.appendChild(noBtn);
    btnRow.appendChild(yesBtn);
    div.appendChild(btnRow);

    confirmationArea.appendChild(div);
    div.scrollIntoView({ behavior: 'smooth' });
});

window.api.onDownloadStarted((info) => {
    if (progressMap.has(info.id)) return;

    const card = document.createElement('div');
    card.className = 'download-card';
    
    const img = document.createElement('img');
    img.className = 'thumbnail';
    img.src = info.thumbnailUrl || 'https://placehold.co/120x68?text=No+Thumb'; 
    
    const infoDiv = document.createElement('div');
    infoDiv.className = 'info';
    
    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = info.filename;
    title.title = info.filename;
    
    const stats = document.createElement('div');
    stats.className = 'stats';
    stats.innerHTML = `
        <span class="size">-- / --</span>
        <span class="speed">Waiting...</span>
        <span class="elapsed">Elapsed: 0s</span>
        <span class="eta">ETA: --</span>
    `;
    
    const progressWrapper = document.createElement('div');
    progressWrapper.className = 'progress-wrapper';
    
    const bg = document.createElement('div');
    bg.className = 'progress-bar-bg';
    
    const fill = document.createElement('div');
    fill.className = 'progress-bar-fill';
    
    bg.appendChild(fill);
    progressWrapper.appendChild(bg);
    
    infoDiv.appendChild(title);
    infoDiv.appendChild(stats);
    infoDiv.appendChild(progressWrapper);
    
    card.appendChild(img);
    card.appendChild(infoDiv);
    
    progressContainer.appendChild(card);
    
    progressMap.set(info.id, { 
        card, 
        fill, 
        statsDiv: stats 
    });
});

window.api.onProgress((info) => {
    const item = progressMap.get(info.id);
    if (!item) return; 
    
    item.fill.style.width = `${info.percent}%`;
    
    item.statsDiv.innerHTML = `
        <span class="size" style="color:#e0e0e0">${info.downloaded} / ${info.total}</span>
        <span class="speed" style="color:#69f0ae">${info.speed}</span>
        <span class="elapsed">소요: ${info.elapsed}</span>
        <span class="eta" style="color:#448aff">남은 시간: ${info.eta}</span>
    `;

    if (info.percent >= 100) {
        item.fill.style.background = '#4caf50';
        item.card.classList.add('completed-card');
        
        // Check if we should hide it based on checkbox
        if (hideCompletedCheckbox.checked) {
            item.card.style.display = 'none';
        }
    }
});

window.api.onGlobalProgress((info) => {
    const totalSpeedEl = document.getElementById('totalSpeed');
    totalSpeedEl.style.display = 'block';
    totalSpeedEl.textContent = `Total: ${info.speed}`;
});

// --- Helpers ---

function updateStatus(msg, type = 'normal') {
    // 1. Update Status Bar
    statusBar.textContent = msg;
    statusBar.className = 'status-bar'; 
    if (type === 'error') statusBar.style.color = '#ff5252';
    else if (type === 'process') statusBar.style.color = '#69f0ae';
    else if (type === 'done') statusBar.style.color = '#448aff';
    else statusBar.style.color = '#aaa';

    // 2. Add to Log History
    const entry = document.createElement('div');
    entry.style.padding = '2px 5px';
    entry.style.borderBottom = '1px solid #333';
    
    const time = new Date().toLocaleTimeString();
    entry.innerHTML = `<span style="color: #666; font-size: 0.8rem;">[${time}]</span> ${msg}`;
    
    if (type === 'error') entry.style.color = '#ff5252';
    else if (type === 'process') entry.style.color = '#69f0ae';
    
    logHistory.appendChild(entry);
    logHistory.scrollTop = logHistory.scrollHeight;
}

function setRunningState(isRunning) {
    if (isRunning) {
        startBtn.disabled = true;
        stopBtn.disabled = false;
        browseBtn.disabled = true;
        urlInput.disabled = true;
    } else {
        startBtn.disabled = false;
        stopBtn.disabled = true;
        browseBtn.disabled = false;
        urlInput.disabled = false;
    }
}

function formatSize(bytes) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (bytes >= 1024 && i < units.length - 1) {
        bytes /= 1024;
        i++;
    }
    return `${bytes.toFixed(2)} ${units[i]}`;
}
