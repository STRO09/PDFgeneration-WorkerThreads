// frontend/src/components/PDFGenerator.tsx
import React, { useState, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast, Toaster } from 'react-hot-toast';
import { pdfApi, type PDFContent, type PDFMetadata } from '../services/pdfApi';
import { Upload, FileText, Loader2, Download, Clock, CheckCircle, XCircle, Users, BarChart3, RefreshCw, FileUp, Type, TextCursor, File, FileType } from 'lucide-react';

// Form validation schema
const pdfSchema = z.object({
  title: z.string()
    .min(1, 'Title is required')
    .max(100, 'Title must be less than 100 characters'),
  author: z.string()
    .max(50, 'Author must be less than 50 characters')
    .optional(),
  subject: z.string()
    .max(100, 'Subject must be less than 100 characters')
    .optional(),
  content: z.string()
    .min(1, 'Content is required'),
  keywords: z.string()
    .max(200, 'Keywords must be less than 200 characters')
    .optional(),
});

type PDFFormData = z.infer<typeof pdfSchema>;

interface JobInfo {
  id: string;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  progress: number;
  title: string;
  createdAt: Date;
  downloadUrl?: string;
}

interface WorkerStats {
  workers: {
    total: number;
    available: number;
    busy: number;
  };
  queueLength: number;
  activeTasks: number;
  timestamp: string;
}

const PDFGenerator: React.FC = () => {
  const [isGenerating, setIsGenerating] = useState(false);
  const [currentJob, setCurrentJob] = useState<JobInfo | null>(null);
  const [recentJobs, setRecentJobs] = useState<JobInfo[]>([]);
  const [workerStats, setWorkerStats] = useState<WorkerStats | null>(null);
  const [pollingInterval, setPollingInterval] = useState<NodeJS.Timeout | null>(null);
  // Add file upload state to the component:
  const [fileContent, setFileContent] = useState<string>('');
  const [isUploading, setIsUploading] = useState(false);
  const [fileName, setFileName] = useState<string>('');
  const [fileType, setFileType] = useState<'txt' | 'doc' | 'docx' | null>(null);
    
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
    reset, setValue, getValues
  } = useForm<PDFFormData>({
    resolver: zodResolver(pdfSchema),
    defaultValues: {
      title: '',
      author: '',
      subject: '',
      content: '',
      keywords: ''
    }
  });

  // Fetch initial worker stats
  useEffect(() => {
    fetchWorkerStats();
    getAllRecentJobs();
    const statsInterval = setInterval(fetchWorkerStats, 10000);
    
    return () => {
      clearInterval(statsInterval);
      if (pollingInterval) clearInterval(pollingInterval);
    };

  }, []);

  // Poll job status when there's a current job
  useEffect(() => {
    if (currentJob && currentJob.status !== 'completed' && currentJob.status !== 'failed') {
      const interval = setInterval(() => {
        pollJobStatus(currentJob.id);
      }, 2000);
      
      setPollingInterval(interval);
      
      return () => {
        clearInterval(interval);
      };
    }
  }, [currentJob]);

  const getAllRecentJobs = async () => {
    try {
      const recjobs = await pdfApi.getRecentJobs();
      setRecentJobs(recjobs);
    }
    catch(error) {
      console.log(error);
      throw new Error(error);
    }
  }

  const fetchWorkerStats = async () => {
    try {
      const stats = await pdfApi.getWorkerStats();
      setWorkerStats(stats);
    } catch (error) {
      console.error('Failed to fetch worker stats:', error);
    }
  };

  const pollJobStatus = async (jobId: string) => {
    try {
      const status = await pdfApi.getJobStatus(jobId);
      
      if (status.exists) {
        const updatedJob: JobInfo = {
          id: jobId,
          status: status.status,
          progress: status.progress || 0,
          title: status.metadata?.title || 'Untitled',
          createdAt: new Date(status.metadata?.createdAt || Date.now()),
          downloadUrl: status.status === 'completed' ? `/api/pdf/download/${jobId}` : undefined
        };
        
        setCurrentJob(updatedJob);
        
        // Update in recent jobs
        setRecentJobs(prev => 
          prev.map(job => job.id === jobId ? updatedJob : job)
        );
        
        // If job is completed or failed, stop polling
        if (status.status === 'completed' || status.status === 'failed') {
          if (pollingInterval) {
            clearInterval(pollingInterval);
            setPollingInterval(null);
          }
          
          if (status.status === 'completed') {
            toast.success('PDF generated successfully!', {
              duration: 5000,
            });
          } else {
            toast.error('PDF generation failed', {
              duration: 5000,
            });
          }
        }
      }
    } catch (error) {
      console.error('Failed to poll job status:', error);
    }
  };

  const onSubmit = async (data: PDFFormData) => {
    try {
      setIsGenerating(true);
      
      const content: PDFContent = {
        text: data.content
      };
      
      const metadata: PDFMetadata = {
        title: data.title,
        author: data.author,
        subject: data.subject,
        keywords: data.keywords
      };
      
      const response = await pdfApi.generatePDF(content, metadata);
      
      const newJob: JobInfo = {
        id: response.jobId,
        status: 'queued',
        progress: 0,
        title: data.title,
        createdAt: new Date(),
        downloadUrl: response.downloadUrl
      };
      
      setCurrentJob(newJob);
      setRecentJobs(prev => [newJob, ...prev]);
      
      toast.success('PDF generation started!', {
        duration: 3000,
      });
      
      // reset();
      
    } catch (error: any) {
      console.error('Failed to generate PDF:', error);
      toast.error(error.error || 'Failed to generate PDF. Please try again.', {
        duration: 5000,
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const handleDownload = async (jobId: string, title: string) => {
    try {
      toast.loading('Downloading PDF...', { id: 'download' });
      
      const blob = await pdfApi.downloadPDF(jobId);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${title.replace(/[^a-z0-9]/gi, '-').toLowerCase()}-${jobId}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
      
      toast.success('PDF downloaded successfully!', { id: 'download' });
    } catch (error: any) {
      console.error('Failed to download PDF:', error);
      toast.error('Failed to download PDF', { 
        id: 'download',
        duration: 5000,
      });
    }
  };


const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
  const file = event.target.files?.[0];
  if (!file) return;

  setIsUploading(true);
  setFileName(file.name);
  
  const fileExtension = file.name.split('.').pop()?.toLowerCase();
  setFileType(fileExtension as any);

  try {
    if (fileExtension === 'txt') {
      // Handle TXT file
      const text = await file.text();
      setFileContent(text);
      setValue('content', text);
      
      // Auto-populate title
      const fileTitle = file.name.replace(/\.[^/.]+$/, "");
      const currentTitle = getValues('title');
      if (!currentTitle || currentTitle.trim() === '') {
        setValue('title', fileTitle);
      }
      
      toast.success('TXT file loaded successfully!');
    } 
    else if (fileExtension === 'docx') {
      // Dynamic import to avoid build issues
      const mammothModule = await import('mammoth');
      const mammoth = mammothModule.default || mammothModule;
      
      const arrayBuffer = await file.arrayBuffer();
      
      try {
        const result = await mammoth.extractRawText({ arrayBuffer: arrayBuffer });
        const text = result.value;
        setFileContent(text);
        setValue('content', text);
        
        const fileTitle = file.name.replace(/\.[^/.]+$/, "");
        const currentTitle = getValues('title');
        if (!currentTitle || currentTitle.trim() === '') {
          setValue('title', fileTitle);
        }
        
        toast.success('DOCX file loaded successfully!');
      } catch (error) {
        console.error('DOCX parsing error:', error);
        // Fallback
        setFileContent(`[DOCX file: ${file.name}]\n\nUse TXT format for better text extraction.`);
        setValue('content', `[DOCX file: ${file.name}]`);
        toast.warning('DOCX uploaded (text extraction limited)');
      }
    }
    else {
      toast.error('Unsupported file type. Please upload TXT or DOCX files.');
    }
    
  } catch (error) {
    console.error('File read error:', error);
    toast.error('Failed to read file');
  } finally {
    setIsUploading(false);
  }
};
  const getStatusIcon = (status: JobInfo['status']) => {
    switch (status) {
      case 'queued':
        return <Clock className="h-5 w-5 text-yellow-500" />;
      case 'processing':
        return <Loader2 className="h-5 w-5 text-blue-500 animate-spin" />;
      case 'completed':
        return <CheckCircle className="h-5 w-5 text-green-500" />;
      case 'failed':
        return <XCircle className="h-5 w-5 text-red-500" />;
      default:
        return <Clock className="h-5 w-5 text-gray-500" />;
    }
  };

  const getStatusColor = (status: JobInfo['status']) => {
    switch (status) {
      case 'queued':
        return 'bg-yellow-100 text-yellow-800';
      case 'processing':
        return 'bg-blue-100 text-blue-800';
      case 'completed':
        return 'bg-green-100 text-green-800';
      case 'failed':
        return 'bg-red-100 text-red-800';
      default:
        return 'bg-gray-100 text-gray-800';
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-50 to-gray-100 p-4 md:p-8">
      <Toaster 
        position="top-right"
        toastOptions={{
          duration: 4000,
          style: {
            background: '#363636',
            color: '#fff',
          },
          success: {
            duration: 3000,
          },
        }}
      />
      
      <div className="max-w-7xl mx-auto">
        {/* Header */}
        <div className="mb-8 text-center">
          <div className="flex items-center justify-center gap-3 mb-4">
            <div className="relative">
              <div className="absolute -inset-1 bg-gradient-to-r from-blue-600 to-purple-600 rounded-lg blur opacity-25"></div>
              <FileText className="relative h-12 w-12 text-blue-600" />
            </div>
            <h1 className="text-4xl md:text-5xl font-bold bg-gradient-to-r from-blue-600 to-purple-600 bg-clip-text text-transparent">
              PDF Generator
            </h1>
          </div>
          <p className="text-gray-600 text-lg">
            Generate professional PDFs using Node.js Worker Threads
          </p>
        </div>

        {/* Main Content Area */}
        <div className="space-y-8">
          {/* PDF Creation Form - Main Spotlight */}
          <div className="bg-white rounded-2xl shadow-2xl p-6 md:p-8 border border-gray-100">
            <div className="flex items-center justify-between mb-8">
              <div>
                <h2 className="text-3xl font-bold text-gray-900 flex items-center gap-3">
                  <div className="p-2 bg-blue-100 rounded-lg">
                    <FileUp className="h-7 w-7 text-blue-600" />
                  </div>
                  Create New PDF
                </h2>
                <p className="text-gray-600 mt-2">Fill in the details below to generate your PDF</p>
              </div>
              
              {workerStats && (
                <div className="hidden md:flex items-center gap-4">
                  <div className="text-center px-4 py-2 bg-blue-50 rounded-lg">
                    <div className="text-2xl font-bold text-blue-600">{workerStats?.workers?.total}</div>
                    <div className="text-xs text-gray-600">Workers</div>
                  </div>
                  <div className="text-center px-4 py-2 bg-green-50 rounded-lg">
                    <div className="text-2xl font-bold text-green-600">{workerStats?.workers?.available}</div>
                    <div className="text-xs text-gray-600">Available</div>
                  </div>
                </div>
              )}
            </div>

            <form onSubmit={handleSubmit(onSubmit)} className="space-y-8">
              {/* Title - Highlighted */}
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <Type className="h-5 w-5 text-blue-600" />
                  <label className="block text-lg font-semibold text-gray-900">
                    Title *
                  </label>
                </div>
                <input
                  {...register('title')}
                  className={`w-full px-6 py-4 text-lg rounded-xl border-2 ${
                    errors.title ? 'border-red-300 bg-red-50' : 'border-blue-200 hover:border-blue-300 focus:border-blue-500'
                  } focus:ring-4 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all shadow-sm`}
                  placeholder="Enter your document title..."
                  disabled={isSubmitting}
                />
                {errors.title && (
                  <p className="mt-2 text-sm text-red-600 flex items-center gap-1">
                    <XCircle className="h-4 w-4" />
                    {errors.title.message}
                  </p>
                )}
              </div>

             {/* Content - Highlighted */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <TextCursor className="h-5 w-5 text-blue-600" />
                    <label className="block text-lg font-semibold text-gray-900">
                      Content *
                    </label>
                  </div>
                  
                  <label className="inline-flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-blue-50 to-purple-50 text-blue-700 rounded-lg cursor-pointer hover:from-blue-100 hover:to-purple-100 transition">
                    <Upload className="h-4 w-4" />
                    <span className="text-sm font-medium">Upload File</span>
                    <input
                      type="file"
                      accept=".txt,.doc,.docx"
                      className="hidden"
                      onChange={handleFileUpload}
                      disabled={isUploading || isSubmitting}
                    />
                  </label>
                </div>
                
                {fileName && (
                  <div className="flex items-center gap-2 p-3 bg-green-50 rounded-lg border border-green-200">
                    <File className="h-5 w-5 text-green-600" />
                    <div className="flex-1">
                      <div className="font-medium text-green-800">{fileName}</div>
                      <div className="text-sm text-green-600">
                        {fileType === 'txt' ? 'Text file' : 'Word document'} uploaded
                        {isUploading && ' (Processing...)'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setFileName('');
                        setFileContent('');
                        setFileType(null);
                      }}
                      className="text-red-600 hover:text-red-800"
                    >
                      Clear
                    </button>
                  </div>
                )}
                
                <textarea
                  {...register('content')}
                  rows={10}
                  value={fileContent}
                  onChange={(e) => {
                    setFileContent(e.target.value);
                    register('content').onChange(e);
                  }}
                  className={`w-full px-6 py-4 text-base rounded-xl border-2 ${
                    errors.content ? 'border-red-300 bg-red-50' : 'border-blue-200 hover:border-blue-300 focus:border-blue-500'
                  } focus:ring-4 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all shadow-sm resize-y`}
                  placeholder="Enter your document content here or upload a file..."
                  disabled={isSubmitting}
                />
                {errors.content && (
                  <p className="mt-2 text-sm text-red-600 flex items-center gap-1">
                    <XCircle className="h-4 w-4" />
                    {errors.content.message}
                  </p>
                )}
                <div className="text-sm text-gray-500 flex justify-between">
                  <span>Upload .txt, .doc, or .docx files</span>
                  <span>Or type content directly above</span>
                </div>
              </div>

              {/* Additional Fields - Less Prominent */}
              <div className="bg-gray-50 rounded-xl p-6 border border-gray-200">
                <h3 className="text-lg font-medium text-gray-700 mb-4">Additional Information (Optional)</h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  <div>
                    <label className="block text-sm font-medium text-gray-600 mb-2">
                      Author
                    </label>
                    <input
                      {...register('author')}
                      className="w-full px-4 py-3 rounded-lg border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition"
                      placeholder="Your name"
                      disabled={isSubmitting}
                    />
                  </div>
                  
                  <div>
                    <label className="block text-sm font-medium text-gray-600 mb-2">
                      Subject
                    </label>
                    <input
                      {...register('subject')}
                      className="w-full px-4 py-3 rounded-lg border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition"
                      placeholder="Document subject"
                      disabled={isSubmitting}
                    />
                  </div>
                  
                  <div>
                    <label className="block text-sm font-medium text-gray-600 mb-2">
                      Keywords
                    </label>
                    <input
                      {...register('keywords')}
                      className="w-full px-4 py-3 rounded-lg border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition"
                      placeholder="pdf, document, report"
                      disabled={isSubmitting}
                    />
                  </div>
                </div>
              </div>

              {/* Submit Button */}
              <div className="pt-6 border-t border-gray-200">
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className={`w-full py-4 px-6 rounded-xl font-bold text-white text-lg transition-all flex items-center justify-center gap-3 ${
                    isSubmitting
                      ? 'bg-blue-400 cursor-not-allowed'
                      : 'bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-700 hover:to-purple-700 active:scale-[0.98] shadow-lg hover:shadow-xl'
                  }`}
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="h-6 w-6 animate-spin" />
                      <span className="text-lg">Generating PDF...</span>
                    </>
                  ) : (
                    <>
                      <FileText className="h-6 w-6" />
                      <span className="text-lg">Generate PDF Now</span>
                    </>
                  )}
                </button>
                <p className="text-center text-gray-500 text-sm mt-3">
                  Your PDF will be generated using worker threads for maximum performance
                </p>
              </div>
            </form>
          </div>

          {/* Stats and Current Job Section */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            {/* Worker Statistics - Left */}
            <div className="bg-white rounded-2xl shadow-xl p-6">
              <h2 className="text-2xl font-semibold text-gray-800 mb-6 flex items-center gap-2">
                <BarChart3 className="h-6 w-6" />
                Worker Statistics
              </h2>
              
              {workerStats ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-3 gap-4">
                    <div className="bg-blue-50 p-4 rounded-lg text-center">
                      <div className="text-3xl font-bold text-blue-600 mb-1">
                        {workerStats?.workers?.total}
                      </div>
                      <div className="text-sm font-medium text-gray-700">Total</div>
                    </div>
                    
                    <div className="bg-green-50 p-4 rounded-lg text-center">
                      <div className="text-3xl font-bold text-green-600 mb-1">
                        {workerStats?.workers?.available}
                      </div>
                      <div className="text-sm font-medium text-gray-700">Available</div>
                    </div>
                    
                    <div className="bg-yellow-50 p-4 rounded-lg text-center">
                      <div className="text-3xl font-bold text-yellow-600 mb-1">
                        {workerStats?.workers?.busy}
                      </div>
                      <div className="text-sm font-medium text-gray-700">Busy</div>
                    </div>
                  </div>
                  
                  <div className="space-y-3">
                    <div>
                      <div className="flex justify-between text-sm text-gray-600 mb-2">
                        <span className="font-medium">Active Tasks</span>
                        <span className="font-bold">{workerStats?.activeTasks}</span>
                      </div>
                      <div className="h-2 bg-gray-200 rounded-full overflow-hidden">
                        <div 
                          className="h-full bg-blue-600 rounded-full transition-all"
                          style={{ 
                            width: `${Math.min(100, (workerStats?.activeTasks / (workerStats?.workers?.total || 1)) * 100)}%` 
                          }}
                        />
                      </div>
                    </div>
                    
                    <div>
                      <div className="flex justify-between text-sm text-gray-600 mb-2">
                        <span className="font-medium">Queue Length</span>
                        <span className="font-bold">{workerStats?.queueLength}</span>
                      </div>
                      <div className="h-2 bg-gray-200 rounded-full overflow-hidden">
                        <div 
                          className="h-full bg-yellow-500 rounded-full transition-all"
                          style={{ width: `${Math.min(100, workerStats.queueLength * 20)}%` }}
                        />
                      </div>
                    </div>
                  </div>
                  
                  <div className="text-xs text-gray-500 text-center pt-3 border-t border-gray-200">
                    Last updated: {new Date(workerStats?.timestamp).toLocaleTimeString()}
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="h-8 w-8 animate-spin text-gray-400" />
                </div>
              )}
            </div>

            {/* Current Job Status - Center */}
            {currentJob && (
              <div className="bg-white rounded-2xl shadow-xl p-6 lg:col-span-2">
                <h2 className="text-2xl font-semibold text-gray-800 mb-6 flex items-center gap-2">
                  <RefreshCw className="h-6 w-6" />
                  Current Job Status
                </h2>
                
                <div className="space-y-6">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      {getStatusIcon(currentJob.status)}
                      <div>
                        <span className="font-bold text-gray-900 text-lg">
                          {currentJob.title}
                        </span>
                        <div className="text-sm text-gray-500">
                          Job ID: <code className="bg-gray-100 px-2 py-1 rounded">{currentJob.id}</code>
                        </div>
                      </div>
                    </div>
                    <span className={`px-4 py-2 rounded-full text-sm font-medium ${getStatusColor(currentJob.status)}`}>
                      {currentJob.status.charAt(0).toUpperCase() + currentJob.status.slice(1)}
                    </span>
                  </div>
                  
                  <div className="space-y-3">
                    <div className="flex justify-between text-sm text-gray-600">
                      <span className="font-medium">Progress</span>
                      <span className="font-bold">{currentJob.progress}%</span>
                    </div>
                    <div className="h-3 bg-gray-200 rounded-full overflow-hidden">
                      <div 
                        className="h-full bg-gradient-to-r from-blue-500 to-purple-500 rounded-full transition-all duration-500"
                        style={{ width: `${currentJob.progress}%` }}
                      />
                    </div>
                  </div>
                  
                  <div className="text-sm text-gray-600">
                    <div className="flex items-center justify-between mb-2">
                      <span>Created:</span>
                      <span className="font-medium">{currentJob.createdAt.toLocaleString()}</span>
                    </div>
                  </div>
                  
                  {currentJob.status === 'completed' && currentJob.downloadUrl && (
                    <button
                      onClick={() => handleDownload(currentJob.id, currentJob.title)}
                      className="w-full py-3 px-4 bg-gradient-to-r from-green-500 to-emerald-600 text-white rounded-lg hover:from-green-600 hover:to-emerald-700 transition flex items-center justify-center gap-2 font-semibold"
                    >
                      <Download className="h-5 w-5" />
                      Download PDF
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* If no current job, show placeholder */}
            {!currentJob && (
              <div className="bg-white rounded-2xl shadow-xl p-6 lg:col-span-2">
                <h2 className="text-2xl font-semibold text-gray-800 mb-6">
                  Current Job Status
                </h2>
                <div className="text-center py-12">
                  <FileText className="h-16 w-16 mx-auto mb-4 text-gray-300" />
                  <p className="text-gray-600 mb-2">No active job</p>
                  <p className="text-sm text-gray-500">
                    Submit a form above to start generating your first PDF
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Recent Jobs - Below */}
          <div className="bg-white rounded-2xl shadow-xl p-6">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-2xl font-semibold text-gray-800">
                Recent Jobs
              </h2>
              {recentJobs.length > 0 && (
                <span className="text-sm text-gray-500">
                  Showing {recentJobs.length} job{recentJobs.length !== 1 ? 's' : ''}
                </span>
              )}
            </div>
            
            {recentJobs.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                {recentJobs.map((job) => (
                  <div
                    key={job.id}
                    className="p-4 border border-gray-200 rounded-xl hover:border-blue-300 hover:bg-blue-50 transition-all group"
                  >
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center gap-2">
                        {getStatusIcon(job.status)}
                        <span className="font-medium text-gray-900 truncate">
                          {job.title}
                        </span>
                      </div>
                      <span className={`px-2 py-1 rounded text-xs font-medium ${getStatusColor(job.status)}`}>
                        {job.status.charAt(0).toUpperCase()}
                      </span>
                    </div>
                    
                    <div className="text-xs text-gray-500 mb-3">
                      {job.createdAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} || 
                      
                    </div>
                    
                    <div className="flex items-center justify-between">
                      <div className="w-full">
                        <div className="flex justify-between text-xs text-gray-600 mb-1">
                          <span>Progress</span>
                          <span>{job.progress}%</span>
                        </div>
                        <div className="h-1.5 bg-gray-200 rounded-full overflow-hidden">
                          <div 
                            className="h-full bg-blue-500 rounded-full transition-all"
                            style={{ width: `${job.progress}%` }}
                          />
                        </div>
                      </div>
                      
                      {job.status === 'completed' && (
                        <button
                          onClick={() => handleDownload(job.id, job.title)}
                          className="ml-3 text-blue-600 hover:text-blue-800 transition flex items-center gap-1 text-sm font-medium"
                          title="Download PDF"
                        >
                          <Download className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-center py-8 text-gray-500">
                <div className="inline-flex items-center justify-center w-16 h-16 bg-gray-100 rounded-full mb-4">
                  <FileText className="h-8 w-8 text-gray-400" />
                </div>
                <p className="text-gray-600 mb-2">No recent jobs</p>
                <p className="text-sm text-gray-500">
                  Generate your first PDF to see it here
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="mt-8 pt-8 border-t border-gray-200 text-center text-gray-500 text-sm">
          <p className="mb-1">PDF Generator with Worker Threads • Built with Node.js, Express, React, and Vite</p>
          <p>Worker threads enable parallel PDF generation for optimal performance</p>
        </div>
      </div>
    </div>
  );
};

export default PDFGenerator;