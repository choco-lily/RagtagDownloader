const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const checkDiskSpace = require('check-disk-space').default;

class RagtagScraper extends EventEmitter {
    constructor(options = {}) {
        super();
        this.baseUrl = 'https://archive.ragtag.moe';
        this.baseOutputDir = options.outputDir || path.join(process.cwd(), 'downloads');
        this.useChannelId = options.useChannelId || false;
        this.useVideoId = options.useVideoId || false;
        this.isCancelled = false;
        this.isDownloading = false;
        this.pendingDownloadTasks = [];
        this.downloadConcurrency = parseInt(options.concurrency, 10) || 3; 
        this.speedLimitMBps = parseFloat(options.speedLimit) || 0;
        this.sessionController = null;
        
        // Token Bucket for Speed Limiting
        this.availableTokens = 0;
        this.lastTokenRefillTime = Date.now();
        this.refillTimer = null;

        // Global progress tracking
        this.totalBytesDownloaded = 0;
        this.lastTotalBytes = 0;
        this.lastSpeedCheckTime = Date.now();
        this.globalSpeedTimer = null;
        
        // Concurrency Debug
        this.activeTaskCount = 0;
    }

    cancel() {
        this.isCancelled = true;
        this.emit('log', 'Cancellation requested...');
        if (this.sessionController) {
            this.sessionController.abort();
        }
        if (this.globalSpeedTimer) {
            clearInterval(this.globalSpeedTimer);
            this.globalSpeedTimer = null;
        }
        if (this.refillTimer) {
            clearInterval(this.refillTimer);
            this.refillTimer = null;
        }
    }

    sanitize(name) {
        return name.replace(/[<>:"/\\|?*]/g, '_').trim();
    }

    parseSize(sizeStr) {
        const units = {
            'B': 1,
            'KB': 1024,
            'MB': 1024 * 1024,
            'GB': 1024 * 1024 * 1024,
            'TB': 1024 * 1024 * 1024 * 1024
        };
        const parts = sizeStr.trim().split(' ');
        if (parts.length < 2) return 0;
        
        const number = parseFloat(parts[0]);
        const unit = parts[1].toUpperCase();
        
        return Math.floor(number * (units[unit] || 1));
    }

    formatSize(bytes) {
        const units = ['B', 'KB', 'MB', 'GB', 'TB'];
        let i = 0;
        while (bytes >= 1024 && i < units.length - 1) {
            bytes /= 1024;
            i++;
        }
        return `${bytes.toFixed(2)} ${units[i]}`;
    }

    formatTime(seconds) {
        if (!seconds || seconds === Infinity) return '--:--';
        const h = Math.floor(seconds / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        const s = Math.floor(seconds % 60);
        return h > 0 
            ? `${h}h ${m}m ${s}s` 
            : `${m}m ${s}s`;
    }

    formatDate(rawDate) {
        // Input variants: 
        // 1. "2024. 12. 2. 오후 11:50:07" (Korean) -> Match YYYY. MM. DD
        // 2. "12/2/2024, 4:57:13 AM" (US) -> Match MM/DD/YYYY
        // Output: "24.12.02"
        try {
            // Check YYYY. MM. DD
            let match = rawDate.match(/(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})/);
            if (match) {
                const year = match[1].slice(2); 
                const month = match[2].padStart(2, '0'); 
                const day = match[3].padStart(2, '0');
                return `${year}.${month}.${day}`;
            }

            // Check MM/DD/YYYY
            match = rawDate.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
            if (match) {
                const month = match[1].padStart(2, '0');
                const day = match[2].padStart(2, '0');
                const year = match[3].slice(2);
                return `${year}.${month}.${day}`;
            }
        } catch (e) {
            return null;
        }
        return null;
    }

    async start(input) {
        this.isCancelled = false;
        this.pendingDownloadTasks = [];
        this.sessionController = new AbortController(); // New session

        try {
            const channelUrl = this.normalizeUrl(input);
            this.emit('log', `Target Channel: ${channelUrl}`);
            this.emit('log', 'Scanning channel for videos... (This may take a while)');

            // 1. Get Channel Info 
            const { title: channelTitle, totalPages } = await this.getChannelInfo(channelUrl, input);
            
            let channelFolderName = this.sanitize(channelTitle);
            if (this.useChannelId) {
                const idMatch = channelUrl.match(/channel\/([^/?]+)/);
                if (idMatch) channelFolderName = idMatch[1];
            }

            const channelPath = path.join(this.baseOutputDir, channelFolderName);

            // 2. Gather ALL videos
            let allVideos = [];
            const pageNumbers = Array.from({ length: totalPages }, (_, i) => i + 1);
            const pageBatchSize = 100;

            for (let i = 0; i < pageNumbers.length; i += pageBatchSize) {
                if (this.isCancelled) return;
                const batch = pageNumbers.slice(i, i + pageBatchSize);
                this.emit('log', `Scanning Pages ${batch[0]} - ${batch[batch.length - 1]} (Batch of ${batch.length})...`);
                
                const batchResults = await Promise.all(batch.map(async (pageNum) => {
                    if (this.isCancelled) return [];
                    const pageUrl = `${channelUrl}?page=${pageNum}`;
                    return await this.getVideosFromPage(pageUrl);
                }));

                const flatVideos = batchResults.flat();
                allVideos = allVideos.concat(flatVideos);
            }

            this.emit('log', `Found ${allVideos.length} videos. Fetching sizes...`);

            // 3. Fetch details for EACH video to get size
            let totalSizeBytes = 0;
            let finalTasks = [];
            let processedCount = 0;

            const batchSize = 500;
            for (let i = 0; i < allVideos.length; i += batchSize) {
                if (this.isCancelled) return;
                const batch = allVideos.slice(i, i + batchSize);
                
                const batchResults = await Promise.all(batch.map(async (video) => {
                    if (this.isCancelled) return null;
                    try {
                        return await this.fetchVideoMetadata(video, channelPath);
                    } catch (e) {
                        if (axios.isCancel(e)) return null;
                        this.emit('log', `Error scanning video ${video.id}: ${e.message}`);
                        return null;
                    }
                }));

                batchResults.forEach(metadata => {
                    if (metadata) {
                        finalTasks.push(metadata);
                        totalSizeBytes += metadata.sizeBytes;
                    }
                });

                processedCount += batch.length;
                this.emit('log', `Scanned ${Math.min(processedCount, allVideos.length)}/${allVideos.length} videos.`);
            }

            this.pendingDownloadTasks = finalTasks;

            // 4. Check Disk Space
            const driveRoot = path.parse(path.resolve(channelPath)).root; 
            let freeSpaceBytes = 0;
            try {
                const spaceInfo = await checkDiskSpace(driveRoot);
                freeSpaceBytes = spaceInfo.free;
            } catch (e) {
                this.emit('log', `Could not check disk space: ${e.message}. Proceeding with 0 known free space.`);
            }

            // 5. Emit Confirmation Needed
            this.emit('confirmation-needed', {
                totalSizeBytes,
                freeSpaceBytes,
                totalSizeStr: this.formatSize(totalSizeBytes),
                freeSpaceStr: this.formatSize(freeSpaceBytes),
                videoCount: finalTasks.length,
                videoList: finalTasks.map(t => ({ id: t.id, name: t.finalName, size: this.formatSize(t.sizeBytes) }))
            });

        } catch (error) {
            if (axios.isCancel(error)) {
                this.emit('log', 'Scan cancelled by user.');
            } else {
                this.emit('error', error.message);
            }
        }
    }

    normalizeUrl(input) {
        if (input.startsWith('http')) return input;
        return `${this.baseUrl}/channel/${input}`;
    }

    async getChannelInfo(url, inputRaw) {
        try {
            const { data } = await axios.get(url, { signal: this.sessionController.signal });
            const $ = cheerio.load(data);
            
            let title = $('h1.text-3xl.text-center').text().trim();
            if (!title) {
                title = inputRaw.split('/').pop() || 'Unknown_Channel';
            }

            const bodyText = $('body').text();
            const match = bodyText.match(/Page \d+ of (\d+)/);
            const totalPages = (match && match[1]) ? parseInt(match[1], 10) : 1;

            return { title, totalPages };
        } catch (e) {
            if (axios.isCancel(e)) throw e; // Propagate cancel
            this.emit('log', `Error fetching channel info: ${e.message}`);
             return { title: 'Unknown_Channel', totalPages: 1 };
        }
    }

    async getVideosFromPage(url) {
        const videos = [];
        try {
            const { data } = await axios.get(url, { signal: this.sessionController.signal });
            const $ = cheerio.load(data);

            $('a[href^="/watch?v="]').each((i, el) => {
                const href = $(el).attr('href');
                const idMatch = href.match(/v=([^&]+)/);
                if (idMatch) {
                    const id = idMatch[1];
                    if (!videos.find(v => v.id === id)) {
                        videos.push({
                            id: id,
                            url: `${this.baseUrl}${href}`
                        });
                    }
                }
            });
        } catch (e) {
             if (axios.isCancel(e)) throw e;
             this.emit('error', `Error fetching videos from ${url}: ${e.message}`);
        }
        return videos;
    }

    async resumeDownload() {
        if (this.isDownloading) return;
        this.isDownloading = true;
        this.isCancelled = false;
        this.activeTaskCount = 0;

        this.emit('log', `Confirmation received. Starting parallel download (Concurrency: ${this.downloadConcurrency}, Speed Limit: ${this.speedLimitMBps > 0 ? this.speedLimitMBps + ' MB/s' : 'Unlimited'})...`);
        
        // Initialize Token Bucket
        if (this.speedLimitMBps > 0) {
            const limitBytes = this.speedLimitMBps * 1024 * 1024;
            this.availableTokens = limitBytes; // Start full
            this.lastTokenRefillTime = Date.now();
            this.refillTimer = setInterval(() => {
                const now = Date.now();
                const elapsed = (now - this.lastTokenRefillTime) / 1000;
                this.availableTokens = Math.min(limitBytes, this.availableTokens + (limitBytes * elapsed));
                this.lastTokenRefillTime = now;
            }, 100); 
        }

        const tasks = [...this.pendingDownloadTasks];
        let taskIndex = 0;

        // Start global speed monitor
        this.lastTotalBytes = 0;
        this.lastSpeedCheckTime = Date.now();
        this.globalSpeedTimer = setInterval(() => {
            const now = Date.now();
            const elapsed = (now - this.lastSpeedCheckTime) / 1000;
            if (elapsed <= 0) return;

            const bytesSinceLast = this.totalBytesDownloaded - this.lastTotalBytes;
            const speedBytesPerSec = bytesSinceLast / elapsed;

            this.emit('global-progress', {
                speed: `${this.formatSize(speedBytesPerSec)}/s`,
                rawSpeed: speedBytesPerSec
            });

            this.lastTotalBytes = this.totalBytesDownloaded;
            this.lastSpeedCheckTime = now;
        }, 1000);

        // Worker logic
        const worker = async (workerId) => {
            while (taskIndex < tasks.length && !this.isCancelled) {
                const task = tasks[taskIndex++];
                if (!task) break;

                this.activeTaskCount++;
                // this.emit('log', `[Worker ${workerId}] Starting task ${task.id}. Active: ${this.activeTaskCount}`);
                
                try {
                    await this.executeDownloadTask(task);
                } catch (e) {
                    if (!this.isCancelled) this.emit('log', `Task failed: ${e.message}`);
                } finally {
                    this.activeTaskCount--;
                    // this.emit('log', `[Worker ${workerId}] Finished task ${task.id}. Active: ${this.activeTaskCount}`);
                }
            }
        };

        // Spawn workers
        const workers = [];
        const actualConcurrency = Math.min(this.downloadConcurrency, tasks.length);
        for (let i = 0; i < actualConcurrency; i++) {
            workers.push(worker(i + 1));
        }

        // Wait for all workers to finish
        await Promise.all(workers);

        if (this.globalSpeedTimer) {
            clearInterval(this.globalSpeedTimer);
            this.globalSpeedTimer = null;
        }
        if (this.refillTimer) {
            clearInterval(this.refillTimer);
            this.refillTimer = null;
        }

        this.isDownloading = false;
        if (!this.isCancelled) {
            this.emit('done', 'All downloads completed.');
        }
    }

    async throttle(byteCount) {
        if (this.speedLimitMBps <= 0) return;
        
        while (this.availableTokens < byteCount) {
            if (this.isCancelled) return;
            const waitTime = Math.max(50, Math.round(100)); // Wait at least 50ms
            await new Promise(resolve => setTimeout(resolve, waitTime));
        }
        
        this.availableTokens -= byteCount;
    }

    async fetchVideoMetadata(video, channelPath) {
        const { data } = await axios.get(video.url, { signal: this.sessionController.signal });
        const $ = cheerio.load(data);

        let videoTitle = $('h1.text-2xl.mb-2').text().trim();
        if (!videoTitle) videoTitle = video.id;

        let finalName = this.sanitize(videoTitle);
        if (this.useVideoId) finalName = video.id;

        // Extract Date
        // <p class="text-gray-400"> ... <span title="2024. 12. 2. 오후 11:50:07">
        const dateTitle = $('p.text-gray-400 span').first().attr('title');
        if (dateTitle) {
            const formattedDate = this.formatDate(dateTitle);
            if (formattedDate) {
                finalName += ` - ${formattedDate}`;
            }
        }

        let downloadUrl = null;
        let sizeBytes = 0;

        $('a[href]').each((i, el) => {
            const href = $(el).attr('href');
            const text = $(el).text().trim(); 
            
            if ((href.endsWith('.webm') || href.endsWith('.mp4') || href.endsWith('.mkv')) && href.includes(video.id)) {
                downloadUrl = href;
                
                const sizeMatch = text.match(/Download \(.*,\s*([^)]+)\)/);
                if (sizeMatch && sizeMatch[1]) {
                    sizeBytes = this.parseSize(sizeMatch[1]);
                } else if (text.includes('Download')) {
                     const backupMatch = text.match(/([\d.]+ [KMGT]?B)/);
                     if (backupMatch) sizeBytes = this.parseSize(backupMatch[1]);
                }
                return false; 
            }
        });

        if (!downloadUrl) return null;

        const videoExt = path.extname(downloadUrl);
        const videoDir = path.join(channelPath, finalName);
        
        const extraExtensions = [
            '.info.json', 
            '.webp', 
            '.chat.json', 
            '.ko.srv3', 
            '.ja.srv3', 
            '.jp.srv3', 
            '.en.srv3'
        ];

        const extraFiles = extraExtensions.map(ext => ({
            url: downloadUrl.replace(videoExt, ext),
            filename: `${finalName}${ext}`
        }));

        const thumbFile = extraFiles.find(f => f.filename.endsWith('.webp'));
        const thumbnailUrl = thumbFile ? thumbFile.url : null;

        return {
            id: video.id,
            finalName,
            videoDir,
            downloadUrl,
            videoFilename: `${finalName}${videoExt}`,
            extraFiles,
            thumbnailUrl, // Pass strict URL for UI
            sizeBytes
        };
    }

    async executeDownloadTask(task) {
        if (this.isCancelled) return;
        
        // Emit start event for UI to build the card
        this.emit('download-started', {
            id: task.id,
            filename: task.finalName, // Title-like name
            thumbnailUrl: task.thumbnailUrl
        });

        this.emit('log', `Starting: [${task.id}] ${task.finalName}`);
        
        if (!fs.existsSync(task.videoDir)) {
             try {
                fs.mkdirSync(task.videoDir, { recursive: true });
             } catch(e) {
                 this.emit('log', `Failed to create directory: ${e.message}`);
                 return; // Abort this task if we can't make dir
             }
        }

        // 1. Download Video (Critical)
        let videoSuccess = false;
        try {
            await this.downloadFile(task.downloadUrl, path.join(task.videoDir, task.videoFilename), task.id, task.sizeBytes, true);
            videoSuccess = true;
        } catch (e) {
            if (!this.isCancelled) {
                 this.emit('log', `Video download failed [${task.id}]: ${e.message}`);
            }
        }

        if (!videoSuccess && !this.isCancelled) return; // Exit if main video failed

        // 2. Download Extra Files (Non-critical)
        // We do these in parallel but skip progress reporting to UI
        const extraPromises = task.extraFiles.map(file => {
            return this.downloadFile(file.url, path.join(task.videoDir, file.filename), task.id, 0, false)
                .catch(err => null);
        });

        await Promise.all(extraPromises);

        if (!this.isCancelled) {
            // Signal final completion to UI
            this.emit('progress', {
                id: task.id,
                filename: task.videoFilename,
                percent: 100,
                speed: `Done`,
                elapsed: '--:--',
                eta: '--:--',
                downloaded: this.formatSize(task.sizeBytes || 0),
                total: this.formatSize(task.sizeBytes || 0)
            });
            this.emit('log', `Finished: [${task.id}] ${task.finalName}`);
        }
    }

    async downloadFile(url, targetPath, refId, expectedBytes = 0, reportProgress = true) {
        if (this.isCancelled) return;
        const filename = path.basename(targetPath);

        if (fs.existsSync(targetPath)) {
            if (expectedBytes > 0) {
                const stats = fs.statSync(targetPath);
                const currentSize = stats.size;
                
                const diff = Math.abs(currentSize - expectedBytes);
                const diffPercent = (diff / expectedBytes) * 100;

                if (diffPercent < 1) {
                    if (reportProgress) {
                        this.emit('progress', {
                            id: refId, 
                            filename: filename,
                            percent: 100,
                            speed: `Skipped`,
                            elapsed: '--:--',
                            eta: '--:--',
                            downloaded: this.formatSize(currentSize),
                            total: this.formatSize(expectedBytes)
                        });
                    }
                    return;
                } else {
                    this.emit('log', `File exists but size mismatch. Re-downloading: ${filename}`);
                }
            } else {
                return;
            }
        }

        try {
            const { data, headers } = await axios({
                url,
                method: 'GET',
                responseType: 'stream',
                signal: this.sessionController.signal // Use unified session controller
            });

            const totalLength = parseInt(headers['content-length'], 10) || 0;
            
            const writer = fs.createWriteStream(targetPath);
            data.pipe(writer);

            let downloaded = 0;
            let startTime = Date.now();
            let lastUpdate = 0;

            data.on('data', async (chunk) => {
                if (this.isCancelled) {
                    data.destroy();
                    return;
                }

                // Apply speed limit
                if (this.speedLimitMBps > 0) {
                    data.pause();
                    await this.throttle(chunk.length);
                    // Re-check cancellation after async throttle
                    if (this.isCancelled) {
                        data.destroy();
                        return;
                    }
                    data.resume();
                }

                downloaded += chunk.length;
                this.totalBytesDownloaded += chunk.length; // Global tracking

                const now = Date.now();
                
                if (now - lastUpdate > 500) {
                    const elapsedSeconds = (now - startTime) / 1000;
                    const speedBytesPerSec = elapsedSeconds > 0 ? downloaded / elapsedSeconds : 0;
                    
                    let percent = 0;
                    let remainingBytes = 0;
                    let etaSeconds = 0;

                    if (totalLength > 0) {
                        remainingBytes = totalLength - downloaded;
                        etaSeconds = speedBytesPerSec > 0 ? remainingBytes / speedBytesPerSec : 0;
                        percent = Math.round((downloaded / totalLength) * 100);
                    }

                    if (reportProgress) {
                        this.emit('progress', {
                            id: refId, 
                            filename: filename,
                            percent: percent,
                            speed: `${this.formatSize(speedBytesPerSec)}/s`,
                            elapsed: this.formatTime(elapsedSeconds),
                            eta: totalLength > 0 ? this.formatTime(etaSeconds) : '--:--',
                            downloaded: this.formatSize(downloaded),
                            total: totalLength > 0 ? this.formatSize(totalLength) : 'Unknown'
                        });
                    }

                    lastUpdate = now;
                }
            });

            return new Promise((resolve, reject) => {
                writer.on('finish', resolve);
                writer.on('error', (err) => {
                    // Check if error is due to abort
                    if (this.isCancelled) {
                        writer.destroy();
                        if (fs.existsSync(targetPath)) fs.unlink(targetPath, () => {}); 
                        reject(new Error('Cancelled')); 
                    } else {
                        writer.destroy();
                        reject(err);
                    }
                });
                data.on('error', (err) => {
                     if (this.isCancelled || axios.isCancel(err)) {
                        writer.destroy();
                        if (fs.existsSync(targetPath)) fs.unlink(targetPath, () => {}); 
                        reject(new Error('Cancelled'));
                     } else {
                        writer.destroy();
                        reject(err);
                     }
                });
            });
        } catch (e) {
            if (axios.isCancel(e) || this.isCancelled) {
                 if (fs.existsSync(targetPath)) fs.unlink(targetPath, () => {});
                 // Do not re-throw, just return undefined to signal handled
                 return; 
            }
            // Propagate other errors
            throw e; 
        }
    }
}

module.exports = RagtagScraper;
