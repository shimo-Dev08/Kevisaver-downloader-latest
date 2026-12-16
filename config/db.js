const mysql = require('mysql2/promise');

// Database configuration
const dbConfig = {
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || 'rukundoshimokevin',
    database: process.env.DB_NAME || 'kevisaver',
    port: process.env.DB_PORT || 3306,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    charset: 'utf8mb4'
};

// Create connection pool
const pool = mysql.createPool(dbConfig);

// ============================================
// CONNECTION TEST
// ============================================
async function testConnection() {
    try {
        const connection = await pool.getConnection();
        console.log('✅ MySQL database connected successfully!');
        connection.release();
        return true;
    } catch (error) {
        console.error('❌ MySQL connection failed:', error.message);
        return false;
    }
}

// ============================================
// VISITOR TRACKING
// ============================================
async function getOrCreateVisitor(visitorData) {
    const { device, ip, city, district, country, browser, os, userAgent } = visitorData;

    try {
        // Check if visitor exists
        const [rows] = await pool.query(
            'SELECT id, total_visits FROM visitors WHERE ip_address = ? AND device = ?',
            [ip, device]
        );

        if (rows.length > 0) {
            // Update existing visitor
            const visitorId = rows[0].id;
            await pool.query(
                'UPDATE visitors SET last_visit = NOW(), total_visits = total_visits + 1 WHERE id = ?',
                [visitorId]
            );

            // Increment today's total_visitors counter
            await updateDailyStats('total_visitors', 1);

            // Log activity
            await logActivity(
                'info',
                `Visitor returned: ${device} from ${city}, ${country}`,
                visitorId, ip, device, `${city}, ${country}`
            );

            return visitorId;
        } else {
            // Create new visitor
            const [result] = await pool.query(
                `INSERT INTO visitors (device, ip_address, city, district, country, browser, os, user_agent, first_visit, last_visit)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
                [device, ip, city, district, country, browser, os, userAgent]
            );

            const visitorId = result.insertId;

            // Increment both total and unique visitor counters for today
            await updateDailyStats('total_visitors', 1);
            await updateDailyStats('unique_visitors', 1);

            // Log activity
            await logActivity(
                'info',
                `New visitor from ${city}, ${country} using ${device}`,
                visitorId, ip, device, `${city}, ${country}`
            );

            return visitorId;
        }
    } catch (error) {
        console.error('Error in getOrCreateVisitor:', error);
        return null;
    }
}

// ============================================
// ACTIVITY LOGGING
// ============================================
async function logActivity(level, message, visitorId = null, ip = null, device = null, location = null) {
    try {
        await pool.query(
            'INSERT INTO activity_logs (level, message, visitor_id, ip_address, device, location) VALUES (?, ?, ?, ?, ?, ?)',
            [level, message, visitorId, ip, device, location]
        );
    } catch (error) {
        console.error('Error logging activity:', error);
    }
}

// ============================================
// DOWNLOAD LOGGING
// ============================================
async function logDownload(visitorId, videoData, formatData, device, location, ip) {
    try {
        const { title, url, format, formatId, fileSize, fileSizeBytes, status } = videoData;

        const [result] = await pool.query(
            `INSERT INTO downloads (visitor_id, video_title, video_url, format, format_id, file_size, file_size_bytes, status, device, location, ip_address, downloaded_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
            [visitorId, title, url, format, formatId, fileSize, fileSizeBytes, status, device, location, ip]
        );

        // Update visitor download count
        if (visitorId) {
            await pool.query(
                'UPDATE visitors SET downloads_count = downloads_count + 1 WHERE id = ?',
                [visitorId]
            );
        }

        // Update platform stats
        await updatePlatformStats(url, title);

        // Update daily stats (total only at start; success/fail updated on completion)
        await updateDailyStats('total_downloads', 1);

        // Log activity
        await logActivity(
            status === 'completed' ? 'info' : status === 'failed' ? 'error' : 'info',
            `Download ${status}: ${title} (${fileSize}) by ${device} from ${location}`,
            visitorId, ip, device, location
        );

        return result.insertId;
    } catch (error) {
        console.error('Error logging download:', error);
        return null;
    }
}

// ============================================
// PLATFORM STATS
// ============================================
async function updatePlatformStats(url, title) {
    try {
        let platform = 'Other';
        if (url.includes('youtube.com') || url.includes('youtu.be')) platform = 'YouTube';
        else if (url.includes('facebook.com')) platform = 'Facebook';
        else if (url.includes('instagram.com')) platform = 'Instagram';
        else if (url.includes('tiktok.com')) platform = 'TikTok';
        else if (url.includes('twitter.com') || url.includes('x.com')) platform = 'Twitter';

        await pool.query(
            'UPDATE platform_stats SET downloads_count = downloads_count + 1, last_updated = NOW() WHERE platform = ?',
            [platform]
        );

        // Update platform daily stats
        const platformColumn = platform.toLowerCase() + '_downloads';
        await updateDailyStats(platformColumn, 1);

        // Recalculate percentages
        await recalculatePlatformPercentages();
    } catch (error) {
        console.error('Error updating platform stats:', error);
    }
}

async function recalculatePlatformPercentages() {
    try {
        const [rows] = await pool.query('SELECT SUM(downloads_count) as total FROM platform_stats');
        const total = rows[0].total || 1;

        await pool.query(
            'UPDATE platform_stats SET percentage = ROUND((downloads_count / ?) * 100, 2)',
            [total]
        );
    } catch (error) {
        console.error('Error recalculating platform percentages:', error);
    }
}

// ============================================
// DAILY STATS
// ============================================
async function updateDailyStats(column, increment) {
    try {
        const today = new Date().toISOString().split('T')[0];

        // Whitelist allowed columns to prevent SQL injection
        const allowedColumns = [
            'total_visitors', 'unique_visitors', 'total_downloads',
            'successful_downloads', 'failed_downloads',
            'youtube_downloads', 'facebook_downloads', 'instagram_downloads',
            'tiktok_downloads', 'twitter_downloads', 'other_downloads'
        ];
        if (!allowedColumns.includes(column)) {
            console.error('Invalid daily_stats column:', column);
            return;
        }

        // Check if record exists for today
        const [rows] = await pool.query('SELECT id FROM daily_stats WHERE date = ?', [today]);

        if (rows.length > 0) {
            await pool.query(
                `UPDATE daily_stats SET ${column} = ${column} + ?, updated_at = NOW() WHERE date = ?`,
                [increment, today]
            );
        } else {
            await pool.query(
                `INSERT INTO daily_stats (
                    date, total_visitors, unique_visitors, total_downloads,
                    successful_downloads, failed_downloads, youtube_downloads,
                    facebook_downloads, instagram_downloads, tiktok_downloads,
                    twitter_downloads, other_downloads
                ) VALUES (?, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)`,
                [today]
            );

            await pool.query(
                `UPDATE daily_stats SET ${column} = ${column} + ?, updated_at = NOW() WHERE date = ?`,
                [increment, today]
            );
        }
    } catch (error) {
        console.error('Error updating daily stats:', error);
    }
}

// ============================================
// DASHBOARD STATS READERS
// ============================================
async function getDashboardStats() {
    try {
        const [stats] = await pool.query('SELECT * FROM dashboard_stats');
        return stats[0] || {};
    } catch (error) {
        console.error('Error getting dashboard stats:', error);
        return {};
    }
}

async function getRecentDownloads(limit = 10) {
    try {
        const [rows] = await pool.query(
            `SELECT d.*, v.device, v.city, v.country
             FROM downloads d
             LEFT JOIN visitors v ON d.visitor_id = v.id
             ORDER BY d.downloaded_at DESC
             LIMIT ?`,
            [limit]
        );
        return rows;
    } catch (error) {
        console.error('Error getting recent downloads:', error);
        return [];
    }
}

async function getRecentVisitors(limit = 20) {
    try {
        const [rows] = await pool.query(
            'SELECT * FROM visitors ORDER BY last_visit DESC LIMIT ?',
            [limit]
        );
        return rows;
    } catch (error) {
        console.error('Error getting recent visitors:', error);
        return [];
    }
}

async function getPlatformStats() {
    try {
        const [rows] = await pool.query(
            'SELECT platform, downloads_count, percentage FROM platform_stats ORDER BY downloads_count DESC'
        );
        return rows;
    } catch (error) {
        console.error('Error getting platform stats:', error);
        return [];
    }
}

async function getTopVideos(limit = 10) {
    try {
        const [rows] = await pool.query(
            'SELECT * FROM top_videos LIMIT ?',
            [limit]
        );
        return rows;
    } catch (error) {
        console.error('Error getting top videos:', error);
        return [];
    }
}

async function getRecentActivity(limit = 50) {
    try {
        const [rows] = await pool.query(
            'SELECT * FROM recent_activity LIMIT ?',
            [limit]
        );
        return rows;
    } catch (error) {
        console.error('Error getting recent activity:', error);
        return [];
    }
}

async function getDailyStats(days = 30) {
    try {
        const [rows] = await pool.query(
            `SELECT * FROM daily_stats
             WHERE date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
             ORDER BY date ASC`,
            [days]
        );
        console.log(`📊 Retrieved ${rows.length} daily stats records from database`);
        if (rows.length > 0) {
            console.log('📊 First record:', rows[0]);
        }
        return rows;
    } catch (error) {
        console.error('Error getting daily stats:', error);
        return [];
    }
}

// ============================================
// MESSAGE FUNCTIONS
// ============================================
async function saveMessage(messageData) {
    try {
        const { fullName, email, subject, message, ip, device, location } = messageData;

        const [result] = await pool.query(
            `INSERT INTO messages (full_name, email, subject, message, ip_address, device, location, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
            [fullName, email, subject, message, ip, device, location]
        );

        await logActivity(
            'info',
            `New message from ${fullName} (${email}) - Subject: ${subject}`,
            null, ip, device, location
        );

        return result.insertId;
    } catch (error) {
        console.error('Error saving message:', error);
        return null;
    }
}

async function getMessages(limit = 20, offset = 0) {
    try {
        const [rows] = await pool.query(
            `SELECT * FROM messages
             ORDER BY created_at DESC
             LIMIT ? OFFSET ?`,
            [limit, offset]
        );
        return rows;
    } catch (error) {
        console.error('Error getting messages:', error);
        return [];
    }
}

async function getUnreadMessagesCount() {
    try {
        const [rows] = await pool.query(
            'SELECT COUNT(*) as count FROM messages WHERE status = "unread"'
        );
        return rows[0].count || 0;
    } catch (error) {
        console.error('Error getting unread messages count:', error);
        return 0;
    }
}

async function getMessageById(id) {
    try {
        const messageId = parseInt(id);
        if (isNaN(messageId) || messageId <= 0) {
            console.error('Invalid message ID:', id);
            return null;
        }

        const [rows] = await pool.query(
            'SELECT * FROM messages WHERE id = ?',
            [messageId]
        );
        return rows[0] || null;
    } catch (error) {
        console.error('Error getting message:', error);
        return null;
    }
}

async function markMessageAsRead(id) {
    try {
        await pool.query(
            'UPDATE messages SET status = "read", read_at = NOW() WHERE id = ?',
            [id]
        );
        return true;
    } catch (error) {
        console.error('Error marking message as read:', error);
        return false;
    }
}

async function markMessageAsReplied(id) {
    try {
        await pool.query(
            'UPDATE messages SET status = "replied", replied_at = NOW() WHERE id = ?',
            [id]
        );
        return true;
    } catch (error) {
        console.error('Error marking message as replied:', error);
        return false;
    }
}

async function deleteMessage(id) {
    try {
        await pool.query('DELETE FROM messages WHERE id = ?', [id]);
        return true;
    } catch (error) {
        console.error('Error deleting message:', error);
        return false;
    }
}

async function getMessagesCount() {
    try {
        const [rows] = await pool.query('SELECT COUNT(*) as count FROM messages');
        return rows[0].count || 0;
    } catch (error) {
        console.error('Error getting messages count:', error);
        return 0;
    }
}

// ============================================
// DOWNLOAD STATUS UPDATE
// ============================================
async function updateDownloadStatus(downloadId, status, errorMessage = null) {
    try {
        await pool.query(
            `UPDATE downloads SET status = ?, completed_at = NOW(), error_message = ? WHERE id = ?`,
            [status, errorMessage, downloadId]
        );

        // Increment success/fail counters exactly once when status finalizes
        if (status === 'completed') {
            await updateDailyStats('successful_downloads', 1);
        } else if (status === 'failed') {
            await updateDailyStats('failed_downloads', 1);
        }
    } catch (error) {
        console.error('Error updating download status:', error);
    }
}

// ============================================
// EXPORTS
// ============================================
module.exports = {
    pool,
    testConnection,
    getOrCreateVisitor,
    logActivity,
    logDownload,
    updateDownloadStatus,
    getDashboardStats,
    getRecentDownloads,
    getRecentVisitors,
    getPlatformStats,
    getTopVideos,
    getRecentActivity,
    getDailyStats,
    updatePlatformStats,
    updateDailyStats,
    // Message functions
    saveMessage,
    getMessages,
    getUnreadMessagesCount,
    getMessageById,
    markMessageAsRead,
    markMessageAsReplied,
    deleteMessage,
    getMessagesCount
};