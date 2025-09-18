// Test script to validate URL building and TLV logic without hardware dependencies
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Mock NDEF library for testing
const mockNdef = {
  uriRecord: (url) => Buffer.from(url),
  encodeMessage: (records) => Buffer.concat(records)
};

function yyyymmdd(str) {
  if (str) return str.replace(/-/g, '');
  const d = new Date();
  return String(d.getUTCFullYear())
       + String(d.getUTCMonth() + 1).padStart(2, '0')
       + String(d.getUTCDate()).padStart(2, '0');
}

function encodeNdefUri(url) {
  return mockNdef.encodeMessage([mockNdef.uriRecord(url)]);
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

// Test scenarios
console.log('Testing URL building and TLV encoding...\n');

const baseUrl = 'https://example.com/register';
const testUid = '04A1B2C3D4E5F6';
const testSerial = 'A25-000123';
const testBatch = 'B19';
const testDate = '20250918';

// Test 1: Short URL that fits
console.log('Test 1: Short URL');
const u1 = new URL(baseUrl);
u1.searchParams.set('u', testUid);
const shortUrl = u1.toString();
const shortNdef = encodeNdefUri(shortUrl);
const shortTlv = makeTlv(shortNdef);
console.log(`URL: ${shortUrl}`);
console.log(`NDEF length: ${shortNdef.length} bytes`);
console.log(`TLV length: ${shortTlv.length} bytes`);
console.log(`Fits in 48 bytes: ${shortTlv.length <= 48}\n`);

// Test 2: Long URL with all metadata
console.log('Test 2: Long URL with all metadata');
const u2 = new URL(baseUrl);
u2.searchParams.set('u', testUid);
u2.searchParams.set('s', testSerial);
u2.searchParams.set('b', testBatch);
u2.searchParams.set('d', testDate);
const longUrl = u2.toString();
const longNdef = encodeNdefUri(longUrl);
const longTlv = makeTlv(longNdef);
console.log(`URL: ${longUrl}`);
console.log(`NDEF length: ${longNdef.length} bytes`);
console.log(`TLV length: ${longTlv.length} bytes`);
console.log(`Fits in 48 bytes: ${longTlv.length <= 48}`);

if (longTlv.length > 48) {
  // Test token fallback
  const token = sha1hex(testUid + testSerial + testBatch + testDate + new Date().toISOString()).slice(0, 10);
  const u3 = new URL(baseUrl);
  u3.searchParams.set('t', token);
  const tokenUrl = u3.toString();
  const tokenNdef = encodeNdefUri(tokenUrl);
  const tokenTlv = makeTlv(tokenNdef);
  console.log(`\nToken fallback URL: ${tokenUrl}`);
  console.log(`Token NDEF length: ${tokenNdef.length} bytes`);
  console.log(`Token TLV length: ${tokenTlv.length} bytes`);
  console.log(`Token fits in 48 bytes: ${tokenTlv.length <= 48}`);
  
  // Test CSV logging
  const ts = new Date().toISOString();
  const csvRow = [
    ts,
    testUid,
    token,
    testSerial,
    testBatch,
    testDate,
    tokenUrl,
    'OK',
    '"Test token fallback"'
  ].join(',');
  
  appendCsv(csvRow);
  console.log(`\nLogged to CSV: ${csvRow}`);
}

console.log('\nTest completed. Check logs/ledger.csv for output.');