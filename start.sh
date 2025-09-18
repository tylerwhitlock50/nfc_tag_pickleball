#!/bin/bash

# F&B Sports NFC Tag Writer Startup Script
# Usage: ./start.sh [--sn <serial>] [--batch <id>] [--date <yyyy-mm-dd>]

set -e

# Check if we're in the right directory
if [ ! -f "write_and_lock.js" ]; then
    echo "❌ Error: write_and_lock.js not found. Please run this script from the nfc_tags directory."
    exit 1
fi

# Check if Node.js is installed
if ! command -v node &> /dev/null; then
    echo "❌ Error: Node.js is not installed. Please install Node.js first."
    exit 1
fi

# Check if dependencies are installed
if [ ! -d "node_modules" ]; then
    echo "📦 Installing dependencies..."
    npm install
fi

# Check if pcscd service is running
if ! systemctl is-active --quiet pcscd; then
    echo "⚠️  Warning: pcscd service is not running. NFC reader may not work."
    echo "   Try: sudo systemctl start pcscd"
fi

# Clear screen and show banner
clear
echo "╔══════════════════════════════════════════════════════════════╗"
echo "║                    F&B Sports NFC Tag Writer                 ║"
echo "║                                                              ║"
echo "║  🏷️  Writes registration URLs to NFC tags                   ║"
echo "║  🔒  Locks tags permanently (cannot be rewritten)            ║"
echo "║  📝  Logs all operations to logs/ledger.csv                  ║"
echo "╚══════════════════════════════════════════════════════════════╝"
echo ""

# Show current parameters if any
if [ $# -gt 0 ]; then
    echo "📋 Parameters:"
    for arg in "$@"; do
        echo "   $arg"
    done
    echo ""
fi

# Safety confirmation
echo "⚠️  IMPORTANT: Tags will be PERMANENTLY LOCKED after writing!"
echo "   Make sure you're ready to proceed."
echo ""
read -p "Continue? (y/N): " -n 1 -r
echo ""

if [[ ! $REPLY =~ ^[Yy]$ ]]; then
    echo "Operation cancelled."
    exit 0
fi

echo ""
echo "🚀 Starting NFC Tag Writer..."
echo "   Press Ctrl+C to stop"
echo ""

# Run the main script with all passed arguments
node write_and_lock.js "$@"