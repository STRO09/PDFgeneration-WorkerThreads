import workerPool from './workerPool.js';
import { savePDFToMongoDB, getPDFFromMongoDB, getJobMetadata, updateJobStatus } from './mongoService.js';
import { v4 as uuidv4 } from 'uuid';
import logger from '../utils/logger.js';

class PDFService {
  constructor() {
    this.jobs = new Map();
    this.subscribers = new Map();
  }

  async generatePDF(content, metadata = {}) {
    const jobId = `job_${uuidv4()}`;

      // Check if we have file data
  const hasFileData = content.fileData && content.fileType;
    
    // Create job record
    const job = {
      id: jobId,
      content,
      metadata: {
        ...metadata,
        jobId,
        userId: metadata.userId || 'anonymous',
        status: 'queued',
        createdAt: new Date(),
        progress: 0
      },
      createdAt: new Date(),
      status: 'queued'
    };
    
    // Save initial job metadata to MongoDB
    await this.saveJobMetadata(job);
    
    // Subscribe to job events
    this.setupJobListeners(jobId);
    
    // Execute PDF generation via worker pool
    try {
      const result = await workerPool.executeTask({
        content,
        metadata: job.metadata
      });

      
  console.log('✅ workerPool.executeTask resolved with:', result);
  console.log('Result has pdfBuffer?', !!result.pdfBuffer);
  console.log('pdfBuffer type:', typeof result.pdfBuffer);
  console.log('pdfBuffer length:', result.pdfBuffer?.length);
      
      // Save PDF to MongoDB
      const pdfBuffer = Buffer.from(result.pdfBuffer, 'base64');
      const saveResult = await savePDFToMongoDB({
        pdfBuffer,
        metadata: {
          ...job.metadata,
          status: 'completed',
          completedAt: new Date(),
          fileSize: pdfBuffer.length,
          pages: result.pages
        }
      });
      
      // Update job with MongoDB info
      await updateJobStatus(jobId, {
        status: 'completed',
        completedAt: new Date(),
        mongoId: saveResult.insertedId,
        fileSize: pdfBuffer.length,
        pages: result.pages
      });
      
      // Notify subscribers
      this.notifySubscribers(jobId, {
        status: 'completed',
        result: {
          jobId,
          mongoId: saveResult.insertedId,
          fileSize: pdfBuffer.length,
          pages: result.pages,
          downloadUrl: `/api/pdf/download/${jobId}`
        }
      });
      
      return {
        success: true,
        jobId,
        message: 'PDF generated successfully',
        downloadUrl: `/api/pdf/download/${jobId}`,
        estimatedTime: this.calculateEstimatedTime()
      };
      
    } catch (error) {
      logger.error(`PDF generation failed for job ${jobId}:`, error);
      
      await updateJobStatus(jobId, {
        status: 'failed',
        error: error.message,
        failedAt: new Date()
      });
      
      this.notifySubscribers(jobId, {
        status: 'failed',
        error: error.message
      });
      
      throw error;
    }
  }

  async getJobStatus(jobId) {
    try {
      
      // Fall back to MongoDB
      const metadata = await getJobMetadata(jobId);
      if (metadata) {
        return {
          jobId,
          ...metadata,
          exists: true
        };
      }
      
      return {
        jobId,
        exists: false,
        error: 'Job not found'
      };
    } catch (error) {
      logger.error(`Error getting status for job ${jobId}:`, error);
      throw error;
    }
  }

  async downloadPDF(jobId) {
    try {
      const pdfData = await getPDFFromMongoDB(jobId);
      
      if (!pdfData) {
        throw new Error(`PDF not found for job ${jobId}`);
      }
      
      return {
        buffer: pdfData.buffer,
        metadata: pdfData.metadata,
        stream: pdfData.stream
      };
    } catch (error) {
      logger.error(`Error downloading PDF for job ${jobId}:`, error);
      throw error;
    }
  }

  async saveJobMetadata(job) {
    try {
      // In a real implementation, this would save to MongoDB
      // For now, we'll store in memory
      this.jobs.set(job.id, job);
      
      // Simulate MongoDB save
      return {
        insertedId: `mock_${job.id}`,
        acknowledged: true
      };
    } catch (error) {
      logger.error('Error saving job metadata:', error);
      throw error;
    }
  }

  setupJobListeners(jobId) {
    // Listen for task progress
    workerPool.on('task_progress', ({ taskId, progress }) => {
      if (taskId === jobId) {
        this.notifySubscribers(jobId, {
          status: 'processing',
          progress
        });
        
        // Update job metadata
        if (this.jobs.has(jobId)) {
          const job = this.jobs.get(jobId);
          job.metadata.progress = progress;
          job.status = 'processing';
        }
      }
    });
    
    // Listen for task completion
    workerPool.on('task_complete', ({ taskId, result }) => {
      if (taskId === jobId) {
        this.notifySubscribers(jobId, {
          status: 'processing_pdf',
          progress: 95,
          message: 'PDF generated, saving to database...'
        });
      }
    });
    
    // Listen for task errors
    workerPool.on('task_error', ({ taskId, error }) => {
      if (taskId === jobId) {
        this.notifySubscribers(jobId, {
          status: 'failed',
          error: error.message || 'PDF generation failed'
        });
      }
    });
  }

  notifySubscribers(jobId, update) {
    if (this.subscribers.has(jobId)) {
      const callbacks = this.subscribers.get(jobId);
      callbacks.forEach(callback => {
        try {
          callback(update);
        } catch (error) {
          logger.error('Error notifying subscriber:', error);
        }
      });
    }
  }

  subscribeToJob(jobId, callback) {
    if (!this.subscribers.has(jobId)) {
      this.subscribers.set(jobId, []);
    }
    this.subscribers.get(jobId).push(callback);
    
    // Return unsubscribe function
    return () => {
      const callbacks = this.subscribers.get(jobId);
      if (callbacks) {
        const index = callbacks.indexOf(callback);
        if (index > -1) {
          callbacks.splice(index, 1);
        }
        if (callbacks.length === 0) {
          this.subscribers.delete(jobId);
        }
      }
    };
  }

  getWorkerStats() {
    const stats = workerPool.getStats();
    
    return {
      ...stats,
      uptime: process.uptime(),
      memory: process.memoryUsage(),
      timestamp: new Date().toISOString()
    };
  }

  calculateEstimatedTime() {
    const stats = workerPool.getStats();
    const activeJobs = stats.activeTasks;
    const queuedJobs = stats.queueLength;
    const availableWorkers = stats.workers.available;
    
    // Simple estimation: 2 seconds per job
    const baseTimePerJob = 2;
    const estimatedSeconds = (activeJobs + queuedJobs) * baseTimePerJob;
    
    if (availableWorkers > 0) {
      return `${Math.ceil(estimatedSeconds / availableWorkers)} seconds`;
    }
    
    return 'Calculating...';
  }

  async cleanupOldJobs(maxAgeHours = 24) {
    try {
      const cutoff = new Date();
      cutoff.setHours(cutoff.getHours() - maxAgeHours);
      
      // In a real implementation, this would delete from MongoDB
      // For now, clean up memory
      let cleaned = 0;
      for (const [jobId, job] of this.jobs.entries()) {
        if (job.createdAt < cutoff) {
          this.jobs.delete(jobId);
          this.subscribers.delete(jobId);
          cleaned++;
        }
      }
      
      logger.info(`Cleaned up ${cleaned} old jobs`);
      return cleaned;
    } catch (error) {
      logger.error('Error cleaning up old jobs:', error);
      throw error;
    }
  }
}

// Export singleton instance
const pdfService = new PDFService();
export default pdfService;