const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Serve static files from public directory
app.use(express.static(path.join(__dirname, 'public')));

// ========================================
// IN-MEMORY STORAGE (Volatile - No Persistence)
// ========================================
const rooms = new Map(); // roomId -> { users: Map, createdAt, lastActivity }

// Generate unique room ID (6-8 chars, no ambiguous letters)
function generateRoomId() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let id;
    do {
        id = '';
        const length = Math.floor(Math.random() * 3) + 6;
        for (let i = 0; i < length; i++) {
            id += chars.charAt(Math.floor(Math.random() * chars.length));
        }
    } while (rooms.has(id));
    return id;
}

// Clean up empty rooms (immediate deletion when empty)
function cleanupRoom(roomId) {
    const room = rooms.get(roomId);
    if (room && room.users.size === 0) {
        rooms.delete(roomId);
        console.log(`💀 Room ${roomId} destroyed - zero traces remaining`);
    }
}

// ========================================
// SOCKET.IO CONNECTION HANDLING
// ========================================
io.on('connection', (socket) => {
    console.log(`🔌 Client connected: ${socket.id}`);
    let currentRoomId = null;
    let currentUsername = null;
    let userId = crypto.randomBytes(4).toString('hex');
    
    // Send client their ID
    socket.emit('connected', { userId });
    
    // ========================================
    // CREATE ROOM WITH SPECIFIC ID
    // ========================================
    socket.on('create_room_with_id', (data) => {
        const { roomId, username } = data;
        const requestedRoomId = roomId;
        
        // Check if room already exists
        if (rooms.has(requestedRoomId)) {
            socket.emit('error', { error: 'Room ID already exists. Please regenerate.' });
            return;
        }
        
        currentUsername = username || 'Anonymous';
        
        // Create room with the requested ID
        rooms.set(requestedRoomId, {
            users: new Map(),
            createdAt: Date.now(),
            lastActivity: Date.now()
        });
        
        const room = rooms.get(requestedRoomId);
        room.users.set(socket.id, { userId, socketId: socket.id, username: currentUsername });
        currentRoomId = requestedRoomId;
        
        // Join socket.io room
        socket.join(requestedRoomId);
        
        // Send confirmation
        socket.emit('room_created', {
            roomId: requestedRoomId,
            username: currentUsername,
            message: 'Secure room created successfully'
        });
        
        console.log(`✨ Room created with custom ID: ${requestedRoomId} by ${currentUsername} (${socket.id})`);
    });
    
    // ========================================
    // CREATE ROOM (Auto-generate ID - Legacy)
    // ========================================
    socket.on('create_room', (data) => {
        const { username } = data;
        const roomId = generateRoomId();
        
        currentUsername = username || 'Anonymous';
        
        // Create new room in memory
        rooms.set(roomId, {
            users: new Map(),
            createdAt: Date.now(),
            lastActivity: Date.now()
        });
        
        const room = rooms.get(roomId);
        room.users.set(socket.id, { userId, socketId: socket.id, username: currentUsername });
        currentRoomId = roomId;
        
        // Join socket.io room
        socket.join(roomId);
        
        // Send confirmation
        socket.emit('room_created', {
            roomId,
            username: currentUsername,
            message: 'Secure room created successfully'
        });
        
        console.log(`✨ Room created (auto): ${roomId} by ${currentUsername} (${socket.id})`);
    });
    
    // ========================================
    // JOIN ROOM
    // ========================================
    socket.on('join_room', (data) => {
        const { roomId, username } = data;
        const room = rooms.get(roomId);
        
        if (!room) {
            socket.emit('error', {
                error: 'Room not found or has been destroyed'
            });
            return;
        }
        
        currentUsername = username || 'Anonymous';
        
        // Add user to room
        room.users.set(socket.id, { userId, socketId: socket.id, username: currentUsername });
        room.lastActivity = Date.now();
        currentRoomId = roomId;
        
        // Join socket.io room
        socket.join(roomId);
        
        // Notify existing users in room
        socket.to(roomId).emit('user_joined', {
            userId,
            username: currentUsername,
            message: `${currentUsername} joined the channel`,
            userCount: room.users.size
        });
        
        // Send confirmation to joining user
        socket.emit('room_joined', {
            roomId,
            username: currentUsername,
            userCount: room.users.size,
            users: Array.from(room.users.values()).map(u => u.username),
            message: `Connected to secure channel: ${roomId}`
        });
        
        console.log(`🚪 ${currentUsername} (${socket.id}) joined PRIVACY room: ${roomId} (${room.users.size} users)`);
    });
    
    // ========================================
    // SEND MESSAGE
    // ========================================
    socket.on('send_message', (data) => {
        if (!currentRoomId) {
            socket.emit('error', { error: 'Not in a room' });
            return;
        }
        
        const room = rooms.get(currentRoomId);
        if (!room) {
            socket.emit('error', { error: 'Room no longer exists' });
            return;
        }
        
        room.lastActivity = Date.now();
        
        const { type, content, fileName, fileSize, fileType } = data;
        
        // Get sender's username
        const senderInfo = room.users.get(socket.id);
        const senderUsername = senderInfo ? senderInfo.username : 'Anonymous';
        
        // Create message object
        const messageData = {
            type,
            content,
            fileName,
            fileSize,
            fileType,
            username: senderUsername,
            userId,
            timestamp: Date.now()
        };
        
        // Broadcast to ALL clients in room (including sender for display consistency)
        io.to(currentRoomId).emit('receive_message', messageData);
        
        console.log(`📨 Message in ${currentRoomId} from ${senderUsername}: ${type === 'text' ? content : type}`);
    });
    
    // ========================================
    // TYPING INDICATOR
    // ========================================
    socket.on('typing', (data) => {
        if (!currentRoomId) return;
        
        const room = rooms.get(currentRoomId);
        if (!room) return;
        
        const senderInfo = room.users.get(socket.id);
        const senderUsername = senderInfo ? senderInfo.username : 'Anonymous';
        
        socket.to(currentRoomId).emit('user_typing', {
            username: senderUsername,
            isTyping: data.isTyping
        });
    });
    
    // ========================================
    // LEAVE ROOM
    // ========================================
    socket.on('leave_room', () => {
        if (currentRoomId) {
            const room = rooms.get(currentRoomId);
            if (room) {
                const userInfo = room.users.get(socket.id);
                const leavingUsername = userInfo ? userInfo.username : 'Anonymous';
                
                // Notify others before removal
                socket.to(currentRoomId).emit('user_left', {
                    userId,
                    username: leavingUsername,
                    message: `${leavingUsername} left the channel`,
                    userCount: room.users.size - 1
                });
                
                // Remove user from room
                room.users.delete(socket.id);
                
                // Leave socket.io room
                socket.leave(currentRoomId);
                
                console.log(`🚪 ${leavingUsername} (${socket.id}) left PRIVACY room: ${currentRoomId} (${room.users.size} users left)`);
                
                // CRITICAL: Destroy room if empty
                if (room.users.size === 0) {
                    rooms.delete(currentRoomId);
                    console.log(`💀 PRIVACY Room ${currentRoomId} self-destructed - no traces left`);
                }
            }
            currentRoomId = null;
            currentUsername = null;
        }
    });
    
    // ========================================
    // DISCONNECT HANDLER (AUTO-CLEANUP)
    // ========================================
    socket.on('disconnect', () => {
        console.log(`🔌 Client disconnected: ${socket.id}`);
        
        if (currentRoomId) {
            const room = rooms.get(currentRoomId);
            if (room) {
                const userInfo = room.users.get(socket.id);
                const leavingUsername = userInfo ? userInfo.username : 'Anonymous';
                
                // Remove user from room
                room.users.delete(socket.id);
                
                // Notify remaining users
                socket.to(currentRoomId).emit('user_left', {
                    userId,
                    username: leavingUsername,
                    message: `${leavingUsername} disconnected`,
                    userCount: room.users.size
                });
                
                console.log(`👋 ${leavingUsername} (${socket.id}) removed from PRIVACY room: ${currentRoomId} (${room.users.size} users left)`);
                
                // CRITICAL: Destroy room if empty
                if (room.users.size === 0) {
                    rooms.delete(currentRoomId);
                    console.log(`💀 PRIVACY Room ${currentRoomId} auto-destroyed - zero traces remaining`);
                }
            }
        }
        
        // Log active rooms
        console.log(`📊 Active PRIVACY rooms: ${rooms.size}`);
    });
});

// ========================================
// PERIODIC CLEANUP (Optional - Backup cleanup for stale rooms)
// ========================================
setInterval(() => {
    const now = Date.now();
    let cleaned = 0;
    
    for (const [roomId, room] of rooms.entries()) {
        // Delete rooms inactive for more than 1 hour AND empty
        if (now - room.lastActivity > 3600000 && room.users.size === 0) {
            rooms.delete(roomId);
            cleaned++;
            console.log(`🧹 Stale PRIVACY room ${roomId} cleaned up`);
        }
    }
    
    if (cleaned > 0) {
        console.log(`🧹 Cleaned ${cleaned} stale PRIVACY rooms`);
    }
}, 300000); // Check every 5 minutes

// ========================================
// START SERVER
// ========================================
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`
    ╔═══════════════════════════════════════════════════════╗
    ║                                                       ║
    ║   🔒 PRIVACY — Private Chats. Zero Traces.            ║
    ║                                                       ║
    ║   📡 WebSocket: ws://localhost:${PORT}                  ║
    ║   🌐 HTTP: http://localhost:${PORT}                    ║
    ║                                                       ║
    ║   💀 Zero Persistence | No Database                   ║
    ║   🔥 Rooms Self-Destruct When Empty                   ║
    ║   👤 Custom Usernames | Left/Right Chat Layout        ║
    ║   🚫 No Duplicate Messages | Real-time                ║
    ║                                                       ║
    ╚═══════════════════════════════════════════════════════╝
    `);
});