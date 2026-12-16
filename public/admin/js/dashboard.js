// ============================================
// ADMIN DASHBOARD - MAIN JAVASCRIPT (COMPLETE)
// ============================================

const API_BASE = '/api';

const state = {
    currentPage: 'dashboard',
    visitors: [],
    downloads: [],
    messages: [],
    logs: [],
    settings: {
        maxConcurrent: 3,
        downloadTimeout: 300,
        maxFileSize: 1024,
        searchCacheTTL: 600,
        infoCacheTTL: 900,
        suggestCacheTTL: 3600
    },
    graphFilters: { downloads: 'week', visitors: 'week' },
    pagination: {
        visitors: { current: 1, perPage: 5 },
        downloads: { current: 1, perPage: 5 },
        messages: { current: 1, perPage: 10 }
    },
    charts: { downloads: null, visitors: null },
    adminData: {
        stats: {},
        recentDownloads: [],
        recentVisitors: [],
        platformStats: [],
        topVideos: [],
        recentActivity: [],
        dailyStats: []
    }
};

// ============================================
// THEME
// ============================================
function toggleTheme() {
    const html = document.documentElement;
    const current = html.getAttribute('data-theme');
    const newTheme = current === 'dark' ? 'light' : 'dark';
    html.setAttribute('data-theme', newTheme);
    localStorage.setItem('adminTheme', newTheme);
    const icon = document.getElementById('themeIcon');
    if (icon) icon.className = newTheme === 'dark' ? 'fas fa-moon' : 'fas fa-sun';
    renderCharts();
}

function loadTheme() {
    const saved = localStorage.getItem('adminTheme') || 'dark';
    document.documentElement.setAttribute('data-theme', saved);
    const icon = document.getElementById('themeIcon');
    if (icon) icon.className = saved === 'dark' ? 'fas fa-moon' : 'fas fa-sun';
}

function getBrandColor() {
    return getComputedStyle(document.documentElement).getPropertyValue('--color-fg-brand').trim() || '#ef4444';
}
function getTextColor() {
    return getComputedStyle(document.documentElement).getPropertyValue('--text-secondary').trim() || '#a1a1aa';
}

// ============================================
// API
// ============================================
async function fetchAdminStats() {
    try {
        const response = await fetch(`${API_BASE}/admin/stats`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        state.adminData = data;
        return data;
    } catch (error) {
        console.error('Error fetching admin stats:', error);
        showToast('Failed to load dashboard data', 'error');
        return null;
    }
}

// ============================================
// INIT
// ============================================
document.addEventListener('DOMContentLoaded', function() {
    console.log('🔥 Admin Dashboard loaded!');
    loadTheme();
    setupNavigation();
    setupMobileToggle();
    setupBottomNav();
    loadDashboard();
    loadSettings();

    setInterval(() => {
        if (state.currentPage === 'dashboard') loadDashboard();
    }, 30000);

    // Unread badge refresh (single interval)
    setInterval(async () => {
        try {
            const r = await fetch(`${API_BASE}/admin/messages/unread-count`);
            const d = await r.json();
            const badge = document.getElementById('messageBadge');
            if (badge) badge.textContent = d.unreadCount || 0;
        } catch (_) {}
    }, 30000);
});

// ============================================
// NAVIGATION
// ============================================
function setupNavigation() {
    document.querySelectorAll('.sidebar-link').forEach(link => {
        link.addEventListener('click', function(e) {
            e.preventDefault();
            navigateTo(this.dataset.page);
        });
    });
}
function setupBottomNav() {
    document.querySelectorAll('#bottomNav a').forEach(link => {
        link.addEventListener('click', function(e) {
            e.preventDefault();
            navigateTo(this.dataset.page);
        });
    });
}
function setupMobileToggle() {
    const toggle = document.getElementById('mobileToggle');
    const sidebar = document.getElementById('sidebar');
    if (!toggle || !sidebar) return;
    toggle.addEventListener('click', () => sidebar.classList.toggle('active'));
    document.addEventListener('click', (e) => {
        if (window.innerWidth <= 768 && !sidebar.contains(e.target) && e.target !== toggle) {
            sidebar.classList.remove('active');
        }
    });
}
function navigateTo(page) {
    state.currentPage = page;
    document.querySelectorAll('.sidebar-link').forEach(l => l.classList.toggle('active', l.dataset.page === page));
    document.querySelectorAll('#bottomNav a').forEach(l => l.classList.toggle('active', l.dataset.page === page));
    document.querySelectorAll('.page-content').forEach(p => p.classList.toggle('active', p.id === `page-${page}`));

    switch(page) {
        case 'dashboard': loadDashboard(); break;
        case 'visitors': loadVisitors(); break;
        case 'downloads': loadDownloads(); break;
        case 'analytics': loadAnalytics(); break;
        case 'messages': loadMessages(); break;
        case 'settings': loadSettings(); break;
        case 'logs': loadLogs(); break;
    }
    if (window.innerWidth <= 768) document.getElementById('sidebar').classList.remove('active');
}

// ============================================
// TOAST / MODAL
// ============================================
function showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.innerHTML = message;
    container.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(100%)';
        toast.style.transition = 'all 0.3s ease';
        setTimeout(() => toast.remove(), 300);
    }, 4000);
}
function openModal(title, body) {
    document.getElementById('modalTitle').textContent = title;
    document.getElementById('modalBody').innerHTML = body;
    document.getElementById('modal').classList.add('active');
}
function closeModal() {
    document.getElementById('modal').classList.remove('active');
}
document.addEventListener('DOMContentLoaded', () => {
    const modal = document.getElementById('modal');
    if (modal) modal.addEventListener('click', function(e) { if (e.target === this) closeModal(); });
});

// ============================================
// GRAPH FILTER
// ============================================
function setGraphFilter(type, period) {
    state.graphFilters[type] = period;
    const container = type === 'downloads' ? 'downloadGraphFilters' : 'visitorGraphFilters';
    const el = document.getElementById(container);
    if (el) {
        el.querySelectorAll('.graph-filter-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.period === period);
        });
    }
    renderCharts();
}

// ============================================
// MESSAGES
// ============================================
async function loadMessages(page = 1) {
    const filter = document.getElementById('messageFilter')?.value || 'all';
    const perPage = 10;
    const offset = (page - 1) * perPage;

    try {
        const response = await fetch(`${API_BASE}/admin/messages?limit=${perPage}&offset=${offset}&status=${filter}`);
        if (!response.ok) throw new Error('Failed to load messages');
        const data = await response.json();

        state.messages = data.messages || [];
        state.pagination.messages = { current: page, perPage, total: data.total };

        renderMessages(state.messages);
        updateMessageStats(data);
        renderMessagePagination(data.total, page, perPage);

        const badge = document.getElementById('messageBadge');
        if (badge) badge.textContent = data.unreadCount || 0;
    } catch (error) {
        console.error('Error loading messages:', error);
        showToast('Failed to load messages', 'error');
    }
}

function renderMessages(messages) {
    const tbody = document.getElementById('messagesTable');
    if (!tbody) return;

    if (!messages || messages.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" class="text-center text-[var(--text-secondary)] py-8">No messages found</td></tr>';
        return;
    }

    tbody.innerHTML = messages.map(msg => {
        const messageId = msg.id ? parseInt(msg.id) : null;
        if (!messageId) return '';

        const statusBadge = msg.status === 'unread' ? 'badge-danger' :
                           msg.status === 'read' ? 'badge-info' : 'badge-success';
        const statusText = msg.status === 'unread' ? '🔴 Unread' :
                          msg.status === 'read' ? '📖 Read' : '✅ Replied';
        const time = msg.created_at ? new Date(msg.created_at).toLocaleString() : 'Just now';
        const device = msg.device || 'Unknown';
        const icon = device.includes('Chrome') ? 'chrome' :
                    device.includes('Safari') ? 'safari' :
                    device.includes('Firefox') ? 'firefox' : 'desktop';

        return `
            <tr class="${msg.status === 'unread' ? 'border-l-4 border-l-[#ef4444]' : ''}">
                <td class="font-medium">${msg.full_name || 'Unknown'}</td>
                <td class="text-[var(--text-secondary)] text-sm">${msg.email || 'N/A'}</td>
                <td>${msg.subject || 'No Subject'}</td>
                <td><span class="badge ${statusBadge}">${statusText}</span></td>
                <td>
                    <div class="flex items-center gap-2">
                        <i class="fas fa-${icon} text-[var(--text-secondary)]"></i>
                        <span class="text-sm text-[var(--text-secondary)]">${device}</span>
                    </div>
                </td>
                <td class="text-[var(--text-secondary)] text-sm">${time}</td>
                <td>
                    <button onclick="viewMessage(${messageId})" class="btn-action btn-primary-action"><i class="fas fa-eye"></i></button>
                    <button onclick="deleteMessage(${messageId})" class="btn-action btn-danger-action"><i class="fas fa-trash"></i></button>
                </td>
            </tr>
        `;
    }).filter(Boolean).join('');
}

function updateMessageStats(data) {
    const total = document.getElementById('totalMessages');
    const unread = document.getElementById('unreadMessages');
    const replied = document.getElementById('repliedMessages');
    if (total) total.textContent = data.total || 0;
    if (unread) unread.textContent = data.unreadCount || 0;
    if (replied) {
        const repliedCount = (data.messages || []).filter(m => m.status === 'replied').length;
        replied.textContent = repliedCount;
    }
}

function renderMessagePagination(total, current, perPage) {
    const container = document.getElementById('messagePagination');
    if (!container) return;
    const totalPages = Math.ceil(total / perPage);
    if (totalPages <= 1) { container.innerHTML = ''; return; }

    let html = `<button onclick="loadMessages(${current - 1})" ${current <= 1 ? 'disabled' : ''}><i class="fas fa-chevron-left"></i></button>`;
    const startPage = Math.max(1, current - 2);
    const endPage = Math.min(totalPages, current + 2);

    if (startPage > 1) {
        html += `<button onclick="loadMessages(1)">1</button>`;
        if (startPage > 2) html += `<button disabled>...</button>`;
    }
    for (let i = startPage; i <= endPage; i++) {
        html += `<button onclick="loadMessages(${i})" class="${i === current ? 'active' : ''}">${i}</button>`;
    }
    if (endPage < totalPages) {
        if (endPage < totalPages - 1) html += `<button disabled>...</button>`;
        html += `<button onclick="loadMessages(${totalPages})">${totalPages}</button>`;
    }
    html += `<button onclick="loadMessages(${current + 1})" ${current >= totalPages ? 'disabled' : ''}><i class="fas fa-chevron-right"></i></button>`;
    container.innerHTML = html;
}

async function viewMessage(id) {
    if (!id || isNaN(id)) { showToast('Invalid message ID', 'error'); return; }
    try {
        const response = await fetch(`${API_BASE}/admin/messages/${id}`);
        if (!response.ok) throw new Error('Failed to load message');
        const msg = await response.json();

        const statusBadge = msg.status === 'unread' ? 'badge-danger' :
                           msg.status === 'read' ? 'badge-info' : 'badge-success';
        const statusText = msg.status === 'unread' ? '🔴 Unread' :
                          msg.status === 'read' ? '📖 Read' : '✅ Replied';
        const time = msg.created_at ? new Date(msg.created_at).toLocaleString() : 'Just now';

        openModal('📬 Message Details', `
            <div class="space-y-4">
                <div class="flex justify-between items-center">
                    <div>
                        <p class="text-sm text-[var(--text-secondary)]">From</p>
                        <p class="font-semibold text-[var(--text-primary)]">${msg.full_name || 'Unknown'}</p>
                    </div>
                    <span class="badge ${statusBadge}">${statusText}</span>
                </div>
                <div><p class="text-sm text-[var(--text-secondary)]">Email</p>
                    <p><a href="mailto:${msg.email}" class="text-[#ef4444] hover:underline">${msg.email}</a></p></div>
                <div><p class="text-sm text-[var(--text-secondary)]">Subject</p>
                    <p class="font-medium text-[var(--text-primary)]">${msg.subject}</p></div>
                <div><p class="text-sm text-[var(--text-secondary)]">Message</p>
                    <div class="bg-[var(--bg-primary)] p-4 rounded-lg border border-[var(--border-color)]">
                        <p class="text-[var(--text-primary)] whitespace-pre-wrap">${msg.message}</p>
                    </div></div>
                <div class="grid grid-cols-2 gap-2 text-sm">
                    <div><p class="text-[var(--text-secondary)]">Device</p><p>${msg.device || 'Unknown'}</p></div>
                    <div><p class="text-[var(--text-secondary)]">Location</p><p>${msg.location || 'Unknown'}</p></div>
                    <div><p class="text-[var(--text-secondary)]">IP Address</p><p>${msg.ip_address || 'Unknown'}</p></div>
                    <div><p class="text-[var(--text-secondary)]">Received</p><p>${time}</p></div>
                </div>
                <div class="flex gap-3 pt-2">
                    ${msg.status !== 'replied' ? `<button onclick="markReplied(${msg.id})" class="btn-primary flex-1"><i class="fas fa-reply mr-2"></i> Mark as Replied</button>` : ''}
                    <button onclick="closeModal(); loadMessages();" class="btn-secondary flex-1">Close</button>
                </div>
            </div>
        `);
        loadMessages();
    } catch (error) {
        console.error('Error viewing message:', error);
        showToast('Failed to load message details', 'error');
    }
}

async function markReplied(id) {
    try {
        const response = await fetch(`${API_BASE}/admin/messages/${id}/reply`, { method: 'PUT' });
        if (!response.ok) throw new Error('Failed to mark as replied');
        showToast('Message marked as replied!', 'success');
        closeModal();
        loadMessages();
    } catch (error) {
        console.error('Error marking as replied:', error);
        showToast('Failed to mark as replied', 'error');
    }
}

async function deleteMessage(id) {
    if (typeof Swal === 'undefined') {
        if (!confirm('Delete this message? This cannot be undone.')) return;
    } else {
        const result = await Swal.fire({
            title: 'Delete Message?',
            text: 'This action cannot be undone.',
            icon: 'warning',
            showCancelButton: true,
            confirmButtonColor: '#ef4444',
            cancelButtonColor: '#6b7280',
            confirmButtonText: 'Yes, delete it'
        });
        if (!result.isConfirmed) return;
    }

    try {
        const response = await fetch(`${API_BASE}/admin/messages/${id}`, { method: 'DELETE' });
        if (!response.ok) throw new Error('Failed to delete message');
        showToast('Message deleted successfully!', 'success');
        loadMessages();
    } catch (error) {
        console.error('Error deleting message:', error);
        showToast('Failed to delete message', 'error');
    }
}

// ============================================
// CHARTS
// ============================================
function getChartData(period, type) {
    const dailyStats = state.adminData.dailyStats || [];
    if (dailyStats.length === 0) return { data: [], labels: [] };

    let data = [], labels = [];
    const today = new Date();

    const findDate = (dateStr) => dailyStats.find(d => {
        const dDate = new Date(d.date);
        const y = dDate.getFullYear();
        const m = String(dDate.getMonth() + 1).padStart(2, '0');
        const day = String(dDate.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}` === dateStr;
    });

    if (period === 'week') {
        for (let i = 6; i >= 0; i--) {
            const date = new Date(today);
            date.setDate(date.getDate() - i);
            const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
            const dayData = findDate(dateStr);
            const value = type === 'downloads'
                ? (dayData ? Number(dayData.total_downloads) || 0 : 0)
                : (dayData ? Number(dayData.unique_visitors) || 0 : 0);
            data.push(value);
            labels.push(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getDay()]);
        }
    } else if (period === 'month') {
        for (let i = 29; i >= 0; i--) {
            const date = new Date(today);
            date.setDate(date.getDate() - i);
            const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
            const dayData = findDate(dateStr);
            const value = type === 'downloads'
                ? (dayData ? Number(dayData.total_downloads) || 0 : 0)
                : (dayData ? Number(dayData.unique_visitors) || 0 : 0);
            data.push(value);
            labels.push(`${date.getDate()}/${date.getMonth() + 1}`);
        }
    } else {
        for (let i = 11; i >= 0; i--) {
            const month = new Date(today.getFullYear(), today.getMonth() - i, 1);
            const monthStr = month.toISOString().split('T')[0].substring(0, 7);
            let total = 0;
            dailyStats.forEach(d => {
                if (d.date && d.date.startsWith(monthStr)) {
                    total += type === 'downloads' ? (Number(d.total_downloads) || 0) : (Number(d.unique_visitors) || 0);
                }
            });
            data.push(total);
            labels.push(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][month.getMonth()]);
        }
    }
    return { data, labels };
}

function renderCharts() {
    if (typeof ApexCharts === 'undefined') return;

    const downloadData = getChartData(state.graphFilters.downloads, 'downloads');
    const visitorData = getChartData(state.graphFilters.visitors, 'visitors');
    const brandColor = getBrandColor();
    const textColor = getTextColor();

    const baseOptions = (series, categories, color, yLabel, noDataText) => ({
        chart: { height: 280, maxWidth: '100%', type: 'line', fontFamily: 'Plus Jakarta Sans, sans-serif', dropShadow: { enabled: false }, toolbar: { show: false }, background: 'transparent' },
        tooltip: { enabled: true, x: { show: false }, theme: 'dark', y: { formatter: v => `${v} ${yLabel}` } },
        dataLabels: { enabled: false },
        stroke: { width: 3, curve: 'smooth' },
        grid: { show: true, strokeDashArray: 4, borderColor: 'var(--border-color)', padding: { left: 2, right: 2, top: -20 } },
        series: [{ name: yLabel, data: series, color }],
        legend: { show: false },
        xaxis: { categories, labels: { style: { colors: textColor } }, axisBorder: { show: false }, axisTicks: { show: false } },
        yaxis: { labels: { style: { colors: textColor }, formatter: v => v >= 1000 ? (v / 1000).toFixed(0) + 'k' : v } },
        noData: { text: noDataText, align: 'center', verticalAlign: 'middle', style: { color: textColor, fontSize: '14px' } }
    });

    if (state.charts.downloads) { state.charts.downloads.destroy(); state.charts.downloads = null; }
    if (state.charts.visitors) { state.charts.visitors.destroy(); state.charts.visitors = null; }

    const dEl = document.getElementById('downloadsChart');
    const vEl = document.getElementById('visitorsChart');

    if (dEl) {
        state.charts.downloads = new ApexCharts(dEl, baseOptions(downloadData.data, downloadData.labels, brandColor, 'downloads', 'No download data available'));
        state.charts.downloads.render();
    }
    if (vEl) {
        state.charts.visitors = new ApexCharts(vEl, baseOptions(visitorData.data, visitorData.labels, '#3b82f6', 'visitors', 'No visitor data available'));
        state.charts.visitors.render();
    }
}

// ============================================
// DASHBOARD
// ============================================
async function loadDashboard() {
    const data = await fetchAdminStats();
    if (!data) return;

    updateStatsFromAPI(data.stats || {});
    renderRecentActivityFromAPI(data.recentActivity || []);
    updateBadgesFromAPI(data);
    renderCharts();
    showToast('Dashboard updated!', 'success');
}

function updateStatsFromAPI(stats) {
    const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    set('totalVisitors', stats.total_visitors || 0);
    set('totalDownloads', stats.total_downloads || 0);
    set('activeNow', stats.active_now || 0);
    set('conversionRate', (stats.conversion_rate || 0) + '%');
    set('uniqueVisitors', stats.unique_visitors || 0);
    set('pageViews', stats.total_activities || 0);
    set('avgSession', 'N/A');
    set('dlTotal', stats.total_downloads || 0);
    set('dlToday', stats.downloads_today || 0);
    set('dlWeek', stats.downloads_week || 0);
    set('dlMonth', stats.downloads_month || 0);
}

function renderRecentActivityFromAPI(activity) {
    const tbody = document.getElementById('recentActivity');
    if (!tbody) return;
    if (!activity || activity.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="text-center text-[var(--text-secondary)] py-8">No recent activity</td></tr>';
        return;
    }
    tbody.innerHTML = activity.map(a => {
        const device = a.device || 'Unknown';
        const icon = device.includes('Chrome') ? 'chrome' : device.includes('Safari') ? 'safari' : device.includes('Firefox') ? 'firefox' : 'desktop';
        const statusBadge = a.level === 'error' ? 'badge-danger' : a.level === 'warning' ? 'badge-warning' : 'badge-info';
        const time = a.time || a.created_at ? new Date(a.time || a.created_at).toLocaleTimeString() : 'Just now';
        const message = a.message || 'Unknown activity';
        const location = a.location || 'Unknown';
        const action = message.includes('Download') ? 'Downloaded' : message.includes('Search') ? 'Searched' : message.includes('Visitor') ? 'Visited' : 'Activity';
        return `
            <tr>
                <td><div class="flex items-center gap-2"><div class="visitor-avatar"><i class="fas fa-${icon}"></i></div>${device}</div></td>
                <td class="text-[var(--text-secondary)] text-sm">${location}</td>
                <td>${action}</td>
                <td class="text-[var(--text-secondary)]">${message.split(':')[1]?.trim() || 'N/A'}</td>
                <td><span class="badge ${statusBadge}">${a.level || 'info'}</span></td>
                <td class="text-[var(--text-secondary)] text-sm">${time}</td>
            </tr>
        `;
    }).join('');
}

function updateBadgesFromAPI(data) {
    const v = document.getElementById('visitorBadge');
    const d = document.getElementById('downloadBadge');
    if (v) v.textContent = data.stats?.total_visitors || 0;
    if (d) d.textContent = data.stats?.downloads_today || 0;
}

function refreshDashboard() { loadDashboard(); }
function loadRecentActivity() { loadDashboard(); }

// ============================================
// VISITORS
// ============================================
async function loadVisitors(page = 1) {
    const data = await fetchAdminStats();
    if (!data || !data.recentVisitors) { showToast('No visitor data available', 'warning'); return; }
    state.visitors = data.recentVisitors;
    state.pagination.visitors.current = page;
    renderVisitorsWithPagination();
}
function renderVisitorsWithPagination() {
    const { current, perPage } = state.pagination.visitors;
    const start = (current - 1) * perPage;
    renderVisitors(state.visitors.slice(start, start + perPage));
    renderPagination('visitorPagination', state.visitors.length, current, perPage, loadVisitors);
}
function renderVisitors(visitors) {
    const tbody = document.getElementById('visitorsTable');
    if (!tbody) return;
    if (!visitors || visitors.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" class="text-center text-[var(--text-secondary)] py-8">No visitors recorded</td></tr>';
        return;
    }
    tbody.innerHTML = visitors.map(v => {
        const device = v.device || 'Unknown';
        const icon = device.includes('Chrome') ? 'chrome' : device.includes('Safari') ? 'safari' : device.includes('Firefox') ? 'firefox' : 'desktop';
        const lastVisit = v.last_visit ? new Date(v.last_visit).toLocaleString() : 'Never';
        return `
            <tr>
                <td><div class="flex items-center gap-2"><div class="visitor-avatar"><i class="fas fa-${icon}"></i></div>${device}</div></td>
                <td class="text-[var(--text-secondary)]">${v.ip_address || 'N/A'}</td>
                <td class="text-[var(--text-secondary)]">${v.city || 'Unknown'}</td>
                <td class="text-[var(--text-secondary)]">${v.district || 'Unknown'}</td>
                <td class="text-[var(--text-secondary)]">${v.country || 'Unknown'}</td>
                <td>${v.downloads_count || 0}</td>
                <td class="text-[var(--text-secondary)] text-sm">${lastVisit}</td>
            </tr>
        `;
    }).join('');
}
function searchVisitors() {
    const search = document.getElementById('visitorSearch').value.toLowerCase();
    if (search) {
        const filtered = state.visitors.filter(v =>
            (v.device || '').toLowerCase().includes(search) ||
            (v.city || '').toLowerCase().includes(search) ||
            (v.district || '').toLowerCase().includes(search));
        state.visitors = filtered;
        renderVisitorsWithPagination();
        showToast(`Found ${filtered.length} visitors`, 'info');
    } else {
        loadVisitors(1);
    }
}

// ============================================
// DOWNLOADS
// ============================================
async function loadDownloads(page = 1) {
    const data = await fetchAdminStats();
    if (!data || !data.recentDownloads) { showToast('No download data available', 'warning'); return; }
    state.downloads = data.recentDownloads;
    state.pagination.downloads.current = page;
    renderDownloadsWithPagination();
}
function renderDownloadsWithPagination() {
    const { current, perPage } = state.pagination.downloads;
    const start = (current - 1) * perPage;
    renderDownloads(state.downloads.slice(start, start + perPage));
    renderPagination('downloadPagination', state.downloads.length, current, perPage, loadDownloads);
}
function renderDownloads(downloads) {
    const tbody = document.getElementById('downloadsTable');
    if (!tbody) return;
    if (!downloads || downloads.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" class="text-center text-[var(--text-secondary)] py-8">No downloads recorded</td></tr>';
        return;
    }
    tbody.innerHTML = downloads.map(d => {
        const device = d.device || 'Unknown';
        const icon = device.includes('Chrome') ? 'chrome' : device.includes('Safari') ? 'safari' : device.includes('Firefox') ? 'firefox' : 'desktop';
        const status = d.status || 'completed';
        const statusBadge = status === 'completed' ? 'badge-success' : status === 'processing' ? 'badge-warning' : 'badge-danger';
        const time = d.downloaded_at ? new Date(d.downloaded_at).toLocaleString() : 'Just now';
        return `
            <tr>
                <td class="font-medium">${d.video_title || 'Unknown Video'}</td>
                <td class="text-[var(--text-secondary)]">${d.format || 'Unknown'}</td>
                <td class="text-[var(--text-secondary)]">${d.file_size || 'N/A'}</td>
                <td><div class="flex items-center gap-2"><div class="visitor-avatar" style="width:28px;height:28px;font-size:11px;"><i class="fas fa-${icon}"></i></div>${device}</div></td>
                <td class="text-[var(--text-secondary)] text-sm">${d.location || d.country || 'Unknown'}</td>
                <td><span class="badge ${statusBadge}">${status}</span></td>
                <td class="text-[var(--text-secondary)] text-sm">${time}</td>
            </tr>
        `;
    }).join('');
}
function filterDownloads() {
    const search = document.getElementById('downloadSearch').value.toLowerCase();
    const filter = document.getElementById('downloadFilter').value;
    let filtered = state.downloads;
    if (search) filtered = filtered.filter(d => (d.video_title || '').toLowerCase().includes(search));
    if (filter !== 'all') filtered = filtered.filter(d => (d.status || '').toLowerCase() === filter);
    state.downloads = filtered;
    renderDownloadsWithPagination();
    showToast(`Filter applied: ${filter}`, 'info');
}

// ============================================
// PAGINATION
// ============================================
function renderPagination(containerId, total, current, perPage, loadFn) {
    const container = document.getElementById(containerId);
    if (!container) return;
    const totalPages = Math.ceil(total / perPage);
    if (totalPages <= 1) { container.innerHTML = ''; return; }
    const fnName = loadFn.name;
    let html = `<button onclick="${fnName}(${current - 1})" ${current <= 1 ? 'disabled' : ''}><i class="fas fa-chevron-left"></i></button>`;
    const startPage = Math.max(1, current - 2);
    const endPage = Math.min(totalPages, current + 2);
    if (startPage > 1) {
        html += `<button onclick="${fnName}(1)">1</button>`;
        if (startPage > 2) html += `<button disabled>...</button>`;
    }
    for (let i = startPage; i <= endPage; i++) {
        html += `<button onclick="${fnName}(${i})" class="${i === current ? 'active' : ''}">${i}</button>`;
    }
    if (endPage < totalPages) {
        if (endPage < totalPages - 1) html += `<button disabled>...</button>`;
        html += `<button onclick="${fnName}(${totalPages})">${totalPages}</button>`;
    }
    html += `<button onclick="${fnName}(${current + 1})" ${current >= totalPages ? 'disabled' : ''}><i class="fas fa-chevron-right"></i></button>`;
    container.innerHTML = html;
}

// ============================================
// ANALYTICS
// ============================================
async function loadAnalytics() {
    const data = await fetchAdminStats();
    if (!data) { showToast('No analytics data available', 'warning'); return; }

    const topVideos = document.getElementById('topVideos');
    if (topVideos) {
        topVideos.innerHTML = (data.topVideos && data.topVideos.length > 0)
            ? data.topVideos.map((v, i) => `
                <div class="flex items-center justify-between py-2.5 border-b border-[var(--border-color)]">
                    <div class="flex items-center gap-3">
                        <span class="text-[var(--text-secondary)] text-sm w-5">${i + 1}.</span>
                        <span>${v.video_title || 'Unknown'}</span>
                    </div>
                    <span class="text-sm text-[var(--text-secondary)]">${v.download_count || 0}</span>
                </div>`).join('')
            : '<p class="text-[var(--text-secondary)] text-center py-8">No videos downloaded yet</p>';
    }

    const platformStats = document.getElementById('platformStats');
    if (platformStats) {
        platformStats.innerHTML = (data.platformStats && data.platformStats.length > 0)
            ? data.platformStats.map((p, i) => {
                const colors = ['#ef4444', '#3b82f6', '#f472b6', '#8b5cf6', '#f59e0b'];
                return `<div class="mb-3"><div class="flex justify-between text-sm mb-1"><span>${p.platform || 'Unknown'}</span><span class="text-[var(--text-secondary)]">${p.percentage || 0}%</span></div><div class="progress-bar"><div class="progress-bar-fill" style="width: ${p.percentage || 0}%; background: ${colors[i % colors.length]};"></div></div></div>`;
            }).join('')
            : '<p class="text-[var(--text-secondary)] text-center py-8">No platform data available</p>';
    }

    const peakHours = document.getElementById('peakHours');
    if (peakHours) {
        peakHours.innerHTML = '<p class="text-[var(--text-secondary)] text-center py-8">Hourly tracking not yet implemented</p>';
    }

    const deviceStats = document.getElementById('deviceStats');
    if (deviceStats && data.recentVisitors && data.recentVisitors.length > 0) {
        const deviceCounts = {};
        data.recentVisitors.forEach(v => {
            const device = v.device || 'Unknown';
            const cat = device.includes('Mobile') || device.includes('iOS') || device.includes('Android') ? 'Mobile' : device.includes('Tablet') ? 'Tablet' : 'Desktop';
            deviceCounts[cat] = (deviceCounts[cat] || 0) + 1;
        });
        const total = Object.values(deviceCounts).reduce((a, b) => a + b, 0) || 1;
        const deviceData = [
            { name: 'Desktop', pct: Math.round((deviceCounts.Desktop || 0) / total * 100), color: '#3b82f6' },
            { name: 'Mobile', pct: Math.round((deviceCounts.Mobile || 0) / total * 100), color: '#10b981' },
            { name: 'Tablet', pct: Math.round((deviceCounts.Tablet || 0) / total * 100), color: '#a855f7' }
        ];
        deviceStats.innerHTML = deviceData.map(d => `<div class="mb-3"><div class="flex justify-between text-sm mb-1"><span>${d.name}</span><span class="text-[var(--text-secondary)]">${d.pct}%</span></div><div class="progress-bar"><div class="progress-bar-fill" style="width: ${d.pct}%; background: ${d.color};"></div></div></div>`).join('');
    } else if (deviceStats) {
        deviceStats.innerHTML = '<p class="text-[var(--text-secondary)] text-center py-8">No device data available</p>';
    }
}

// ============================================
// SETTINGS
// ============================================
function loadSettings() {
    const saved = localStorage.getItem('adminSettings');
    if (saved) { try { Object.assign(state.settings, JSON.parse(saved)); } catch(e) {} }
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    set('maxConcurrent', state.settings.maxConcurrent);
    set('downloadTimeout', state.settings.downloadTimeout);
    set('maxFileSize', state.settings.maxFileSize);
    set('searchCacheTTL', state.settings.searchCacheTTL);
    set('infoCacheTTL', state.settings.infoCacheTTL);
    set('suggestCacheTTL', state.settings.suggestCacheTTL);
}

function saveSettings() {
    const get = (id, fallback) => parseInt(document.getElementById(id)?.value) || fallback;
    state.settings = {
        maxConcurrent: get('maxConcurrent', 3),
        downloadTimeout: get('downloadTimeout', 300),
        maxFileSize: get('maxFileSize', 1024),
        searchCacheTTL: get('searchCacheTTL', 600),
        infoCacheTTL: get('infoCacheTTL', 900),
        suggestCacheTTL: get('suggestCacheTTL', 3600)
    };
    localStorage.setItem('adminSettings', JSON.stringify(state.settings));
    showToast('Settings saved (client-side only)', 'success');
}

function clearAllCache() {
    localStorage.removeItem('adminSettings');
    showToast('Client cache cleared', 'success');
}

// ============================================
// LOGS
// ============================================
function loadLogs() {
    const tbody = document.getElementById('logsTable');
    if (!tbody) return;
    tbody.innerHTML = '<tr><td colspan="3" class="text-center text-[var(--text-secondary)] py-8">Activity logs view not yet wired to API</td></tr>';
}
function clearLogs() {
    showToast('Logs clearing not yet implemented', 'info');
}