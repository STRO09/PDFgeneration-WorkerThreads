import axios from 'axios';

const API_BASE_URL = '/api/pdf';

// Create axios instance
const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30000,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Request interceptor
api.interceptors.request.use(
  (config) => {
    // Add any auth tokens here if needed
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Response interceptor
api.interceptors.response.use(
  (response) => response.data,
  (error) => {
    console.error('API Error:', error.response?.data || error.message);
    
    // Handle different error types
    if (error.response?.status === 401) {
      // Handle unauthorized
      window.location.href = '/login';
    }
    
    if (error.response?.status === 429) {
      // Handle rate limiting
      throw new Error('Too many requests. Please try again later.');
    }
    
    throw error.response?.data || { error: 'Network error' };
  }
);

export interface PDFContent {
  text?: string;
  html?: string;
  fields?: Array<{
    label: string;
    value: string;
  }>;
}

export interface PDFMetadata {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  userId?: string;
}

export interface GeneratePDFResponse {
  success: boolean;
  message: string;
  jobId: string;
  downloadUrl: string;
  estimatedTime: string;
}

export interface JobStatus {
  jobId: string;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  progress: number;
  metadata: any;
  exists: boolean;
  error?: string;
}

export interface WorkerStats {
  workers: {
    total: number;
    available: number;
    busy: number;
  };
  queueLength: number;
  activeTasks: number;
  totalTasks: number;
  completedTasks: number;
  failedTasks: number;
  timestamp: string;
}

export interface FileUploadPayload {
  file: File;
  metadata?: PDFMetadata;
}


export const pdfApi = {
  // Generate a new PDF
  generatePDF: async (content: PDFContent, metadata?: PDFMetadata): Promise<GeneratePDFResponse> => {
    return api.post('/generate', { content, metadata });
  },

  // Get job status
  getJobStatus: async (jobId: string): Promise<JobStatus> => {
    return api.get(`/status/${jobId}`);
  },

  // Download PDF
  downloadPDF: async (jobId: string, stream = false): Promise<Blob> => {
    const response = await axios.get(`${API_BASE_URL}/download/${jobId}?stream=${stream}`, {
      responseType: 'blob',
      timeout: 60000,
    });
    
    return response.data;
  },

  // Get worker statistics
  getWorkerStats: async (): Promise<WorkerStats> => {
    return api.get('/stats');
  },

  // Health check
  healthCheck: async (): Promise<any> => {
    return api.get('/health');
  },

  // Get recent jobs
  getRecentJobs: async (): Promise<JobInfo[]> => {
    console.log("📋 Fetching recent jobs from API...");
    try {
      const response = await api.get('/jobs');
      console.log("✅ Recent jobs response:", response);
      
      if (response.success && response.jobs) {
        // Transform API response to JobInfo[]
        const jobs: JobInfo[] = response.jobs.map((job: any) => ({
          id: job.id || job.jobId,
          jobId: job.jobId || job.id,
          status: job.status || 'queued',
          progress: job.progress || 0,
          title: job.title || job.metadata?.title || 'Untitled',
          createdAt: new Date(job.createdAt || job.metadata?.createdAt || Date.now()),
          downloadUrl: job.downloadUrl || (job.status === 'completed' ? `/api/pdf/download/${job.jobId || job.id}` : undefined)
        }));
        
        console.log(`✅ Transformed ${jobs.length} jobs`);
        return jobs;
      }
      
      console.warn("⚠️ No jobs found in response");
      return [];
    } catch (error) {
      console.error("❌ Error fetching recent jobs:", error);
      throw error;
    }
  },

  // Add this method to pdfApi object:
uploadAndConvertPDF: async (file: File, metadata?: PDFMetadata): Promise<GeneratePDFResponse> => {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('metadata', JSON.stringify(metadata || {}));
  
  const response = await axios.post(`${API_BASE_URL}/upload`, formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  });
  
  return response.data;
},


  // Setup Server-Sent Events for real-time updates
  setupSSE: (jobId: string, onMessage: (data: any) => void) => {
    const eventSource = new EventSource(`${API_BASE_URL}/stream/${jobId}`);
    
    eventSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        onMessage(data);
      } catch (error) {
        console.error('Error parsing SSE data:', error);
      }
    };
    
    eventSource.onerror = (error) => {
      console.error('SSE Error:', error);
      eventSource.close();
    };
    
    return () => {
      eventSource.close();
    };
  },
};

export default pdfApi;