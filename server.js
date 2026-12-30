const express = require('express');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const helmet = require('helmet');
const cors = require('cors');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const NodeCache = require('node-cache');
const useragent = require('useragent');
const geoip = require('geoip-lite');

const db = require('./config/db');
const { getOrCreateVisitor, logDownload, updateDownloadStatus } = db;

require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

const CONFIG = {
    DOWNLOAD_TIMEOUT: 600000,
    TEMP_CLEANUP_INTERVAL: 3600000,
    MAX_CONCURRENT_DOWNLOADS: 3,
    SEARCH_PAGE_SIZE: 16,
    SEARCH_MAX_TOTAL: 64,
    INFO_TIMEOUT: 30000,
    SEARCH_TIMEOUT: 40000,
};

const ytDlpBinary = 'yt-dlp';
const configPath = path.join(__dirname, 'yt-dlp.conf');
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function detectAria2c() {
    try {
        const result = spawnSync('aria2c', ['--version'], { encoding: 'utf8' });
        return result.status === 0;
    } catch (e) {
        return false;
    }
}
const ARIA2C_AVAILABLE = detectAria2c();

const searchCache = new NodeCache({ stdTTL: 600, checkperiod: 120 });
const infoCache = new NodeCache({ stdTTL: 900, checkperiod: 180 });
const suggestCache = new NodeCache({ stdTTL: 3600, checkperiod: 600 });

const inFlightInfo = new Map();
const inFlightSearch = new Map();

app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const activeDownloads = new Map();

// ===== HELPERS =====
function isValidUrl(string) {
    try {
        const url = new URL(string);
        const allowedDomains = ['youtube.com', 'youtu.be', 'facebook.com',
            'instagram.com', 'tiktok.com', 'twitter.com', 'x.com'];
        return allowedDomains.some(domain => url.hostname.includes(domain));
    } catch (_) { return false; }
}

function getSafeFilename(title) {
    return title.replace(/[^a-z0-9]/gi, '_').toLowerCase().substring(0, 100);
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
        userAgent,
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
            if (file.startsWith('savetube_') || file === 'render_cookies.txt') {
                const filePath = path.join(tmpDir, file);
                try {
                    const stats = fs.statSync(filePath);
                    if (file === 'render_cookies.txt' || now - stats.mtimeMs > 3600000) {
                        if (file === 'render_cookies.txt') return; // keep rendered cookies
                        fs.unlinkSync(filePath);
                    }
                } catch (err) {}
            }
        });
    } catch (err) { console.error('Cleanup error:', err); }
}

function getSpeedArgs() {
    const args = [];
    if (ARIA2C_AVAILABLE) {
        args.push('--downloader', 'aria2c');
        args.push('--downloader-args', 'aria2c:-x 16 -s 16 -k 1M --console-log-level=warn');
    }
    return args;
}

function getFragmentArgs(isAudio) {
    if (isAudio) return [];
    return ['-N', '8'];
}

/**
 * Resolves a valid Netscape cookies.txt path from:
 *  1) YTDLP_COOKIES_FILE env var
 *  2) Render Secret File (/etc/secrets/cookies.txt)
 *  3) Project root cookies.txt
 *  4) YTDLP_COOKIES_BASE64 env var (decoded to tmp)
 */
function getValidCookiesPath() {
    // 4) Base64 env var fallback (write once to /tmp)
    const tmpCookiePath = path.join(os.tmpdir(), 'render_cookies.txt');
    if (process.env.YTDLP_COOKIES_BASE64 && process.env.YTDLP_COOKIES_BASE64.trim().length > 0) {
        try {
            if (!fs.existsSync(tmpCookiePath)) {
                const decoded = Buffer.from(process.env.YTDLP_COOKIES_BASE64, 'base64').toString('utf8');
                if (decoded.includes('Netscape') || decoded.includes('HTTP Cookie File')) {
                    fs.writeFileSync(tmpCookiePath, decoded, { mode: 0o600 });
                    console.log('🍪 Cookies written from YTDLP_COOKIES_BASE64 to', tmpCookiePath);
                } else {
                    console.warn('⚠️ YTDLP_COOKIES_BASE64 decoded content is not Netscape format');
                }
            }
            if (fs.existsSync(tmpCookiePath)) return tmpCookiePath;
        } catch (e) {
            console.warn('⚠️ Failed to decode YTDLP_COOKIES_BASE64:', e.message);
        }
    }

    const candidates = [
        process.env.YTDLP_COOKIES_FILE,
        '/etc/secrets/cookies.txt',
        path.join(__dirname, 'cookies.txt')
    ].filter(Boolean);

    for (const candidate of candidates) {
        if (!fs.existsSync(candidate)) continue;
        try {
            const content = fs.readFileSync(candidate, 'utf8');
            const firstLine = content.split('\n')[0] || '';
            if (!firstLine.includes('Netscape') && !firstLine.includes('HTTP Cookie File')) {
                console.warn(`⚠️ Cookies file ${candidate} is not Netscape format — skipping`);
                continue;
            }
            // Only apply age check for local root cookies.txt, not Render secrets
            if (candidate === path.join(__dirname, 'cookies.txt')) {
                const stat = fs.statSync(candidate);
                const ageHours = (Date.now() - stat.mtimeMs) / 3600000;
                if (ageHours > 72) {
                    console.warn(`⚠️ Local cookies.txt is ${ageHours.toFixed(1)}h old — skipping`);
                    continue;
                }
            }
            console.log('🍪 Using cookies from:', candidate);
            return candidate;
        } catch (e) {
            console.warn(`⚠️ Could not read ${candidate}:`, e.message);
        }
    }
    return null;
}

setInterval(cleanupTempFiles, CONFIG.TEMP_CLEANUP_INTERVAL);

// ===== SEARCH RUNNER =====
function runYtDlpSearch(query, count, startIndex = 0) {
    return new Promise((resolve, reject) => {
        const sanitized = query.replace(/[^a-zA-Z0-9\s\-_]/g, '').trim();
        if (!sanitized) return resolve({ items: [] });

        const searchArgs = [
            '--config-locations', configPath,
            '--flat-playlist',
            '--dump-json',
            `ytsearch${startIndex + count}:${sanitized}`,
            '--playlist-start', String(startIndex + 1),
            '--playlist-end', String(startIndex + count),
            '--no-warnings',
            '--no-check-certificates',
            '--socket-timeout', '10',
            '--retries', '1',
            '--extractor-retries', '1',
            '--geo-bypass',
            '--user-agent', BROWSER_UA
        ];

        const validCookies = getValidCookiesPath();
        if (validCookies) searchArgs.push('--cookies', validCookies);

        console.log('🔍 Search:', searchArgs.join(' '));

        const proc = spawn(ytDlpBinary, searchArgs);
        let stdout = '';
        let stderr = '';

        const timeout = setTimeout(() => {
            proc.kill('SIGTERM');
            reject(new Error(`Search timeout after ${CONFIG.SEARCH_TIMEOUT / 1000}s`));
        }, CONFIG.SEARCH_TIMEOUT);

        proc.stdout.on('data', d => stdout += d.toString());
        proc.stderr.on('data', d => stderr += d.toString());

        proc.on('close', (code) => {
            clearTimeout(timeout);
            if (code !== 0 && !stdout.trim()) {
                return reject(new Error(stderr.trim().split('\n').pop() || `yt-dlp exit ${code}`));
            }
            const lines = stdout.trim().split('\n').filter(l => l.trim());
            const items = [];
            const seen = new Set();
            lines.forEach(line => {
                try {
                    const parsed = JSON.parse(line);
                    const id = parsed.id || 'unknown';
                    if (seen.has(id)) return;
                    seen.add(id);
                    items.push({
                        title: parsed.title || 'Untitled',
                        id,
                        url: parsed.url || `https://www.youtube.com/watch?v=${id}`,
                        duration: parsed.duration
                            ? new Date(parsed.duration * 1000).toISOString().substr(11, 8).replace(/^00:/, '')
                            : 'Live/Unknown',
                        thumbnail: parsed.thumbnails?.[0]?.url || `https://img.youtube.com/vi/${id}/mqdefault.jpg`,
                        author: parsed.channel || parsed.uploader || 'Unknown Creator'
                    });
                } catch (e) {}
            });
            resolve({ items });
        });

        proc.on('error', (err) => {
            clearTimeout(timeout);
            reject(err);
        });
    });
}

// ===== 1. SEARCH =====
app.post('/api/search', async (req, res) => {
    let { url } = req.body;
    if (!url || url.trim() === "") {
        return res.status(400).json({ error: 'Please enter a link or search keywords.' });
    }
    url = url.trim();

    const clientInfo = getClientInfo(req);
    await getOrCreateVisitor({
        device: clientInfo.device, ip: clientInfo.ip, city: clientInfo.city,
        district: clientInfo.district, country: clientInfo.country,
        browser: clientInfo.browser, os: clientInfo.os, userAgent: clientInfo.userAgent
    });

    if (isValidUrl(url)) {
        return res.json({ isDirectLink: true, url });
    }

    const sanitizedQuery = url.replace(/[^a-zA-Z0-9\s\-_]/g, '').trim();
    if (!sanitizedQuery) {
        return res.status(400).json({ error: 'Please enter a valid search term.' });
    }

    const cacheKey = `search_${sanitizedQuery.toLowerCase()}_p0`;
    const cached = searchCache.get(cacheKey);
    if (cached) return res.json(cached);

    if (inFlightSearch.has(cacheKey)) {
        try {
            const r = await inFlightSearch.get(cacheKey);
            return res.json(r);
        } catch (err) {
            return res.status(500).json({ error: 'Search failed: ' + err.message });
        }
    }

    const searchPromise = runYtDlpSearch(sanitizedQuery, CONFIG.SEARCH_PAGE_SIZE, 0)
        .then(({ items }) => {
            if (items.length === 0) throw new Error('No results found. Try a different search term.');
            const hasMore = items.length === CONFIG.SEARCH_PAGE_SIZE && CONFIG.SEARCH_PAGE_SIZE < CONFIG.SEARCH_MAX_TOTAL;
            const response = {
                isDirectLink: false,
                query: sanitizedQuery,
                results: items,
                nextCursor: hasMore ? items.length : null,
                hasMore,
                maxTotal: CONFIG.SEARCH_MAX_TOTAL
            };
            searchCache.set(cacheKey, response);
            return response;
        });

    inFlightSearch.set(cacheKey, searchPromise);
    try {
        const response = await searchPromise;
        res.json(response);
    } catch (err) {
        console.error('Search error:', err);
        res.status(500).json({ error: 'Search failed: ' + err.message });
    } finally {
        inFlightSearch.delete(cacheKey);
    }
});

// ===== 1b. SEARCH-MORE =====
app.post('/api/search-more', async (req, res) => {
    let { query, cursor } = req.body;
    if (!query || cursor == null) {
        return res.status(400).json({ error: 'Missing query or cursor' });
    }

    const sanitizedQuery = query.replace(/[^a-zA-Z0-9\s\-_]/g, '').trim();
    if (!sanitizedQuery) return res.status(400).json({ error: 'Invalid query' });

    const offset = parseInt(cursor) || 0;
    if (offset >= CONFIG.SEARCH_MAX_TOTAL) {
        return res.json({ results: [], hasMore: false, nextCursor: null });
    }

    const remaining = CONFIG.SEARCH_MAX_TOTAL - offset;
    const pageSize = Math.min(CONFIG.SEARCH_PAGE_SIZE, remaining);

    const cacheKey = `search_${sanitizedQuery.toLowerCase()}_p${offset}`;
    const cached = searchCache.get(cacheKey);
    if (cached) return res.json(cached);

    if (inFlightSearch.has(cacheKey)) {
        try {
            const r = await inFlightSearch.get(cacheKey);
            return res.json(r);
        } catch (err) {
            return res.status(500).json({ error: 'Failed to load more results' });
        }
    }

    const searchPromise = runYtDlpSearch(sanitizedQuery, pageSize, offset)
        .then(({ items }) => {
            const newCursor = offset + items.length;
            const hasMore = items.length === pageSize && newCursor < CONFIG.SEARCH_MAX_TOTAL;
            const response = {
                results: items,
                hasMore,
                nextCursor: hasMore ? newCursor : null
            };
            searchCache.set(cacheKey, response);
            return response;
        });

    inFlightSearch.set(cacheKey, searchPromise);
    try {
        const response = await searchPromise;
        res.json(response);
    } catch (err) {
        console.error('Search-more error:', err);
        res.status(500).json({ error: 'Failed to load more results' });
    } finally {
        inFlightSearch.delete(cacheKey);
    }
});

// ===== 2. VIDEO INFO =====
app.post('/api/info', async (req, res) => {
    let { url } = req.body;
    if (!url) return res.status(400).json({ error: 'URL target is missing.' });
    if (!isValidUrl(url)) return res.status(400).json({ error: 'Invalid or unsupported URL' });

    url = url.trim();
    const cacheKey = `info_${url}`;
    const cachedInfo = infoCache.get(cacheKey);
    if (cachedInfo) return res.json(cachedInfo);

    if (inFlightInfo.has(cacheKey)) {
        console.log('⏳ Deduped /api/info request for:', url);
        try {
            const result = await inFlightInfo.get(cacheKey);
            return res.json(result);
        } catch (err) {
            return res.status(500).json({ error: err.message });
        }
    }

    const infoPromise = new Promise((resolve, reject) => {
        const infoArgs = [
            '--config-locations', configPath,
            '--dump-json',
            '--no-playlist',
            '--no-warnings',
            '--no-check-certificates',
            '--socket-timeout', '10',
            '--retries', '1',
            '--extractor-retries', '1',
            '--geo-bypass',
            '--user-agent', BROWSER_UA
        ];

        const validCookies = getValidCookiesPath();
        if (validCookies) infoArgs.push('--cookies', validCookies);

        infoArgs.push(url);
        console.log('Info:', infoArgs.join(' '));

        const infoProcess = spawn(ytDlpBinary, infoArgs);
        let stdoutData = '';
        let stderrData = '';
        let finished = false;

        const timeout = setTimeout(() => {
            if (!finished) {
                finished = true;
                infoProcess.kill('SIGTERM');
                reject(new Error('Loading video info is taking too long. Please try again.'));
            }
        }, CONFIG.INFO_TIMEOUT);

        infoProcess.stdout.on('data', d => stdoutData += d.toString());
        infoProcess.stderr.on('data', d => stderrData += d.toString());

        infoProcess.on('close', (code) => {
            clearTimeout(timeout);
            if (finished) return;
            finished = true;

            if (code !== 0) {
                const errorLines = stderrData.split('\n').filter(l => l.toLowerCase().includes('error')).map(l => l.trim());
                const shortReason = errorLines[0] || stderrData.trim().split('\n').pop() || 'Unknown error';
                return reject(new Error(`Failed to fetch video info: ${shortReason}`));
            }

            try {
                const parsedData = JSON.parse(stdoutData);
                if (!parsedData.formats || parsedData.formats.length === 0) {
                    return reject(new Error('No formats available for this video'));
                }

                const videoByHeight = new Map();
                const audioFormats = [];
                const otherFormats = [];

                parsedData.formats.forEach(f => {
                    const hasVideo = f.vcodec && f.vcodec !== 'none';
                    const hasAudio = f.acodec && f.acodec !== 'none';
                    const protocol = (f.protocol || '').toLowerCase();
                    const ext = (f.ext || 'mp4').toLowerCase();
                    const isStoryboard = protocol.includes('mhtml') || ext === 'mhtml' || (f.format_note || '').toLowerCase().includes('storyboard');

                    if (isStoryboard) {
                        otherFormats.push(f);
                        return;
                    }

                    if (hasVideo) {
                        const height = f.height || 0;
                        if (!height) {
                            otherFormats.push(f);
                            return;
                        }
                        const score =
                            (f.vcodec && f.vcodec !== 'none' ? 1000 : 0) +
                            (f.tbr ? f.tbr * 10 : 0) +
                            (f.filesize || f.filesize_approx || 0);

                        const existing = videoByHeight.get(height);
                        if (!existing || score > existing._score) {
                            videoByHeight.set(height, { ...f, _score: score });
                        }
                    } else if (hasAudio) {
                        audioFormats.push(f);
                    } else {
                        otherFormats.push(f);
                    }
                });

                const videoFormats = Array.from(videoByHeight.entries())
                    .sort((a, b) => b[0] - a[0])
                    .map(([height, f]) => ({
                        formatId: `height:${height}`,
                        resolution: `${height}p`,
                        label: `${height}p (.${(f.ext || 'mp4').toLowerCase()})`,
                        displayType: `${height}p`,
                        displayFormat: 'Auto',
                        ext: 'mp4',
                        isAudio: false,
                        category: 'video',
                        bitrate: f.tbr || 0,
                        height
                    }));

                const audioByBucket = new Map();
                audioFormats.forEach(f => {
                    const abr = Math.round(f.abr || f.tbr || 0);
                    const bucket = abr > 200 ? 320 : abr > 150 ? 256 : abr > 100 ? 192 : abr > 80 ? 128 : abr || 0;
                    const key = bucket || f.format_id;
                    const existing = audioByBucket.get(key);
                    const score = (f.ext === 'm4a' || f.ext === 'mp3' ? 1000 : 0) + (abr || 0);
                    if (!existing || score > existing._score) {
                        audioByBucket.set(key, { ...f, _score: score, _bucket: bucket });
                    }
                });

                const audioOut = Array.from(audioByBucket.values())
                    .sort((a, b) => (b._bucket || 0) - (a._bucket || 0))
                    .map(f => {
                        const b = f._bucket;
                        return {
                            formatId: 'audio:best',
                            resolution: 'Audio',
                            label: b ? `MP3 - ${b}kbps` : 'MP3 Audio',
                            displayType: b ? `MP3 ${b}kbps` : 'MP3 Audio',
                            displayFormat: 'Auto',
                            ext: 'mp3',
                            isAudio: true,
                            category: 'audio',
                            bitrate: b || 0
                        };
                    });

                const otherOut = otherFormats.slice(0, 10).map(f => ({
                    formatId: f.format_id,
                    resolution: f.resolution || 'Other',
                    label: `${f.format_note || f.ext || 'Other'} (.${(f.ext || 'mp4').toLowerCase()})`,
                    displayType: `${f.format_note || f.resolution || 'Other'}`,
                    displayFormat: 'Auto',
                    ext: f.ext || 'mp4',
                    isAudio: false,
                    category: 'others',
                    bitrate: 0
                }));

                const formattedResponse = {
                    title: parsedData.title || 'Untitled',
                    thumbnail: parsedData.thumbnail || '',
                    duration: parsedData.duration_string || '00:00',
                    url: parsedData.webpage_url || url,
                    formats: [...videoFormats, ...audioOut, ...otherOut]
                };

                resolve(formattedResponse);
            } catch (parseErr) {
                reject(new Error('Failed to parse video information'));
            }
        });

        infoProcess.on('error', (err) => {
            clearTimeout(timeout);
            if (!finished) {
                finished = true;
                reject(new Error('Failed to start info fetch process: ' + err.message));
            }
        });
    });

    inFlightInfo.set(cacheKey, infoPromise);

    try {
        const result = await infoPromise;
        infoCache.set(cacheKey, result);
        res.json(result);
    } catch (err) {
        res.status(500).json({ error: err.message });
    } finally {
        inFlightInfo.delete(cacheKey);
    }
});

// ===== 3. DOWNLOAD =====
app.get('/api/download', async (req, res) => {
    let { url, formatId, title, isAudio } = req.query;
    if (!url) return res.status(400).json({ error: 'URL is required' });
    if (!isValidUrl(url)) return res.status(400).json({ error: 'Invalid or unsupported URL' });
    if (activeDownloads.size >= CONFIG.MAX_CONCURRENT_DOWNLOADS) {
        return res.status(429).json({ error: 'Server is busy, please try again later.' });
    }

    url = url.trim();
    const clientInfo = getClientInfo(req);
    const visitorId = await getOrCreateVisitor({
        device: clientInfo.device, ip: clientInfo.ip, city: clientInfo.city,
        district: clientInfo.district, country: clientInfo.country,
        browser: clientInfo.browser, os: clientInfo.os, userAgent: clientInfo.userAgent
    });

    const downloadId = crypto.createHash('md5').update(`${url}_${formatId}_${Date.now()}`).digest('hex');
    if (activeDownloads.has(downloadId)) {
        return res.status(429).json({ error: 'This video is already being downloaded' });
    }

    const cleanTitle = getSafeFilename(title || 'video');
    const brandedFilename = `${cleanTitle}_from_kevisaver_downloader`;
    const uniqueId = crypto.randomBytes(4).toString('hex');
    const ext = isAudio === 'true' ? 'mp3' : 'mp4';
    const tempFilePath = path.join(os.tmpdir(), `savetube_${uniqueId}_${Date.now()}.${ext}`);

    const videoTitle = title || 'Untitled Video';

    let downloadArgs = [];

    if (isAudio === 'true') {
        downloadArgs = [
            '--config-locations', configPath,
            '-f', 'bestaudio/best',
            '-x',
            '--audio-format', 'mp3',
            '--audio-quality', '0',
            '-o', tempFilePath,
            '--no-playlist',
            '--no-warnings',
            '--progress',
            '--newline',
            '--no-part',
            '--user-agent', BROWSER_UA,
            ...getSpeedArgs()
        ];
    } else {
        let formatSelection;

        if (!formatId || formatId === 'best') {
            formatSelection = 'bestvideo[height<=1080]+bestaudio/best[height<=1080]/best';
        } else if (formatId.startsWith('height:')) {
            const targetHeight = parseInt(formatId.split(':')[1], 10) || 1080;
            formatSelection =
                `bestvideo[height=${targetHeight}]+bestaudio/bestvideo[height<=${targetHeight}]+bestaudio/best[height<=${targetHeight}]/best`;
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
            '--newline',
            '--no-part',
            '--user-agent', BROWSER_UA,
            ...getFragmentArgs(false),
            ...getSpeedArgs()
        ];
    }

    const validCookies = getValidCookiesPath();
    if (validCookies) downloadArgs.push('--cookies', validCookies);

    downloadArgs.push(url);
    console.log('Download:', downloadArgs.join(' '));

    const dbDownloadId = await logDownload(
        visitorId,
        { title: videoTitle, url, format: ext, formatId, fileSize: 'Unknown', fileSizeBytes: 0, status: 'processing' },
        { format: ext, formatId, fileSize: 'Unknown', fileSizeBytes: 0 },
        clientInfo.device, clientInfo.location, clientInfo.ip
    );

    activeDownloads.set(downloadId, true);

    const downloadProcess = spawn(ytDlpBinary, downloadArgs);
    let isResponded = false;
    let stderrData = '';

    const timeout = setTimeout(() => {
        if (!isResponded) {
            isResponded = true;
            downloadProcess.kill('SIGTERM');
            activeDownloads.delete(downloadId);
            if (dbDownloadId) updateDownloadStatus(dbDownloadId, 'failed', 'Download timeout');
            if (!res.headersSent) res.status(504).json({ error: 'Download is taking too long.' });
        }
    }, CONFIG.DOWNLOAD_TIMEOUT);

    downloadProcess.stderr.on('data', d => {
        const out = d.toString();
        stderrData += out;
        if (out.includes('ERROR') || out.includes('error')) console.error('yt-dlp download stderr:', out.trim());
    });

    downloadProcess.on('close', (code) => {
        clearTimeout(timeout);
        activeDownloads.delete(downloadId);
        if (isResponded) return;
        isResponded = true;

        if (code !== 0) {
            if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
            if (dbDownloadId) updateDownloadStatus(dbDownloadId, 'failed', `Exit code ${code}`);
            if (!res.headersSent) {
                const errorLines = stderrData.split('\n').filter(l => l.toLowerCase().includes('error')).map(l => l.trim());
                res.status(500).json({ error: `Download failed: ${errorLines[0] || 'Unknown error'}` });
            }
            return;
        }

        if (!fs.existsSync(tempFilePath)) {
            if (dbDownloadId) updateDownloadStatus(dbDownloadId, 'failed', 'File not found');
            if (!res.headersSent) res.status(500).json({ error: 'Downloaded file not found' });
            return;
        }

        const stats = fs.statSync(tempFilePath);
        if (stats.size === 0) {
            fs.unlinkSync(tempFilePath);
            if (dbDownloadId) updateDownloadStatus(dbDownloadId, 'failed', 'File is empty');
            if (!res.headersSent) res.status(500).json({ error: 'Downloaded file is empty' });
            return;
        }

        if (dbDownloadId) updateDownloadStatus(dbDownloadId, 'completed', null);

        const fileName = `${brandedFilename}.${ext}`;
        const contentType = ext === 'mp4' ? 'video/mp4' : ext === 'mp3' ? 'audio/mpeg' : 'application/octet-stream';

        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Length', stats.size);
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Accept-Ranges', 'bytes');

        const fileStream = fs.createReadStream(tempFilePath);
        fileStream.on('end', () => { if (fs.existsSync(tempFilePath)) fs.unlink(tempFilePath, () => {}); });
        fileStream.on('error', () => {
            if (fs.existsSync(tempFilePath)) fs.unlink(tempFilePath, () => {});
            if (dbDownloadId) updateDownloadStatus(dbDownloadId, 'failed', 'Stream error');
            if (!res.headersSent) res.status(500).json({ error: 'Error streaming file' });
        });
        fileStream.pipe(res);
    });

    downloadProcess.on('error', (err) => {
        clearTimeout(timeout);
        activeDownloads.delete(downloadId);
        if (!isResponded) {
            isResponded = true;
            if (dbDownloadId) updateDownloadStatus(dbDownloadId, 'failed', 'Process error');
            if (!res.headersSent) res.status(500).json({ error: 'Download process failed to start' });
        }
    });
});

// ===== 4. SUGGESTIONS =====
app.get('/api/suggestions', async (req, res) => {
    const query = req.query.q;
    if (!query || query.trim() === "") return res.json([]);
    const cleanQuery = query.trim().toLowerCase().replace(/[^a-z0-9\s]/g, '');
    const cacheKey = `suggest_${cleanQuery}`;
    const cachedSuggestions = suggestCache.get(cacheKey);
    if (cachedSuggestions) return res.json(cachedSuggestions);

    const sources = [
        { url: `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=${encodeURIComponent(cleanQuery)}`, parse: d => d[1] || [] },
        { url: `https://clients1.google.com/complete/search?client=youtube&ds=yt&q=${encodeURIComponent(cleanQuery)}`, parse: d => d[1] || [] }
    ];

    let suggestions = [];
    for (const source of sources) {
        try {
            const controller = new AbortController();
            const tid = setTimeout(() => controller.abort(), 5000);
            const r = await fetch(source.url, {
                signal: controller.signal,
                headers: { 'User-Agent': BROWSER_UA }
            });
            clearTimeout(tid);
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const data = await r.json();
            suggestions = source.parse(data);
            if (suggestions && suggestions.length > 0) break;
        } catch (error) { continue; }
    }

    if (!suggestions || suggestions.length === 0) {
        const suffixes = [' tutorial', ' video', ' music', ' song', ' live', ' official', ' hd', ' 4k', ' remix', ' cover', ' reaction', ' review', ' trailer'];
        suggestions = suffixes.map(s => cleanQuery + s).slice(0, 6);
    }
    suggestCache.set(cacheKey, suggestions);
    res.json(suggestions);
});

// ===== 5. HEALTH =====
app.get('/api/health', async (req, res) => {
    try {
        const [dbStatus] = await db.pool.query('SELECT 1 as connected');
        const stats = await db.getDashboardStats();
        res.json({
            status: 'ok', timestamp: new Date().toISOString(),
            database: dbStatus.connected ? 'connected' : 'disconnected',
            activeDownloads: activeDownloads.size,
            configExists: fs.existsSync(configPath),
            aria2c: ARIA2C_AVAILABLE,
            cookies: !!getValidCookiesPath(),
            stats
        });
    } catch (error) {
        res.status(500).json({ status: 'error', database: 'disconnected', error: error.message });
    }
});

// ===== CONTACT & MESSAGES =====
app.post('/api/contact', async (req, res) => {
    try {
        const { fullName, email, subject, message } = req.body;
        if (!fullName || !email || !subject || !message) return res.status(400).json({ error: 'All fields are required' });
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(email)) return res.status(400).json({ error: 'Invalid email address' });
        const clientInfo = getClientInfo(req);
        const messageId = await db.saveMessage({
            fullName: fullName.trim(), email: email.trim(), subject, message: message.trim(),
            ip: clientInfo.ip, device: clientInfo.device, location: clientInfo.location
        });
        if (!messageId) return res.status(500).json({ error: 'Failed to save message' });
        res.json({ success: true, message: 'Message sent successfully!', id: messageId });
    } catch (error) { res.status(500).json({ error: 'Failed to send message' }); }
});

app.get('/api/admin/messages', async (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 20;
        const offset = parseInt(req.query.offset) || 0;
        const status = req.query.status || 'all';
        let messages, total;
        if (status === 'all') {
            messages = await db.getMessages(limit, offset);
            total = await db.getMessagesCount();
        } else {
            const [rows] = await db.pool.query('SELECT * FROM messages WHERE status = ? ORDER BY created_at DESC LIMIT ? OFFSET ?', [status, limit, offset]);
            const [countRows] = await db.pool.query('SELECT COUNT(*) as count FROM messages WHERE status = ?', [status]);
            messages = rows;
            total = countRows[0].count || 0;
        }
        const unreadCount = await db.getUnreadMessagesCount();
        res.json({ messages, total, unreadCount, limit, offset });
    } catch (error) { res.status(500).json({ error: 'Failed to get messages' }); }
});

app.get('/api/admin/messages/unread-count', async (req, res) => {
    try { res.json({ unreadCount: await db.getUnreadMessagesCount() }); }
    catch (error) { res.status(500).json({ error: 'Failed to get unread count' }); }
});

app.get('/api/admin/messages/:id', async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        if (isNaN(id) || id <= 0) return res.status(400).json({ error: 'Invalid message ID' });
        const message = await db.getMessageById(id);
        if (!message) return res.status(404).json({ error: 'Message not found' });
        if (message.status === 'unread') { await db.markMessageAsRead(id); message.status = 'read'; }
        res.json(message);
    } catch (error) { res.status(500).json({ error: 'Failed to get message' }); }
});

app.put('/api/admin/messages/:id/reply', async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        if (isNaN(id) || id <= 0) return res.status(400).json({ error: 'Invalid message ID' });
        await db.markMessageAsReplied(id);
        res.json({ success: true });
    } catch (error) { res.status(500).json({ error: 'Failed to update message' }); }
});

app.delete('/api/admin/messages/:id', async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        if (isNaN(id) || id <= 0) return res.status(400).json({ error: 'Invalid message ID' });
        await db.deleteMessage(id);
        res.json({ success: true });
    } catch (error) { res.status(500).json({ error: 'Failed to delete message' }); }
});

// ===== ADMIN STATS =====
app.get('/api/admin/stats', async (req, res) => {
    try {
        const stats = await db.getDashboardStats();
        const recentDownloads = await db.getRecentDownloads(10);
        const recentVisitors = await db.getRecentVisitors(10);
        const platformStats = await db.getPlatformStats();
        const topVideos = await db.getTopVideos(5);
        const recentActivity = await db.getRecentActivity(20);
        const dailyStats = await db.getDailyStats(30);
        res.json({
            stats: stats || {}, recentDownloads: recentDownloads || [],
            recentVisitors: recentVisitors || [], platformStats: platformStats || [],
            topVideos: topVideos || [], recentActivity: recentActivity || [],
            dailyStats: dailyStats || []
        });
    } catch (error) { res.status(500).json({ error: 'Failed to get stats', message: error.message }); }
});

process.on('SIGTERM', () => { cleanupTempFiles(); db.pool.end(); process.exit(0); });
process.on('SIGINT', () => { cleanupTempFiles(); db.pool.end(); process.exit(0); });

async function startServer() {
    const connected = await db.testConnection();
    const cookiesPath = getValidCookiesPath();
    app.listen(PORT, () => {
        console.log(`KeviSaver running on port ${PORT}`);
        console.log(`📊 Database: ${connected ? 'Connected ✅' : 'Not connected ❌'}`);
        console.log(`⚡ aria2c: ${ARIA2C_AVAILABLE ? 'AVAILABLE (16 conn, 8 fragments)' : 'NOT FOUND'}`);
        console.log(`🍪 Cookies: ${cookiesPath ? 'LOADED (' + cookiesPath + ')' : 'NOT FOUND'}`);
        console.log(`🔍 Search page: ${CONFIG.SEARCH_PAGE_SIZE}, max: ${CONFIG.SEARCH_MAX_TOTAL}`);
        console.log(`⏱️ Timeouts: info=${CONFIG.INFO_TIMEOUT / 1000}s, search=${CONFIG.SEARCH_TIMEOUT / 1000}s`);
    });
}

startServer();