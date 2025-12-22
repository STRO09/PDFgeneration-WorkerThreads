import { workerData, parentPort, isMainThread } from 'worker_threads';
import PDFDocument from 'pdfkit';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

if (isMainThread) {
  throw new Error('This script must be run as a worker thread');
}

const { workerId } = workerData;

// Send ready signal
parentPort.postMessage({
  type: 'ready',
  workerId: workerId
});

// Simple text extraction for .docx files (without mammoth)
function extractTextFromDocx(buffer) {
  try {
    // .docx is a zip file containing XML
    // Simple regex to extract text from Word's XML
    const text = buffer.toString('utf-8');
    
    // Very basic extraction - remove XML tags
    const cleanText = text
      .replace(/<[^>]+>/g, ' ') // Remove XML tags
      .replace(/&[a-z]+;/g, ' ') // Remove HTML entities
      .replace(/\s+/g, ' ') // Collapse multiple spaces
      .trim();
    
    // If we got some text, return it
    if (cleanText.length > 100) {
      return cleanText;
    }
    
    // Otherwise try to extract from the raw buffer
    const rawText = buffer.toString('utf-8', 0, Math.min(buffer.length, 10000));
    const lines = rawText.split('\n').filter(line => 
      line.trim().length > 0 && 
      !line.includes('<?xml') && 
      !line.includes('<w:')
    );
    
    return lines.join('\n') || '[Word document content extracted partially]';
  } catch (error) {
    console.error('Simple DOCX extraction error:', error);
    return '[Word document - use TXT for better results]';
  }
}

// Try to extract text from any file buffer
function extractTextFromBuffer(buffer, fileType) {
  try {
    if (fileType === '.txt') {
      return buffer.toString('utf-8');
    }
    else if (fileType === '.docx') {
      return extractTextFromDocx(buffer);
    }
    else if (fileType === '.doc') {
      // .doc files are binary - we can't parse them easily
      return '[.DOC file - Please convert to TXT or DOCX format]';
    }
    else if (fileType === '.pdf') {
      // PDF files need special parsing
      return '[PDF file content preserved as-is]';
    }
    else {
      // Try UTF-8, then fallback
      try {
        return buffer.toString('utf-8');
      } catch {
        return `[Binary file of type ${fileType}]`;
      }
    }
  } catch (error) {
    console.error('Text extraction error:', error);
    return `[Error extracting text from ${fileType} file]`;
  }
}

async function generatePDF(content, metadata) {
  return new Promise((resolve, reject) => {
    try {
      const chunks = [];
      
      // Create PDF document
      const doc = new PDFDocument({
        size: 'A4',
        margin: 50,
        info: {
          Title: metadata.title || 'Generated PDF',
          Author: metadata.author || 'PDF Generator',
          Subject: metadata.subject || 'Document',
          Keywords: metadata.keywords || 'pdf,generated',
          CreationDate: new Date()
        },
        pdfVersion: '1.5',
        lang: 'en-US'
      });

      // Report initial progress
      parentPort.postMessage({ 
        type: 'progress', 
        taskId: metadata.taskId,
        progress: 10 
      });

      // Add title if provided
      if (metadata.title || metadata.originalFilename) {
        const title = metadata.title || metadata.originalFilename.replace(/\.[^/.]+$/, "");
        doc.fontSize(24)
           .font('Helvetica-Bold')
           .text(title, { 
             align: 'center',
             underline: true 
           })
           .moveDown(2);
        
        parentPort.postMessage({ 
          type: 'progress', 
          taskId: metadata.taskId,
          progress: 20 
        });
      }

      // Add author and date
      doc.fontSize(10)
         .font('Helvetica')
         .fillColor('#666')
         .text(`Author: ${metadata.author || 'Unknown'}`, { align: 'left' })
         .text(`Generated: ${new Date().toLocaleDateString()}`, { align: 'left' })
         .moveDown();

      // Handle content
      doc.fontSize(12)
         .fillColor('#000');
      
      let contentToAdd = '';
      
      // If we have file data, extract text from it
      if (content.fileData && metadata.fileType) {
        try {
          const buffer = Buffer.from(content.fileData, 'base64');
          contentToAdd = extractTextFromBuffer(buffer, metadata.fileType);
        } catch (error) {
          console.error('Error processing file data:', error);
          contentToAdd = `[Error processing ${metadata.fileType} file]`;
        }
      }
      else if (content.text) {
        contentToAdd = content.text;
      }
      
      // Add the content to PDF
      doc.text(contentToAdd, {
        align: 'left',
        lineGap: 5,
        paragraphGap: 10,
        width: doc.page.width - 100 // Account for margins
      });
      
      parentPort.postMessage({ 
        type: 'progress', 
        taskId: metadata.taskId,
        progress: 50 
      });

      // Add page numbers and footer
      let pageNumber = 0;
      doc.on('pageAdded', () => {
        pageNumber++;
        doc.fontSize(10)
           .fillColor('#666')
           .text(
             `Page ${pageNumber}`,
             doc.page.margins.left,
             doc.page.height - 40,
             { align: 'center' }
           );
      });

      // Final page footer
      doc.on('pageAdded', () => {
        const bottom = doc.page.height - 40;
        doc.fontSize(8)
           .fillColor('#999')
           .text(
             'Generated by PDF Generator with Worker Threads',
             doc.page.margins.left,
             bottom,
             { align: 'center' }
           );
      });

      // Collect PDF data
      doc.on('data', (chunk) => {
        chunks.push(chunk);
      });
      
      doc.on('end', () => {
        const pdfBuffer = Buffer.concat(chunks);
        
        parentPort.postMessage({ 
          type: 'progress', 
          taskId: metadata.taskId,
          progress: 90 
        });
        
        // Convert to base64 for transmission
        const base64PDF = pdfBuffer.toString('base64');
        
        parentPort.postMessage({ 
          type: 'progress', 
          taskId: metadata.taskId,
          progress: 100 
        });
        
        resolve({
          pdfBuffer: base64PDF,
          size: pdfBuffer.length,
          pages: pageNumber,
          originalFileType: metadata.fileType
        });
      });

      doc.on('error', (error) => {
        reject(new Error(`PDF generation error: ${error.message}`));
      });

      // Finalize PDF
      doc.end();

    } catch (error) {
      reject(new Error(`Failed to generate PDF: ${error.message}`));
    }
  });
}

// Listen for messages from main thread
parentPort.on('message', async (message) => {
  try {
    const { type, taskId, data } = message;
    
    if (type === 'generate_pdf') {
      const { content, metadata } = data;
      
      // Add taskId to metadata
      const enhancedMetadata = {
        ...metadata,
        taskId: taskId,
        workerId: workerId,
        startedAt: new Date().toISOString()
      };
      
      try {
        const result = await generatePDF(content, enhancedMetadata);
        
        parentPort.postMessage({
          type: 'complete',
          taskId: taskId,
          data: {
            ...result,
            metadata: enhancedMetadata,
            completedAt: new Date().toISOString()
          }
        });
        
      } catch (error) {
        parentPort.postMessage({
          type: 'error',
          taskId: taskId,
          error: error.message,
          metadata: enhancedMetadata
        });
      }
    }
  } catch (error) {
    parentPort.postMessage({
      type: 'error',
      taskId: message?.taskId || 'unknown',
      error: `Worker processing error: ${error.message}`
    });
  }
});

// Handle uncaught errors
process.on('uncaughtException', (error) => {
  parentPort.postMessage({
    type: 'error',
    error: `Uncaught exception in worker: ${error.message}`
  });
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  parentPort.postMessage({
    type: 'error',
    error: `Unhandled rejection in worker: ${reason}`
  });
  process.exit(1);
});