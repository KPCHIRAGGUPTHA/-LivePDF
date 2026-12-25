import { useEffect, useRef, useState, useCallback } from 'react';
import { io } from 'socket.io-client';
import api from '../utils/api';

export default function useSocket({ docId, shareToken, unlockTicket, password, currentVersion, onDocUpdated }) {
  const socketRef = useRef(null);
  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [viewerCount, setViewerCount] = useState(null);

  // Read through a ref so a new version doesn't tear down and rebuild the socket
  const currentVersionRef = useRef(currentVersion);
  currentVersionRef.current = currentVersion;

  // Fetch latest version via REST — used on reconnect to catch missed updates
  const catchUp = useCallback(async () => {
    try {
      const res = password
        ? await api.post(`/share/${shareToken}/unlock`, { password }, { skipAuthRedirect: true })
        : await api.get(`/share/${shareToken}`, { skipAuthRedirect: true });
      if (res.data.versionNumber > currentVersionRef.current) {
        onDocUpdated(res.data);
      }
    } catch {
      // Silent fail — socket will retry connection anyway
    }
  }, [shareToken, password, onDocUpdated]);

  useEffect(() => {
    if (!docId) return;

    const token = window.__livepdf_token__;

    const socketUrl = import.meta.env.VITE_SOCKET_URL || (typeof window !== 'undefined' ? window.location.origin : '');
    const socket = io(socketUrl, {
      auth: { token: token || null },
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
    });

    socketRef.current = socket;
    let hasJoined = false;

    // ── Connection events ────────────────────────────────────────
    socket.on('connect', () => {
      setConnected(true);
      setReconnecting(false);
      socket.emit('join:doc', { docId, shareToken, unlockTicket });
    });

    socket.on('disconnect', () => {
      setConnected(false);
    });

    socket.on('connect_error', () => {
      setReconnecting(true);
    });

    // ── Document events ──────────────────────────────────────────
    socket.on('doc:updated', (payload) => {
      onDocUpdated(payload);
    });

    socket.on('viewers:count', ({ count }) => {
      setViewerCount(count);
    });

    socket.on('joined:doc', () => {
      // Socket.IO v4 sockets never emit 'reconnect', so a second join means we
      // reconnected. Catch up once back in the room, so no update falls in between.
      if (hasJoined) catchUp();
      hasJoined = true;
    });

    socket.on('error', ({ message }) => {
      console.warn('Socket error:', message);
    });

    // ── Cleanup ──────────────────────────────────────────────────
    return () => {
      socket.emit('leave:doc', { docId });
      socket.disconnect();
    };
  }, [docId, shareToken, unlockTicket, catchUp, onDocUpdated]);

  return { connected, reconnecting, viewerCount, socket: socketRef.current };
}
