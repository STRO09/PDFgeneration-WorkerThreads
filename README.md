# 📄 PDF Generator with Worker Threads

A high-performance PDF generation system built with Node.js Worker Threads, Express, React, and Vite.

## 🚀 Quick Start

### Option 1: Automated Setup (Recommended)

```bash
# Make setup script executable
chmod +x setup.sh

# Run setup
./setup.sh
Then:

Edit backend/.env with your MongoDB Atlas URI

Terminal 1: cd backend && npm run dev

Terminal 2: cd frontend && npm run dev

Open http://localhost:5173

Option 2: Manual Setup
Backend:

bash
cd backend
npm install
cp .env.example .env
# Edit .env with your MongoDB URI
npm run dev
Frontend:

bash
cd frontend
npm install
npm run dev
📁 Project Structure
text
pdf-generator/
├── backend/              # Node.js + Express backend
│   ├── src/
│   │   ├── workers/     # Worker thread implementations
│   │   ├── services/    # Business logic services
│   │   ├── routes/      # API routes
│   │   └── utils/       # Utility functions
│   ├── .env.example     # Environment variables template
│   └── package.json
├── frontend/            # React + Vite frontend
│   ├── src/
│   │   ├── components/  # React components
│   │   ├── services/    # API client services
│   │   └── types/       # TypeScript types
│   ├── index.html
│   └── package.json
└── setup.sh            # Automated setup script
⚙️ Configuration
Worker Threads
Adjust the number of worker threads in .env:

env
NUM_WORKERS=8  # Use more workers for high load
MongoDB
Set your MongoDB connection string:

env
MONGODB_URI=mongodb+srv://username:password@cluster.mongodb.net/dbname
Rate Limiting
Configure rate limits to prevent abuse:

env
RATE_LIMIT_WINDOW_MS=900000      # 15 minutes
RATE_LIMIT_MAX_REQUESTS=100      # Max 100 requests per window
📊 API Endpoints
Method  Endpoint  Description
POST  /api/pdf/generate Generate a new PDF
GET /api/pdf/status/:jobId  Check job status
GET /api/pdf/download/:jobId  Download generated PDF
GET /api/pdf/stats  Get worker pool statistics
GET /api/pdf/health Health check endpoint
GET /api/pdf/jobs Get recent jobs
GET /api/pdf/stream/:jobId  SSE stream for real-time updates
🔧 Features
Parallel PDF Generation: Uses Node.js Worker Threads for concurrent processing

Worker Pool Management: Configurable worker pool with auto-recovery

Real-time Status Updates: Live progress tracking

MongoDB Storage: GridFS support for large files

Modern Frontend: React + TypeScript + Tailwind CSS

Queue System: Jobs queued when all workers are busy

Health Monitoring: Built-in health checks and statistics

🐛 Troubleshooting
Common Issues
MongoDB Connection Failed

Check your connection string in .env

Ensure network access to MongoDB Atlas

Worker Threads Not Starting

Verify Node.js version is 16+

Check available system memory

Dependency Installation Issues

Try: npm install --legacy-peer-deps

Delete node_modules and package-lock.json and retry

Logs
Check log files in backend/logs/ for debugging.

📄 License
MIT
