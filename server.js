const express = require('express');
const path = require('path');
const { spawn } = require('child_process');
const helmet = require('helmet');
const cors = require('cors');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const NodeCache = require('node-cache');
const useragent = require('useragent');
const geoip = require('geoip-lite');

// Import database configuration
const db = require('./config/db');
const { getOrCreateVisitor, logDownload, updateDownloadStatus } = db;

// Load environment variables
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Configuration
const CONFIG = {
    DOWNLOAD_TIMEOUT: 300000,
    TEMP_CLEANUP_INTERVAL: 3600000,
    MAX_CONCURRENT_DOWNLOADS: 3,
};

// Use global yt-dlp
const ytDlpBinary = 'yt-dlp';

// Path to yt-dlp.conf
const configPath = path.join(__dirname, 'yt-dlp.conf');

// Cache instances
const searchCache = new NodeCache({ stdTTL: 600, checkperiod: 120 });
const infoCache = new NodeCache({ stdTTL: 900, checkperiod: 180 });
const suggestCache = new NodeCache({ stdTTL: 3600, checkperiod: 600 });

// Security middleware
app.use(helmet({ 
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false 
}));
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Track active downloads
const activeDownloads = new Map();

// ===== HELPER FUNCTIONS =====

function isValidUrl(string) {
    try {
        const url = new URL(string);
        const allowedDomains = ['youtube.com', 'youtu.be', 'facebook.com', 
            'instagram.com', 'tiktok.com', 'twitter.com', 'x.com'];
        return allowedDomains.some(domain => url.hostname.includes(domain));
    } catch (_) {
        return false;
    }
}

function getSafeFilename(title) {
    return title.replace(/[^a-z0-9]/gi, '_').toLowerCase().substring(0, 100);
}

function getPlatformFromUrl(url) {
    if (url.includes('youtube.com') || url.includes('youtu.be')) return 'YouTube';
    if (url.includes('facebook.com')) return 'Facebook';
    if (url.includes('instagram.com')) return 'Instagram';
    if (url.includes('tiktok.com')) return 'TikTok';
    if (url.includes('twitter.com') || url.includes('x.com')) return 'Twitter';
    return 'Other';
}

function getClientInfo(req) {
    const ip = req.headers['x-forwarded-for'] || req.connection.remoteAddress || '127.0.0.1';
    const userAgent = req.headers['user-agent'] || '';
    const agent = useragent.parse(userAgent);
    const geo = geoip.lookup(ip);
    
    return {
        ip: ip.split(',')[0].trim(),
        device: `${agent.family} / ${agent.os.family}`,
        browser: agent.family,
        os: agent.os.family,
        userAgent: userAgent,
        city: geo ? geo.city : 'Unknown',
        district: geo ? geo.region : 'Unknown',
        country: geo ? geo.country : 'Unknown',
        location: geo ? `${geo.city}, ${geo.country}` : 'Unknown'
    };
}

function cleanupTempFiles() {
    const tmpDir = os.tmpdir();
    try {
        const files = fs.readdirSync(tmpDir);
        const now = Date.now();
        
        files.forEach(file => {
            if (file.startsWith('savetube_')) {
                const filePath = path.join(tmpDir, file);
                try {
                    const stats = fs.statSync(filePath);
                    if (now - stats.mtimeMs > 3600000) {
                        fs.unlinkSync(filePath);
                        console.log(`Cleaned up old temp file: ${file}`);
                    }
                } catch (err) {}
            }
        });
    } catch (err) {
        console.error('Cleanup error:', err);
    }
}

setInterval(cleanupTempFiles, CONFIG.TEMP_CLEANUP_INTERVAL);

// ===== ROUTES =====

// 1. SEARCH - Track visitors
app.post('/api/search', async (req, res) => {
    let { url } = req.body;
    if (!url || url.trim() === "") {
        return res.status(400).json({ error: 'Please enter a link or search keywords.' });
    }

    url = url.trim();

    // Track visitor
    const clientInfo = getClientInfo(req);
    const visitorId = await getOrCreateVisitor({
        device: clientInfo.device,
        ip: clientInfo.ip,
        city: clientInfo.city,
        district: clientInfo.district,
        country: clientInfo.country,
        browser: clientInfo.browser,
        os: clientInfo.os,
        userAgent: clientInfo.userAgent
    });

    if (isValidUrl(url)) {
        return res.json({ isDirectLink: true, url: url });
    }

    const sanitizedQuery = url.replace(/[^a-zA-Z0-9\s\-_]/g, '');
    const cacheKey = `search_${sanitizedQuery.toLowerCase()}`;

    const cachedSearch = searchCache.get(cacheKey);
    if (cachedSearch) {
        return res.json(cachedSearch);
    }
    
    const searchArgs = [
        '--config-locations', configPath,
        '--flat-playlist',
        '--dump-json',
        `ytsearch5:${sanitizedQuery}`,
        '--no-warnings'
    ];

    console.log('Search:', searchArgs.join(' '));

    const searchProcess = spawn(ytDlpBinary, searchArgs);

    let stdoutData = '';
    let stderrData = '';
    let isResponded = false;

    const timeout = setTimeout(() => {
        if (!isResponded) {
            isResponded = true;
            searchProcess.kill();
            res.status(504).json({ error: 'Search timeout - please try again' });
        }
    }, 30000);

    searchProcess.stdout.on('data', (data) => { 
        stdoutData += data.toString();
    });

    searchProcess.stderr.on('data', (data) => {
        stderrData += data.toString();
        if (stderrData.includes('ERROR') || stderrData.includes('error')) {
            console.error('yt-dlp stderr:', data.toString());
        }
    });

    searchProcess.on('close', (code) => {
        clearTimeout(timeout);
        
        if (isResponded) return;
        isResponded = true;

        try {
            const lines = stdoutData.trim().split('\n').filter(line => line.trim() !== '');
            
            if (lines.length === 0) {
                console.error('Search stderr:', stderrData);
                return res.status(404).json({ error: 'No results found' });
            }

            const results = lines.map(line => {
                try {
                    const parsed = JSON.parse(line);
                    return {
                        title: parsed.title || 'Untitled',
                        id: parsed.id || 'unknown',
                        url: parsed.url || `https://www.youtube.com/watch?v=${parsed.id}`,
                        duration: parsed.duration ? 
                            new Date(parsed.duration * 1000).toISOString().substr(11, 8).replace(/^00:/, '') : 
                            'Live/Unknown',
                        thumbnail: parsed.thumbnails?.[0]?.url || 
                            `https://img.youtube.com/vi/${parsed.id}/mqdefault.jpg`,
                        author: parsed.channel || parsed.uploader || 'Unknown Creator'
                    };
                } catch (parseErr) {
                    console.error('Error parsing search result:', parseErr);
                    return null;
                }
            }).filter(result => result !== null);

            if (results.length === 0) {
                return res.status(404).json({ error: 'No valid results found' });
            }

            const finalResponse = { isDirectLink: false, results: results };
            searchCache.set(cacheKey, finalResponse);
            res.json(finalResponse);
        } catch (err) {
            console.error('Search error:', err);
            res.status(500).json({ error: 'Failed to process search' });
        }
    });

    searchProcess.on('error', (err) => {
        clearTimeout(timeout);
        if (!isResponded) {
            isResponded = true;
            console.error('Search process error:', err);
            res.status(500).json({ error: 'Search process failed' });
        }
    });
});

// 2. VIDEO INFO
app.post('/api/info', async (req, res) => {
    let { url } = req.body;
    if (!url) {
        return res.status(400).json({ error: 'URL target is missing.' });
    }

    if (!isValidUrl(url)) {
        return res.status(400).json({ error: 'Invalid or unsupported URL' });
    }

    url = url.trim();
    
    const cacheKey = `info_${url}`;
    const cachedInfo = infoCache.get(cacheKey);
    if (cachedInfo) {
        return res.json(cachedInfo);
    }

    const infoArgs = [
        '--config-locations', configPath,
        '--dump-json',
        '--no-playlist',
        '--extractor-args', 'youtube:player_client=tv,web_embedded',
        '--user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        '--no-warnings'
    ];

    const localCookiesPath = path.join(__dirname, 'cookies.txt');
    if (fs.existsSync(localCookiesPath)) {
        infoArgs.push('--cookies', localCookiesPath);
    }

    infoArgs.push(url);

    console.log('Info:', infoArgs.join(' '));

    const infoProcess = spawn(ytDlpBinary, infoArgs);
    let stdoutData = '';
    let stderrData = '';
    let isResponded = false;

    const timeout = setTimeout(() => {
        if (!isResponded) {
            isResponded = true;
            infoProcess.kill();
            res.status(504).json({ error: 'Info fetch timeout - please try again' });
        }
    }, 60000);

    infoProcess.stdout.on('data', (data) => { 
        stdoutData += data;
    });

    infoProcess.stderr.on('data', (data) => {
        stderrData += data;
        if (stderrData.includes('ERROR') || stderrData.includes('error')) {
            console.error('yt-dlp info stderr:', data.toString());
        }
    });

    infoProcess.on('close', (code) => {
        clearTimeout(timeout);
        if (isResponded) return;
        isResponded = true;

        if (code !== 0) {
            console.error('yt-dlp info error:', stderrData);
            return res.status(500).json({ 
                error: `Failed to fetch video info (code: ${code})` 
            });
        }

        try {
            const parsedData = JSON.parse(stdoutData);
            
            if (!parsedData.formats || parsedData.formats.length === 0) {
                return res.status(404).json({ error: 'No formats available for this video' });
            }

            const formats = parsedData.formats
                .slice(0, 30)
                .map(f => ({
                    formatId: f.format_id,
                    resolution: f.resolution || `${f.width || '?'}x${f.height || '?'}`,
                    ext: f.ext,
                    filesize: f.filesize ? 
                        `${(f.filesize / (1024 * 1024)).toFixed(1)} MB` : 
                        'Unknown Size',
                    filesizeBytes: f.filesize || 0,
                    isAudio: !f.video_ext || f.video_ext === 'none'
                }));

            const formattedResponse = {
                title: parsedData.title || 'Untitled',
                thumbnail: parsedData.thumbnail || '',
                duration: parsedData.duration_string || '00:00',
                url: parsedData.webpage_url || url,
                formats: formats
            };

            infoCache.set(cacheKey, formattedResponse);
            res.json(formattedResponse);
        } catch (parseErr) {
            console.error('Parse error:', parseErr);
            res.status(500).json({ error: 'Failed to parse video information' });
        }
    });

    infoProcess.on('error', (err) => {
        clearTimeout(timeout);
        if (!isResponded) {
            isResponded = true;
            console.error('Info process error:', err);
            res.status(500).json({ error: 'Failed to start info fetch process' });
        }
    });
});

// 3. DOWNLOAD - WITH PROPER MEDIA SUPPORT AND DAILY STATS
// 3. DOWNLOAD - FIXED WITH PROPER HEADER HANDLING
// 3. DOWNLOAD - WITH PROPER BROWSER DOWNLOAD SUPPORT
// 3. DOWNLOAD - WITH PROPER BROWSER DOWNLOAD SUPPORT
app.get('/api/download', async (req, res) => {
    let { url, formatId, title, isAudio } = req.query;
    
    if (!url) {
        return res.status(400).json({ error: 'URL is required' });
    }

    if (!isValidUrl(url)) {
        return res.status(400).json({ error: 'Invalid or unsupported URL' });
    }

    if (activeDownloads.size >= CONFIG.MAX_CONCURRENT_DOWNLOADS) {
        return res.status(429).json({ error: 'Server is busy, please try again later.' });
    }

    url = url.trim();

    // Get client info and track visitor
    const clientInfo = getClientInfo(req);
    const visitorId = await getOrCreateVisitor({
        device: clientInfo.device,
        ip: clientInfo.ip,
        city: clientInfo.city,
        district: clientInfo.district,
        country: clientInfo.country,
        browser: clientInfo.browser,
        os: clientInfo.os,
        userAgent: clientInfo.userAgent
    });
    
    const downloadId = crypto.createHash('md5').update(`${url}_${formatId}_${Date.now()}`).digest('hex');
    if (activeDownloads.has(downloadId)) {
        return res.status(429).json({ error: 'This video is already being downloaded' });
    }

    const cleanTitle = getSafeFilename(title || 'video');
    const brandedFilename = `${cleanTitle}_from_savetubenow_downloader`;
    
    const uniqueId = crypto.randomBytes(4).toString('hex');
    const ext = isAudio === 'true' ? 'mp3' : 'mp4';
    const tempFilePath = path.join(os.tmpdir(), `savetube_${uniqueId}_${Date.now()}.${ext}`);
    
    // Get format info
    const formatInfo = {
        formatId: formatId,
        ext: ext,
        filesize: 'Unknown',
        filesizeBytes: 0
    };

    const videoTitle = title || 'Untitled Video';

    let downloadArgs = [];

    if (isAudio === 'true') {
        downloadArgs = [
            '--config-locations', configPath,
            '-f', 'bestaudio',
            '-x', 
            '--audio-format', 'mp3',
            '--audio-quality', '0',
            '-o', tempFilePath,
            '--no-playlist',
            '--no-warnings',
            '--progress',
            '--newline'
        ];
    } else {
        let formatSelection;
        if (formatId === 'best' || !formatId) {
            formatSelection = 'bestvideo[height<=1080]+bestaudio/best[height<=1080]/best';
        } else {
            formatSelection = `${formatId}+bestaudio/best`;
        }
        downloadArgs = [
            '--config-locations', configPath,
            '-f', formatSelection,
            '--merge-output-format', 'mp4',
            '-o', tempFilePath,
            '--no-playlist',
            '--no-warnings',
            '--progress',
            '--newline'
        ];
    }

    downloadArgs.push(
        '--extractor-args', 'youtube:player_client=tv,web_embedded',
        '--user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    );

    const localCookiesPath = path.join(__dirname, 'cookies.txt');
    if (fs.existsSync(localCookiesPath)) {
        downloadArgs.push('--cookies', localCookiesPath);
    }

    downloadArgs.push(url);

    console.log('Download:', downloadArgs.join(' '));

    const dbDownloadId = await logDownload(
        visitorId,
        {
            title: videoTitle,
            url: url,
            format: formatInfo.ext,
            formatId: formatInfo.formatId,
            fileSize: formatInfo.filesize,
            fileSizeBytes: formatInfo.filesizeBytes,
            status: 'processing'
        },
        {
            format: formatInfo.ext,
            formatId: formatInfo.formatId,
            fileSize: formatInfo.filesize,
            fileSizeBytes: formatInfo.filesizeBytes
        },
        clientInfo.device,
        clientInfo.location,
        clientInfo.ip
    );

    activeDownloads.set(downloadId, true);
    
    const downloadProcess = spawn(ytDlpBinary, downloadArgs);
    let isResponded = false;
    let downloadSuccessful = false;

    const timeout = setTimeout(() => {
        if (!isResponded) {
            isResponded = true;
            downloadProcess.kill('SIGTERM');
            activeDownloads.delete(downloadId);
            
            if (dbDownloadId) {
                updateDownloadStatus(dbDownloadId, 'failed', 'Download timeout');
            }
            
            if (!res.headersSent) {
                res.status(504).json({ error: 'Download timeout - please try again' });
            }
        }
    }, CONFIG.DOWNLOAD_TIMEOUT);

    downloadProcess.on('close', (code) => {
        clearTimeout(timeout);
        activeDownloads.delete(downloadId);

        if (isResponded) return;
        isResponded = true;

        if (code !== 0) {
            console.error(`Download failed with code ${code}`);
            if (fs.existsSync(tempFilePath)) {
                fs.unlinkSync(tempFilePath);
            }
            
            if (dbDownloadId) {
                updateDownloadStatus(dbDownloadId, 'failed', `Process exited with code ${code}`);
            }
            
            if (!res.headersSent) {
                res.status(500).json({ 
                    error: `Download failed (code: ${code}). Please try again.` 
                });
            }
            return;
        }

        if (!fs.existsSync(tempFilePath)) {
            if (dbDownloadId) {
                updateDownloadStatus(dbDownloadId, 'failed', 'File not found');
            }
            
            if (!res.headersSent) {
                res.status(500).json({ error: 'Downloaded file not found' });
            }
            return;
        }

        const stats = fs.statSync(tempFilePath);
        if (stats.size === 0) {
            fs.unlinkSync(tempFilePath);
            
            if (dbDownloadId) {
                updateDownloadStatus(dbDownloadId, 'failed', 'File is empty');
            }
            
            if (!res.headersSent) {
                res.status(500).json({ error: 'Downloaded file is empty' });
            }
            return;
        }

        downloadSuccessful = true;
        
        if (dbDownloadId) {
            updateDownloadStatus(dbDownloadId, 'completed', null);
        }

        // Define fileName
        const fileName = `${brandedFilename}.${ext}`;
        
        // Set headers for browser download - CRITICAL for automatic download
        const contentType = ext === 'mp4' ? 'video/mp4' : 
                           ext === 'mp3' ? 'audio/mpeg' : 
                           'application/octet-stream';
        
        // These headers tell the browser to download the file directly
        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Length', stats.size);
        // This is the KEY header for automatic download without dialog
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(fileName)}"`);
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Accept-Ranges', 'bytes');

        // Stream the file directly to the browser
        const fileStream = fs.createReadStream(tempFilePath);
        
        fileStream.on('end', () => {
            if (fs.existsSync(tempFilePath)) {
                fs.unlink(tempFilePath, () => {});
            }
            console.log(`✅ Download completed: ${fileName} (${(stats.size / (1024 * 1024)).toFixed(1)} MB)`);
        });
        
        fileStream.on('error', (err) => {
            console.error('Stream error:', err);
            if (fs.existsSync(tempFilePath)) {
                fs.unlink(tempFilePath, () => {});
            }
            
            if (dbDownloadId) {
                updateDownloadStatus(dbDownloadId, 'failed', 'Stream error: ' + err.message);
            }
            
            if (!res.headersSent) {
                res.status(500).json({ error: 'Error streaming file' });
            }
        });
        
        // Pipe the file directly to the response
        fileStream.pipe(res);
    });

    downloadProcess.on('error', (err) => {
        clearTimeout(timeout);
        activeDownloads.delete(downloadId);
        if (!isResponded) {
            isResponded = true;
            console.error('Download process error:', err);
            
            if (dbDownloadId) {
                updateDownloadStatus(dbDownloadId, 'failed', 'Process error: ' + err.message);
            }
            
            if (!res.headersSent) {
                res.status(500).json({ error: 'Download process failed to start' });
            }
        }
    });
});

// 4. SUGGESTIONS - With Multiple Fallback Options
app.get('/api/suggestions', async (req, res) => {
    const query = req.query.q;
    if (!query || query.trim() === "") {
        return res.json([]);
    }

    const cleanQuery = query.trim().toLowerCase().replace(/[^a-z0-9\s]/g, '');
    const cacheKey = `suggest_${cleanQuery}`;

    const cachedSuggestions = suggestCache.get(cacheKey);
    if (cachedSuggestions) {
        return res.json(cachedSuggestions);
    }

    // Try multiple suggestion sources
    const sources = [
        {
            url: `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=${encodeURIComponent(cleanQuery)}`,
            parse: (data) => data[1] || []
        },
        {
            url: `https://clients1.google.com/complete/search?client=youtube&ds=yt&q=${encodeURIComponent(cleanQuery)}`,
            parse: (data) => data[1] || []
        },
        {
            url: null,
            parse: () => {
                const commonSuffixes = [' tutorial', ' video', ' music', ' song', ' live', ' official', ' hd', ' 4k', ' remix', ' cover', ' reaction', ' review', ' trailer', ' gameplay', ' walkthrough', ' guide'];
                return commonSuffixes.map(suffix => cleanQuery + suffix).slice(0, 5);
            }
        }
    ];

    let suggestions = [];

    for (const source of sources) {
        if (!source.url) {
            suggestions = source.parse();
            console.log('📝 Using local suggestions for:', cleanQuery);
            break;
        }

        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 5000);
            
            const response = await fetch(source.url, {
                signal: controller.signal,
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
                }
            });
            clearTimeout(timeoutId);
            
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }
            
            const data = await response.json();
            suggestions = source.parse(data);
            
            if (suggestions && suggestions.length > 0) {
                console.log(`✅ Found ${suggestions.length} suggestions from ${source.url}`);
                break;
            }
        } catch (error) {
            console.log(`⚠️ Suggestion source failed: ${error.message}`);
            continue;
        }
    }

    if (!suggestions || suggestions.length === 0) {
        const commonSuffixes = [' tutorial', ' video', ' music', ' song', ' live', ' official', ' hd', ' 4k', ' remix', ' cover', ' reaction', ' review', ' trailer'];
        suggestions = commonSuffixes.map(suffix => cleanQuery + suffix).slice(0, 6);
        console.log('📝 Using local fallback suggestions for:', cleanQuery);
    }

    suggestCache.set(cacheKey, suggestions);
    res.json(suggestions);
});

// 5. HEALTH CHECK
app.get('/api/health', async (req, res) => {
    try {
        const [dbStatus] = await db.pool.query('SELECT 1 as connected');
        const stats = await db.getDashboardStats();
        
        res.json({
            status: 'ok',
            timestamp: new Date().toISOString(),
            database: dbStatus.connected ? 'connected' : 'disconnected',
            activeDownloads: activeDownloads.size,
            configExists: fs.existsSync(configPath),
            stats: stats
        });
    } catch (error) {
        res.status(500).json({
            status: 'error',
            timestamp: new Date().toISOString(),
            database: 'disconnected',
            error: error.message
        });
    }
});

// ============================================
// CONTACT & MESSAGES ROUTES
// ============================================

// 7. CONTACT FORM - Submit message
app.post('/api/contact', async (req, res) => {
    try {
        const { fullName, email, subject, message } = req.body;
        
        // Validate required fields
        if (!fullName || !email || !subject || !message) {
            return res.status(400).json({ error: 'All fields are required' });
        }
        
        // Validate email
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(email)) {
            return res.status(400).json({ error: 'Invalid email address' });
        }
        
        // Get client info
        const clientInfo = getClientInfo(req);
        
        // Save message to database
        const messageId = await db.saveMessage({
            fullName: fullName.trim(),
            email: email.trim(),
            subject: subject,
            message: message.trim(),
            ip: clientInfo.ip,
            device: clientInfo.device,
            location: clientInfo.location
        });
        
        if (!messageId) {
            return res.status(500).json({ error: 'Failed to save message' });
        }
        
        res.json({ 
            success: true, 
            message: 'Message sent successfully!',
            id: messageId 
        });
        
    } catch (error) {
        console.error('Error submitting contact form:', error);
        res.status(500).json({ error: 'Failed to send message' });
    }
});

// 8. ADMIN - Get all messages
app.get('/api/admin/messages', async (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 20;
        const offset = parseInt(req.query.offset) || 0;
        const status = req.query.status || 'all';
        
        let messages;
        let total;
        
        if (status === 'all') {
            messages = await db.getMessages(limit, offset);
            total = await db.getMessagesCount();
        } else {
            // Filter by status
            const [rows] = await db.pool.query(
                'SELECT * FROM messages WHERE status = ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
                [status, limit, offset]
            );
            const [countRows] = await db.pool.query(
                'SELECT COUNT(*) as count FROM messages WHERE status = ?',
                [status]
            );
            messages = rows;
            total = countRows[0].count || 0;
        }
        
        const unreadCount = await db.getUnreadMessagesCount();
        
        res.json({
            messages,
            total,
            unreadCount,
            limit,
            offset
        });
        
    } catch (error) {
        console.error('Error getting messages:', error);
        res.status(500).json({ error: 'Failed to get messages' });
    }
});

// 9. ADMIN - Get single message
// 9. ADMIN - Get single message
app.get('/api/admin/messages/:id', async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        
        // Validate ID
        if (isNaN(id) || id <= 0) {
            return res.status(400).json({ error: 'Invalid message ID' });
        }
        
        const message = await db.getMessageById(id);
        
        if (!message) {
            return res.status(404).json({ error: 'Message not found' });
        }
        
        // Mark as read if unread
        if (message.status === 'unread') {
            await db.markMessageAsRead(id);
            message.status = 'read';
        }
        
        res.json(message);
        
    } catch (error) {
        console.error('Error getting message:', error);
        res.status(500).json({ error: 'Failed to get message' });
    }
});

// 10. ADMIN - Mark message as replied
app.put('/api/admin/messages/:id/reply', async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        
        if (isNaN(id) || id <= 0) {
            return res.status(400).json({ error: 'Invalid message ID' });
        }
        
        await db.markMessageAsReplied(id);
        res.json({ success: true });
    } catch (error) {
        console.error('Error marking message as replied:', error);
        res.status(500).json({ error: 'Failed to update message' });
    }
});

// 11. ADMIN - Delete message
app.delete('/api/admin/messages/:id', async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        
        if (isNaN(id) || id <= 0) {
            return res.status(400).json({ error: 'Invalid message ID' });
        }
        
        await db.deleteMessage(id);
        res.json({ success: true });
    } catch (error) {
        console.error('Error deleting message:', error);
        res.status(500).json({ error: 'Failed to delete message' });
    }
});

// 10. ADMIN - Mark message as replied
app.put('/api/admin/messages/:id/reply', async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        await db.markMessageAsReplied(id);
        res.json({ success: true });
    } catch (error) {
        console.error('Error marking message as replied:', error);
        res.status(500).json({ error: 'Failed to update message' });
    }
});

// 11. ADMIN - Delete message
app.delete('/api/admin/messages/:id', async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        await db.deleteMessage(id);
        res.json({ success: true });
    } catch (error) {
        console.error('Error deleting message:', error);
        res.status(500).json({ error: 'Failed to delete message' });
    }
});

// 12. ADMIN - Get unread count (for badge)
app.get('/api/admin/messages/unread-count', async (req, res) => {
    try {
        const count = await db.getUnreadMessagesCount();
        res.json({ unreadCount: count });
    } catch (error) {
        console.error('Error getting unread count:', error);
        res.status(500).json({ error: 'Failed to get unread count' });
    }
});


// 6. ADMIN API - Get dashboard stats
app.get('/api/admin/stats', async (req, res) => {
    try {
        const stats = await db.getDashboardStats();
        const recentDownloads = await db.getRecentDownloads(10);
        const recentVisitors = await db.getRecentVisitors(10);
        const platformStats = await db.getPlatformStats();
        const topVideos = await db.getTopVideos(5);
        const recentActivity = await db.getRecentActivity(20);
        const dailyStats = await db.getDailyStats(30);
        
        console.log('📊 Daily Stats count from DB:', dailyStats.length);
        console.log('📊 First daily stat:', dailyStats.length > 0 ? dailyStats[0] : 'No data');
        console.log('📊 Daily stats dates:', dailyStats.map(d => d.date));
        
        res.json({
            stats: stats || {},
            recentDownloads: recentDownloads || [],
            recentVisitors: recentVisitors || [],
            platformStats: platformStats || [],
            topVideos: topVideos || [],
            recentActivity: recentActivity || [],
            dailyStats: dailyStats || []
        });
    } catch (error) {
        console.error('Error getting admin stats:', error);
        res.status(500).json({ 
            error: 'Failed to get stats',
            message: error.message 
        });
    }
});

// 7. CLEANUP ON SHUTDOWN
process.on('SIGTERM', () => {
    console.log('Received SIGTERM, cleaning up...');
    cleanupTempFiles();
    db.pool.end();
    process.exit(0);
});

process.on('SIGINT', () => {
    console.log('Received SIGINT, cleaning up...');
    cleanupTempFiles();
    db.pool.end();
    process.exit(0);
});

// Start server after DB connection
async function startServer() {
    const connected = await db.testConnection();
    if (!connected) {
        console.log('⚠️  Database not connected. Some features may not work.');
        console.log('📝  Please check your database configuration in .env file');
    }
    
    app.listen(PORT, () => { 
        console.log(`SaveTubeNow running on port ${PORT}`);
        console.log(`yt-dlp binary: ${ytDlpBinary}`);
        console.log(`Config file: ${configPath} (exists: ${fs.existsSync(configPath)})`);
        console.log(`📊 Database: ${connected ? 'Connected ✅' : 'Not connected ❌'}`);
    });
}

startServer();