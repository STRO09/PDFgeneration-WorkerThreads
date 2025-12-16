import mongoose from 'mongoose';
import { GridFSBucket } from 'mongodb';
import logger from '../utils/logger.js';

// MongoDB connection
let db = null;
let gfs = null;

// PDF Schema - UPDATED with pdfData field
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
  storageType: { type: String, enum: ['gridfs', 'document'], default: 'gridfs' },
  // CRITICAL: Add pdfData field
  pdfData: {
    type: Buffer,
    required: false
  }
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
    console.log('💾 savePDFToMongoDB - START');
    console.log('   Job ID:', metadata.jobId);
    console.log('   Buffer size:', pdfBuffer.length);
    
    const fileSize = pdfBuffer.length;
    const useGridFS = fileSize > 16 * 1024 * 1024; // 16MB threshold
    
    let fileId = null;
    let storageType = useGridFS ? 'gridfs' : 'document';
    
    if (useGridFS) {
      console.log('   Using GridFS (large file)');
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
      console.log('   Using Document storage (small file)');
      
      // OPTION 1: Store PDF in the SAME document (SIMPLER)
      // Find existing job and update it with PDF data
      const existingJob = await PDFJob.findOne({ jobId: metadata.jobId });
      
      if (existingJob) {
        console.log('   Found existing job, updating with pdfData');
        
        // Update existing job with PDF data
        existingJob.pdfData = pdfBuffer;
        existingJob.fileSize = fileSize;
        existingJob.status = 'completed';
        existingJob.progress = 100;
        existingJob.storageType = 'document';
        existingJob.completedAt = new Date();
        existingJob.mongoFileId = existingJob._id; // Self-reference
        
        await existingJob.save();
        fileId = existingJob._id;
        
        console.log('   ✅ Updated existing job with pdfData');
        
      } else {
        console.log('   Creating new job document with pdfData');
        // Create new document with PDF data
        const pdfDoc = new PDFJob({
          jobId: metadata.jobId,
          title: metadata.title || '',
          author: metadata.author || '',
          subject: metadata.subject || '',
          status: 'completed',
          progress: 100,
          fileSize: fileSize,
          pdfData: pdfBuffer,
          storageType: 'document',
          mongoFileId: null, // Will be set after save
          metadata: metadata
        });
        
        await pdfDoc.save();
        fileId = pdfDoc._id;
        
        // Set mongoFileId to self
        pdfDoc.mongoFileId = pdfDoc._id;
        await pdfDoc.save();
        
        console.log('   ✅ Created new job with pdfData');
      }
      
      logger.info(`PDF saved to document for job ${metadata.jobId}, size: ${fileSize} bytes`);
    }
    
    console.log('   File ID:', fileId);
    console.log('💾 savePDFToMongoDB - END');
    
    return {
      insertedId: fileId,
      storageType,
      fileSize,
      jobId: metadata.jobId
    };
    
  } catch (error) {
    console.error('❌ Error in savePDFToMongoDB:', error);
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
    console.log('🔍 getPDFFromMongoDB - START');
    console.log('   Looking for job:', jobId);
    
    // Find job - PDF should be in THIS document
    const job = await PDFJob.findOne({ jobId });
    
    console.log('   Job found?', !!job);
    if (job) {
      console.log('   Job status:', job.status);
      console.log('   Storage type:', job.storageType);
      console.log('   Has pdfData?', !!job.pdfData);
      console.log('   pdfData length:', job.pdfData?.length || 0);
      console.log('   mongoFileId:', job.mongoFileId);
    }
    
    if (!job) {
      throw new Error(`Job ${jobId} not found`);
    }
    
    if (job.status !== 'completed') {
      throw new Error(`PDF for job ${jobId} is not ready (status: ${job.status})`);
    }
    
    let buffer = null;
    let stream = null;
    
    if (job.storageType === 'gridfs') {
      console.log('   Getting from GridFS');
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
      console.log('   Getting from Document storage');
      
      // PDF should be in the job document itself
      if (!job.pdfData) {
        console.error('   ❌ No pdfData in job document!');
        console.log('   Available fields:', Object.keys(job.toObject()));
        
        // Fallback: Try to find by mongoFileId
        if (job.mongoFileId) {
          console.log('   Trying fallback: find by mongoFileId', job.mongoFileId);
          const pdfDoc = await PDFJob.findById(job.mongoFileId);
          if (pdfDoc && pdfDoc.pdfData) {
            console.log('   ✅ Found pdfData in referenced document');
            buffer = pdfDoc.pdfData;
          }
        }
        
        if (!buffer) {
          throw new Error(`PDF data not found for job ${jobId}`);
        }
      } else {
        console.log('   ✅ Found pdfData in main document');
        buffer = job.pdfData;
      }
      
      // Create stream
      const { Readable } = await import('stream');
      stream = Readable.from(buffer);
    }
    
    console.log('   Buffer size:', buffer?.length || 0);
    console.log('🔍 getPDFFromMongoDB - END');
    
    return {
      buffer,
      stream,
      metadata: job.toObject()
    };
    
  } catch (error) {
    console.error('❌ Error in getPDFFromMongoDB:', error);
    logger.error(`Error getting PDF for job ${jobId}:`, error);
    throw error;
  }
}

export async function getJobMetadata(jobId) {
  try {
    console.log('🔍 getJobMetadata for:', jobId);
    
    const job = await PDFJob.findOne({ jobId });
    
    if (job) {
      console.log('✅ Found job:', {
        id: job.jobId,
        status: job.status,
        title: job.title
      });
      return job.toObject();
    }
    
    console.log('❌ Job not found');
    return null;
    
  } catch (error) {
    console.error('❌ Error in getJobMetadata:', error);
    throw error;
  }
}

export async function updateJobStatus(jobId, updates) {
  try {
    console.log('🔄 updateJobStatus:', jobId, updates);
    
    const result = await PDFJob.findOneAndUpdate(
      { jobId },
      {
        ...updates,
        updatedAt: new Date()
      },
      { new: true, upsert: true }
    );
    
    console.log('   Update result:', !!result);
    return result;
  } catch (error) {
    console.error('❌ Error updating job status:', error);
    logger.error(`Error updating job status for ${jobId}:`, error);
    throw error;
  }
}

export async function getRecentJobs(limit = 20) {
  console.log("🎯 Fetching all recent jobs...");
  try {
    const jobs = await PDFJob.find()
      .sort({ createdAt: -1 })
      .limit(limit)
      .select('-pdfData -__v') // Exclude binary data and version key
      .lean();
    
    console.log(`✅ Found ${jobs.length} jobs`);
    
    // Transform the data to match frontend expectations
    const transformedJobs = jobs.map(job => {
      // Map MongoDB status to frontend status
      let frontendStatus;
      switch(job.status) {
        case 'queued': frontendStatus = 'queued'; break;
        case 'processing': frontendStatus = 'processing'; break;
        case 'completed': frontendStatus = 'completed'; break;
        case 'failed': frontendStatus = 'failed'; break;
        default: frontendStatus = 'queued';
      }
      
      return {
        id: job.jobId,
        jobId: job.jobId,
        status: frontendStatus,
        progress: job.progress || 0,
        title: job.title || 'Untitled',
        createdAt: job.createdAt,
        metadata: job,
        // Add download URL if completed
        ...(job.status === 'completed' && job.jobId ? {
          downloadUrl: `/api/pdf/download/${job.jobId}`
        } : {})
      };
    });
    
    return transformedJobs;
  } catch (error) {
    console.error('❌ Error getting recent jobs:', error);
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