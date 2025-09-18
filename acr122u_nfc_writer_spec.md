# NFC Registration Sticker Writer — ACR122U + Raspberry Pi

**Version:** 1.1  
**Date:** 2025-09-18  
**Owner:** (fill in)  
**Status:** Ready for implementation

---

## Summary

Build a small utility that writes a **static registration URL** to cheap NFC stickers and **locks** them read‑only so they can’t be overwritten or reused. The utility runs on a **Raspberry Pi** using an **ACS ACR122U** USB NFC reader/writer. It also supports **serialization** by adding production metadata (UID, serial, batch, date) to the URL when space permits, or falling back to a short **token** stored in a CSV ledger for later lookup.

---

## Goals

- Encode a **URL as NDEF (URI record)** on NFC Forum **Type 2** tags (e.g., NTAG213/215/216).  
- **Verify** the write, then **lock** the tag (irreversible, read‑only).  
- Add **serialization**:
  - Include tag **UID** in the URL automatically.
  - Optionally include **serial number**, **batch**, **date**.
  - If the URL would be too long to fit in the statically lockable area, use a compact **token** instead and log a mapping to CSV.
- Provide a **CLI** with clear operator prompts, batch‑friendly (one tag at a time).
- Create a **CSV ledger** of all operations for warranty/production tracking.

### Non‑Goals (MVP)

- GUI, mobile apps.  
- Writing to tag types other than NFC Forum Type 2.  
- Per‑tag cryptographic authentication.  
- Network dependencies (the tool is offline; only writes local CSV).

---

## Hardware & Tag Assumptions

- **Reader:** ACS ACR122U (PC/SC/CCID) on Raspberry Pi OS.  
- **Tags:** NTAG213/215/216 (NFC Forum Type 2). These support NDEF and have **static lock bytes** (page `0x02`, bytes `2–3`) that permanently lock pages `0x03–0x0F` (including NDEF data at `0x04+`).  
- **Capacity:** Static, lockable data region: pages `0x04–0x0F` = 12 pages × 4 bytes = **48 bytes**. For most short URLs + TLV overhead, this is sufficient.

> If the NDEF TLV exceeds this 48‑byte region (for very long URLs), you can either shorten the URL/domain or implement **dynamic lock** handling (not needed for MVP).

---

## Architecture

- **OS services:** `pcscd` + `libccid` (standard PC/SC stack).  
- **Language:** **Node.js** on Raspberry Pi (fastest path with ACR122U).  
- **Libraries:**  
  - `nfc-pcsc` — PC/SC wrapper with helpers for Ultralight/NTAG reads/writes.  
  - `ndef` — create NDEF URI records.  
  - `minimist` — CLI flags.

**Why Node/PC/SC?** The ACR122U works reliably through PC/SC. We avoid Python stacks that require direct PN53x control for this reader.

---

## User Flow

1. Operator runs the CLI with a base URL and optional metadata flags (serial, batch, date).  
2. Tool waits: “Place tag on reader…”.  
3. On detect:  
   - Read **UID**.  
   - Build the **final URL** by appending `?u=<UID>&s=<sn>&b=<batch>&d=<yyyymmdd>` (only including provided params).  
   - If the resulting NDEF TLV would exceed **48 bytes**, generate a short **token** `t=<token>` instead and record a CSV mapping **token ↔ UID/metadata**.  
   - Write NDEF TLV starting at **page `0x04`**.  
   - Read back to **verify**.  
   - **Lock** static region by setting static lock bytes (page `0x02`, bytes `2–3` = `FF FF`).  
4. Print success, log to CSV, prompt for next tag.

---

## CLI & Parameters

```
node write_and_lock.js --url https://yourdomain.com/register [--sn A25-000123] [--batch B19] [--date 2025-09-18]
```

- `--url` (required): Base registration URL (must start with `http://` or `https://`).  
- `--sn` (optional): Product or unit serial number.  
- `--batch` (optional): Production batch/line identifier.  
- `--date` (optional): Production date (`YYYY-MM-DD`); defaults to current UTC date.

**Output:** Writes/updates `./logs/ledger.csv` with:  
`timestamp_utc, uid, token_used, serial, batch, date, final_url, status, message`

---

## Acceptance Criteria

- Scanning a written tag on a phone **launches the URL**.  
- After locking, any attempt to write again **fails**.  
- The **final URL** contains `u=<UID>` and any optional params if it **fits in 48 bytes** (static area).  
- If not, the URL contains `t=<TOKEN>`; the CSV ledger contains the mapping from TOKEN → UID/metadata.  
- The tool logs **success/failure** for every tag with timestamp and UID.

---

## Setup (Raspberry Pi)

```bash
sudo apt update
sudo apt install -y pcscd libccid pcsc-tools nodejs npm
sudo systemctl enable --now pcscd

mkdir -p ~/nfc-writer && cd ~/nfc-writer
npm init -y
npm install nfc-pcsc ndef minimist
mkdir -p logs

# Optional sanity check: list readers, then present a tag to see activity
pcsc_scan
```

---

## Implementation

Create `write_and_lock.js` in the project directory:

```js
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

const args = minimist(process.argv.slice(2), {
  string: ['url', 'sn', 'batch', 'date'],
  alias: { url: 'u', sn: 's', batch: 'b', date: 'd' }
});

const baseUrlStr = args.url;
if (!baseUrlStr || !/^https?:\/\//i.test(baseUrlStr)) {
  console.error('Provide --url starting with http(s)://');
  process.exit(1);
}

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
  fs.appendFileSync(file, row + '\\n');
}

nfc.on('reader', reader => {
  console.log(`${reader.reader.name} attached. Place a tag on the reader.`);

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
      console.log('Remove tag to write another.');
    }
  });

  reader.on('card.off', () => console.log('Tag removed.'));
  reader.on('error', err => console.error('Reader error', err));
  reader.on('end', () => console.log(`${reader.reader.name} removed.`));
});

nfc.on('error', err => console.error('NFC error', err));
```

---

## Operational Notes & Safeguards

- **Irreversible lock:** Locking sets static lock bytes to `FF FF`; reads become permanent. The script only locks after a successful verify.  
- **Keep the tag still:** Avoid moving the tag while writing/locking. Ensure stable Pi power.  
- **Tag type:** This tool targets **Type 2** (NTAG21x). Other tag types may fail or behave differently.  
- **Privacy:** UIDs are public identifiers; don’t treat them as secrets. The token fallback is **not** a security feature—just a shorter pointer for long metadata.

---

## Tests

**Functional:**  
1. Run the tool with base URL only; scan with a phone → opens URL with `u=<UID>`.  
2. Run with `--sn`, `--batch`, `--date`; scan → URL contains those params (if fits) or `t=<TOKEN>` and a CSV entry is created.  
3. Attempt to re‑write the tag → should fail due to locks.  

**Low‑level:**  
- After success, read page `0x02` and confirm bytes `2–3` are `FF FF` (static lock set).

---

## Risks & Mitigations

- **URL too long:** Use a short domain/path; rely on **token fallback** if needed.  
- **Wrong tag family:** Non‑Type‑2 tags may not accept these commands → Use NTAG213/215/216.  
- **CSV sprawl:** Rotate or archive `logs/ledger.csv` periodically; optionally migrate to a DB insert on success.

---

## Server‑Side (Minimal)

- If the scanned URL includes **`u`, `s`, `b`, `d`**, capture and store them at your `/register` endpoint.  
- If the URL includes **`t`**, look up the token in `logs/ledger.csv` (or a DB you import into) to recover UID/metadata.  
- You can later replace the CSV append with a direct HTTP POST to your backend after successful write/lock.

---

## Future Enhancements

- **Buzzer/LED feedback** on the ACR122U after success.  
- **Dynamic lock** handling if you ever need very long NDEF payloads.  
- **Systemd service** to auto‑start writer on boot.  
- **Unique per‑tag URLs** hosted server‑side for anti‑reuse logic.

---

## Quick Reference

- **Static write region:** pages `0x04–0x0F` (48 bytes).  
- **Lock bytes:** page `0x02`, bytes `2–3` → set `FF FF` to lock pages `0x03–0x0F`.  
- **TLV layout:** `[0x03][LEN][NDEF_MESSAGE][0xFE]` starting at page `0x04`.

---

## License / Attribution

- This script is provided “as is,” without warranty. Use at your own risk.  
- Libraries: `nfc-pcsc` (MIT), `ndef` (MIT), `minimist` (MIT). Check each repo for details.
