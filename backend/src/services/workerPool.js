import { Worker } from 'worker_threads';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import EventEmitter from 'events';
import logger from '../utils/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

class WorkerPool extends EventEmitter {
  constructor(numWorkers = 4) {
    super();
    this.numWorkers = numWorkers;
    this.workers = [];
    this.taskQueue = [];
    this.availableWorkers = [];
    this.activeTasks = new Map();
    this.stats = {
      totalTasks: 0,
      completedTasks: 0,
      failedTasks: 0,
      activeTasks: 0,
      queueLength: 0
    };
    
    this.initializeWorkers();
  }

  initializeWorkers() {
    for (let i = 0; i < this.numWorkers; i++) {
      this.createWorker(i);
    }
    
    logger.info(`Worker pool initialized with ${this.numWorkers} workers`);
  }

createWorker(id) {
  console.log(`👷 createWorker START: Creating worker ${id}`);
  
  try {
    const workerPath = join(__dirname, '../workers/pdfWorker.js');
    console.log(`   Worker path: ${workerPath}`);
    
    const worker = new Worker(workerPath, {
      workerData: { workerId: id }
    });

    worker.id = id;
    worker.status = 'idle';
    worker.taskId = null;

    console.log(`   ✅ Worker ${id} created. Thread ID: ${worker.threadId}`);
    console.log(`   Worker has postMessage?`, typeof worker.postMessage === 'function');
    console.log(`   Worker has on?`, typeof worker.on === 'function');

    // Set up message handler
    worker.on('message', (message) => {
      console.log(`📨 Worker ${id} RECEIVED MESSAGE:`, message?.type || 'unknown');
      this.handleWorkerMessage(worker, message);
    });

    worker.on('error', (error) => {
      console.error(`💥 Worker ${id} ERROR:`, error.message);
      console.error('Error stack:', error.stack);
      this.handleWorkerError(worker, error);
    });

    worker.on('exit', (code) => {
      console.log(`🚪 Worker ${id} EXITED with code ${code}`);
      this.handleWorkerExit(worker, code);
    });

    // Test if worker can receive messages
    setTimeout(() => {
      console.log(`🧪 Testing worker ${id} with ready check...`);
      worker.postMessage({ type: 'ping', timestamp: Date.now() });
    }, 500);

    this.workers.push(worker);
    this.availableWorkers.push(worker);
    
    console.log(`   Worker ${id} added to available pool`);
    console.log(`   Total workers: ${this.workers.length}, Available: ${this.availableWorkers.length}`);
    
    this.emit('worker_ready', worker);
    
    console.log(`👷 createWorker END: Worker ${id} ready`);
    
  } catch (error) {
    console.error(`❌ Failed to create worker ${id}:`, error);
    console.error('Error stack:', error.stack);
  }
}
handleWorkerMessage(worker, message) {
  console.log(`📩 handleWorkerMessage START: Worker ${worker.id}, Type: ${message.type}`);
  console.log(`   Full message:`, JSON.stringify(message, null, 2));
  
  const { type, taskId, data, error, progress } = message;
  
  switch (type) {
    case 'ready':
      console.log(`   ✅ Worker ${worker.id} ready`);
      worker.status = 'ready';
      break;
      
    case 'progress':
      console.log(`   📊 Task ${taskId} progress: ${progress}%`);
      this.emit('task_progress', { taskId, progress });
      break;
      
    case 'complete':
      console.log(`   ✅ COMPLETE: Task ${taskId} finished by worker ${worker.id}`);
      console.log(`   Data received:`, data ? Object.keys(data) : 'No data');
      
      // 1. Find the task in activeTasks
      const taskEntry = this.activeTasks.get(taskId);
      if (!taskEntry) {
        console.error(`   ❌ Task ${taskId} not found in activeTasks!`);
        console.log(`   Active tasks:`, Array.from(this.activeTasks.keys()));
        break;
      }
      
      console.log(`   Found task entry for ${taskId}`);
      
      // 2. Remove from activeTasks BEFORE resolving
      this.activeTasks.delete(taskId);
      console.log(`   Removed from activeTasks`);
      
      // 3. Reset worker status
      worker.status = 'idle';
      worker.taskId = null;
      
      // 4. Add worker back to available pool
      if (!this.availableWorkers.includes(worker)) {
        this.availableWorkers.push(worker);
        console.log(`   Worker ${worker.id} returned to available pool`);
      }
      
      // 5. Update stats
      this.stats.completedTasks++;
      this.stats.activeTasks = this.activeTasks.size;
      this.stats.workers.available = this.availableWorkers.length;
      this.stats.workers.busy = this.workers.length - this.availableWorkers.length;
      this.updateStats();
      
      console.log(`   Stats updated`);
      
      // 6. RESOLVE THE TASK PROMISE (THIS IS CRITICAL!)
      if (taskEntry.task && taskEntry.task.resolve) {
        console.log(`   📤 Resolving task ${taskId} promise with data`);
        taskEntry.task.resolve(data);
      } else {
        console.error(`   ❌ No task.resolve function found for ${taskId}`);
      }
      
      // 7. Emit event
      this.emit('task_complete', { taskId, result: data });
      
      // 8. Process next tasks
      console.log(`   Processing next tasks...`);
      this.processQueue();
      break;
      
    case 'error':
      console.error(`   ❌ ERROR from worker ${worker.id}:`, error);
      
      // Find and reject the task
      const errorTaskEntry = this.activeTasks.get(taskId);
      if (errorTaskEntry && errorTaskEntry.task) {
        this.activeTasks.delete(taskId);
        errorTaskEntry.task.reject(new Error(error));
      }
      
      // Reset worker
      worker.status = 'idle';
      worker.taskId = null;
      if (!this.availableWorkers.includes(worker)) {
        this.availableWorkers.push(worker);
      }
      
      this.emit('task_error', { taskId, error });
      this.processQueue();
      break;
      
    default:
      console.log(`   ⚠️ Unknown message type: ${type}`);
  }
  
  console.log(`📩 handleWorkerMessage END`);
}

  handleWorkerError(worker, error) {
    if (worker.taskId) {
      this.emit('task_error', { taskId: worker.taskId, error });
      this.activeTasks.delete(worker.taskId);
    }
    
    this.restartWorker(worker);
  }

  handleWorkerExit(worker, code) {
    const index = this.workers.indexOf(worker);
    if (index > -1) {
      this.workers.splice(index, 1);
      this.availableWorkers = this.availableWorkers.filter(w => w !== worker);
    }
    
    if (worker.taskId) {
      this.emit('task_error', { 
        taskId: worker.taskId, 
        error: `Worker exited with code ${code}` 
      });
      this.activeTasks.delete(worker.taskId);
    }
    
    // Restart the worker
    setTimeout(() => {
      this.createWorker(worker.id);
    }, 1000);
  }

  restartWorker(worker) {
    const index = this.workers.indexOf(worker);
    if (index > -1) {
      this.workers.splice(index, 1);
      this.availableWorkers = this.availableWorkers.filter(w => w !== worker);
      
      try {
        worker.terminate();
      } catch (e) {
        // Worker already terminated
      }
      
      setTimeout(() => {
        this.createWorker(worker.id);
      }, 1000);
    }
  }

  async executeTask(taskData) {
    return new Promise((resolve, reject) => {
      const taskId = `task_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
      const task = {
        id: taskId,
        data: taskData,
        resolve,
        reject,
        createdAt: new Date(),
        status: 'pending'
      };
      
      this.taskQueue.push(task);
      this.stats.totalTasks++;
      this.stats.queueLength++;
      this.updateStats();
      
      this.emit('task_queued', { taskId });
      this.processQueue();
    });
  }

  processQueue() {
  console.log('🔄 processQueue START ===================================');
  console.log('Available workers:', this.availableWorkers.length);
  console.log('Task queue length:', this.taskQueue.length);
  console.log('Task queue IDs:', this.taskQueue.map(t => t.id));
  console.log('Available worker IDs:', this.availableWorkers.map(w => w.id));
  
  let assignedCount = 0;
  
  while (this.availableWorkers.length > 0 && this.taskQueue.length > 0) {
    const worker = this.availableWorkers.shift();
    const task = this.taskQueue.shift();
    
    console.log(`🎬 ASSIGNING: Task ${task.id} → Worker ${worker.id}`);
    console.log(`   Task data:`, task.data?.metadata?.title || 'No title');
    
    // Clear timeout
    if (task.timeout) {
      clearTimeout(task.timeout);
      console.log(`   Cleared timeout for task ${task.id}`);
    }
    
    this.assignTaskToWorker(worker, task);
    assignedCount++;
  }
  
  console.log(`✅ processQueue END: Assigned ${assignedCount} tasks`);
  console.log('Remaining queue:', this.taskQueue.length);
  console.log('Remaining available workers:', this.availableWorkers.length);
  console.log('=====================================================');
}

  assignTaskToWorker(worker, task) {
  console.log(`🔧 assignTaskToWorker START: Worker ${worker.id}, Task ${task.id}`);
    console.log(`   Task object keys:`, Object.keys(task));
  console.log(`   Task has resolve?`, typeof task.resolve === 'function');
  console.log(`   Task has reject?`, typeof task.reject === 'function');
  
  try {
    // Check worker status
    if (!worker.postMessage) {
      console.error(`❌ Worker ${worker.id} has no postMessage method!`);
      this.availableWorkers.push(worker);
      task.reject(new Error('Worker is not properly initialized'));
      return;
    }
    
    worker.status = 'busy';
    worker.taskId = task.id;
    
    console.log(`   Worker ${worker.id} status set to 'busy'`);
    
    this.activeTasks.set(task.id, {
      workerId: worker.id,
      task: task,
      startedAt: new Date()
    });
    
    console.log(`   Task ${task.id} added to activeTasks`);
    
    this.stats.activeTasks = this.activeTasks.size;
    this.stats.queueLength = this.taskQueue.length;
    this.stats.workers.available = this.availableWorkers.length;
    this.stats.workers.busy = this.workers.length - this.availableWorkers.length;
    
    task.status = 'processing';
    
    console.log(`   Sending message to worker ${worker.id}...`);
    
    // Send the message
    worker.postMessage({
      type: 'generate_pdf',
      taskId: task.id,
      data: task.data
    });
    
    console.log(`   ✅ Message sent to worker ${worker.id}`);
    
    this.emit('task_started', { 
      taskId: task.id, 
      workerId: worker.id 
    });
    
    console.log(`🔧 assignTaskToWorker END: Successfully assigned`);
    
  } catch (error) {
    console.error(`❌ assignTaskToWorker ERROR for worker ${worker.id}:`, error);
    console.error('Error stack:', error.stack);
    
    // Put worker back
    if (!this.availableWorkers.includes(worker)) {
      this.availableWorkers.push(worker);
      console.log(`   Worker ${worker.id} returned to available pool`);
    }
    
    // Reject the task promise
    task.reject(error);
  }
}
  updateStats() {
    this.stats = {
      ...this.stats,
      workers: {
        total: this.workers.length,
        available: this.availableWorkers.length,
        busy: this.workers.length - this.availableWorkers.length
      },
      queueLength: this.taskQueue.length,
      timestamp: new Date().toISOString()
    };
    
    this.emit('stats_updated', this.stats);
  }

  getStats() {
    return this.stats;
  }

  async drain() {
    logger.info('Draining worker pool...');
    
    // Wait for all active tasks to complete
    while (this.activeTasks.size > 0 || this.taskQueue.length > 0) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    
    // Terminate all workers
    for (const worker of this.workers) {
      try {
        worker.terminate();
      } catch (e) {
        // Worker already terminated
      }
    }
    
    this.workers = [];
    this.availableWorkers = [];
    this.taskQueue = [];
    this.activeTasks.clear();
    
    logger.info('Worker pool drained and terminated');
  }

  resize(newSize) {
    const currentSize = this.workers.length;
    
    if (newSize > currentSize) {
      // Add more workers
      for (let i = currentSize; i < newSize; i++) {
        this.createWorker(i);
      }
    } else if (newSize < currentSize) {
      // Remove workers (will be removed when they become idle)
      const toRemove = currentSize - newSize;
      this.numWorkers = newSize;
      
      // Mark workers for removal when they become idle
      for (let i = 0; i < toRemove && i < this.availableWorkers.length; i++) {
        const worker = this.availableWorkers[i];
        worker.remove = true;
      }
    }
    
    logger.info(`Resized worker pool from ${currentSize} to ${newSize} workers`);
  }
}

// Create singleton instance
const workerPool = new WorkerPool(parseInt(process.env.NUM_WORKERS) || 4);

// Listen for stats updates
workerPool.on('stats_updated', (stats) => {
  if (process.env.NODE_ENV === 'development') {
    logger.debug('Worker pool stats:', stats);
  }
});

// Handle process termination
process.on('SIGTERM', async () => {
  logger.info('Received SIGTERM, draining worker pool...');
  await workerPool.drain();
  process.exit(0);
});

process.on('SIGINT', async () => {
  logger.info('Received SIGINT, draining worker pool...');
  await workerPool.drain();
  process.exit(0);
});

export default workerPool;

