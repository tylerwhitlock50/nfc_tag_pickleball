// Client-side JavaScript for NFC Tag Writer UI

const socket = io();

// DOM elements
const baseUrlInput = document.getElementById('baseUrl');
const serialInput = document.getElementById('serial');
const batchInput = document.getElementById('batch');
const dateInput = document.getElementById('date');
const autoLockInput = document.getElementById('autoLock');
const applySettingsBtn = document.getElementById('applySettings');
const readerStatus = document.getElementById('readerStatus');
const currentTagStatus = document.getElementById('currentTagStatus');
const tagInfo = document.getElementById('tagInfo');
const logContainer = document.getElementById('logContainer');
const recentTagsBody = document.getElementById('recentTagsBody');

// Stats elements
const totalTagsEl = document.getElementById('totalTags');
const successTagsEl = document.getElementById('successTags');
const failedTagsEl = document.getElementById('failedTags');
const successRateEl = document.getElementById('successRate');

// Tag info elements
const tagUidEl = document.getElementById('tagUid');
const tagUrlEl = document.getElementById('tagUrl');
const tagStatusEl = document.getElementById('tagStatus');
const tagTimeEl = document.getElementById('tagTime');

// Set default date to today
dateInput.valueAsDate = new Date();

// Apply settings
applySettingsBtn.addEventListener('click', () => {
    const settings = {
        baseUrl: baseUrlInput.value,
        serial: serialInput.value,
        batch: batchInput.value,
        date: dateInput.value,
        autoLock: autoLockInput.checked
    };

    fetch('/api/settings', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(settings)
    })
    .then(response => response.json())
    .then(data => {
        addLog('info', 'Settings updated successfully');
        applySettingsBtn.textContent = '✓ Applied';
        setTimeout(() => {
            applySettingsBtn.textContent = 'Apply Settings';
        }, 2000);
    })
    .catch(error => {
        addLog('error', 'Failed to update settings');
    });
});

// Socket.io event handlers
socket.on('connect', () => {
    addLog('success', 'Connected to server');
});

socket.on('disconnect', () => {
    addLog('error', 'Disconnected from server');
});

socket.on('settings-updated', (settings) => {
    baseUrlInput.value = settings.baseUrl;
    serialInput.value = settings.serial || '';
    batchInput.value = settings.batch || '';
    if (settings.date) {
        // Convert YYYYMMDD to YYYY-MM-DD
        const dateStr = settings.date;
        const formatted = `${dateStr.slice(0, 4)}-${dateStr.slice(4, 6)}-${dateStr.slice(6, 8)}`;
        dateInput.value = formatted;
    }
    autoLockInput.checked = settings.autoLock;
});

socket.on('reader-connected', (data) => {
    readerStatus.classList.add('connected');
    readerStatus.classList.remove('error');
    readerStatus.querySelector('.status-text').textContent =
        data.name || 'Reader connected';
    addLog('success', 'NFC Reader connected and ready');
});

socket.on('reader-disconnected', () => {
    readerStatus.classList.remove('connected');
    readerStatus.classList.add('error');
    readerStatus.querySelector('.status-text').textContent = 'Reader disconnected';
});

socket.on('reader-error', (data) => {
    readerStatus.classList.add('error');
    addLog('error', `Reader error: ${data.error}`);
});

socket.on('card-detected', (data) => {
    currentTagStatus.className = 'current-tag processing';
    currentTagStatus.innerHTML = `
        <div class="status-icon">⏳</div>
        <p class="status-message">Processing tag...</p>
    `;

    tagInfo.style.display = 'block';
    tagUidEl.textContent = data.uid;
    tagUrlEl.textContent = 'Writing...';
    tagStatusEl.textContent = 'Processing';
    tagTimeEl.textContent = formatTime(data.timestamp);
});

socket.on('card-removed', () => {
    setTimeout(() => {
        currentTagStatus.className = 'current-tag';
        currentTagStatus.innerHTML = `
            <div class="status-icon">🎯</div>
            <p class="status-message">Place an NFC tag on the reader</p>
        `;
    }, 2000);
});

socket.on('tag-success', (data) => {
    currentTagStatus.className = 'current-tag success';
    currentTagStatus.innerHTML = `
        <div class="status-icon">✅</div>
        <p class="status-message">Tag written successfully!</p>
    `;

    tagUrlEl.textContent = data.url;
    tagStatusEl.textContent = '✓ Success';

    addRecentTag({
        timestamp: data.timestamp,
        uid: data.uid,
        serial: serialInput.value,
        batch: batchInput.value,
        status: 'OK',
        message: data.message
    });

    playSuccessSound();
});

socket.on('tag-error', (data) => {
    currentTagStatus.className = 'current-tag error';
    currentTagStatus.innerHTML = `
        <div class="status-icon">❌</div>
        <p class="status-message">Error writing tag</p>
    `;

    tagUrlEl.textContent = 'Failed';
    tagStatusEl.textContent = '✗ Error: ' + data.error;

    addRecentTag({
        timestamp: data.timestamp,
        uid: data.uid,
        serial: serialInput.value,
        batch: batchInput.value,
        status: 'FAIL',
        message: data.error
    });

    playErrorSound();
});

socket.on('stats-updated', (stats) => {
    totalTagsEl.textContent = stats.totalTags;
    successTagsEl.textContent = stats.successfulTags;
    failedTagsEl.textContent = stats.failedTags;

    const successRate = stats.totalTags > 0
        ? Math.round((stats.successfulTags / stats.totalTags) * 100)
        : 0;
    successRateEl.textContent = successRate + '%';
});

socket.on('log', (data) => {
    addLog(data.level, data.message);
});

// Helper functions
function addLog(level, message) {
    const entry = document.createElement('div');
    entry.className = `log-entry ${level}`;

    const time = new Date().toLocaleTimeString();
    entry.innerHTML = `
        <span class="log-time">${time}</span>
        <span class="log-message">${escapeHtml(message)}</span>
    `;

    logContainer.appendChild(entry);

    // Auto-scroll to bottom
    logContainer.scrollTop = logContainer.scrollHeight;

    // Keep only last 100 entries
    while (logContainer.children.length > 100) {
        logContainer.removeChild(logContainer.firstChild);
    }
}

function addRecentTag(data) {
    // Remove "no data" row if it exists
    const noDataRow = recentTagsBody.querySelector('.no-data');
    if (noDataRow) {
        noDataRow.remove();
    }

    const row = document.createElement('tr');
    const statusClass = data.status === 'OK' ? 'status-ok' : 'status-fail';

    row.innerHTML = `
        <td>${formatTime(data.timestamp)}</td>
        <td style="font-family: monospace;">${escapeHtml(data.uid)}</td>
        <td>${escapeHtml(data.serial || '-')}</td>
        <td>${escapeHtml(data.batch || '-')}</td>
        <td class="${statusClass}">${escapeHtml(data.status)}</td>
        <td>${escapeHtml(data.message)}</td>
    `;

    // Add to top
    recentTagsBody.insertBefore(row, recentTagsBody.firstChild);

    // Keep only last 20 rows
    while (recentTagsBody.children.length > 20) {
        recentTagsBody.removeChild(recentTagsBody.lastChild);
    }
}

function formatTime(timestamp) {
    const date = new Date(timestamp);
    return date.toLocaleTimeString();
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function playSuccessSound() {
    // Simple beep using Web Audio API
    try {
        const audioContext = new (window.AudioContext || window.webkitAudioContext)();
        const oscillator = audioContext.createOscillator();
        const gainNode = audioContext.createGain();

        oscillator.connect(gainNode);
        gainNode.connect(audioContext.destination);

        oscillator.frequency.value = 800;
        oscillator.type = 'sine';

        gainNode.gain.setValueAtTime(0.3, audioContext.currentTime);
        gainNode.gain.exponentialRampToValueAtTime(0.01, audioContext.currentTime + 0.2);

        oscillator.start(audioContext.currentTime);
        oscillator.stop(audioContext.currentTime + 0.2);
    } catch (e) {
        // Audio not supported
    }
}

function playErrorSound() {
    try {
        const audioContext = new (window.AudioContext || window.webkitAudioContext)();
        const oscillator = audioContext.createOscillator();
        const gainNode = audioContext.createGain();

        oscillator.connect(gainNode);
        gainNode.connect(audioContext.destination);

        oscillator.frequency.value = 400;
        oscillator.type = 'sawtooth';

        gainNode.gain.setValueAtTime(0.3, audioContext.currentTime);
        gainNode.gain.exponentialRampToValueAtTime(0.01, audioContext.currentTime + 0.3);

        oscillator.start(audioContext.currentTime);
        oscillator.stop(audioContext.currentTime + 0.3);
    } catch (e) {
        // Audio not supported
    }
}

// Load initial status
fetch('/api/status')
    .then(response => response.json())
    .then(data => {
        if (data.settings) {
            socket.emit('settings-updated', data.settings);
        }
        if (data.stats) {
            socket.emit('stats-updated', data.stats);
        }
        if (data.recentLogs) {
            data.recentLogs.forEach(log => {
                addRecentTag(log);
            });
        }
    });
