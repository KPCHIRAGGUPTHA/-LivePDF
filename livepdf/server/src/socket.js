const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { canAccessDoc } = require('./utils/docAccess');

let io;

function initSocket(httpServer) {
  io = new Server(httpServer, {
    cors: {
      origin: process.env.CLIENT_URL || 'http://localhost:5173',
      methods: ['GET', 'POST'],
      credentials: true,
    },
  });

  // ── Auth middleware ────────────────────────────────────────────
  // Runs before every connection is accepted.
  // Attaches decoded user to socket.data.user if token is valid.
  // Public viewers connect without a token — that is allowed.
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (token) {
      try {
        socket.data.user = jwt.verify(token, process.env.JWT_SECRET);
      } catch {
        // Invalid token — connect as anonymous (public viewer)
        socket.data.user = null;
      }
    } else {
      socket.data.user = null;
    }
    next();
  });

  // ── Connection handler ─────────────────────────────────────────
  io.on('connection', (socket) => {
    // Client sends: socket.emit('join:doc', { docId, shareToken, unlockTicket })
    // Access is decided from the database; any linkType sent by the client is ignored.
    socket.on('join:doc', async (payload) => {
      const { docId, shareToken, unlockTicket } = payload || {};
      const user = socket.data.user;

      if (!(await canAccessDoc({ docId, shareToken, unlockTicket, user }))) {
        socket.emit('error', { message: 'Access denied' });
        return;
      }
      if (!socket.connected) return; // left while we were checking

      const room = `doc:${docId}`;
      socket.join(room);

      // Tell everyone in the room how many viewers there are now
      const count = io.sockets.adapter.rooms.get(room)?.size || 0;
      io.to(room).emit('viewers:count', { count });

      // Tell this specific socket it successfully joined
      socket.emit('joined:doc', { docId });
    });

    // Client sends: socket.emit('leave:doc', { docId })
    socket.on('leave:doc', ({ docId }) => {
      const room = `doc:${docId}`;
      socket.leave(room);

      const count = io.sockets.adapter.rooms.get(room)?.size || 0;
      io.to(room).emit('viewers:count', { count });
    });

    // Clean up on disconnect
    socket.on('disconnect', () => {
      // Socket.IO automatically removes the socket from all rooms.
      // We don't need to manually leave rooms on disconnect.
    });
  });

  return io;
}

// Called by documentController after a successful version upload
function emitDocUpdated(docId, payload) {
  if (!io) return;
  const eventName = payload.type || 'doc:updated';
  io.to(`doc:${docId}`).emit(eventName, payload);
}

// Called by documentController to get current viewer count
function getViewerCount(docId) {
  if (!io) return 0;
  return io.sockets.adapter.rooms.get(`doc:${docId}`)?.size || 0;
}

module.exports = { initSocket, emitDocUpdated, getViewerCount };
