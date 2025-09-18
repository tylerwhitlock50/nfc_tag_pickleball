// Usage examples:
//  node write_and_lock.js --url https://yourdomain.com/register
//  node write_and_lock.js --url https://yourdomain.com/register --sn A25-000123 --batch B19 --date 2025-09-18
//
// Behavior:
//  - Builds final URL by appending ?u=<UID>&s=<sn>&b=<batch>&d=<yyyymmdd> (only provided params used).
//  - If the NDEF TLV would exceed the 48-byte static region, falls back to ?t=<token> and logs token mapping to CSV.
//  - Writes, verifies, then locks static area (irreversible).
//
// Requirements:
//  npm install nfc-pcsc ndef minimist

const { NFC } = require('nfc-pcsc');
const ndef = require('ndef');
const minimist = require('minimist');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Load configuration
let config;
try {
  config = JSON.parse(fs.readFileSync('config.json', 'utf8'));
} catch (e) {
  console.error('❌ Error: Could not load config.json');
  process.exit(1);
}

const args = minimist(process.argv.slice(2), {
  string: ['url', 'sn', 'batch', 'date'],
  alias: { url: 'u', sn: 's', batch: 'b', date: 'd' }
});

// Use config URL as default, allow override with --url
const baseUrlStr = args.url || config.baseUrl;
if (!baseUrlStr || !/^https?:\/\//i.test(baseUrlStr)) {
  console.error('❌ Error: Invalid URL in config or --url parameter');
  process.exit(1);
}

// Show startup information
console.log(`🏷️  ${config.welcomeMessage || 'NFC Tag Writer'}`);
console.log(`📡 Base URL: ${baseUrlStr}`);
if (args.sn) console.log(`🔢 Serial: ${args.sn}`);
if (args.batch) console.log(`📦 Batch: ${args.batch}`);
if (args.date) console.log(`📅 Date: ${args.date}`);
console.log('');

function yyyymmdd(str) {
  if (str) return str.replace(/-/g, '');
  const d = new Date();
  // Use UTC date to avoid local DST quirks
  return String(d.getUTCFullYear())
       + String(d.getUTCMonth() + 1).padStart(2, '0')
       + String(d.getUTCDate()).padStart(2, '0');
}

const prodDate = yyyymmdd(args.date || null);
const prodSerial = args.sn || null;
const prodBatch  = args.batch || null;

const nfc = new NFC(); // uses pcsc-lite under the hood

function encodeNdefUri(url) {
  return ndef.encodeMessage([ndef.uriRecord(url)]);
}

function makeTlv(ndefBytes) {
  const tlv = Buffer.concat([
    Buffer.from([0x03, ndefBytes.length]),
    Buffer.from(ndefBytes),
    Buffer.from([0xFE])
  ]);
  // Pad to 4-byte boundary for page writes
  const pad = (4 - (tlv.length % 4)) % 4;
  return pad ? Buffer.concat([tlv, Buffer.alloc(pad, 0x00)]) : tlv;
}

async function writePages(reader, startPage, data) {
  for (let i = 0; i < data.length; i += 4) {
    const page = startPage + (i / 4);
    const chunk = data.slice(i, i + 4);
    await reader.write(page, chunk); // write 4 bytes (one page)
  }
}

async function readBytes(reader, startPage, byteLen) {
  return reader.read(startPage, byteLen); // read sequential bytes starting at page
}

async function lockStatic(reader) {
  // Set static lock bytes (page 0x02, bytes 2-3) to FF FF (irreversible).
  // Preserve bytes 0-1 on page 0x02.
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

nfc.on('reader', reader => {
  console.log(`📱 ${reader.reader.name} detected and ready.`);
  console.log('🎯 Place an NFC tag on the reader to begin writing...');
  console.log('   (Press Ctrl+C to stop)');
  console.log('');

  reader.on('card', async card => {
    const ts = new Date().toISOString();
    const uid = card.uid || '';
    let finalUrl = '';
    let token = '';
    let status = 'FAIL';
    let msg = '';

    try {
      if (!uid) throw new Error('Could not read card UID');

      // Build candidate URL with short param names to save bytes
      const u = new URL(baseUrlStr);
      u.searchParams.set('u', uid);
      if (prodSerial) u.searchParams.set('s', prodSerial);
      if (prodBatch)  u.searchParams.set('b', prodBatch);
      if (prodDate)   u.searchParams.set('d', prodDate);
      let candidate = u.toString();

      // Measure if fits in 48-byte static area (pages 0x04–0x0F)
      const ndefCandidate = encodeNdefUri(candidate);
      const tlvCandidate = makeTlv(ndefCandidate);

      if (tlvCandidate.length <= 48) {
        finalUrl = candidate;
      } else {
        // Too long: generate a compact token and fall back
        token = sha1hex(uid + (prodSerial || '') + (prodBatch || '') + prodDate + ts).slice(0, 10);
        const u2 = new URL(baseUrlStr);
        u2.searchParams.set('t', token);
        finalUrl = u2.toString();
      }

      // Build final TLV and write
      const ndefBytes = encodeNdefUri(finalUrl);
      const tlv = makeTlv(ndefBytes);
      if (tlv.length > 48) {
        throw new Error('Final TLV still exceeds static area; shorten base URL or use a short domain.');
      }

      await writePages(reader, 0x04, tlv);

      // Verify write (read back exactly what we wrote)
      const verify = await readBytes(reader, 0x04, tlv.length);
      if (!verify.slice(0, tlv.length).equals(tlv)) {
        throw new Error('Verification mismatch');
      }

      // Lock static area
      await lockStatic(reader);

      status = 'OK';
      msg = token
        ? `Written & locked with token fallback (t=${token}).`
        : 'Written & locked with full metadata in URL.';
      console.log('✅', msg);
      console.log(`📄 Logged to: logs/ledger.csv`);
    } catch (e) {
      msg = e.message || String(e);
      console.error('❌ Error:', msg);
    } finally {
      appendCsv([
        ts,
        uid,
        token || '',
        (prodSerial || ''),
        (prodBatch || ''),
        prodDate,
        finalUrl,
        status,
        `"${msg.replace(/"/g, '""')}"`
      ].join(','));
      console.log('🔄 Remove tag and place another to continue...');
      console.log('');
    }
  });

  reader.on('card.off', () => {
    console.log('📤 Tag removed.');
    console.log('🎯 Place another tag to continue...');
  });
  reader.on('error', err => console.error('❌ Reader error:', err.message));
  reader.on('end', () => {
    console.log(`📱 ${reader.reader.name} disconnected.`);
    console.log('Please reconnect the reader to continue.');
  });
});

nfc.on('error', err => {
  console.error('❌ NFC System Error:', err.message);
  console.log('💡 Make sure:');
  console.log('   • ACR122U is connected via USB');
  console.log('   • pcscd service is running: sudo systemctl start pcscd');
  console.log('   • You have permission to access the device');
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\n👋 NFC Tag Writer stopped. Have a great day!');
  process.exit(0);
});