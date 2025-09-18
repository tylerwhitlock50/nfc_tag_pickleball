# NFC Registration Sticker Writer

A utility for writing registration URLs to NFC stickers using an ACR122U USB reader on Raspberry Pi.

## Setup

1. Install system dependencies:
```bash
sudo apt update
sudo apt install -y pcscd libccid pcsc-tools nodejs npm
sudo systemctl enable --now pcscd
```

2. Install Node.js dependencies:
```bash
npm install
```

3. Test your ACR122U reader:
```bash
pcsc_scan
```

## Usage

**Easy startup (recommended):**
```bash
./start.sh
```

**With production metadata:**
```bash
./start.sh --sn A25-000123 --batch B19 --date 2025-09-18
```

**Direct usage:**
```bash
node write_and_lock.js --sn A25-000123 --batch B19
```

### Parameters

- `--url` (optional): Override base URL (defaults to config.json setting)
- `--sn` (optional): Product or unit serial number
- `--batch` (optional): Production batch/line identifier  
- `--date` (optional): Production date (`YYYY-MM-DD`); defaults to current UTC date

### Configuration

The default URL is set in `config.json`:
```json
{
  "baseUrl": "https://fandbsports.com/register",
  "welcomeMessage": "F&B Sports NFC Tag Writer"
}
```

## How It Works

1. Waits for an NFC tag to be placed on the reader
2. Reads the tag's UID
3. Builds a URL with the UID and any provided metadata
4. If the URL fits in 48 bytes (static lockable area), writes it directly
5. If too long, generates a short token and logs the mapping to CSV
6. Writes the NDEF URI record to the tag
7. Verifies the write was successful
8. Locks the tag (irreversible) to prevent overwriting
9. Logs the operation to `logs/ledger.csv`

## Output

All operations are logged to `logs/ledger.csv` with columns:
- timestamp_utc
- uid
- token_used
- serial
- batch
- date
- final_url
- status
- message

## Safety Notes

- **Locking is irreversible** - tags cannot be rewritten after locking
- Keep tags stable during write/lock operations
- Designed for NTAG213/215/216 (NFC Forum Type 2) tags
- Static lockable area is 48 bytes (pages 0x04-0x0F)