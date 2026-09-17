-- Create database
CREATE DATABASE IF NOT EXISTS savetubenow;
USE savetubenow;

-- ============================================
-- 1. VISITORS TABLE
-- ============================================
CREATE TABLE IF NOT EXISTS visitors (
    id INT AUTO_INCREMENT PRIMARY KEY,
    device VARCHAR(255) NOT NULL,
    ip_address VARCHAR(45) NOT NULL,
    city VARCHAR(100),
    district VARCHAR(100),
    country VARCHAR(100),
    browser VARCHAR(100),
    os VARCHAR(100),
    user_agent TEXT,
    first_visit DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_visit DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    total_visits INT DEFAULT 1,
    downloads_count INT DEFAULT 0,
    INDEX idx_ip (ip_address),
    INDEX idx_device (device),
    INDEX idx_last_visit (last_visit)
);

-- ============================================
-- 2. DOWNLOADS TABLE
-- ============================================
CREATE TABLE IF NOT EXISTS downloads (
    id INT AUTO_INCREMENT PRIMARY KEY,
    visitor_id INT,
    video_title VARCHAR(500) NOT NULL,
    video_url VARCHAR(500) NOT NULL,
    format VARCHAR(100) NOT NULL,
    format_id VARCHAR(50),
    file_size VARCHAR(50),
    file_size_bytes BIGINT,
    status ENUM('processing', 'completed', 'failed') DEFAULT 'processing',
    error_message TEXT,
    device VARCHAR(255),
    location VARCHAR(255),
    ip_address VARCHAR(45),
    downloaded_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    completed_at DATETIME,
    INDEX idx_visitor (visitor_id),
    INDEX idx_status (status),
    INDEX idx_downloaded_at (downloaded_at),
    FOREIGN KEY (visitor_id) REFERENCES visitors(id) ON DELETE SET NULL
);

-- ============================================
-- 3. PLATFORM STATS TABLE
-- ============================================
CREATE TABLE IF NOT EXISTS platform_stats (
    id INT AUTO_INCREMENT PRIMARY KEY,
    platform VARCHAR(50) NOT NULL UNIQUE,
    downloads_count INT DEFAULT 0,
    percentage DECIMAL(5,2) DEFAULT 0,
    last_updated DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_platform (platform)
);

-- Insert default platforms
INSERT INTO platform_stats (platform, downloads_count) VALUES 
('YouTube', 0),
('Facebook', 0),
('Instagram', 0),
('TikTok', 0),
('Twitter', 0),
('Other', 0)
ON DUPLICATE KEY UPDATE platform = platform;

-- ============================================
-- 4. ACTIVITY LOGS TABLE
-- ============================================
CREATE TABLE IF NOT EXISTS activity_logs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    level ENUM('info', 'warning', 'error') DEFAULT 'info',
    message TEXT NOT NULL,
    visitor_id INT,
    ip_address VARCHAR(45),
    device VARCHAR(255),
    location VARCHAR(255),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_level (level),
    INDEX idx_created_at (created_at),
    INDEX idx_visitor (visitor_id),
    FOREIGN KEY (visitor_id) REFERENCES visitors(id) ON DELETE SET NULL
);

-- ============================================
-- 5. SETTINGS TABLE
-- ============================================
CREATE TABLE IF NOT EXISTS settings (
    id INT AUTO_INCREMENT PRIMARY KEY,
    setting_key VARCHAR(100) NOT NULL UNIQUE,
    setting_value TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_key (setting_key)
);

-- Insert default settings
INSERT INTO settings (setting_key, setting_value) VALUES 
('max_concurrent_downloads', '3'),
('download_timeout', '300'),
('max_file_size', '1024'),
('search_cache_ttl', '600'),
('info_cache_ttl', '900'),
('suggest_cache_ttl', '3600')
ON DUPLICATE KEY UPDATE setting_key = setting_key;

-- ============================================
-- 6. DAILY STATS TABLE (for analytics)
-- ============================================
CREATE TABLE IF NOT EXISTS daily_stats (
    id INT AUTO_INCREMENT PRIMARY KEY,
    date DATE NOT NULL UNIQUE,
    total_visitors INT DEFAULT 0,
    unique_visitors INT DEFAULT 0,
    total_downloads INT DEFAULT 0,
    successful_downloads INT DEFAULT 0,
    failed_downloads INT DEFAULT 0,
    youtube_downloads INT DEFAULT 0,
    facebook_downloads INT DEFAULT 0,
    instagram_downloads INT DEFAULT 0,
    tiktok_downloads INT DEFAULT 0,
    twitter_downloads INT DEFAULT 0,
    other_downloads INT DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_date (date)
);

-- ============================================
-- 7. TOP VIDEOS VIEW (for analytics)
-- ============================================
CREATE OR REPLACE VIEW top_videos AS
SELECT 
    video_title,
    COUNT(*) as download_count,
    MAX(downloaded_at) as last_downloaded
FROM downloads
WHERE status = 'completed'
GROUP BY video_title
ORDER BY download_count DESC
LIMIT 50;

-- ============================================
-- 8. RECENT ACTIVITY VIEW
-- ============================================
CREATE OR REPLACE VIEW recent_activity AS
SELECT 
    al.id,
    al.level,
    al.message,
    al.device,
    al.location,
    al.created_at as time,
    v.ip_address,
    v.city,
    v.country
FROM activity_logs al
LEFT JOIN visitors v ON al.visitor_id = v.id
ORDER BY al.created_at DESC
LIMIT 100;

-- ============================================
-- 9. DASHBOARD STATS VIEW
-- ============================================
CREATE OR REPLACE VIEW dashboard_stats AS
SELECT 
    (SELECT COUNT(*) FROM visitors) as total_visitors,
    (SELECT COUNT(*) FROM downloads WHERE status = 'completed') as total_downloads,
    (SELECT COUNT(*) FROM visitors WHERE last_visit > DATE_SUB(NOW(), INTERVAL 5 MINUTE)) as active_now,
    (SELECT COUNT(*) FROM downloads WHERE status = 'completed') as conversion_rate,
    (SELECT COUNT(DISTINCT ip_address) FROM visitors) as unique_visitors,
    (SELECT COUNT(*) FROM activity_logs) as total_activities,
    (SELECT COUNT(*) FROM downloads WHERE DATE(downloaded_at) = CURDATE()) as downloads_today,
    (SELECT COUNT(*) FROM downloads WHERE YEARWEEK(downloaded_at) = YEARWEEK(NOW())) as downloads_week,
    (SELECT COUNT(*) FROM downloads WHERE MONTH(downloaded_at) = MONTH(NOW()) AND YEAR(downloaded_at) = YEAR(NOW())) as downloads_month
FROM dual;

-- ============================================
-- 10. INDEXES FOR PERFORMANCE
-- ============================================
CREATE INDEX idx_downloads_status_date ON downloads(status, downloaded_at);
CREATE INDEX idx_visitors_last_visit ON visitors(last_visit);
CREATE INDEX idx_activity_logs_created ON activity_logs(created_at DESC);
CREATE INDEX idx_daily_stats_date ON daily_stats(date);