#!/bin/bash
# Startup script for NFC Tag Writer Web Interface
#
# Usage:
#   ./start-server.sh           # Start with default port 3000
#   PORT=8080 ./start-server.sh # Start with custom port
#

set -e

echo "========================================"
echo "🏷️  NFC Tag Writer - Web Interface"
echo "    F&B Sports Production Station"
echo "========================================"
echo ""

# Check if config.json exists
if [ ! -f "config.json" ]; then
    echo "❌ Error: config.json not found!"
    echo "Please create config.json with your base URL configuration."
    exit 1
fi

# Check if Node.js is installed
if ! command -v node &> /dev/null; then
    echo "❌ Error: Node.js is not installed!"
    echo "Please install Node.js first:"
    echo "  sudo apt-get update"
    echo "  sudo apt-get install nodejs npm"
    exit 1
fi

# Check if dependencies are installed
if [ ! -d "node_modules" ]; then
    echo "📦 Installing dependencies..."
    npm install
    echo ""
fi

# Check if pcscd service is running
if ! systemctl is-active --quiet pcscd 2>/dev/null; then
    echo "⚠️  Warning: pcscd service is not running."
    echo "Attempting to start pcscd..."
    if sudo systemctl start pcscd 2>/dev/null; then
        echo "✅ pcscd service started."
    else
        echo "❌ Failed to start pcscd. Please run manually:"
        echo "   sudo systemctl start pcscd"
    fi
    echo ""
fi

# Get port from environment or use default
PORT=${PORT:-3000}

echo "🚀 Starting NFC Tag Writer Web Server..."
echo "📡 Server will be available at: http://localhost:$PORT"
echo ""
echo "Open your web browser and navigate to the URL above."
echo "Press Ctrl+C to stop the server."
echo ""
echo "========================================"
echo ""

# Start the server
PORT=$PORT node server.js
