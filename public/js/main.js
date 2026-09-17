document.addEventListener('DOMContentLoaded', () => {
    console.log('🔥 DOMContentLoaded fired!');
    
    const form = document.getElementById('downloader-form');
    const urlInput = document.getElementById('video-url');
    const errorBox = document.getElementById('error-message');
    const loadingSpinner = document.getElementById('loading-spinner');
    const downloadView = document.getElementById('download-view');
    const searchResultsView = document.getElementById('search-results-view');
    const searchResultsGrid = document.getElementById('search-results-grid');
    
    const metaThumb = document.getElementById('meta-thumb');
    const metaTitle = document.getElementById('meta-title');
    const metaDuration = document.getElementById('meta-duration');
    const formatTableBody = document.getElementById('format-table-body');
    const themeToggle = document.getElementById('theme-toggle');

    console.log('📋 Elements found:', {
        form: !!form,
        urlInput: !!urlInput,
        errorBox: !!errorBox,
        loadingSpinner: !!loadingSpinner,
        downloadView: !!downloadView,
        searchResultsView: !!searchResultsView,
        searchResultsGrid: !!searchResultsGrid,
        metaThumb: !!metaThumb,
        metaTitle: !!metaTitle,
        metaDuration: !!metaDuration,
        formatTableBody: !!formatTableBody,
        themeToggle: !!themeToggle
    });

    // FRONTEND CACHE POOLS
    const localSearchCache = new Map();
    const localInfoCache = new Map();

    // DYNAMIC SUGGESTION BOX INJECTION
    let suggestionsBox = document.getElementById('suggestionsBox');
    if (!suggestionsBox && urlInput) {
        console.log('📦 Creating suggestions box...');
        suggestionsBox = document.createElement('div');
        suggestionsBox.id = 'suggestionsBox';
        suggestionsBox.className = 'suggestions-dropdown';
        if (urlInput.parentNode) {
            urlInput.parentNode.style.position = 'relative';
            urlInput.parentNode.appendChild(suggestionsBox);
        }
        console.log('✅ Suggestions box created');
    }

    let debounceTimer;

    // Theme Toggle
    if (themeToggle) {
        themeToggle.addEventListener('click', () => {
            console.log('🎨 Theme toggle clicked');
            const currentTheme = document.documentElement.getAttribute('data-theme');
            document.documentElement.setAttribute('data-theme', currentTheme === 'dark' ? 'light' : 'dark');
        });
    }

    // Suggestions
    if (urlInput && suggestionsBox) {
        urlInput.addEventListener('input', () => {
            clearTimeout(debounceTimer);
            const query = urlInput.value.trim();

            if (query.length < 2) {
                suggestionsBox.innerHTML = '';
                suggestionsBox.classList.remove('active');
                return;
            }

            debounceTimer = setTimeout(async () => {
                try {
                    const response = await fetch(`/api/suggestions?q=${encodeURIComponent(query)}`);
                    if (!response.ok) return;
                    const suggestions = await response.json();
                    
                    suggestionsBox.innerHTML = '';
                    if (suggestions.length === 0) {
                        suggestionsBox.classList.remove('active');
                        return;
                    }

                    suggestionsBox.classList.add('active');
                    suggestions.forEach(keyword => {
                        const row = document.createElement('div');
                        row.classList.add('suggestion-item');
                        row.textContent = keyword;
                        
                        row.addEventListener('click', () => {
                            urlInput.value = keyword;
                            suggestionsBox.innerHTML = '';
                            suggestionsBox.classList.remove('active');
                            handleFormSubmit(keyword);
                        });
                        suggestionsBox.appendChild(row);
                    });
                } catch (err) {
                    console.error('Autocomplete retrieval failure:', err);
                    suggestionsBox.classList.remove('active');
                }
            }, 250);
        });

        document.addEventListener('click', (e) => {
            if (e.target !== urlInput && e.target !== suggestionsBox) {
                suggestionsBox.innerHTML = '';
                suggestionsBox.classList.remove('active');
            }
        });
    }

   // ===== HANDLE FORM SUBMIT WITH NETWORK MONITORING =====
// ===== HANDLE FORM SUBMIT WITH NETWORK MONITORING =====
async function handleFormSubmit(query) {
    console.log('🔍 handleFormSubmit called with:', query);
    
    // Check network first
    checkNetworkStatus();
    
    if (!networkState.isOnline) {
        showNetworkStatus('offline', '📡 No Internet Connection', 
            'Please check your internet connection and try again.', 
            false);
        hideLoading();
        return;
    }
    
    const targetQuery = query || urlInput.value.trim();
    console.log('📝 Target query:', targetQuery);
    
    if (!targetQuery) {
        showError('Please enter a URL or search keywords.');
        return;
    }

    if (suggestionsBox) {
        suggestionsBox.innerHTML = '';
        suggestionsBox.classList.remove('active');
    }
    
    hideError();
    
    // Show network-aware loading (but NO timeout)
    if (networkState.isSlow) {
        showNetworkStatus('slow', '🐢 Slow Connection', 
            'Your internet is slow. This may take a while.', 
            true);
        showNetworkLoading('🔍 Searching...', 'Your connection is slow, please wait...');
    } else {
        showNetworkLoading('🔍 Searching...', 'Fetching results from the server...');
    }
    
    downloadView.classList.add('hidden');
    searchResultsView.classList.add('hidden');

    const cacheKey = targetQuery.toLowerCase();
    if (localSearchCache.has(cacheKey)) {
        console.log('📦 Using cached data for:', cacheKey);
        hideNetworkLoading();
        const cachedData = localSearchCache.get(cacheKey);
        if (cachedData.isDirectLink) {
            await fetchVideoFormats(cachedData.url);
        } else {
            renderSearchResults(cachedData.results);
            hideLoading();
        }
        return;
    }

    console.log('🌐 Fetching from server...');
    const startTime = Date.now();
    
    try {
        // NO timeout - let it finish naturally
        const response = await fetchWithNetworkCheck('/api/search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: targetQuery })
        });
        
        const data = await response.json();
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        console.log(`📥 Server response (${elapsed}s):`, data);

        if (!response.ok) {
            throw new Error(data.error || 'Processing error.');
        }

        localSearchCache.set(cacheKey, data);
        hideNetworkLoading();

        if (data.isDirectLink) {
            await fetchVideoFormats(data.url);
        } else {
            renderSearchResults(data.results);
            hideLoading();
        }
        
        // Show success if it was slow
        if (networkState.isSlow && parseFloat(elapsed) > 5) {
            showNetworkStatus('success', '✅ Search Complete', 
                `Results loaded in ${elapsed}s.`, 
                true);
        }
        
    } catch (err) {
        console.error('❌ Search error:', err);
        hideNetworkLoading();
        
        // Only show offline error - NOT timeout error
        if (err.message.includes('No internet') || !navigator.onLine) {
            showNetworkStatus('offline', '📡 No Internet Connection', 
                'Please check your internet connection and try again.', 
                false);
            showError('No internet connection. Please check your network.');
        } else {
            // Show the actual error (not timeout)
            showError(err.message);
        }
        hideLoading();
    }
}

    // ===== FORM SUBMIT EVENT =====
    if (form) {
        console.log('✅ Adding submit event listener to form');
        form.addEventListener('submit', async (e) => {
            console.log('📝 Form submit event triggered!');
            e.preventDefault();
            e.stopPropagation();
            
            const targetQuery = urlInput.value.trim();
            await handleFormSubmit(targetQuery);
        });
    } else {
        console.error('❌ Form not found!');
    }

    // ===== HANDLE ENTER KEY ON INPUT =====
    if (urlInput) {
        console.log('✅ Adding keydown event listener to input');
        urlInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                console.log('⌨️ Enter key pressed!');
                e.preventDefault();
                e.stopPropagation();
                const targetQuery = urlInput.value.trim();
                if (targetQuery) {
                    handleFormSubmit(targetQuery);
                }
            }
        });
    }

    function renderSearchResults(results) {
        console.log('🎨 Rendering search results:', results.length);
        searchResultsGrid.innerHTML = '';
        if (results.length === 0) {
            showError("No matches found for that query.");
            return;
        }

        results.forEach(video => {
            const card = document.createElement('div');
            card.className = 'video-square-card';
            const channelAvatarUrl = video.channelAvatar || `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(video.author || 'Video')}`;

            card.innerHTML = `
                <div class="card-thumb-wrap">
                    <img src="${video.thumbnail}" alt="Video Thumbnail" class="card-video-img" loading="lazy">
                    <span class="card-duration-badge">${video.duration || '00:00'}</span>
                </div>
                <div class="card-body-content">
                    <img src="${channelAvatarUrl}" alt="Creator Profile" class="card-channel-img">
                    <div class="card-text-details">
                        <h4 class="card-video-title" title="${video.title}">${video.title}</h4>
                        <p class="card-video-author">${video.author || 'Verified Creator'}</p>
                    </div>
                </div>
                <button class="btn-card-action" type="button">Download Video</button>
            `;

            card.querySelector('.btn-card-action').addEventListener('click', (e) => {
                e.stopPropagation(); 
                initiateFormatFetch(video.url);
            });
            card.addEventListener('click', () => {
                initiateFormatFetch(video.url);
            });

            searchResultsGrid.appendChild(card);
        });
        searchResultsView.classList.remove('hidden');
        console.log('✅ Search results rendered');
    }

    function initiateFormatFetch(url) {
        console.log('🔗 Initiate format fetch for:', url);
        showLoading();
        searchResultsView.classList.add('hidden');
        fetchVideoFormats(url);
    }

// ===== FETCH VIDEO FORMATS WITH NETWORK MONITORING =====
// ===== FETCH VIDEO FORMATS WITH NETWORK MONITORING =====
async function fetchVideoFormats(url) {
    console.log('📹 Fetching video formats for:', url);
    const targetUrl = url.trim();
    
    checkNetworkStatus();
    
    if (!networkState.isOnline) {
        showNetworkStatus('offline', '📡 No Internet Connection', 
            'Cannot fetch video formats while offline.', 
            false);
        return;
    }

    if (localInfoCache.has(targetUrl)) {
        console.log('📦 Using cached info for:', targetUrl);
        renderVideoMetadata(localInfoCache.get(targetUrl));
        hideLoading();
        return;
    }

    showLoading(); // Your existing spinner

    try {
        const response = await fetchWithNetworkCheck('/api/info', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: targetUrl })
        });
        
        const data = await response.json();
        console.log('📥 Info response:', data);
        hideLoading();
        
        if (!response.ok) throw new Error(data.error);

        localInfoCache.set(targetUrl, data);
        renderVideoMetadata(data);
        
    } catch (err) {
        console.error('❌ Fetch formats error:', err);
        hideLoading();
        
        if (err.message.includes('No internet') || !navigator.onLine) {
            showNetworkStatus('offline', '📡 No Internet Connection', 
                'Please check your connection and try again.', 
                false);
            showError('No internet connection.');
        } else {
            showError(err.message);
        }
    } finally {
        hideLoading();
    }
}
    function renderVideoMetadata(data) {
        console.log('🎬 Rendering video metadata:', data.title);
        metaThumb.src = data.thumbnail || 'https://via.placeholder.com/240x135?text=No+Image';
        metaThumb.alt = data.title;
        metaTitle.textContent = data.title;
        metaDuration.textContent = data.duration;
        
        let formatTabWrapper = document.getElementById('format-tab-type-switcher');
        if (!formatTabWrapper) {
            formatTabWrapper = document.createElement('div');
            formatTabWrapper.id = 'format-tab-type-switcher';
            formatTabWrapper.className = 'format-tab-container';
            formatTableBody.parentNode.insertBefore(formatTabWrapper, formatTableBody);
        }

        formatTabWrapper.innerHTML = `
            <button type="button" class="tab-toggle-btn active" id="tab-show-video">📺 Video Formats (MP4)</button>
            <button type="button" class="tab-toggle-btn" id="tab-show-audio">🎵 Audio Formats (MP3)</button>
        `;

        const videoBtn = document.getElementById('tab-show-video');
        const audioBtn = document.getElementById('tab-show-audio');

        const filterAndRenderTable = (showAudioType) => {
            formatTableBody.innerHTML = '';
            const filtered = data.formats.filter(f => f.isAudio === showAudioType);

            if (filtered.length === 0) {
                formatTableBody.innerHTML = `<tr><td colspan="3" style="text-align:center; padding: 20px;">No compatible streams detected for this category.</td></tr>`;
                return;
            }

            filtered.forEach(format => {
                const row = document.createElement('tr');
                row.innerHTML = `
                    <td><span class="badge">${format.isAudio ? '🎵 AUDIO' : '📺 VIDEO'}</span> <strong>${format.ext.toUpperCase()}</strong> - ${format.resolution}</td>
                    <td>${format.filesize}</td>
                    <td><button class="btn-download" data-id="${format.formatId}" data-audio="${format.isAudio}" data-title="${encodeURIComponent(data.title)}" data-url="${encodeURIComponent(data.url)}" data-ext="${format.ext}">Download</button></td>
                `;
                formatTableBody.appendChild(row);
            });

            document.querySelectorAll('.btn-download').forEach(button => {
                button.addEventListener('click', (e) => {
                    handleStreamedDownload(e.target);
                });
            });
        };

        videoBtn.addEventListener('click', () => {
            videoBtn.classList.add('active');
            audioBtn.classList.remove('active');
            filterAndRenderTable(false);
        });

        audioBtn.addEventListener('click', () => {
            audioBtn.classList.add('active');
            videoBtn.classList.remove('active');
            filterAndRenderTable(true);
        });

        filterAndRenderTable(false);
        downloadView.classList.remove('hidden');
        console.log('✅ Video metadata rendered');
    }
// ===== SIMPLE DOWNLOAD WITH SWEETALERT - BROWSER NATIVE DOWNLOAD =====
// ===== SIMPLE DOWNLOAD WITH SWEETALERT - AUTO DOWNLOAD TO DOWNLOADS FOLDER =====
// ===== DOWNLOAD WITH NETWORK MONITORING =====
// ===== DOWNLOAD WITH NETWORK MONITORING =====
async function handleStreamedDownload(buttonElement) {
    const targetUrl = decodeURIComponent(buttonElement.getAttribute('data-url'));
    const formatId = buttonElement.getAttribute('data-id');
    const fileTitle = decodeURIComponent(buttonElement.getAttribute('data-title'));
    const isAudio = buttonElement.getAttribute('data-audio');
    const fileExtension = buttonElement.getAttribute('data-ext') || 'mp4';

    console.log('⬇️ Starting download:', { targetUrl, formatId, fileTitle, isAudio });

    // Check network first
    checkNetworkStatus();
    
    if (!networkState.isOnline) {
        showNetworkStatus('offline', '📡 No Internet Connection', 
            'Cannot download while offline. Please check your connection.', 
            false);
        return;
    }

    // Show slow connection warning
    if (networkState.isSlow) {
        showNetworkStatus('slow', '🐢 Slow Connection', 
            'Download may take longer due to slow internet.', 
            true);
    }

    // Show loading
    Swal.fire({
        title: '⏳ Preparing Your Download',
        text: networkState.isSlow ? 
            'Your connection is slow. Processing may take longer...' : 
            'Server is processing your video...',
        allowOutsideClick: false,
        showConfirmButton: false,
        willOpen: () => {
            Swal.showLoading();
        }
    });

    try {
        const queryPath = `/api/download?url=${encodeURIComponent(targetUrl)}&formatId=${formatId}&title=${encodeURIComponent(fileTitle)}&isAudio=${isAudio}`;
        
        Swal.close();
        
        Swal.fire({
            icon: 'success',
            title: '📥 Download Starting!',
            text: `"${fileTitle}" is being downloaded...`,
            timer: 2500,
            timerProgressBar: true,
            showConfirmButton: false
        });

        // Create hidden iframe for download
        const iframe = document.createElement('iframe');
        iframe.style.display = 'none';
        iframe.style.width = '0';
        iframe.style.height = '0';
        iframe.style.border = 'none';
        iframe.src = queryPath;
        document.body.appendChild(iframe);

        setTimeout(() => {
            if (document.body.contains(iframe)) {
                document.body.removeChild(iframe);
            }
        }, 5000);

        setTimeout(() => {
            Swal.close();
            Swal.fire({
                icon: 'success',
                title: '✅ Download Started!',
                text: `Check your Downloads folder for "${fileTitle}"`,
                timer: 3500,
                timerProgressBar: true,
                showConfirmButton: false,
                toast: true,
                position: 'top-end'
            });
        }, 2500);

    } catch (error) {
        console.error('❌ Download error:', error);
        Swal.close();
        
        // Only show offline error - NOT timeout
        if (!navigator.onLine) {
            showNetworkStatus('offline', '📡 No Internet Connection', 
                'Cannot download while offline.', 
                false);
        }
        
        Swal.fire({
            icon: 'error',
            title: 'Download Failed ❌',
            text: error.message || 'Something went wrong during the download.',
            confirmButtonColor: '#ef4444',
            confirmButtonText: 'Try Again'
        });
        showError(error.message);
    }
}
// ============================================
// NETWORK DETECTION & MONITORING
// ============================================

// Network state
const networkState = {
    isOnline: navigator.onLine,
    isSlow: false,
    lastCheck: null,
    connectionType: 'unknown',
    effectiveType: 'unknown',
    downlink: 0,
    rtt: 0,
    statusDismissed: false,
    activeRequest: null,
    loadingTimer: null,
    loadingStartTime: null,
    loadingInterval: null
};

// ============================================
// CHECK NETWORK STATUS
// ============================================

function checkNetworkStatus() {
    // Check basic online status
    networkState.isOnline = navigator.onLine;
    
    // Check Connection API (if available)
    if ('connection' in navigator) {
        const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        if (conn) {
            networkState.connectionType = conn.type || 'unknown';
            networkState.effectiveType = conn.effectiveType || 'unknown';
            networkState.downlink = conn.downlink || 0;
            networkState.rtt = conn.rtt || 0;
            
            // Determine if connection is slow
            // effectiveType: 'slow-2g', '2g', '3g', '4g'
            // downlink: < 1 Mbps is slow
            // rtt: > 300ms is slow
            networkState.isSlow = 
                networkState.effectiveType === 'slow-2g' ||
                networkState.effectiveType === '2g' ||
                (networkState.downlink > 0 && networkState.downlink < 1) ||
                (networkState.rtt > 0 && networkState.rtt > 300);
        }
    }
    
    return networkState;
}

// ============================================
// SHOW NETWORK STATUS NOTIFICATION
// ============================================

function showNetworkStatus(type, title, message, autoHide = true) {
    const statusEl = document.getElementById('network-status');
    const iconEl = document.getElementById('network-status-icon');
    const titleEl = document.getElementById('network-status-title');
    const messageEl = document.getElementById('network-status-message');
    
    if (!statusEl) return;
    
    // Set content
    titleEl.textContent = title;
    messageEl.textContent = message;
    
    // Set icon based on type
    const icons = {
        'warning': '⚠️',
        'error': '❌',
        'success': '✅',
        'info': 'ℹ️',
        'slow': '🐢',
        'offline': '📡'
    };
    iconEl.textContent = icons[type] || 'ℹ️';
    
    // Set class
    statusEl.className = `network-status ${type}`;
    statusEl.classList.remove('hidden');
    
    // Auto-hide after delay
    if (autoHide) {
        setTimeout(() => {
            dismissNetworkStatus();
        }, 5000);
    }
}

function dismissNetworkStatus() {
    const statusEl = document.getElementById('network-status');
    if (statusEl) {
        statusEl.classList.add('hidden');
    }
    networkState.statusDismissed = true;
}

// ============================================
// SHOW LOADING OVERLAY
// ============================================
// ============================================
// LOADING OVERLAY - DISABLED
// ============================================

function showNetworkLoading(title = 'Loading...', message = 'Please wait...') {
    // Disabled - no loading overlay
    return;
}

function hideNetworkLoading() {
    // Disabled - no loading overlay
    return;
}

function updateNetworkLoading(title, message) {
    // Disabled - no loading overlay
    return;
}



// ============================================
// NETWORK EVENT LISTENERS
// ============================================

// Online/Offline events
window.addEventListener('online', () => {
    networkState.isOnline = true;
    networkState.statusDismissed = false;
    showNetworkStatus('success', '✅ Back Online', 'Your internet connection has been restored.', true);
});

window.addEventListener('offline', () => {
    networkState.isOnline = false;
    networkState.statusDismissed = false;
    showNetworkStatus('offline', '📡 No Internet Connection', 'Please check your internet connection and try again.', false);
    
    // Hide loading overlay if showing
    hideNetworkLoading();
});

// Connection change events
if ('connection' in navigator) {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (conn) {
        conn.addEventListener('change', () => {
            checkNetworkStatus();
            
            if (networkState.isSlow) {
                showNetworkStatus('slow', '🐢 Slow Connection Detected', 
                    `Your connection is slow (${networkState.effectiveType}, ${networkState.downlink} Mbps). Search may take longer.`, 
                    true);
            }
        });
    }
}

// ============================================
// FETCH WITH NETWORK MONITORING
// ============================================

// ============================================
// FETCH WITH NETWORK MONITORING (NO TIMEOUT)
// ============================================

async function fetchWithNetworkCheck(url, options = {}) {
    // Check network first
    if (!navigator.onLine) {
        throw new Error('No internet connection. Please check your network and try again.');
    }
    
    // NO TIMEOUT - Let the request finish naturally
    // Just fetch normally
    const response = await fetch(url, options);
    return response;
}

// ============================================
// MONITOR SLOW CONNECTION DURING SEARCH
// ============================================

function startSlowConnectionMonitor() {
    if (!networkState.isSlow) return;
    
    // Show notification about slow connection
    if (!networkState.statusDismissed) {
        showNetworkStatus('slow', '🐢 Slow Connection', 
            'Your internet is slow. Search results may take longer than usual.', 
            true);
    }
}

// ============================================
// INITIALIZE NETWORK MONITORING
// ============================================

function initNetworkMonitoring() {
    console.log('🌐 Initializing network monitoring...');
    
    // Initial check
    checkNetworkStatus();
    console.log('📡 Network status:', {
        online: networkState.isOnline,
        slow: networkState.isSlow,
        effectiveType: networkState.effectiveType,
        downlink: networkState.downlink,
        rtt: networkState.rtt
    });
    
    // Show initial slow connection warning if detected
    if (networkState.isSlow && networkState.isOnline) {
        setTimeout(() => {
            showNetworkStatus('slow', '🐢 Slow Connection Detected', 
                `Your connection appears to be slow (${networkState.effectiveType || 'unknown'}). Downloads may take longer.`, 
                true);
        }, 2000);
    }
    
    // Show offline warning if offline
    if (!networkState.isOnline) {
        showNetworkStatus('offline', '📡 No Internet Connection', 
            'You appear to be offline. Please check your connection.', 
            false);
    }
}

// ============================================
// WRAP SEARCH WITH NETWORK MONITORING
// ============================================

// Override the handleFormSubmit to include network monitoring
const originalHandleFormSubmit = handleFormSubmit;

// ===== HANDLE FORM SUBMIT WITH NETWORK MONITORING =====
async function handleFormSubmit(query) {
    console.log('🔍 handleFormSubmit called with:', query);
    
    // Check network first
    checkNetworkStatus();
    
    if (!networkState.isOnline) {
        showNetworkStatus('offline', '📡 No Internet Connection', 
            'Please check your internet connection and try again.', 
            false);
        hideLoading();
        return;
    }
    
    const targetQuery = query || urlInput.value.trim();
    console.log('📝 Target query:', targetQuery);
    
    if (!targetQuery) {
        showError('Please enter a URL or search keywords.');
        return;
    }

    if (suggestionsBox) {
        suggestionsBox.innerHTML = '';
        suggestionsBox.classList.remove('active');
    }
    
    hideError();
    
    // Show slow connection warning if detected (but no loading overlay)
    if (networkState.isSlow) {
        showNetworkStatus('slow', '🐢 Slow Connection', 
            'Your internet is slow. This may take a while.', 
            true);
    }
    
    showLoading(); // Your existing spinner
    downloadView.classList.add('hidden');
    searchResultsView.classList.add('hidden');

    const cacheKey = targetQuery.toLowerCase();
    if (localSearchCache.has(cacheKey)) {
        console.log('📦 Using cached data for:', cacheKey);
        hideLoading();
        const cachedData = localSearchCache.get(cacheKey);
        if (cachedData.isDirectLink) {
            await fetchVideoFormats(cachedData.url);
        } else {
            renderSearchResults(cachedData.results);
            hideLoading();
        }
        return;
    }

    console.log('🌐 Fetching from server...');
    const startTime = Date.now();
    
    try {
        const response = await fetchWithNetworkCheck('/api/search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: targetQuery })
        });
        
        const data = await response.json();
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        console.log(`📥 Server response (${elapsed}s):`, data);

        if (!response.ok) {
            throw new Error(data.error || 'Processing error.');
        }

        localSearchCache.set(cacheKey, data);
        hideLoading();

        if (data.isDirectLink) {
            await fetchVideoFormats(data.url);
        } else {
            renderSearchResults(data.results);
            hideLoading();
        }
        
        if (networkState.isSlow && parseFloat(elapsed) > 5) {
            showNetworkStatus('success', '✅ Search Complete', 
                `Results loaded in ${elapsed}s.`, 
                true);
        }
        
    } catch (err) {
        console.error('❌ Search error:', err);
        hideLoading();
        
        if (err.message.includes('No internet') || !navigator.onLine) {
            showNetworkStatus('offline', '📡 No Internet Connection', 
                'Please check your internet connection and try again.', 
                false);
            showError('No internet connection. Please check your network.');
        } else {
            showError(err.message);
        }
    }
}

// Replace the original function
if (typeof handleFormSubmit === 'function') {
    window.handleFormSubmit = handleFormSubmitWithNetwork;
}

// ============================================
// INIT ON DOM READY
// ============================================

document.addEventListener('DOMContentLoaded', () => {
    initNetworkMonitoring();
});
    function showError(msg) { 
        console.log('⚠️ Error:', msg);
        errorBox.textContent = msg; 
        errorBox.classList.remove('hidden');
        setTimeout(() => hideError(), 8000);
    }
    
    function hideError() { 
        errorBox.classList.add('hidden'); 
    }
    
    function showLoading() { 
        console.log('⏳ Loading started');
        loadingSpinner.classList.remove('hidden'); 
    }
    
    function hideLoading() { 
        console.log('✅ Loading finished');
        loadingSpinner.classList.add('hidden'); 
    }

    console.log('✅ All event listeners set up!');
    console.log('🔍 Try typing in the search box and pressing Enter');
});