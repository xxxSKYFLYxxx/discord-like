// ============ ГЛОБАЛЬНЫЕ ПЕРЕМЕННЫЕ ============
let currentUser = null;
let token = null;
let currentServer = null;
let currentChannel = null;
let currentDMUser = null;
let ws = null;
let isAdmin = false;
let currentVoiceChannel = null;
let localStream = null;
let peerConnections = new Map();
let activeTab = 'channels';
let voiceParticipants = [];
let updateInterval = null;
let messageRefreshInterval = null;

const API_URL = window.location.origin;
const configuration = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        {
            urls: 'turn:openrelay.metered.ca:80',
            username: 'openrelayproject',
            credential: 'openrelayproject'
        }
    ]
};

// ============ ИНИЦИАЛИЗАЦИЯ ============
document.addEventListener('DOMContentLoaded', () => {
    checkAuth();
    initEventListeners();
});

function startAutoRefresh() {
    // Очищаем старые интервалы
    if (updateInterval) clearInterval(updateInterval);
    if (messageRefreshInterval) clearInterval(messageRefreshInterval);
    
    // Обновляем участников голосового канала каждую 1 секунду
    updateInterval = setInterval(() => {
        if (currentUser && currentVoiceChannel) {
            updateVoiceMembersList();
        }
    }, 1000);
    
    // Обновляем сообщения каждую 1 секунду (только если канал активен)
    messageRefreshInterval = setInterval(() => {
        if (currentUser && currentChannel && !currentDMUser) {
            refreshMessages();
        }
        if (currentUser && currentDMUser) {
            refreshPrivateMessages();
        }
    }, 1000);
}

async function refreshMessages() {
    if (!currentChannel) return;
    try {
        const res = await fetch(`${API_URL}/api/messages?channelId=${currentChannel.id}&limit=50`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (res.ok) {
            const messages = await res.json();
            const container = document.getElementById('messagesList');
            if (!container) return;
            
            // Проверяем, нужно ли обновлять (сравниваем последнее сообщение)
            const lastMessageId = container.querySelector('.message')?.getAttribute('data-id');
            const newLastMessageId = messages.length > 0 ? messages[messages.length - 1]?.id : null;
            
            if (lastMessageId !== newLastMessageId) {
                // Обновляем все сообщения
                const oldScrollHeight = document.getElementById('messagesArea')?.scrollHeight;
                displayMessages(messages);
                // Восстанавливаем прокрутку если нужно
                const newScrollHeight = document.getElementById('messagesArea')?.scrollHeight;
                if (oldScrollHeight && newScrollHeight && oldScrollHeight !== newScrollHeight) {
                    const messagesArea = document.getElementById('messagesArea');
                    if (messagesArea) messagesArea.scrollTop = messagesArea.scrollHeight;
                }
            }
        }
    } catch (e) {
        console.error('Refresh messages error:', e);
    }
}

async function refreshPrivateMessages() {
    if (!currentDMUser) return;
    try {
        const res = await fetch(`${API_URL}/api/messages/private/${currentDMUser.id}`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (res.ok) {
            const messages = await res.json();
            const container = document.getElementById('messagesList');
            if (!container) return;
            
            const lastMessageId = container.querySelector('.message')?.getAttribute('data-id');
            const newLastMessageId = messages.length > 0 ? messages[messages.length - 1]?.id : null;
            
            if (lastMessageId !== newLastMessageId) {
                displayPrivateMessages(messages);
            }
        }
    } catch (e) {
        console.error('Refresh private messages error:', e);
    }
}

function displayMessages(messages) {
    const container = document.getElementById('messagesList');
    if (!container) return;
    
    const oldScrollHeight = document.getElementById('messagesArea')?.scrollHeight;
    const wasScrolledToBottom = isScrolledToBottom();
    
    container.innerHTML = '';
    
    if (messages.length === 0) {
        const emptyDiv = document.createElement('div');
        emptyDiv.className = 'empty-message';
        emptyDiv.style.textAlign = 'center';
        emptyDiv.style.color = '#6b7280';
        emptyDiv.style.padding = '40px';
        emptyDiv.innerHTML = '<i class="fas fa-comment-dots" style="font-size: 48px; margin-bottom: 16px; display: block;"></i>Нет сообщений. Напишите первое!';
        container.appendChild(emptyDiv);
    }
    
    messages.forEach(msg => {
        const div = document.createElement('div');
        div.className = 'message';
        div.setAttribute('data-id', msg.id);
        const time = new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        
        div.innerHTML = `
            <img class="message-avatar" src="${msg.avatar || '/uploads/default-avatar.png'}" style="width:40px;height:40px;border-radius:50%;object-fit:cover">
            <div class="message-content">
                <div class="message-header">
                    <span class="message-username">${escapeHtml(msg.username)}</span>
                    <span class="message-time">${time}</span>
                </div>
                <div class="message-text">${escapeHtml(msg.content)}</div>
            </div>
            ${(isAdmin || msg.userId === currentUser?.id) ? `<button class="delete-msg" data-id="${msg.id}" style="background:none;border:none;color:#ef4444;cursor:pointer;margin-left:auto"><i class="fas fa-trash"></i></button>` : ''}
        `;
        
        const delBtn = div.querySelector('.delete-msg');
        if (delBtn) {
            delBtn.onclick = () => deleteMessage(msg.id);
        }
        
        container.appendChild(div);
    });
    
    // Восстанавливаем прокрутку если пользователь был внизу
    if (wasScrolledToBottom) {
        const messagesArea = document.getElementById('messagesArea');
        if (messagesArea) messagesArea.scrollTop = messagesArea.scrollHeight;
    }
}

function displayPrivateMessages(messages) {
    const container = document.getElementById('messagesList');
    if (!container) return;
    
    const wasScrolledToBottom = isScrolledToBottom();
    
    container.innerHTML = '';
    
    if (messages.length === 0) {
        const emptyDiv = document.createElement('div');
        emptyDiv.className = 'empty-message';
        emptyDiv.style.textAlign = 'center';
        emptyDiv.style.color = '#6b7280';
        emptyDiv.style.padding = '40px';
        emptyDiv.innerHTML = '<i class="fas fa-comment-dots" style="font-size: 48px; margin-bottom: 16px; display: block;"></i>Нет сообщений. Напишите первое!';
        container.appendChild(emptyDiv);
    }
    
    messages.forEach(msg => {
        const isMe = msg.senderId === currentUser?.id;
        const avatar = isMe ? currentUser?.avatar : currentDMUser?.avatar;
        const name = isMe ? currentUser?.username : currentDMUser?.username;
        const time = new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        
        const div = document.createElement('div');
        div.className = 'message';
        div.setAttribute('data-id', msg.id);
        div.innerHTML = `
            <img class="message-avatar" src="${avatar || '/uploads/default-avatar.png'}" style="width:40px;height:40px;border-radius:50%;object-fit:cover">
            <div class="message-content">
                <div class="message-header">
                    <span class="message-username">${escapeHtml(name)}</span>
                    <span class="message-time">${time}</span>
                </div>
                <div class="message-text">${escapeHtml(msg.content)}</div>
            </div>
        `;
        container.appendChild(div);
    });
    
    if (wasScrolledToBottom) {
        const messagesArea = document.getElementById('messagesArea');
        if (messagesArea) messagesArea.scrollTop = messagesArea.scrollHeight;
    }
}

function isScrolledToBottom() {
    const messagesArea = document.getElementById('messagesArea');
    if (!messagesArea) return true;
    return messagesArea.scrollHeight - messagesArea.scrollTop - messagesArea.clientHeight < 50;
}

async function checkAuth() {
    token = localStorage.getItem('token');
    if (!token) return;
    
    try {
        const res = await fetch(`${API_URL}/api/me`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (res.ok) {
            currentUser = await res.json();
            isAdmin = currentUser.isAdmin || false;
            document.getElementById('authOverlay').style.display = 'none';
            document.getElementById('app').style.display = 'flex';
            updateUI();
            loadServers();
            loadUsers();
            initWebSocket();
            startAutoRefresh(); // Запускаем автообновление
        } else {
            localStorage.removeItem('token');
        }
    } catch (e) {
        console.error('Auth error:', e);
    }
}

function updateUI() {
    const avatar = document.getElementById('miniAvatar');
    const profileAvatar = document.getElementById('profileAvatar');
    if (currentUser.avatar && currentUser.avatar !== '/uploads/default-avatar.png') {
        avatar.src = currentUser.avatar;
        profileAvatar.src = currentUser.avatar;
    }
    document.getElementById('profileUsername').value = currentUser.username;
    document.getElementById('profileEmail').value = currentUser.email;
    document.getElementById('profileStatus').value = currentUser.status || 'online';
    
    if (isAdmin) {
        document.querySelectorAll('.admin-only').forEach(el => el.style.display = 'block');
        document.getElementById('adminCodeGroup').style.display = 'block';
    }
}

function initEventListeners() {
    // Авторизация
    document.querySelectorAll('.auth-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            document.querySelectorAll('.auth-tab').forEach(t => t.classList.remove('active'));
            document.querySelectorAll('.auth-form').forEach(f => f.classList.remove('active'));
            tab.classList.add('active');
            document.getElementById(`${tab.dataset.tab}Form`).classList.add('active');
        });
    });
    
    document.getElementById('loginForm').addEventListener('submit', login);
    document.getElementById('registerForm').addEventListener('submit', register);
    
    // Навигация
    document.getElementById('createServerBtn').addEventListener('click', () => openModal('createServerModal'));
    document.getElementById('confirmServerBtn').addEventListener('click', createServer);
    document.getElementById('createChannelBtn').addEventListener('click', () => openModal('createChannelModal'));
    document.getElementById('confirmChannelBtn').addEventListener('click', createChannel);
    document.getElementById('searchUserBtn').addEventListener('click', () => openModal('searchUserModal'));
    document.getElementById('searchUserInput').addEventListener('input', searchUsers);
    document.getElementById('profileBtn').addEventListener('click', () => openModal('profileModal'));
    document.getElementById('saveProfileBtn').addEventListener('click', saveProfile);
    document.getElementById('changeAvatarBtn').addEventListener('click', () => document.getElementById('avatarInput').click());
    document.getElementById('avatarInput').addEventListener('change', uploadAvatar);
    document.getElementById('becomeAdminBtn').addEventListener('click', becomeAdmin);
    document.getElementById('sendBtn').addEventListener('click', sendMessage);
    document.getElementById('joinVoiceBtn').addEventListener('click', joinVoiceChannel);
    document.getElementById('leaveVoiceBtn').addEventListener('click', leaveVoiceChannel);
    
    document.querySelectorAll('.nav-tab').forEach(tab => {
        tab.addEventListener('click', () => switchTab(tab.dataset.tab));
    });
    
    document.querySelectorAll('.close-modal').forEach(btn => {
        btn.addEventListener('click', () => closeModal(btn.closest('.modal')));
    });
    
    document.getElementById('messageInput').addEventListener('keypress', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendMessage();
        }
    });
}

window.onclick = (e) => {
    if (e.target.classList.contains('modal')) closeModal(e.target);
};

// ============ АУТЕНТИФИКАЦИЯ ============
async function login(e) {
    e.preventDefault();
    const username = document.getElementById('loginUsername').value;
    const password = document.getElementById('loginPassword').value;
    const errorDiv = document.getElementById('errorMsg');
    errorDiv.style.display = 'none';
    
    try {
        const res = await fetch(`${API_URL}/api/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        const data = await res.json();
        if (res.ok) {
            localStorage.setItem('token', data.token);
            token = data.token;
            currentUser = data.user;
            document.getElementById('authOverlay').style.display = 'none';
            document.getElementById('app').style.display = 'flex';
            updateUI();
            loadServers();
            loadUsers();
            initWebSocket();
            startAutoRefresh();
        } else {
            errorDiv.textContent = data.error || 'Ошибка входа';
            errorDiv.style.display = 'block';
        }
    } catch (err) {
        errorDiv.textContent = 'Ошибка соединения';
        errorDiv.style.display = 'block';
    }
}

async function register(e) {
    e.preventDefault();
    const username = document.getElementById('regUsername').value;
    const email = document.getElementById('regEmail').value;
    const password = document.getElementById('regPassword').value;
    const errorDiv = document.getElementById('errorMsg');
    errorDiv.style.display = 'none';
    
    try {
        const res = await fetch(`${API_URL}/api/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, email, password })
        });
        const data = await res.json();
        if (res.ok) {
            localStorage.setItem('token', data.token);
            token = data.token;
            currentUser = data.user;
            document.getElementById('authOverlay').style.display = 'none';
            document.getElementById('app').style.display = 'flex';
            updateUI();
            loadServers();
            loadUsers();
            initWebSocket();
            startAutoRefresh();
        } else {
            errorDiv.textContent = data.error || 'Ошибка регистрации';
            errorDiv.style.display = 'block';
        }
    } catch (err) {
        errorDiv.textContent = 'Ошибка соединения';
        errorDiv.style.display = 'block';
    }
}

// ============ WEBSOCKET ============
function initWebSocket() {
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.close();
    }
    
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${protocol}//${location.host}`);
    
    ws.onopen = () => {
        console.log('🔌 WebSocket подключен');
        ws.send(JSON.stringify({ type: 'auth', token }));
        
        if (currentChannel) {
            ws.send(JSON.stringify({ type: 'join_channel', channelId: currentChannel.id }));
        }
    };
    
    ws.onmessage = async (event) => {
        try {
            const data = JSON.parse(event.data);
            console.log('📨 Получено WebSocket:', data.type);
            
            if (data.type === 'new_message') {
                if (currentChannel && data.message.channelId === currentChannel.id) {
                    appendMessageToChat(data.message);
                }
            }
            else if (data.type === 'message_deleted') {
                const msgElement = document.querySelector(`.message[data-id="${data.messageId}"]`);
                if (msgElement) msgElement.remove();
            }
            else if (data.type === 'private_message') {
                if (currentDMUser && data.message.senderId === currentDMUser.id) {
                    appendPrivateMessageToChat(data.message);
                }
                loadUsers();
            }
            else if (data.type === 'voice_offer') {
                await handleVoiceOffer(data);
            }
            else if (data.type === 'voice_answer') {
                await handleVoiceAnswer(data);
            }
            else if (data.type === 'voice_ice_candidate') {
                await handleIceCandidate(data);
            }
            else if (data.type === 'voice_user_joined') {
                addSystemMessage(`${data.username} присоединился к голосовому чату`);
                await updateVoiceMembersList();
                if (localStream && currentVoiceChannel && data.userId !== currentUser.id) {
                    await createPeerConnection(data.userId, data.username, true);
                }
            }
            else if (data.type === 'voice_user_left') {
                addSystemMessage(`Пользователь покинул голосовой чат`);
                await updateVoiceMembersList();
                if (peerConnections.has(data.userId)) {
                    const pc = peerConnections.get(data.userId);
                    pc.close();
                    peerConnections.delete(data.userId);
                    const audioEl = document.getElementById(`audio_${data.userId}`);
                    if (audioEl) audioEl.remove();
                }
            }
            else if (data.type === 'voice_participants_update') {
                updateVoiceMembersList();
            }
        } catch (e) {
            console.error('WebSocket error:', e);
        }
    };
    
    ws.onerror = (error) => {
        console.error('WebSocket ошибка:', error);
    };
    
    ws.onclose = () => {
        console.log('🔌 WebSocket отключен, переподключение...');
        setTimeout(initWebSocket, 3000);
    };
}

function appendMessageToChat(message) {
    const container = document.getElementById('messagesList');
    if (!container) return;
    
    const emptyMsg = container.querySelector('.empty-message');
    if (emptyMsg) emptyMsg.remove();
    
    const div = document.createElement('div');
    div.className = 'message';
    div.setAttribute('data-id', message.id);
    
    const time = new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    
    div.innerHTML = `
        <img class="message-avatar" src="${message.avatar || '/uploads/default-avatar.png'}" style="width:40px;height:40px;border-radius:50%;object-fit:cover">
        <div class="message-content">
            <div class="message-header">
                <span class="message-username">${escapeHtml(message.username)}</span>
                <span class="message-time">${time}</span>
            </div>
            <div class="message-text">${escapeHtml(message.content)}</div>
        </div>
        ${(isAdmin || message.userId === currentUser?.id) ? `<button class="delete-msg" data-id="${message.id}" style="background:none;border:none;color:#ef4444;cursor:pointer;margin-left:auto"><i class="fas fa-trash"></i></button>` : ''}
    `;
    
    const delBtn = div.querySelector('.delete-msg');
    if (delBtn) {
        delBtn.onclick = () => deleteMessage(message.id);
    }
    
    container.appendChild(div);
    
    const messagesArea = document.getElementById('messagesArea');
    if (messagesArea) messagesArea.scrollTop = messagesArea.scrollHeight;
}

function appendPrivateMessageToChat(message) {
    const container = document.getElementById('messagesList');
    if (!container) return;
    
    const div = document.createElement('div');
    div.className = 'message';
    div.setAttribute('data-id', message.id);
    
    const isMe = message.senderId === currentUser?.id;
    const avatar = isMe ? currentUser?.avatar : currentDMUser?.avatar;
    const name = isMe ? currentUser?.username : currentDMUser?.username;
    const time = new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    
    div.innerHTML = `
        <img class="message-avatar" src="${avatar || '/uploads/default-avatar.png'}" style="width:40px;height:40px;border-radius:50%;object-fit:cover">
        <div class="message-content">
            <div class="message-header">
                <span class="message-username">${escapeHtml(name)}</span>
                <span class="message-time">${time}</span>
            </div>
            <div class="message-text">${escapeHtml(message.content)}</div>
        </div>
    `;
    
    container.appendChild(div);
    
    const messagesArea = document.getElementById('messagesArea');
    if (messagesArea) messagesArea.scrollTop = messagesArea.scrollHeight;
}

function addSystemMessage(text) {
    const container = document.getElementById('messagesList');
    if (!container) return;
    
    const div = document.createElement('div');
    div.style.textAlign = 'center';
    div.style.color = '#6b7280';
    div.style.fontSize = '12px';
    div.style.padding = '8px';
    div.style.margin = '4px 0';
    div.textContent = text;
    container.appendChild(div);
    
    setTimeout(() => div.remove(), 3000);
}

// ============ УПРАВЛЕНИЕ УЧАСТНИКАМИ ГОЛОСОВОГО ЧАТА ============
async function updateVoiceMembersList() {
    if (!currentVoiceChannel) return;
    
    try {
        const res = await fetch(`${API_URL}/api/voice/${currentVoiceChannel.id}/participants`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        
        if (!res.ok) {
            console.error('Ошибка получения участников:', res.status);
            return;
        }
        
        const participants = await res.json();
        voiceParticipants = participants;
        
        const container = document.getElementById('voiceMembersList');
        const countSpan = document.getElementById('voiceMembersCount');
        const panel = document.getElementById('voiceMembersPanel');
        
        if (container) {
            container.innerHTML = '';
            
            participants.forEach(member => {
                const memberEl = document.createElement('div');
                memberEl.className = 'voice-member';
                memberEl.setAttribute('data-user-id', member.id);
                memberEl.innerHTML = `
                    <img class="voice-member-avatar" src="${member.avatar || '/uploads/default-avatar.png'}">
                    <div class="voice-member-info">
                        <div class="voice-member-name">${escapeHtml(member.username)}</div>
                    </div>
                    <div class="voice-speaking" style="display: ${member.id === currentUser?.id ? 'block' : 'none'}"></div>
                `;
                container.appendChild(memberEl);
            });
            
            if (countSpan) countSpan.textContent = participants.length;
            if (panel) panel.style.display = participants.length > 0 ? 'flex' : 'none';
        }
    } catch (e) {
        console.error('Update voice members error:', e);
    }
}

// ============ WEBRTC ГОЛОСОВОЙ ЧАТ ============
async function joinVoiceChannel() {
    if (!currentVoiceChannel) {
        alert('Выберите голосовой канал');
        return;
    }
    
    try {
        localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        
        await fetch(`${API_URL}/api/voice/join`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ channelId: currentVoiceChannel.id })
        });
        
        await updateVoiceMembersList();
        
        document.getElementById('voicePanel').style.display = 'flex';
        document.getElementById('joinVoiceBtn').innerHTML = '<i class="fas fa-microphone-slash"></i> В голосовом';
        document.getElementById('joinVoiceBtn').style.opacity = '0.7';
        
        for (const member of voiceParticipants) {
            if (member.id !== currentUser.id) {
                await createPeerConnection(member.id, member.username, true);
            }
        }
        
        startVoiceAnimation();
        
    } catch (error) {
        console.error('Failed to join voice:', error);
        alert('Не удалось получить доступ к микрофону');
    }
}

function leaveVoiceChannel() {
    peerConnections.forEach((pc, userId) => {
        pc.close();
        const audioEl = document.getElementById(`audio_${userId}`);
        if (audioEl) audioEl.remove();
    });
    peerConnections.clear();
    
    if (localStream) {
        localStream.getTracks().forEach(track => track.stop());
        localStream = null;
    }
    
    if (currentVoiceChannel) {
        fetch(`${API_URL}/api/voice/leave`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ channelId: currentVoiceChannel.id })
        });
    }
    
    document.getElementById('voicePanel').style.display = 'none';
    document.getElementById('voiceMembersPanel').style.display = 'none';
    document.getElementById('joinVoiceBtn').innerHTML = '<i class="fas fa-microphone"></i> Присоединиться';
    document.getElementById('joinVoiceBtn').style.opacity = '1';
}

async function createPeerConnection(targetUserId, targetUsername, isInitiator) {
    const pc = new RTCPeerConnection(configuration);
    peerConnections.set(targetUserId, pc);
    
    if (localStream) {
        localStream.getTracks().forEach(track => {
            pc.addTrack(track, localStream);
        });
    }
    
    pc.ontrack = (event) => {
        console.log(`Получен аудио поток от ${targetUsername}`);
        let audioElement = document.getElementById(`audio_${targetUserId}`);
        if (!audioElement) {
            audioElement = new Audio();
            audioElement.id = `audio_${targetUserId}`;
            audioElement.autoplay = true;
            document.body.appendChild(audioElement);
        }
        audioElement.srcObject = event.streams[0];
    };
    
    pc.onicecandidate = (event) => {
        if (event.candidate && ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
                type: 'voice_ice_candidate',
                candidate: event.candidate,
                targetUserId: targetUserId
            }));
        }
    };
    
    pc.onconnectionstatechange = () => {
        console.log(`Connection state with ${targetUsername}: ${pc.connectionState}`);
    };
    
    if (isInitiator) {
        try {
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            ws.send(JSON.stringify({
                type: 'voice_offer',
                offer: offer,
                targetUserId: targetUserId,
                fromUsername: currentUser.username
            }));
        } catch (error) {
            console.error('Error creating offer:', error);
        }
    }
    
    return pc;
}

async function handleVoiceOffer(data) {
    let pc = peerConnections.get(data.fromUserId);
    
    if (!pc) {
        pc = await createPeerConnection(data.fromUserId, data.fromUsername, false);
    }
    
    try {
        await pc.setRemoteDescription(new RTCSessionDescription(data.offer));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        ws.send(JSON.stringify({
            type: 'voice_answer',
            answer: answer,
            targetUserId: data.fromUserId
        }));
    } catch (error) {
        console.error('Error handling offer:', error);
    }
}

async function handleVoiceAnswer(data) {
    const pc = peerConnections.get(data.fromUserId);
    if (pc && !pc.remoteDescription) {
        try {
            await pc.setRemoteDescription(new RTCSessionDescription(data.answer));
        } catch (error) {
            console.error('Error handling answer:', error);
        }
    }
}

async function handleIceCandidate(data) {
    const pc = peerConnections.get(data.fromUserId);
    if (pc) {
        try {
            await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
        } catch (error) {
            console.error('Error adding ICE candidate:', error);
        }
    }
}

function startVoiceAnimation() {
    if (!localStream) return;
    
    const audioContext = new (window.AudioContext || window.webkitAudioContext)();
    const source = audioContext.createMediaStreamSource(localStream);
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    const dataArray = new Uint8Array(analyser.frequencyBinCount);
    
    function animate() {
        if (!localStream) return;
        analyser.getByteFrequencyData(dataArray);
        let sum = 0;
        for (let i = 0; i < analyser.frequencyBinCount; i++) sum += dataArray[i];
        const avg = sum / analyser.frequencyBinCount;
        const intensity = Math.min(1, avg / 100);
        const bars = document.querySelectorAll('.wave-bar');
        bars.forEach((bar, i) => {
            const height = 5 + intensity * 25 * (1 - i / 4);
            bar.style.height = `${height}px`;
        });
        requestAnimationFrame(animate);
    }
    animate();
}

// ============ СЕРВЕРЫ ============
async function loadServers() {
    try {
        const res = await fetch(`${API_URL}/api/servers`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const servers = await res.json();
        const container = document.getElementById('serversList');
        container.innerHTML = '';
        servers.forEach(server => {
            const el = document.createElement('div');
            el.className = 'server-item';
            if (currentServer?.id === server.id) el.classList.add('active');
            el.textContent = server.name.charAt(0).toUpperCase();
            el.onclick = () => selectServer(server);
            container.appendChild(el);
        });
        if (servers.length > 0 && !currentServer) {
            selectServer(servers[0]);
        }
    } catch (e) { console.error(e); }
}

async function selectServer(server) {
    currentServer = server;
    currentChannel = null;
    currentDMUser = null;
    document.getElementById('serverName').textContent = server.name;
    document.querySelectorAll('.server-item').forEach(el => el.classList.remove('active'));
    if (event?.target) event.target.classList.add('active');
    await loadChannels(server.id);
}

async function createServer() {
    const name = document.getElementById('serverNameInput').value;
    if (!name) return;
    try {
        const res = await fetch(`${API_URL}/api/servers`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ name })
        });
        if (res.ok) {
            await loadServers();
            closeModal('createServerModal');
            document.getElementById('serverNameInput').value = '';
        }
    } catch (e) { console.error(e); }
}

// ============ КАНАЛЫ ============
async function loadChannels(serverId) {
    try {
        const res = await fetch(`${API_URL}/api/servers/${serverId}/channels`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const channels = await res.json();
        const textContainer = document.getElementById('channelsList');
        const voiceContainer = document.getElementById('voiceChannelsList');
        textContainer.innerHTML = '';
        voiceContainer.innerHTML = '';
        
        channels.forEach(ch => {
            const el = document.createElement('div');
            el.className = 'channel-item';
            el.setAttribute('data-channel-id', ch.id);
            el.innerHTML = `<i class="fas ${ch.type === 'voice' ? 'fa-microphone' : 'fa-hashtag'}"></i><span>${escapeHtml(ch.name)}</span>`;
            if (ch.type === 'voice') {
                el.onclick = () => selectVoiceChannel(ch);
                voiceContainer.appendChild(el);
            } else {
                el.onclick = () => selectChannel(ch);
                textContainer.appendChild(el);
            }
        });
        
        if (textContainer.children.length > 0 && !currentChannel) {
            const firstChannel = channels.find(ch => ch.type === 'text');
            if (firstChannel) {
                await selectChannel(firstChannel);
            }
        }
    } catch (e) { console.error(e); }
}

async function selectChannel(channel) {
    console.log('📢 Выбран канал:', channel);
    currentChannel = channel;
    currentDMUser = null;
    
    document.getElementById('chatTitle').textContent = `# ${channel.name}`;
    document.getElementById('chatIcon').className = 'fas fa-hashtag';
    document.getElementById('voiceControls').style.display = 'none';
    
    document.querySelectorAll('.channel-item').forEach(el => el.classList.remove('active'));
    const channelElements = document.querySelectorAll('.channel-item');
    for (let el of channelElements) {
        if (el.getAttribute('data-channel-id') == channel.id || el.textContent.includes(channel.name)) {
            el.classList.add('active');
            break;
        }
    }
    
    await loadMessages(channel.id);
    
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'leave_channel' }));
        ws.send(JSON.stringify({ type: 'join_channel', channelId: channel.id }));
    }
}

function selectVoiceChannel(channel) {
    currentVoiceChannel = channel;
    document.getElementById('chatTitle').textContent = `🔊 ${channel.name}`;
    document.getElementById('chatIcon').className = 'fas fa-microphone';
    document.getElementById('voiceControls').style.display = 'flex';
    
    updateVoiceMembersList();
    
    document.querySelectorAll('.channel-item').forEach(el => el.classList.remove('active'));
    if (event?.target) event.target.closest('.channel-item')?.classList.add('active');
}

async function createChannel() {
    const name = document.getElementById('channelNameInput').value;
    const type = document.getElementById('channelType').value;
    if (!name || !currentServer) return;
    try {
        const res = await fetch(`${API_URL}/api/channels`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, type, serverId: currentServer.id })
        });
        if (res.ok) {
            await loadChannels(currentServer.id);
            closeModal('createChannelModal');
            document.getElementById('channelNameInput').value = '';
        }
    } catch (e) { console.error(e); }
}

// ============ СООБЩЕНИЯ ============
async function loadMessages(channelId) {
    try {
        const res = await fetch(`${API_URL}/api/messages?channelId=${channelId}&limit=50`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        
        if (!res.ok) {
            console.error('Ошибка загрузки сообщений:', res.status);
            return;
        }
        
        const messages = await res.json();
        displayMessages(messages);
    } catch (e) {
        console.error('Ошибка загрузки сообщений:', e);
    }
}

async function sendMessage() {
    const input = document.getElementById('messageInput');
    const content = input.value.trim();
    if (!content) return;
    
    let url, body;
    if (currentDMUser) {
        url = `${API_URL}/api/messages/private`;
        body = { content, receiverId: currentDMUser.id };
    } else if (currentChannel) {
        url = `${API_URL}/api/messages`;
        body = { content, channelId: currentChannel.id };
    } else {
        return;
    }
    
    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        
        if (res.ok) {
            input.value = '';
        }
    } catch (e) {
        console.error('Send error:', e);
    }
}

async function deleteMessage(id) {
    if (!confirm('Удалить сообщение?')) return;
    try {
        await fetch(`${API_URL}/api/messages/${id}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${token}` }
        });
    } catch (e) { console.error(e); }
}

// ============ ЛИЧНЫЕ СООБЩЕНИЯ ============
async function loadUsers() {
    try {
        const res = await fetch(`${API_URL}/api/users/all`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const users = await res.json();
        const container = document.getElementById('dmList');
        container.innerHTML = '';
        users.forEach(user => {
            const el = document.createElement('div');
            el.className = 'dm-item';
            el.setAttribute('data-user-id', user.id);
            el.innerHTML = `
                <img class="dm-avatar" src="${user.avatar || '/uploads/default-avatar.png'}" style="width:36px;height:36px;border-radius:50%;object-fit:cover">
                <div class="dm-info">
                    <div class="dm-name">${escapeHtml(user.username)}</div>
                    <div style="font-size:11px;color:#6b7280">${user.status || 'online'}</div>
                </div>
            `;
            el.onclick = () => openPrivateChat(user);
            container.appendChild(el);
        });
    } catch (e) { console.error(e); }
}

async function openPrivateChat(user) {
    currentDMUser = user;
    currentChannel = null;
    
    document.getElementById('chatTitle').textContent = user.username;
    document.getElementById('chatIcon').className = 'fas fa-user';
    document.getElementById('voiceControls').style.display = 'none';
    
    document.querySelectorAll('.dm-item').forEach(el => el.classList.remove('active'));
    const dmElements = document.querySelectorAll('.dm-item');
    for (let el of dmElements) {
        if (el.getAttribute('data-user-id') == user.id) {
            el.classList.add('active');
            break;
        }
    }
    
    await loadPrivateMessages(user.id);
}

async function loadPrivateMessages(userId) {
    try {
        const res = await fetch(`${API_URL}/api/messages/private/${userId}`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const messages = await res.json();
        displayPrivateMessages(messages);
    } catch (e) {
        console.error('Load private messages error:', e);
    }
}

async function searchUsers() {
    const query = document.getElementById('searchUserInput').value;
    if (!query.trim()) {
        document.getElementById('searchResults').innerHTML = '';
        return;
    }
    try {
        const res = await fetch(`${API_URL}/api/users/search?q=${encodeURIComponent(query)}`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const users = await res.json();
        const container = document.getElementById('searchResults');
        container.innerHTML = '';
        users.forEach(user => {
            const el = document.createElement('div');
            el.style.display = 'flex';
            el.style.alignItems = 'center';
            el.style.gap = '12px';
            el.style.padding = '12px';
            el.style.borderRadius = '12px';
            el.style.cursor = 'pointer';
            el.innerHTML = `
                <img src="${user.avatar || '/uploads/default-avatar.png'}" style="width:40px;height:40px;border-radius:50%;object-fit:cover">
                <span>${escapeHtml(user.username)}</span>
            `;
            el.onclick = () => {
                closeModal('searchUserModal');
                openPrivateChat(user);
                document.getElementById('searchUserInput').value = '';
                switchTab('dms');
            };
            container.appendChild(el);
        });
    } catch (e) { console.error(e); }
}

// ============ ПРОФИЛЬ ============
async function saveProfile() {
    const formData = new FormData();
    const username = document.getElementById('profileUsername').value;
    const email = document.getElementById('profileEmail').value;
    const status = document.getElementById('profileStatus').value;
    const password = document.getElementById('profilePassword').value;
    if (username !== currentUser.username) formData.append('username', username);
    if (email !== currentUser.email) formData.append('email', email);
    if (status !== currentUser.status) formData.append('status', status);
    if (password) formData.append('password', password);
    
    try {
        const res = await fetch(`${API_URL}/api/profile`, {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${token}` },
            body: formData
        });
        if (res.ok) {
            currentUser = await res.json();
            updateUI();
            alert('Профиль обновлен');
            closeModal('profileModal');
        }
    } catch (e) { console.error(e); }
}

async function uploadAvatar(e) {
    const file = e.target.files[0];
    if (!file) return;
    const formData = new FormData();
    formData.append('avatar', file);
    try {
        const res = await fetch(`${API_URL}/api/profile`, {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${token}` },
            body: formData
        });
        if (res.ok) {
            currentUser = await res.json();
            updateUI();
            alert('Аватар обновлен');
        }
    } catch (e) { console.error(e); }
}

async function becomeAdmin() {
    const code = document.getElementById('adminCode').value;
    if (!code) return;
    try {
        const res = await fetch(`${API_URL}/api/make-admin`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ code })
        });
        if (res.ok) {
            const data = await res.json();
            localStorage.setItem('token', data.token);
            token = data.token;
            isAdmin = true;
            currentUser.isAdmin = true;
            updateUI();
            alert('Вы стали администратором!');
        } else {
            alert('Неверный код');
        }
    } catch (e) { console.error(e); }
}

// ============ ВСПОМОГАТЕЛЬНЫЕ ============
function switchTab(tab) {
    activeTab = tab;
    document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
    if (event?.target) event.target.classList.add('active');
    document.getElementById('channelsTab').style.display = tab === 'channels' ? 'block' : 'none';
    document.getElementById('dmsTab').style.display = tab === 'dms' ? 'block' : 'none';
    if (tab === 'dms' && currentDMUser) {
        openPrivateChat(currentDMUser);
    } else if (tab === 'channels' && currentChannel) {
        loadMessages(currentChannel.id);
    }
}

function openModal(id) {
    document.getElementById(id).style.display = 'flex';
}

function closeModal(el) {
    if (typeof el === 'string') document.getElementById(el).style.display = 'none';
    else el.style.display = 'none';
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}