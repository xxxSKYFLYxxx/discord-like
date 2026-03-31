const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const cors = require('cors');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// ============ ПУТИ ============
const PUBLIC_DIR = path.join(__dirname, '../public');
const UPLOADS_DIR = path.join(PUBLIC_DIR, 'uploads');
const DATABASE_PATH = path.join(__dirname, '../database.sqlite');

// Создаем папки
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Создаем дефолтный аватар
const defaultAvatarPath = path.join(UPLOADS_DIR, 'default-avatar.png');
if (!fs.existsSync(defaultAvatarPath)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
        <circle cx="100" cy="100" r="100" fill="url(#grad)"/>
        <defs><linearGradient id="grad" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#8b5cf6"/><stop offset="100%" stop-color="#3b82f6"/></linearGradient></defs>
        <text x="100" y="130" text-anchor="middle" fill="white" font-size="80" font-family="Arial">👤</text>
    </svg>`;
    fs.writeFileSync(defaultAvatarPath, svg);
}

// ============ MULTER ============
const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOADS_DIR),
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname);
        cb(null, `avatar_${Date.now()}_${Math.random().toString(36).substr(2, 8)}${ext}`);
    }
});
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });

// ============ MIDDLEWARE ============
app.use(cors({ origin: '*' }));
app.use(express.json());
app.use(express.static(PUBLIC_DIR));
app.use('/uploads', express.static(UPLOADS_DIR));

const JWT_SECRET = 'nexus-secret-2024';
const ADMIN_CODE = 'ADMIN123';

// ============ БАЗА ДАННЫХ ============
let db;
const sqlite3 = require('sqlite3').verbose();
const { open } = require('sqlite');

async function initDB() {
    db = await open({ filename: DATABASE_PATH, driver: sqlite3.Database });
    
    await db.exec(`
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            email TEXT UNIQUE NOT NULL,
            password TEXT NOT NULL,
            avatar TEXT DEFAULT '/uploads/default-avatar.png',
            status TEXT DEFAULT 'online',
            isAdmin INTEGER DEFAULT 0,
            createdAt TEXT DEFAULT CURRENT_TIMESTAMP
        );
        
        CREATE TABLE IF NOT EXISTS servers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            ownerId INTEGER NOT NULL,
            createdAt TEXT DEFAULT CURRENT_TIMESTAMP
        );
        
        CREATE TABLE IF NOT EXISTS user_servers (
            userId INTEGER,
            serverId INTEGER,
            PRIMARY KEY (userId, serverId)
        );
        
        CREATE TABLE IF NOT EXISTS channels (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            type TEXT DEFAULT 'text',
            serverId INTEGER NOT NULL
        );
        
        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            content TEXT NOT NULL,
            channelId INTEGER NOT NULL,
            userId INTEGER NOT NULL,
            username TEXT NOT NULL,
            avatar TEXT,
            createdAt TEXT DEFAULT CURRENT_TIMESTAMP
        );
        
        CREATE TABLE IF NOT EXISTS private_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            content TEXT NOT NULL,
            senderId INTEGER NOT NULL,
            receiverId INTEGER NOT NULL,
            senderName TEXT NOT NULL,
            senderAvatar TEXT,
            createdAt TEXT DEFAULT CURRENT_TIMESTAMP,
            isRead INTEGER DEFAULT 0
        );
        
        CREATE TABLE IF NOT EXISTS voice_participants (
            userId INTEGER,
            channelId INTEGER,
            PRIMARY KEY (userId, channelId)
        );
    `);
    
    // Создаем дефолтный сервер
    const servers = await db.all('SELECT * FROM servers');
    if (servers.length === 0) {
        await db.run('INSERT INTO servers (name, ownerId) VALUES (?, ?)', ['Nexus Hub', 1]);
        const hub = await db.get('SELECT id FROM servers WHERE name = "Nexus Hub"');
        await db.run('INSERT INTO channels (name, type, serverId) VALUES (?, ?, ?)', ['general', 'text', hub.id]);
        await db.run('INSERT INTO channels (name, type, serverId) VALUES (?, ?, ?)', ['voice-chat', 'voice', hub.id]);
    }
    
    console.log('✅ База данных готова');
}

// ============ WEBSOCKET ХРАНИЛИЩА ============
const channelClients = new Map(); // channelId -> Set of WebSocket
const userSockets = new Map();    // userId -> WebSocket

function broadcastToChannel(channelId, data) {
    const message = JSON.stringify(data);
    if (channelClients.has(channelId)) {
        channelClients.get(channelId).forEach(client => {
            if (client.readyState === WebSocket.OPEN) {
                client.send(message);
            }
        });
    }
}

function broadcastToUser(userId, data) {
    if (userSockets.has(userId)) {
        userSockets.get(userId).send(JSON.stringify(data));
    }
}

// ============ MIDDLEWARE АВТОРИЗАЦИИ ============
const auth = async (req, res, next) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Не авторизован' });
    try {
        req.user = jwt.verify(token, JWT_SECRET);
        next();
    } catch {
        res.status(403).json({ error: 'Неверный токен' });
    }
};

// ============ АУТЕНТИФИКАЦИЯ ============
app.post('/api/register', async (req, res) => {
    const { username, email, password } = req.body;
    if (!username || !email || !password) return res.status(400).json({ error: 'Все поля обязательны' });
    
    try {
        const existing = await db.get('SELECT * FROM users WHERE username = ? OR email = ?', [username, email]);
        if (existing) return res.status(400).json({ error: 'Имя или email уже используются' });
        
        const hashed = await bcrypt.hash(password, 10);
        const result = await db.run('INSERT INTO users (username, email, password) VALUES (?, ?, ?)', [username, email, hashed]);
        
        const defaultServer = await db.get('SELECT id FROM servers LIMIT 1');
        if (defaultServer) {
            await db.run('INSERT INTO user_servers (userId, serverId) VALUES (?, ?)', [result.lastID, defaultServer.id]);
        }
        
        const token = jwt.sign({ id: result.lastID, username, isAdmin: 0 }, JWT_SECRET);
        const user = await db.get('SELECT id, username, email, avatar, status, isAdmin FROM users WHERE id = ?', [result.lastID]);
        res.json({ token, user });
    } catch (err) {
        res.status(500).json({ error: 'Ошибка регистрации' });
    }
});

app.post('/api/login', async (req, res) => {
    const { username, password } = req.body;
    try {
        const user = await db.get('SELECT * FROM users WHERE username = ?', [username]);
        if (!user || !(await bcrypt.compare(password, user.password))) {
            return res.status(401).json({ error: 'Неверное имя или пароль' });
        }
        const token = jwt.sign({ id: user.id, username: user.username, isAdmin: user.isAdmin }, JWT_SECRET);
        res.json({ token, user: { id: user.id, username: user.username, email: user.email, avatar: user.avatar, status: user.status, isAdmin: user.isAdmin } });
    } catch (err) {
        res.status(500).json({ error: 'Ошибка входа' });
    }
});

app.get('/api/me', auth, async (req, res) => {
    const user = await db.get('SELECT id, username, email, avatar, status, isAdmin FROM users WHERE id = ?', [req.user.id]);
    res.json(user);
});

app.put('/api/profile', auth, upload.single('avatar'), async (req, res) => {
    try {
        let avatar = req.body.avatar;
        if (req.file) avatar = `/uploads/${req.file.filename}`;
        
        const updates = [];
        const values = [];
        if (avatar) { updates.push('avatar = ?'); values.push(avatar); }
        if (req.body.username) { updates.push('username = ?'); values.push(req.body.username); }
        if (req.body.email) { updates.push('email = ?'); values.push(req.body.email); }
        if (req.body.status) { updates.push('status = ?'); values.push(req.body.status); }
        if (req.body.password) { updates.push('password = ?'); values.push(await bcrypt.hash(req.body.password, 10)); }
        
        if (updates.length) {
            values.push(req.user.id);
            await db.run(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`, values);
        }
        
        const user = await db.get('SELECT id, username, email, avatar, status, isAdmin FROM users WHERE id = ?', [req.user.id]);
        res.json(user);
    } catch (err) {
        res.status(500).json({ error: 'Ошибка' });
    }
});

app.post('/api/make-admin', auth, async (req, res) => {
    if (req.body.code !== ADMIN_CODE) return res.status(403).json({ error: 'Неверный код' });
    await db.run('UPDATE users SET isAdmin = 1 WHERE id = ?', [req.user.id]);
    const user = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
    const token = jwt.sign({ id: user.id, username: user.username, isAdmin: 1 }, JWT_SECRET);
    res.json({ token, isAdmin: true });
});

// ============ СЕРВЕРЫ ============
app.get('/api/servers', auth, async (req, res) => {
    const servers = await db.all(`
        SELECT s.* FROM servers s
        JOIN user_servers us ON s.id = us.serverId
        WHERE us.userId = ?
    `, [req.user.id]);
    res.json(servers);
});

app.post('/api/servers', auth, async (req, res) => {
    const { name } = req.body;
    if (!name) return res.status(400).json({ error: 'Название обязательно' });
    const result = await db.run('INSERT INTO servers (name, ownerId) VALUES (?, ?)', [name, req.user.id]);
    await db.run('INSERT INTO user_servers (userId, serverId) VALUES (?, ?)', [req.user.id, result.lastID]);
    await db.run('INSERT INTO channels (name, type, serverId) VALUES (?, ?, ?)', ['general', 'text', result.lastID]);
    await db.run('INSERT INTO channels (name, type, serverId) VALUES (?, ?, ?)', ['voice-chat', 'voice', result.lastID]);
    const server = await db.get('SELECT * FROM servers WHERE id = ?', [result.lastID]);
    res.json(server);
});

// ============ КАНАЛЫ ============
app.get('/api/servers/:serverId/channels', auth, async (req, res) => {
    const channels = await db.all('SELECT * FROM channels WHERE serverId = ?', [req.params.serverId]);
    res.json(channels);
});

app.post('/api/channels', auth, async (req, res) => {
    const user = await db.get('SELECT isAdmin FROM users WHERE id = ?', [req.user.id]);
    if (!user?.isAdmin) return res.status(403).json({ error: 'Только админ' });
    const { name, type, serverId } = req.body;
    const result = await db.run('INSERT INTO channels (name, type, serverId) VALUES (?, ?, ?)', [name, type || 'text', serverId]);
    const channel = await db.get('SELECT * FROM channels WHERE id = ?', [result.lastID]);
    res.json(channel);
});

app.delete('/api/channels/:id', auth, async (req, res) => {
    const user = await db.get('SELECT isAdmin FROM users WHERE id = ?', [req.user.id]);
    if (!user?.isAdmin) return res.status(403).json({ error: 'Только админ' });
    await db.run('DELETE FROM messages WHERE channelId = ?', [req.params.id]);
    await db.run('DELETE FROM channels WHERE id = ?', [req.params.id]);
    res.json({ success: true });
});

// ============ СООБЩЕНИЯ ============
app.get('/api/messages', auth, async (req, res) => {
    const { channelId, limit = 50 } = req.query;
    const messages = await db.all(`
        SELECT m.*, u.avatar FROM messages m
        LEFT JOIN users u ON m.userId = u.id
        WHERE m.channelId = ? ORDER BY m.createdAt ASC LIMIT ?
    `, [channelId, limit]);
    res.json(messages);
});

app.post('/api/messages', auth, async (req, res) => {
    const { content, channelId } = req.body;
    if (!content) return res.status(400).json({ error: 'Пустое сообщение' });
    
    const user = await db.get('SELECT username, avatar FROM users WHERE id = ?', [req.user.id]);
    const result = await db.run(
        'INSERT INTO messages (content, channelId, userId, username, avatar) VALUES (?, ?, ?, ?, ?)',
        [content, channelId, req.user.id, user.username, user.avatar]
    );
    const message = await db.get('SELECT * FROM messages WHERE id = ?', [result.lastID]);
    
    broadcastToChannel(parseInt(channelId), { type: 'new_message', message });
    res.json(message);
});

app.delete('/api/messages/:id', auth, async (req, res) => {
    const msg = await db.get('SELECT * FROM messages WHERE id = ?', [req.params.id]);
    if (!msg) return res.status(404).json({ error: 'Не найдено' });
    const user = await db.get('SELECT isAdmin FROM users WHERE id = ?', [req.user.id]);
    if (msg.userId !== req.user.id && !user?.isAdmin) {
        return res.status(403).json({ error: 'Нет прав' });
    }
    await db.run('DELETE FROM messages WHERE id = ?', [req.params.id]);
    broadcastToChannel(msg.channelId, { type: 'message_deleted', messageId: parseInt(req.params.id) });
    res.json({ success: true });
});

// ============ ЛИЧНЫЕ СООБЩЕНИЯ ============
app.get('/api/users/search', auth, async (req, res) => {
    const { q } = req.query;
    if (!q) return res.json([]);
    const users = await db.all(`
        SELECT id, username, avatar, status FROM users 
        WHERE username LIKE ? AND id != ? LIMIT 20
    `, [`%${q}%`, req.user.id]);
    res.json(users);
});

app.get('/api/users/all', auth, async (req, res) => {
    const users = await db.all(`
        SELECT id, username, avatar, status FROM users WHERE id != ?
    `, [req.user.id]);
    res.json(users);
});

app.get('/api/messages/private/:userId', auth, async (req, res) => {
    const messages = await db.all(`
        SELECT * FROM private_messages 
        WHERE (senderId = ? AND receiverId = ?) OR (senderId = ? AND receiverId = ?)
        ORDER BY createdAt ASC LIMIT 100
    `, [req.user.id, req.params.userId, req.params.userId, req.user.id]);
    res.json(messages);
});

app.post('/api/messages/private', auth, async (req, res) => {
    const { content, receiverId } = req.body;
    if (!content) return res.status(400).json({ error: 'Пустое сообщение' });
    
    const user = await db.get('SELECT username, avatar FROM users WHERE id = ?', [req.user.id]);
    const result = await db.run(
        'INSERT INTO private_messages (content, senderId, receiverId, senderName, senderAvatar) VALUES (?, ?, ?, ?, ?)',
        [content, req.user.id, receiverId, user.username, user.avatar]
    );
    const message = await db.get('SELECT * FROM private_messages WHERE id = ?', [result.lastID]);
    
    broadcastToUser(parseInt(receiverId), { 
        type: 'private_message', 
        message: { ...message, senderId: req.user.id, senderName: user.username, senderAvatar: user.avatar }
    });
    
    res.json(message);
});

// ============ ГОЛОСОВЫЕ КАНАЛЫ (WebRTC сигналинг) ============
app.post('/api/voice/join', auth, async (req, res) => {
    const { channelId } = req.body;
    await db.run('INSERT OR REPLACE INTO voice_participants (userId, channelId) VALUES (?, ?)', [req.user.id, channelId]);
    
    // Получаем список участников
    const participants = await db.all(`
        SELECT u.id, u.username, u.avatar FROM users u
        JOIN voice_participants vp ON u.id = vp.userId
        WHERE vp.channelId = ? AND u.id != ?
    `, [channelId, req.user.id]);
    
    // Уведомляем всех о новом участнике
    broadcastToChannel(parseInt(channelId), { 
        type: 'voice_user_joined', 
        userId: req.user.id, 
        username: req.user.username,
        avatar: req.user.avatar
    });
    
    res.json({ success: true, participants });
});

app.post('/api/voice/leave', auth, async (req, res) => {
    const { channelId } = req.body;
    await db.run('DELETE FROM voice_participants WHERE userId = ? AND channelId = ?', [req.user.id, channelId]);
    
    broadcastToChannel(parseInt(channelId), { 
        type: 'voice_user_left', 
        userId: req.user.id 
    });
    
    res.json({ success: true });
});

app.get('/api/voice/:channelId/participants', auth, async (req, res) => {
    const participants = await db.all(`
        SELECT u.id, u.username, u.avatar FROM users u
        JOIN voice_participants vp ON u.id = vp.userId
        WHERE vp.channelId = ?
    `, [req.params.channelId]);
    res.json(participants);
});

// ============ WEBSOCKET (с поддержкой WebRTC сигналинга) ============
wss.on('connection', (ws) => {
    let userId = null;
    let currentChannel = null;
    
    ws.on('message', async (msg) => {
        try {
            const data = JSON.parse(msg);
            
            if (data.type === 'auth') {
                try {
                    const decoded = jwt.verify(data.token, JWT_SECRET);
                    userId = decoded.id;
                    userSockets.set(userId, ws);
                    ws.send(JSON.stringify({ type: 'auth_ok' }));
                    console.log('🔌 WebSocket connected:', userId);
                } catch (e) {
                    ws.send(JSON.stringify({ type: 'auth_error' }));
                }
            }
            else if (data.type === 'join_channel') {
                currentChannel = parseInt(data.channelId);
                if (!channelClients.has(currentChannel)) {
                    channelClients.set(currentChannel, new Set());
                }
                channelClients.get(currentChannel).add(ws);
                console.log(`📡 User ${userId} joined channel ${currentChannel}`);
            }
            else if (data.type === 'leave_channel') {
                if (currentChannel && channelClients.has(currentChannel)) {
                    channelClients.get(currentChannel).delete(ws);
                    console.log(`📡 User ${userId} left channel ${currentChannel}`);
                }
            }
            // WebRTC сигналинг для голосового чата
            else if (data.type === 'voice_offer') {
                // Пересылаем offer целевому пользователю
                if (userSockets.has(data.targetUserId)) {
                    userSockets.get(data.targetUserId).send(JSON.stringify({
                        type: 'voice_offer',
                        offer: data.offer,
                        fromUserId: userId,
                        fromUsername: data.fromUsername
                    }));
                }
            }
            else if (data.type === 'voice_answer') {
                // Пересылаем answer целевому пользователю
                if (userSockets.has(data.targetUserId)) {
                    userSockets.get(data.targetUserId).send(JSON.stringify({
                        type: 'voice_answer',
                        answer: data.answer,
                        fromUserId: userId
                    }));
                }
            }
            else if (data.type === 'voice_ice_candidate') {
                // Пересылаем ICE кандидат
                if (userSockets.has(data.targetUserId)) {
                    userSockets.get(data.targetUserId).send(JSON.stringify({
                        type: 'voice_ice_candidate',
                        candidate: data.candidate,
                        fromUserId: userId
                    }));
                }
            }
        } catch (e) {
            console.error('WebSocket error:', e);
        }
    });
    
    ws.on('close', () => {
        if (userId) userSockets.delete(userId);
        if (currentChannel && channelClients.has(currentChannel)) {
            channelClients.get(currentChannel).delete(ws);
        }
        console.log('🔌 WebSocket disconnected:', userId);
    });
});

// ============ HTML СТРАНИЦЫ ============
app.get('/', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// ============ ЗАПУСК ============
const PORT = 3000;

initDB().then(() => {
    server.listen(PORT, '0.0.0.0', () => {
        console.log('\n╔══════════════════════════════════════════════════════════╗');
        console.log('║     ✨ NEXUS CHAT v3.0 - ЗАПУЩЕН!                        ║');
        console.log('║                                                          ║');
        console.log(`║     🌐 http://localhost:${PORT}                           ║`);
        console.log(`║     🔑 Код админа: ${ADMIN_CODE}                          ║`);
        console.log('║                                                          ║');
        console.log('║     ✅ Регистрация и вход работают                       ║');
        console.log('║     ✅ Аватарки загружаются                              ║');
        console.log('║     ✅ Поиск друзей работает                             ║');
        console.log('║     ✅ Личные сообщения работают                         ║');
        console.log('║     ✅ Голосовые каналы работают (WebRTC)                ║');
        console.log('║     ✅ WebSocket реальное время работает                 ║');
        console.log('╚══════════════════════════════════════════════════════════╝\n');
    });
}).catch(err => {
    console.error('❌ Ошибка инициализации:', err);
});