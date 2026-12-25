/**
 * Zero-dependency Engine.IO v4 / Socket.IO v4 WebSocket client with automatic
 * heartbeat (ping/pong + pingTimeout watchdog), server-disconnect (41) handling,
 * bounded exponential backoff reconnect, and clean teardown.
 *
 * Supports two strictly isolated modes:
 *  - Staff mode: { token, restaurantId }
 *  - Guest mode: { guestSessionToken }
 */

const resolveSocketWsUrl = () => {
  if (typeof window === 'undefined') return null;
  const apiBase = import.meta.env?.VITE_API_BASE_URL || '';
  try {
    if (apiBase.startsWith('http://') || apiBase.startsWith('https://')) {
      const parsed = new URL(apiBase);
      const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${wsProto}//${parsed.host}/socket.io/?EIO=4&transport=websocket`;
    }
  } catch {
    // Fallback to current window origin
  }
  const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProto}//${window.location.host}/socket.io/?EIO=4&transport=websocket`;
};

export const createRealtimeSocket = ({
  authPayload,
  wsUrl = null,
  WebSocketImpl = null,
  onConnect,
  onDisconnect,
  onEvent,
  onAuthError,
}) => {
  let ws = null;
  let closed = false;
  let reconnectTimer = null;
  let heartbeatTimer = null;
  let heartbeatTimeoutMs = 50_000;
  let attempt = 0;

  const WsCtor = WebSocketImpl || (typeof WebSocket !== 'undefined' ? WebSocket : null);

  const clearReconnect = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const clearHeartbeat = () => {
    if (heartbeatTimer) {
      clearTimeout(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const resetHeartbeatWatchdog = () => {
    clearHeartbeat();
    if (closed) return;
    heartbeatTimer = setTimeout(() => {
      try {
        ws?.close();
      } catch {
        // Ignore close error on dead socket
      }
    }, heartbeatTimeoutMs);
    heartbeatTimer.unref?.();
  };

  const connect = () => {
    if (closed || !WsCtor) return;
    const url = wsUrl || resolveSocketWsUrl();
    if (!url) return;

    try {
      ws = new WsCtor(url);
    } catch {
      scheduleReconnect();
      return;
    }

    ws.onmessage = (evt) => {
      const msg = typeof evt.data === 'string' ? evt.data : '';
      if (!msg) return;

      // Engine.IO OPEN packet -> configure ping watchdog & send Socket.IO CONNECT
      if (msg.startsWith('0')) {
        try {
          const openPayload = JSON.parse(msg.slice(1));
          const pi = Number(openPayload?.pingInterval);
          const pt = Number(openPayload?.pingTimeout);
          if (Number.isFinite(pi) && Number.isFinite(pt) && pi > 0 && pt > 0) {
            heartbeatTimeoutMs = pi + pt + 5_000;
          }
        } catch {
          // Keep default watchdog
        }
        resetHeartbeatWatchdog();
        try {
          ws?.send(`40${JSON.stringify(authPayload || {})}`);
        } catch {
          // Ignore send error on closing socket
        }
        return;
      }

      // Engine.IO PING -> reply PONG and reset watchdog
      if (msg === '2') {
        resetHeartbeatWatchdog();
        try {
          ws?.send('3');
        } catch {
          // Ignore
        }
        return;
      }

      // Socket.IO CONNECT ACK
      if (msg.startsWith('40')) {
        attempt = 0;
        resetHeartbeatWatchdog();
        onConnect?.();
        return;
      }

      // Socket.IO SERVER DISCONNECT (41)
      if (msg.startsWith('41')) {
        clearHeartbeat();
        try {
          ws?.close();
        } catch {
          // Ignore
        }
        return;
      }

      // Socket.IO CONNECT_ERROR (auth/membership/session rejected)
      if (msg.startsWith('44')) {
        clearHeartbeat();
        let reason = 'AUTHENTICATION_FAILED';
        try {
          const parsed = JSON.parse(msg.slice(2));
          reason = parsed?.message || reason;
        } catch {
          // Ignore parse error
        }
        onAuthError?.(reason);
        closed = true;
        try {
          ws?.close();
        } catch {
          // Ignore
        }
        return;
      }

      // Socket.IO EVENT packet: 42["eventName", payload]
      if (msg.startsWith('42')) {
        resetHeartbeatWatchdog();
        try {
          const parsed = JSON.parse(msg.slice(2));
          if (Array.isArray(parsed) && typeof parsed[0] === 'string') {
            onEvent?.(parsed[0], parsed[1]);
          }
        } catch {
          // Ignore malformed event
        }
      }
    };

    ws.onclose = () => {
      clearHeartbeat();
      onDisconnect?.();
      if (!closed) {
        scheduleReconnect();
      }
    };

    ws.onerror = () => {
      try {
        ws?.close();
      } catch {
        // Ignore
      }
    };
  };

  const scheduleReconnect = () => {
    if (closed) return;
    clearReconnect();
    const delayMs = Math.min(15_000, 1000 * 2 ** Math.min(attempt, 4));
    attempt += 1;
    reconnectTimer = setTimeout(connect, delayMs);
    reconnectTimer.unref?.();
  };

  connect();

  return {
    close: () => {
      closed = true;
      clearReconnect();
      clearHeartbeat();
      if (ws) {
        try {
          ws.close();
        } catch {
          // Ignore
        }
        ws = null;
      }
    },
  };
};
