// ============================================
// GLOBAL NETWORK STATE
// ============================================
const networkState = {
    isOnline: navigator.onLine, isSlow: false, lastCheck: null,
    connectionType: 'unknown', effectiveType: 'unknown',
    downlink: 0, rtt: 0, statusDismissed: false
};

function checkNetworkStatus() {
    networkState.isOnline = navigator.onLine;
    if ('connection' in navigator) {
        const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        if (conn) {
            networkState.connectionType = conn.type || 'unknown';
            networkState.effectiveType = conn.effectiveType || 'unknown';
            networkState.downlink = conn.downlink || 0;
            networkState.rtt = conn.rtt || 0;
            networkState.isSlow =
                networkState.effectiveType === 'slow-2g' ||
                networkState.effectiveType === '2g' ||
                (networkState.downlink > 0 && networkState.downlink < 1) ||
                (networkState.rtt > 0 && networkState.rtt > 300);
        }
    }
    return networkState;
}

function showNetworkStatus(type, title, message, autoHide = true) {
    const statusEl = document.getElementById('network-status');
    const iconEl = document.getElementById('network-status-icon');
    const titleEl = document.getElementById('network-status-title');
    const messageEl = document.getElementById('network-status-message');
    if (!statusEl) return;
    titleEl.textContent = title;
    messageEl.textContent = message;
    const icons = { warning: '⚠️', error: '❌', success: '✅', info: 'ℹ️', slow: '🐢', offline: '📡' };
    iconEl.textContent = icons[type] || 'ℹ️';
    statusEl.className = `network-status ${type}`;
    statusEl.classList.remove('hidden');
    if (autoHide) setTimeout(() => dismissNetworkStatus(), 5000);
}

function dismissNetworkStatus() {
    const statusEl = document.getElementById('network-status');
    if (statusEl) statusEl.classList.add('hidden');
    networkState.statusDismissed = true;
}

async function fetchWithNetworkCheck(url, options = {}) {
    if (!navigator.onLine) throw new Error('No internet connection. Please check your network and try again.');
    return await fetch(url, options);
}

window.addEventListener('online', () => {
    networkState.isOnline = true;
    showNetworkStatus('success', '✅ Back Online', 'Your internet connection has been restored.', true);
});
window.addEventListener('offline', () => {
    networkState.isOnline = false;
    showNetworkStatus('offline', '📡 No Internet Connection', 'Please check your internet connection and try again.', false);
});

if ('connection' in navigator) {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (conn) {
        conn.addEventListener('change', () => {
            checkNetworkStatus();
            if (networkState.isSlow) {
                showNetworkStatus('slow', '🐢 Slow Connection Detected',
                    `Your connection is slow (${networkState.effectiveType}, ${networkState.downlink} Mbps).`, true);
            }
        });
    }
}

function initNetworkMonitoring() {
    checkNetworkStatus();
    if (networkState.isSlow && networkState.isOnline) {
        setTimeout(() => showNetworkStatus('slow', '🐢 Slow Connection Detected',
            `Your connection appears to be slow. Downloads may take longer.`, true), 2000);
    }
    if (!networkState.isOnline) {
        showNetworkStatus('offline', '📡 No Internet Connection', 'You appear to be offline.', false);
    }
}

// ============================================
// MAIN APP
// ============================================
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

    const localSearchCache = new Map();
    const localInfoCache = new Map();

    // In-flight lock + dedup for /api/info
    let infoLoadingLock = false;
    const inflightInfoRequests = new Map();

    const searchState = {
        query: null,
        cursor: null,
        hasMore: false,
        loading: false,
        maxTotal: 60,
        seenIds: new Set()
    };

    let scrollSentinel = null;
    let loadMoreIndicator = null;

    function ensureScrollUI() {
        if (scrollSentinel) return;
        scrollSentinel = document.createElement('div');
        scrollSentinel.id = 'scroll-sentinel';
        scrollSentinel.style.cssText = 'height: 20px; width: 100%;';

        loadMoreIndicator = document.createElement('div');
        loadMoreIndicator.id = 'load-more-indicator';
        loadMoreIndicator.style.cssText = 'text-align: center; padding: 24px 0; display: none;';
        loadMoreIndicator.innerHTML = `
            <div style="display: inline-flex; align-items: center; gap: 10px; color: #a1a1aa; font-size: 0.9rem;">
                <div style="width: 18px; height: 18px; border: 2px solid #3f3f46; border-top-color: #ef4444; border-radius: 50%; animation: spin 0.8s linear infinite;"></div>
                <span>Loading more results...</span>
            </div>
        `;

        const gridParent = searchResultsGrid.parentNode;
        gridParent.appendChild(loadMoreIndicator);
        gridParent.appendChild(scrollSentinel);
    }

    function showLoadMore(show) {
        if (loadMoreIndicator) loadMoreIndicator.style.display = show ? 'block' : 'none';
    }

    function setupInfiniteScroll() {
        ensureScrollUI();
        const observer = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting && searchState.hasMore && !searchState.loading && searchState.query && searchState.cursor != null) {
                    loadMoreResults();
                }
            });
        }, { rootMargin: '300px' });
        observer.observe(scrollSentinel);
    }

    async function loadMoreResults() {
        if (searchState.loading || !searchState.hasMore || !searchState.query || searchState.cursor == null) return;
        searchState.loading = true;
        showLoadMore(true);

        try {
            const response = await fetch('/api/search-more', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ query: searchState.query, cursor: searchState.cursor })
            });
            const data = await response.json();

            if (data.results && data.results.length > 0) {
                appendSearchResults(data.results);
            }
            searchState.cursor = data.nextCursor;
            searchState.hasMore = !!data.hasMore;

            if (!searchState.hasMore) {
                showLoadMore(false);
                if (!document.getElementById('end-of-results')) {
                    const endNote = document.createElement('div');
                    endNote.id = 'end-of-results';
                    endNote.style.cssText = 'text-align: center; padding: 24px 0; color: #71717a; font-size: 0.85rem;';
                    endNote.textContent = `— You've reached the end (${searchState.seenIds.size} results) —`;
                    searchResultsGrid.parentNode.appendChild(endNote);
                }
            }
        } catch (err) {
            console.error('Load more failed:', err);
            showNetworkStatus('error', '⚠️ Load Failed', 'Could not load more results.', true);
        } finally {
            searchState.loading = false;
            showLoadMore(false);
        }
    }

    let suggestionsBox = document.getElementById('suggestionsBox');
    if (!suggestionsBox && urlInput) {
        suggestionsBox = document.createElement('div');
        suggestionsBox.id = 'suggestionsBox';
        suggestionsBox.className = 'suggestions-dropdown';
        if (urlInput.parentNode) {
            urlInput.parentNode.style.position = 'relative';
            urlInput.parentNode.appendChild(suggestionsBox);
        }
    }

    if (themeToggle) {
        themeToggle.addEventListener('click', () => {
            const currentTheme = document.documentElement.getAttribute('data-theme');
            document.documentElement.setAttribute('data-theme', currentTheme === 'dark' ? 'light' : 'dark');
        });
    }

    function showError(msg) {
        errorBox.textContent = msg;
        errorBox.classList.remove('hidden');
        setTimeout(() => hideError(), 8000);
    }
    function hideError() { errorBox.classList.add('hidden'); }
    function showLoading() { loadingSpinner.classList.remove('hidden'); }
    function hideLoading() { loadingSpinner.classList.add('hidden'); }
    function clearSuggestions() {
        if (suggestionsBox) {
            suggestionsBox.innerHTML = '';
            suggestionsBox.classList.remove('active');
            suggestionsBox.style.display = 'none';
        }
    }

    let debounceTimer = null;
    let isSelectingSuggestion = false;

    if (urlInput && suggestionsBox) {
        urlInput.addEventListener('input', () => {
            if (isSelectingSuggestion) { isSelectingSuggestion = false; return; }
            clearTimeout(debounceTimer);
            const query = urlInput.value.trim();
            if (query.length < 2) { clearSuggestions(); return; }
            debounceTimer = setTimeout(async () => {
                try {
                    const response = await fetch(`/api/suggestions?q=${encodeURIComponent(query)}`);
                    if (!response.ok) return;
                    const suggestions = await response.json();
                    clearSuggestions();
                    if (!suggestions || suggestions.length === 0) return;

                    suggestionsBox.classList.add('active');
                    suggestionsBox.style.display = 'block';

                    suggestions.forEach(keyword => {
                        const row = document.createElement('div');
                        row.classList.add('suggestion-item');
                        row.textContent = keyword;
                        row.setAttribute('data-value', keyword);
                        row.addEventListener('click', (e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            isSelectingSuggestion = true;
                            clearTimeout(debounceTimer);
                            urlInput.value = keyword;
                            clearSuggestions();
                            handleFormSubmit(keyword);
                        });
                        suggestionsBox.appendChild(row);
                    });
                } catch (err) {
                    clearSuggestions();
                }
            }, 250);
        });
        document.addEventListener('click', (e) => {
            if (!suggestionsBox.contains(e.target) && e.target !== urlInput) clearSuggestions();
        });
    }

    async function handleFormSubmit(query) {
        checkNetworkStatus();
        if (!networkState.isOnline) {
            showNetworkStatus('offline', '📡 No Internet Connection', 'Please check your internet connection.', false);
            hideLoading();
            return;
        }
        const targetQuery = query || urlInput.value.trim();
        if (!targetQuery) { showError('Please enter a URL or search keywords.'); return; }

        clearSuggestions();
        hideError();

        searchState.query = null;
        searchState.cursor = null;
        searchState.hasMore = false;
        searchState.loading = false;
        searchState.seenIds.clear();
        const endNote = document.getElementById('end-of-results');
        if (endNote) endNote.remove();

        showLoading();
        downloadView.classList.add('hidden');
        searchResultsView.classList.add('hidden');
        searchResultsGrid.innerHTML = '';

        const cacheKey = targetQuery.toLowerCase();
        if (localSearchCache.has(cacheKey)) {
            const cachedData = localSearchCache.get(cacheKey);
            hideLoading();
            if (cachedData.isDirectLink) await fetchVideoFormats(cachedData.url);
            else applySearchResponse(cachedData);
            return;
        }

        try {
            const response = await fetchWithNetworkCheck('/api/search', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: targetQuery })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Processing error.');
            localSearchCache.set(cacheKey, data);
            hideLoading();
            if (data.isDirectLink) await fetchVideoFormats(data.url);
            else applySearchResponse(data);
        } catch (err) {
            hideLoading();
            if (err.message.includes('No internet') || !navigator.onLine) {
                showNetworkStatus('offline', '📡 No Internet Connection', 'Please check your connection.', false);
                showError('No internet connection.');
            } else {
                showError(err.message);
            }
        }
    }

    function applySearchResponse(data) {
        searchState.query = data.query || null;
        searchState.cursor = data.nextCursor ?? null;
        searchState.hasMore = !!data.hasMore;
        searchState.maxTotal = data.maxTotal || 60;

        if (!data.results || data.results.length === 0) {
            showError('No matches found for that query.');
            return;
        }

        renderSearchResults(data.results);
        setupInfiniteScroll();
    }

    if (form) {
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            await handleFormSubmit(urlInput.value.trim());
        });
    }

    if (urlInput) {
        urlInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                const q = urlInput.value.trim();
                if (q) handleFormSubmit(q);
            }
        });
    }

    function renderSearchResults(results) {
        searchResultsGrid.innerHTML = '';
        searchState.seenIds.clear();
        appendSearchResults(results);
        searchResultsView.classList.remove('hidden');
    }

    function appendSearchResults(results) {
        const startIndex = searchState.seenIds.size;

        results.forEach((video, i) => {
            const key = video.id || video.url;
            if (searchState.seenIds.has(key)) return;
            searchState.seenIds.add(key);

            const rank = startIndex + i + 1;
            const card = document.createElement('div');
            card.className = 'video-square-card';
            const channelAvatarUrl = video.channelAvatar ||
                `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(video.author || 'Video')}`;

            card.innerHTML = `
                <div class="card-thumb-wrap">
                    <img src="${video.thumbnail}" alt="Video Thumbnail" class="card-video-img" loading="lazy">
                    <span class="card-duration-badge">${video.duration || '00:00'}</span>
                    <span class="card-rank-badge">#${rank}</span>
                </div>
                <div class="card-body-content">
                    <img src="${channelAvatarUrl}" alt="Creator" class="card-channel-img">
                    <div class="card-text-details">
                        <h4 class="card-video-title" title="${video.title}">${video.title}</h4>
                        <p class="card-video-author">${video.author || 'Creator'}</p>
                    </div>
                </div>
                <button class="btn-card-action" type="button">
                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                    <span>Download</span>
                </button>
            `;

            card.querySelector('.btn-card-action').addEventListener('click', (e) => {
                e.stopPropagation();
                initiateFormatFetch(video.url);
            });
            card.addEventListener('click', () => initiateFormatFetch(video.url));
            searchResultsGrid.appendChild(card);
        });
    }

    function initiateFormatFetch(url) {
        if (infoLoadingLock) {
            console.log('⏳ Already loading formats, ignoring click');
            return;
        }
        showLoading();
        searchResultsView.classList.add('hidden');
        fetchVideoFormats(url);
    }

    async function fetchVideoFormats(url) {
        const targetUrl = url.trim();
        checkNetworkStatus();
        if (!networkState.isOnline) {
            showNetworkStatus('offline', '📡 No Internet Connection', 'Cannot fetch while offline.', false);
            return;
        }
        if (localInfoCache.has(targetUrl)) {
            renderVideoMetadata(localInfoCache.get(targetUrl));
            hideLoading();
            return;
        }

        if (inflightInfoRequests.has(targetUrl)) {
            infoLoadingLock = true;
            try {
                const data = await inflightInfoRequests.get(targetUrl);
                renderVideoMetadata(data);
            } catch (err) {
                showError(err.message);
            } finally {
                infoLoadingLock = false;
                hideLoading();
            }
            return;
        }

        infoLoadingLock = true;
        showLoading();

        const fetchPromise = (async () => {
            const response = await fetchWithNetworkCheck('/api/info', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: targetUrl })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Failed to load formats');
            return data;
        })();

        inflightInfoRequests.set(targetUrl, fetchPromise);

        try {
            const data = await fetchPromise;
            localInfoCache.set(targetUrl, data);
            renderVideoMetadata(data);
        } catch (err) {
            showError(err.message);
        } finally {
            inflightInfoRequests.delete(targetUrl);
            infoLoadingLock = false;
            hideLoading();
        }
    }

    // ============================================
    // RENDER VIDEO METADATA (Clean 3-column table)
    // ============================================
    function renderVideoMetadata(data) {
        metaThumb.src = data.thumbnail || 'https://via.placeholder.com/320x180?text=No+Image';
        metaThumb.alt = data.title;
        metaTitle.textContent = data.title;
        metaDuration.textContent = data.duration || '00:00';

        const tabsWrapper = document.getElementById('format-tab-type-switcher');
        const videoBtn = document.getElementById('tab-show-video');
        const audioBtn = document.getElementById('tab-show-audio');
        const othersBtn = document.getElementById('tab-show-others');

        const getCategory = (f) => {
            if (f.category) return f.category;
            if (f.isAudio) return 'audio';
            return 'video';
        };

        function renderFormatList(category) {
            formatTableBody.innerHTML = '';
            const filtered = data.formats.filter(f => getCategory(f) === category);

            if (filtered.length === 0) {
                formatTableBody.innerHTML = `<div class="format-empty-row">No compatible ${category} formats detected.</div>`;
                return;
            }

            filtered.forEach(format => {
                const row = document.createElement('div');
                row.className = 'format-row';

                let typeLabel;
                if (format.category === 'audio') {
                    typeLabel = format.displayType || format.label || 'MP3';
                } else {
                    const res = format.displayType || format.resolution || format.label || 'Auto';
                    const extStr = (format.ext || 'mp4').toLowerCase();
                    typeLabel = res.includes('(') ? res : `${res} (.${extStr})`;
                }
                const formatLabel = format.displayFormat || 'Auto';

                row.innerHTML = `
                    <span class="format-type-cell">${typeLabel}</span>
                    <span class="format-auto-cell">${formatLabel}</span>
                    <button class="btn-download format-download-btn"
                        data-id="${format.formatId}"
                        data-audio="${format.isAudio ? 'true' : 'false'}"
                        data-title="${encodeURIComponent(data.title)}"
                        data-url="${encodeURIComponent(data.url)}"
                        data-ext="${format.ext || (format.isAudio ? 'mp3' : 'mp4')}">
                        Download
                    </button>
                `;

                row.querySelector('.btn-download').addEventListener('click', (e) => {
                    handleStreamedDownload(e.currentTarget);
                });

                formatTableBody.appendChild(row);
            });
        }

        const setActiveTab = (btn) => {
            if (!tabsWrapper) return;
            tabsWrapper.querySelectorAll('.tab-toggle-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
        };

        const newVideoBtn = videoBtn.cloneNode(true);
        const newAudioBtn = audioBtn.cloneNode(true);
        const newOthersBtn = othersBtn.cloneNode(true);
        videoBtn.replaceWith(newVideoBtn);
        audioBtn.replaceWith(newAudioBtn);
        othersBtn.replaceWith(newOthersBtn);

        newVideoBtn.addEventListener('click', () => { setActiveTab(newVideoBtn); renderFormatList('video'); });
        newAudioBtn.addEventListener('click', () => { setActiveTab(newAudioBtn); renderFormatList('audio'); });
        newOthersBtn.addEventListener('click', () => { setActiveTab(newOthersBtn); renderFormatList('others'); });

        setActiveTab(newVideoBtn);
        renderFormatList('video');

        downloadView.classList.remove('hidden');
    }

    async function handleStreamedDownload(buttonElement) {
        const targetUrl = decodeURIComponent(buttonElement.getAttribute('data-url'));
        const formatId = buttonElement.getAttribute('data-id');
        const fileTitle = decodeURIComponent(buttonElement.getAttribute('data-title'));
        const isAudio = buttonElement.getAttribute('data-audio');

        checkNetworkStatus();
        if (!networkState.isOnline) {
            showNetworkStatus('offline', '📡 No Internet Connection', 'Cannot download while offline.', false);
            return;
        }

        Swal.fire({
            title: '⏳ Preparing Your Download',
            text: 'Server is processing your video...',
            allowOutsideClick: false,
            showConfirmButton: false,
            willOpen: () => { Swal.showLoading(); }
        });

        try {
            const queryPath = `/api/download?url=${encodeURIComponent(targetUrl)}&formatId=${formatId}&title=${encodeURIComponent(fileTitle)}&isAudio=${isAudio}`;
            Swal.close();

            const a = document.createElement('a');
            a.href = queryPath;
            a.download = '';
            a.style.display = 'none';
            document.body.appendChild(a);
            a.click();
            setTimeout(() => { if (document.body.contains(a)) document.body.removeChild(a); }, 1000);

            Swal.fire({
                icon: 'success',
                title: '✅ Download Started!',
                html: `Check your <b>Downloads</b> folder for "<b>${fileTitle}</b>".`,
                timer: 6000,
                timerProgressBar: true,
                showConfirmButton: true,
                confirmButtonText: 'OK',
                confirmButtonColor: '#ef4444'
            });
        } catch (error) {
            Swal.close();
            Swal.fire({
                icon: 'error', title: 'Download Failed ❌',
                text: error.message || 'Something went wrong.',
                confirmButtonColor: '#ef4444', confirmButtonText: 'Try Again'
            });
            showError(error.message);
        }
    }

    initNetworkMonitoring();
    console.log('✅ All event listeners set up!');
});