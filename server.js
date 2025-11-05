// NFC Tag Writer Web Server
// Provides a web-based GUI for writing and managing NFC tags

const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const { NFC } = require('nfc-pcsc');
const ndef = require('ndef');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = socketIo(server);

const PORT = process.env.PORT || 3000;

// Load configuration
let config;
try {
  config = JSON.parse(fs.readFileSync('config.json', 'utf8'));
} catch (e) {
  console.error('❌ Error: Could not load config.json');
  process.exit(1);
}

// Store current session settings
let sessionSettings = {
  baseUrl: config.baseUrl,
  serial: '',
  batch: '',
  date: yyyymmdd(null),
  autoLock: true
};

// Statistics
let stats = {
  totalTags: 0,
  successfulTags: 0,
  failedTags: 0,
  lastSuccess: null,
  lastFailure: null,
  sessionStart: new Date().toISOString()
};

// Middleware
app.use(express.json());
app.use(express.static('public'));

// Helper functions (same as write_and_lock.js)
function yyyymmdd(str) {
  if (str) return str.replace(/-/g, '');
  const d = new Date();
  return String(d.getUTCFullYear())
       + String(d.getUTCMonth() + 1).padStart(2, '0')
       + String(d.getUTCDate()).padStart(2, '0');
}

function encodeNdefUri(url) {
  return ndef.encodeMessage([ndef.uriRecord(url)]);
}

function makeTlv(ndefBytes) {
  const tlv = Buffer.concat([
    Buffer.from([0x03, ndefBytes.length]),
    Buffer.from(ndefBytes),
    Buffer.from([0xFE])
  ]);
  const pad = (4 - (tlv.length % 4)) % 4;
  return pad ? Buffer.concat([tlv, Buffer.alloc(pad, 0x00)]) : tlv;
}

async function writePages(reader, startPage, data) {
  for (let i = 0; i < data.length; i += 4) {
    const page = startPage + (i / 4);
    const chunk = data.slice(i, i + 4);
    await reader.write(page, chunk);
  }
}

async function readBytes(reader, startPage, byteLen) {
  return reader.read(startPage, byteLen);
}

async function lockStatic(reader) {
  const page = 0x02;
  const cur = await reader.read(page, 4);
  const next = Buffer.from(cur);
  next[2] = 0xFF;
  next[3] = 0xFF;
  await reader.write(page, next);
  const verify = await reader.read(page, 4);
  if (verify[2] !== 0xFF || verify[3] !== 0xFF) {
    throw new Error('Lock verification failed');
  }
}

function sha1hex(s) {
  return crypto.createHash('sha1').update(s).digest('hex');
}

function ensureDir(p) {
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
}

function appendCsv(row) {
  ensureDir(path.join(process.cwd(), 'logs'));
  const file = path.join(process.cwd(), 'logs', 'ledger.csv');
  const header = 'timestamp_utc,uid,token_used,serial,batch,date,final_url,status,message\n';
  if (!fs.existsSync(file)) fs.writeFileSync(file, header);
  fs.appendFileSync(file, row + '\n');
}

// Read recent logs
function getRecentLogs(limit = 20) {
  const file = path.join(process.cwd(), 'logs', 'ledger.csv');
  if (!fs.existsSync(file)) return [];

  const content = fs.readFileSync(file, 'utf8');
  const lines = content.trim().split('\n');

  // Skip header, get last N lines
  const dataLines = lines.slice(1);
  const recent = dataLines.slice(-limit).reverse();

  return recent.map(line => {
    const parts = line.split(',');
    return {
      timestamp: parts[0] || '',
      uid: parts[1] || '',
      token: parts[2] || '',
      serial: parts[3] || '',
      batch: parts[4] || '',
      date: parts[5] || '',
      url: parts[6] || '',
      status: parts[7] || '',
      message: parts[8] || ''
    };
  });
}

// API Routes
app.get('/api/status', (req, res) => {
  res.json({
    settings: sessionSettings,
    stats: stats,
    recentLogs: getRecentLogs(10)
  });
});

app.post('/api/settings', (req, res) => {
  const { baseUrl, serial, batch, date, autoLock } = req.body;

  if (baseUrl) sessionSettings.baseUrl = baseUrl;
  if (serial !== undefined) sessionSettings.serial = serial;
  if (batch !== undefined) sessionSettings.batch = batch;
  if (date) sessionSettings.date = yyyymmdd(date);
  if (autoLock !== undefined) sessionSettings.autoLock = autoLock;

  io.emit('settings-updated', sessionSettings);
  res.json({ success: true, settings: sessionSettings });
});

app.get('/api/logs', (req, res) => {
  const limit = parseInt(req.query.limit) || 50;
  res.json(getRecentLogs(limit));
});

// Initialize NFC
const nfc = new NFC();
let readerConnected = false;

nfc.on('reader', reader => {
  readerConnected = true;
  const readerInfo = {
    name: reader.reader.name,
    connected: true
  };

  console.log(`📱 ${reader.reader.name} detected`);
  io.emit('reader-connected', readerInfo);
  io.emit('log', { level: 'info', message: `Reader connected: ${reader.reader.name}` });

  reader.on('card', async card => {
    const ts = new Date().toISOString();
    const uid = card.uid || '';
    let finalUrl = '';
    let token = '';
    let status = 'FAIL';
    let msg = '';

    stats.totalTags++;
    io.emit('card-detected', { uid: uid, timestamp: ts });
    io.emit('log', { level: 'info', message: `Card detected: ${uid}` });

    try {
      if (!uid) throw new Error('Could not read card UID');

      // Build candidate URL
      const u = new URL(sessionSettings.baseUrl);
      u.searchParams.set('u', uid);
      if (sessionSettings.serial) u.searchParams.set('s', sessionSettings.serial);
      if (sessionSettings.batch) u.searchParams.set('b', sessionSettings.batch);
      if (sessionSettings.date) u.searchParams.set('d', sessionSettings.date);
      let candidate = u.toString();

      // Check if fits in 48-byte static area
      const ndefCandidate = encodeNdefUri(candidate);
      const tlvCandidate = makeTlv(ndefCandidate);

      if (tlvCandidate.length <= 48) {
        finalUrl = candidate;
      } else {
        // Token fallback
        token = sha1hex(uid + (sessionSettings.serial || '') + (sessionSettings.batch || '') + sessionSettings.date + ts).slice(0, 10);
        const u2 = new URL(sessionSettings.baseUrl);
        u2.searchParams.set('t', token);
        finalUrl = u2.toString();
        io.emit('log', { level: 'warning', message: `URL too long, using token: ${token}` });
      }

      // Build final TLV and write
      const ndefBytes = encodeNdefUri(finalUrl);
      const tlv = makeTlv(ndefBytes);
      if (tlv.length > 48) {
        throw new Error('Final TLV exceeds static area; shorten base URL');
      }

      await writePages(reader, 0x04, tlv);
      io.emit('log', { level: 'info', message: 'Data written to tag' });

      // Verify write
      const verify = await readBytes(reader, 0x04, tlv.length);
      if (!verify.slice(0, tlv.length).equals(tlv)) {
        throw new Error('Verification mismatch');
      }
      io.emit('log', { level: 'success', message: 'Write verified successfully' });

      // Lock if enabled
      if (sessionSettings.autoLock) {
        await lockStatic(reader);
        io.emit('log', { level: 'success', message: 'Tag locked permanently' });
      }

      status = 'OK';
      stats.successfulTags++;
      stats.lastSuccess = ts;
      msg = token
        ? `Written & locked with token (t=${token})`
        : 'Written & locked with full metadata';

      io.emit('tag-success', {
        uid: uid,
        url: finalUrl,
        token: token,
        timestamp: ts,
        message: msg
      });
      io.emit('log', { level: 'success', message: msg });

    } catch (e) {
      msg = e.message || String(e);
      stats.failedTags++;
      stats.lastFailure = ts;

      io.emit('tag-error', {
        uid: uid,
        error: msg,
        timestamp: ts
      });
      io.emit('log', { level: 'error', message: `Error: ${msg}` });
    } finally {
      appendCsv([
        ts,
        uid,
        token || '',
        sessionSettings.serial || '',
        sessionSettings.batch || '',
        sessionSettings.date,
        finalUrl,
        status,
        `"${msg.replace(/"/g, '""')}"`
      ].join(','));

      io.emit('stats-updated', stats);
    }
  });

  reader.on('card.off', () => {
    io.emit('card-removed');
    io.emit('log', { level: 'info', message: 'Card removed' });
  });

  reader.on('error', err => {
    io.emit('reader-error', { error: err.message });
    io.emit('log', { level: 'error', message: `Reader error: ${err.message}` });
  });

  reader.on('end', () => {
    readerConnected = false;
    io.emit('reader-disconnected');
    io.emit('log', { level: 'warning', message: 'Reader disconnected' });
  });
});

nfc.on('error', err => {
  io.emit('nfc-error', { error: err.message });
  io.emit('log', { level: 'error', message: `NFC Error: ${err.message}` });
});

// Socket.io connection
io.on('connection', (socket) => {
  console.log('Client connected');

  // Send initial state
  socket.emit('settings-updated', sessionSettings);
  socket.emit('stats-updated', stats);
  socket.emit('reader-connected', { connected: readerConnected });

  // Send recent logs
  const recentLogs = getRecentLogs(20);
  recentLogs.reverse().forEach(log => {
    socket.emit('log', {
      level: log.status === 'OK' ? 'success' : 'error',
      message: `${log.timestamp}: ${log.message}`
    });
  });

  socket.on('disconnect', () => {
    console.log('Client disconnected');
  });
});

// Start server
server.listen(PORT, () => {
  console.log(`🚀 NFC Tag Writer Server running on http://localhost:${PORT}`);
  console.log(`📡 Web interface available at http://localhost:${PORT}`);
  console.log('');
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\n👋 Shutting down server...');
  server.close(() => {
    process.exit(0);
  });
});
