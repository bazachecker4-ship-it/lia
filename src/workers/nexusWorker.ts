let ws: WebSocket | null = null;
let shouldConnect = false;
let voiceName = 'Zephyr';
let headphonesMode = false;
let lastAudioSentAt = 0;
let isModelSpeaking = false;
let echoCooldownUntil = 0;
let serverHost = '';
let serverProtocol = '';
let reconnectTimer: number | null = null;

self.onmessage = (e: MessageEvent) => {
  const { type, payload } = e.data || {};
  switch (type) {
    case 'CONNECT':
      voiceName = payload.voiceName || 'Zephyr';
      headphonesMode = Boolean(payload.headphonesMode);
      serverHost = payload.host || self.location.host;
      serverProtocol = payload.protocol === 'https:' ? 'wss:' : payload.protocol === 'http:' ? 'ws:' : '';
      shouldConnect = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      connectWs();
      break;
    case 'SET_CONFIG':
      if (typeof payload?.headphonesMode === 'boolean') {
        headphonesMode = payload.headphonesMode;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'config', headphonesMode }));
        }
      }
      break;
    case 'DISCONNECT':
      shouldConnect = false;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
        ws = null;
      }
      isModelSpeaking = false;
      self.postMessage({ type: 'STATUS', status: 'disconnected' });
      break;
    case 'SEND_AUDIO':
      if (ws && ws.readyState === WebSocket.OPEN) {
        const now = performance.now();
        if (!headphonesMode && (isModelSpeaking || now < echoCooldownUntil)) {
          break;
        }
        lastAudioSentAt = now;
        ws.send(JSON.stringify({ type: 'audio', data: payload.data }));
      }
      break;
    case 'SEND_VIDEO':
      // Audio stream priority: Never allow video frames to congest socket or interrupt active speech
      if (ws && ws.readyState === WebSocket.OPEN) {
        const timeSinceAudio = performance.now() - lastAudioSentAt;
        if (timeSinceAudio < 500 || isModelSpeaking || ws.bufferedAmount > 16384) {
          // Drop frame to ensure voice packets have 100% priority
          break;
        }
        ws.send(JSON.stringify({ type: 'video', data: payload.data }));
      }
      break;
    case 'SEND_TEXT':
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'text', text: payload.text }));
      }
      break;
    case 'CONTEXT_UPDATE':
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'context_update', systemInstruction: payload.systemInstruction }));
      }
      break;
  }
};

function connectWs() {
  if (!shouldConnect) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  const proto = serverProtocol || (self.location.protocol === 'https:' ? 'wss:' : 'ws:');
  const host = serverHost || self.location.host;
  const url = `${proto}//${host}/ws/live?voice=${encodeURIComponent(voiceName)}&proactive=false&headphones=${headphonesMode ? 'true' : 'false'}`;

  self.postMessage({ type: 'STATUS', status: 'connecting' });

  try {
    ws = new WebSocket(url);

    ws.onopen = () => {
      self.postMessage({ type: 'STATUS', status: 'connected' });
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'audio') {
          isModelSpeaking = true;
        } else if (msg.type === 'turn_complete') {
          isModelSpeaking = false;
          echoCooldownUntil = performance.now() + 450;
        } else if (msg.type === 'interrupted') {
          isModelSpeaking = false;
          echoCooldownUntil = 0;
        }
        self.postMessage({ type: 'WS_MESSAGE', message: msg });
      } catch {
        // ignore
      }
    };

    ws.onerror = () => {
      self.postMessage({ type: 'STATUS', status: 'error', detail: 'WebSocket error in worker' });
    };

    ws.onclose = () => {
      ws = null;
      if (shouldConnect) {
        self.postMessage({ type: 'STATUS', status: 'reconnecting' });
        reconnectTimer = setTimeout(connectWs, 1200) as unknown as number;
      } else {
        self.postMessage({ type: 'STATUS', status: 'disconnected' });
      }
    };
  } catch (err) {
    self.postMessage({ type: 'STATUS', status: 'error', detail: err instanceof Error ? err.message : 'Worker WS error' });
    if (shouldConnect) {
      reconnectTimer = setTimeout(connectWs, 1500) as unknown as number;
    }
  }
}
