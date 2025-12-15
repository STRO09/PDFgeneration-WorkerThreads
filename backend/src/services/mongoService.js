
import mongoose from 'mongoose';
import { GridFSBucket } from 'mongodb';
import logger from '../utils/logger.js';

// MongoDB connection
let db = null;
let gfs = null;

// PDF Schema
const pdfSchema = new mongoose.Schema({
  jobId: { type: String, required: true, unique: true, index: true },
  userId: { type: String, index: true },
  title: String,
  author: String,
  subject: String,
  status: { 
    type: String, 
    enum: ['queued', 'processing', 'completed', 'failed'], 
    default: 'queued' 
  },
  progress: { type: Number, default: 0, min: 0, max: 100 },
  fileSize: Number,
  pages: Number,
  metadata: mongoose.Schema.Types.Mixed,
  createdAt: { type: Date, default: Date.now, index: true },
  updatedAt: { type: Date, default: Date.now },
  completedAt: Date,
  failedAt: Date,
  error: String,
  mongoFileId: mongoose.Schema.Types.ObjectId,
  storageType: { type: String, enum: ['gridfs', 'document'], default: 'gridfs' }
}, {
  timestamps: true
});

// Create model
const PDFJob = mongoose.model('PDFJob', pdfSchema);

export async function connectMongoDB() {
  try {
    const mongoUri = process.env.MONGODB_URI;
    
    if (!mongoUri) {
      throw new Error('MONGODB_URI is not defined in environment variables');
    }
    
    await mongoose.connect(mongoUri, {
      dbName: process.env.MONGODB_DB_NAME || 'pdf-generator',
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
    });
    
    db = mongoose.connection.db;
    gfs = new GridFSBucket(db, {
      bucketName: 'pdfs'
    });
    
    logger.info('Connected to MongoDB successfully');
    
    // Setup connection events
    mongoose.connection.on('error', (err) => {
      logger.error('MongoDB connection error:', err);
    });
    
    mongoose.connection.on('disconnected', () => {
      logger.warn('MongoDB disconnected');
    });
    
    mongoose.connection.on('reconnected', () => {
      logger.info('MongoDB reconnected');
    });
    
  } catch (error) {
    logger.error('Failed to connect to MongoDB:', error);
    throw error;
  }
}

export async function savePDFToMongoDB({ pdfBuffer, metadata }) {
  try {
    const fileSize = pdfBuffer.length;
    const useGridFS = fileSize > 16 * 1024 * 1024; // 16MB threshold
    
    let fileId = null;
    let storageType = useGridFS ? 'gridfs' : 'document';
    
    if (useGridFS) {
      // Use GridFS for large files
      const uploadStream = gfs.openUploadStream(`${metadata.jobId}.pdf`, {
        metadata: {
          ...metadata,
          contentType: 'application/pdf'
        }
      });
      
      fileId = uploadStream.id;
      
      await new Promise((resolve, reject) => {
        uploadStream.write(pdfBuffer);
        uploadStream.end();
        uploadStream.on('finish', resolve);
        uploadStream.on('error', reject);
      });
      
      logger.info(`PDF saved to GridFS for job ${metadata.jobId}, size: ${fileSize} bytes`);
      
    } else {
      // Store in document for small files
      const pdfDoc = new PDFJob({
        jobId: metadata.jobId,
        ...metadata,
        pdfData: pdfBuffer,
        storageType: 'document'
      });
      
      await pdfDoc.save();
      fileId = pdfDoc._id;
      
      logger.info(`PDF saved to document for job ${metadata.jobId}, size: ${fileSize} bytes`);
    }
    
    // Update job metadata
    await PDFJob.findOneAndUpdate(
      { jobId: metadata.jobId },
      {
        status: 'completed',
        progress: 100,
        fileSize,
        mongoFileId: fileId,
        storageType,
        completedAt: new Date(),
        updatedAt: new Date()
      },
      { upsert: true, new: true }
    );
    
    return {
      insertedId: fileId,
      storageType,
      fileSize,
      jobId: metadata.jobId
    };
    
  } catch (error) {
    logger.error('Error saving PDF to MongoDB:', error);
    
    // Update job status to failed
    await PDFJob.findOneAndUpdate(
      { jobId: metadata.jobId },
      {
        status: 'failed',
        error: error.message,
        failedAt: new Date(),
        updatedAt: new Date()
      },
      { upsert: true }
    );
    
    throw error;
  }
}

export async function getPDFFromMongoDB(jobId) {
  try {
    // Find job metadata
    const job = await PDFJob.findOne({ jobId });
    
    if (!job) {
      throw new Error(`Job ${jobId} not found`);
    }
    
    if (job.status !== 'completed') {
      throw new Error(`PDF for job ${jobId} is not ready (status: ${job.status})`);
    }
    
    if (!job.mongoFileId) {
      throw new Error(`No file associated with job ${jobId}`);
    }
    
    let buffer = null;
    let stream = null;
    
    if (job.storageType === 'gridfs') {
      // Get from GridFS
      const downloadStream = gfs.openDownloadStream(job.mongoFileId);
      
      // Collect chunks
      const chunks = [];
      await new Promise((resolve, reject) => {
        downloadStream.on('data', (chunk) => chunks.push(chunk));
        downloadStream.on('end', () => resolve());
        downloadStream.on('error', reject);
      });
      
      buffer = Buffer.concat(chunks);
      stream = gfs.openDownloadStream(job.mongoFileId);
      
    } else {
      // Get from document
      console.log("MONGOOOOOOO FILE ID :::::     ", job.mongoFileId);
      const pdfDoc = await PDFJob.findById(job.mongoFileId);
      if (!pdfDoc || !pdfDoc.pdfData) {
        throw new Error(`PDF data not found for job ${jobId}`);
      }
      
      buffer = pdfDoc.pdfData;
      // Create a simple readable stream from buffer
      const { Readable } = await import('stream');
      stream = Readable.from(buffer);
    }
    
    return {
      buffer,
      stream,
      metadata: job.toObject()
    };
    
  } catch (error) {
    logger.error(`Error getting PDF for job ${jobId}:`, error);
    throw error;
  }
}

// In mongoService.js, update getJobMetadata:
export async function getJobMetadata(jobId) {
  try {
    console.log('🔍 MongoDB Query Debug:');
    console.log('   Looking for jobId:', jobId);
    console.log('   jobId type:', typeof jobId);
    console.log('   jobId length:', jobId.length);
    
    // Try different query approaches
    const job1 = await PDFJob.findOne({ jobId: jobId });
    console.log('   Query 1 - findOne({jobId: jobId}):', job1 ? 'FOUND' : 'NOT FOUND');
    
    const job2 = await PDFJob.findOne({ jobId: { $eq: jobId } });
    console.log('   Query 2 - findOne({jobId: {$eq: jobId}}):', job2 ? 'FOUND' : 'NOT FOUND');
    
    // Try case-insensitive search
    const job3 = await PDFJob.findOne({ 
      jobId: { $regex: new RegExp(`^${jobId}$`, 'i') } 
    });
    console.log('   Query 3 - Case-insensitive:', job3 ? 'FOUND' : 'NOT FOUND');
    
    // Try to find any job
    const allJobs = await PDFJob.find({}).limit(5).lean();
    console.log('   First 5 jobs in DB:', allJobs.map(j => ({
      id: j.jobId,
      status: j.status,
      title: j.title
    })));
    
    // Check if the specific job exists
    const foundJob = job1 || job2 || job3;
    
    if (foundJob) {
      console.log('✅ MongoDB: Found job:', {
        id: foundJob.jobId,
        status: foundJob.status,
        title: foundJob.title,
        _id: foundJob._id
      });
      console.log('   Raw document:', JSON.stringify(foundJob.toObject(), null, 2));
      return foundJob.toObject();
    }
    
    console.log('❌ MongoDB: Job not found with any query method');
    return null;
    
  } catch (error) {
    console.error('❌ MongoDB Error getting job metadata:', error);
    console.error('Error stack:', error.stack);
    throw error;
  }
}

export async function updateJobStatus(jobId, updates) {
  try {
    const result = await PDFJob.findOneAndUpdate(
      { jobId },
      {
        ...updates,
        updatedAt: new Date()
      },
      { new: true, upsert: true }
    );
    
    return result;
  } catch (error) {
    logger.error(`Error updating job status for ${jobId}:`, error);
    throw error;
  }
}

export async function getRecentJobs(limit = 50, userId = null) {
  try {
    const query = userId ? { userId } : {};
    const jobs = await PDFJob.find(query)
      .sort({ createdAt: -1 })
      .limit(limit)
      .select('-pdfData') // Exclude binary data
      .lean();
    
    return jobs;
  } catch (error) {
    logger.error('Error getting recent jobs:', error);
    throw error;
  }
}

export async function cleanupOldJobs(maxAgeHours = 24) {
  try {
    const cutoff = new Date();
    cutoff.setHours(cutoff.getHours() - maxAgeHours);
    
    // Find old jobs
    const oldJobs = await PDFJob.find({
      createdAt: { $lt: cutoff },
      status: { $in: ['completed', 'failed'] }
    });
    
    let deletedCount = 0;
    
    for (const job of oldJobs) {
      try {
        if (job.storageType === 'gridfs' && job.mongoFileId) {
          await gfs.delete(job.mongoFileId);
        }
        
        await PDFJob.deleteOne({ _id: job._id });
        deletedCount++;
        
      } catch (error) {
        logger.error(`Error deleting job ${job.jobId}:`, error);
      }
    }
    
    logger.info(`Cleaned up ${deletedCount} old jobs`);
    return deletedCount;
    
  } catch (error) {
    logger.error('Error in cleanupOldJobs:', error);
    throw error;
  }
}

// Export models and utilities
export {
  PDFJob,
  db,
  gfs
};