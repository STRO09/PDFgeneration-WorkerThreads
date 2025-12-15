import express from 'express';
import multer from 'multer';
import pdfService from '../services/pdfService.js';
import { getRecentJobs, cleanupOldJobs } from '../services/mongoService.js';
import logger from '../utils/logger.js';

const router = express.Router();
const upload = multer({
  limits: {
    fileSize: parseInt(process.env.MAX_PDF_SIZE_MB) * 1024 * 1024 || 50 * 1024 * 1024
  }
});

// Add CORS headers to all PDF routes
router.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  next();
});


// POST /api/pdf/generate - Generate PDF
router.post('/generate', upload.none(), async (req, res) => {
  console.log('=== PDF GENERATE REQUEST RECEIVED ===');
  console.log('Method:', req.method);
  console.log('URL:', req.url);
  console.log('Body received');
  
  try {
    const { content, metadata } = req.body;
    
    console.log('1. Calling pdfService.generatePDF...');
    const result = await pdfService.generatePDF(content, metadata);
    console.log('2. pdfService.generatePDF returned:', result);
    
    res.status(202).json({
      success: true,
      message: 'PDF generation started',
      ...result
    });
    
    console.log('=== PDF GENERATE RESPONSE SENT ===');
    
  } catch (error) {
    console.error('=== PDF GENERATE ERROR ===', error);
    console.error('Error stack:', error.stack);
    
    res.status(500).json({
      error: 'Failed to generate PDF',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
   } );

// GET /api/pdf/status/:jobId - Get job status
router.get('/status/:jobId', async (req, res) => {
  try {
    const { jobId } = req.params;
    
    if (!jobId) {
      return res.status(400).json({
        error: 'Job ID is required'
      });
    }

    const status = await pdfService.getJobStatus(jobId);
    
    if (!status.exists) {
      return res.status(404).json({
        error: 'Job not found'
      });
    }
    
    res.json(status);
    
  } catch (error) {
    logger.error(`Error getting status for job ${req.params.jobId}:`, error);
    res.status(500).json({
      error: 'Failed to get job status'
    });
  }
});

// GET /api/pdf/download/:jobId - Download PDF
router.get('/download/:jobId', async (req, res) => {
  try {
    const { jobId } = req.params;
    const { stream = 'false' } = req.query;
    
    if (!jobId) {
      return res.status(400).json({
        error: 'Job ID is required'
      });
    }

    const pdfData = await pdfService.downloadPDF(jobId);
    console.log("PDF DATA: ", pdfData);
    if (!pdfData) {
      return res.status(404).json({
        error: 'PDF not found'
      });
    }

    // Set headers
    const filename = `document-${jobId}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    
    if (stream === 'true' && pdfData.stream) {
      // Stream the PDF
      pdfData.stream.pipe(res);
    } else {
      // Send as buffer
      res.setHeader('Content-Length', pdfData.buffer.length);
      res.send(pdfData.buffer);
    }
    
  } catch (error) {
    logger.error(`Error downloading PDF for job ${req.params.jobId}:`, error);
    
    if (error.message.includes('not found')) {
      return res.status(404).json({
        error: error.message
      });
    }
    
    if (error.message.includes('not ready')) {
      return res.status(400).json({
        error: error.message
      });
    }
    
    res.status(500).json({
      error: 'Failed to download PDF'
    });
  }
});

// GET /api/pdf/stats - Get worker statistics
router.get('/stats', async (req, res) => {
  try {
    const stats = pdfService.getWorkerStats();
    
    res.json({
      success: true,
      timestamp: new Date().toISOString(),
      ...stats
    });
    
  } catch (error) {
    logger.error('Error getting worker statistics:', error);
    res.status(500).json({
      error: 'Failed to get worker statistics'
    });
  }
});

// GET /api/pdf/health - Health check
router.get('/health', async (req, res) => {
  try {
    const stats = pdfService.getWorkerStats();
    
    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      workers: stats.workers,
      queue: {
        active: stats.activeTasks,
        queued: stats.queueLength
      }
    });
    
  } catch (error) {
    logger.error('Health check failed:', error);
    res.status(503).json({
      status: 'unhealthy',
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

// GET /api/pdf/jobs - Get recent jobs
router.get('/jobs', async (req, res) => {
  try {
    const { limit = 50, userId } = req.query;
    const jobs = await getRecentJobs(parseInt(limit), userId);
    
    res.json({
      success: true,
      count: jobs.length,
      jobs
    });
    
  } catch (error) {
    logger.error('Error getting recent jobs:', error);
    res.status(500).json({
      error: 'Failed to get recent jobs'
    });
  }
});

// POST /api/pdf/cleanup - Cleanup old jobs (admin)
router.post('/cleanup', async (req, res) => {
  try {
    const { maxAgeHours = 24 } = req.body;
    
    // Basic authorization check (in production, use proper auth)
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'Unauthorized'
      });
    }
    
    const deletedCount = await cleanupOldJobs(parseInt(maxAgeHours));
    
    res.json({
      success: true,
      message: `Cleaned up ${deletedCount} old jobs`,
      deletedCount
    });
    
  } catch (error) {
    logger.error('Error cleaning up jobs:', error);
    res.status(500).json({
      error: 'Failed to cleanup jobs'
    });
  }
});

// WebSocket-like endpoint for real-time updates (using Server-Sent Events)
router.get('/stream/:jobId', async (req, res) => {
  try {
    const { jobId } = req.params;
    
    if (!jobId) {
      return res.status(400).json({
        error: 'Job ID is required'
      });
    }
    
    // Set SSE headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.flushHeaders();
    
    // Send initial connection message
    res.write(`data: ${JSON.stringify({ type: 'connected', jobId, timestamp: new Date().toISOString() })}\n\n`);
    
    // Subscribe to job updates
    const unsubscribe = pdfService.subscribeToJob(jobId, (update) => {
      res.write(`data: ${JSON.stringify({ ...update, timestamp: new Date().toISOString() })}\n\n`);
    });
    
    // Handle client disconnect
    req.on('close', () => {
      unsubscribe();
      res.end();
    });
    
    // Keep connection alive
    const keepAlive = setInterval(() => {
      res.write(':keepalive\n\n');
    }, 30000);
    
    req.on('close', () => {
      clearInterval(keepAlive);
    });
    
  } catch (error) {
    logger.error(`Error setting up SSE for job ${req.params.jobId}:`, error);
    res.status(500).json({
      error: 'Failed to setup real-time updates'
    });
  }
});

export default router;