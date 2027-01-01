// cosmic live — lógica da sala: sinalização WS, WebRTC mesh, chat.

const $ = (id) => document.getElementById(id);

// nameColor vem de mensagem de outro peer/host: so aceita #rrggbb antes
// de ir pra style (qualquer outra coisa vira a cor padrao).
const safeNameColor = (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : '#c4b5fd');

// Modo estático (GitHub Pages): o HTML carrega config.js + PeerJS antes deste
// módulo; a sala e a sinalização passam pelo PeerJS Cloud em vez do WebSocket
// do servidor próprio. No servidor normal nada muda.
const IS_STATIC = typeof window !== 'undefined' && Boolean(window.COSMIC_STATIC);

const screens = {
  loading: $('loading-screen'),
  error: $('error-screen'),
  gate: $('gate-screen'),
  app: $('app')
};

const MAX_CHAT_MESSAGES = 200;
const chatEmptyEl = $('chat-empty');

// Versão do protocolo de mídia: vai no register e volta no peerView; se
// alguém estiver com aba antiga (cache), o outro lado avisa em vez de
// ficar no spinner sem explicação.
const PROTO = 'tela10';
// Caixa de entrada direta de mídia (media-signal.js): mediaId estável
// nesta página, sobrevive a reconexões da sala.
const MY_MEDIA_ID = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
  ? crypto.randomUUID()
  : `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
let mediaChannel = null;
let mediaChannelHandle = '';
const pendingMediaSignals = []; // [fromMediaId, data] sem peer conhecido ainda
const peerDiag = new Map(); // peerId -> último diag reportado por ele
let protoBannerEl = null;

const state = {
  handle: '',
  room: null,
  selfId: null,
  selfName: '',
  selfColor: '#c4b5fd',
  ownerId: null,
  ownerKey: null,
  peers: new Map(),
  messages: [],
  ws: null,
  joined: false,
  manualLeave: false,
  reconnectTimer: null,
  reconnectAttempts: 0,
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
  iceHasTurn: false,
  desiredName: '',
  connecting: false
};

const local = {
  screen: { active: false, stream: null, surface: null },
  camera: { active: false, stream: null },
  mic: { active: false, stream: null }
};

/* Qualidade da transmissão (como no Go Live): resolução, taxa de quadros,
   bitrate, perfil do conteúdo e controle inteligente de qualidade. */

const QUALITY_STORAGE = {
  resolution: 'cosmic:shareResolution',
  fps: 'cosmic:shareFps',
  bitrate: 'cosmic:shareBitrate',
  profile: 'cosmic:shareProfile',
  smartQuality: 'cosmic:smartQuality',
  forceRelay: 'cosmic:forceRelay',
  bitrateManual: 'cosmic:shareBitrateManual'
};

// Escada tela8: só opções que mudam de verdade. 4K/120-240fps/32Mbps
// saíram (mesh sem simulcast: cada espectador é uma cópia no upload;
// opção que a rede/CPU nunca entrega é só nome). 900p entra no meio.
const RESOLUTION_OPTIONS = [
  { value: '480p', label: '480p', width: 854, height: 480 },
  { value: '720p', label: '720p', width: 1280, height: 720 },
  { value: '900p', label: '900p', width: 1600, height: 900 },
  { value: '1080p', label: 'Full HD (1080p)', width: 1920, height: 1080 },
  { value: '1440p', label: '2K (1440p · máx 30fps por segurança)', width: 2560, height: 1440 }
];
const FPS_OPTIONS = [15, 24, 30, 60];
// Bitrate: "Automático" acompanha o preset (e é o caminho de volta de
// quem mexeu na mão); manual é teto exato do sender.
const BITRATE_OPTIONS = [
  { value: 'auto', kbps: 0, label: 'Automático (pelo preset)' },
  { value: 'low', kbps: 700, label: 'Manual ~700 kbps' },
  { value: 'medium', kbps: 2000, label: 'Manual ~2 Mbps' },
  { value: 'par720', kbps: 4000, label: 'Manual ~4 Mbps' },
  { value: 'high', kbps: 6000, label: 'Manual ~6 Mbps' },
  { value: 'ultra', kbps: 8000, label: 'Manual ~8 Mbps' },
  { value: 'par2k', kbps: 12000, label: 'Manual ~12 Mbps' }
];
const PROFILE_OPTIONS = [
  { value: 'text', label: 'Texto / código', hint: 'nitidez máxima, até 30 fps' },
  { value: 'balanced', label: 'Equilibrado', hint: 'nitidez e fluidez' },
  { value: 'motion', label: 'Vídeo / jogo', hint: 'prioriza fluidez' }
];
const DEFAULT_QUALITY = {
  resolution: '1080p',
  fps: 30,
  bitrate: 'auto',
  profile: 'balanced',
  smartQuality: true,
  forceRelay: false
};
// Teto automático por preset (30 fps): realista pra upload doméstico e
// mesh — 1080p30 7 Mbps, 900p 5,5. fps escala (60 = 1,5x, teto 12).
const PRESET_BITRATE_KBPS = { '480p': 1800, '720p': 4000, '900p': 5500, '1080p': 7000, '1440p': 10000 };
function autoBitrateKbps(resolution, fps, profile) {
  const effFps = profile === 'text' ? Math.min(fps, 30) : fps;
  let kbps = PRESET_BITRATE_KBPS[resolution] || 7000;
  if (effFps > 30) kbps = Math.round(kbps * Math.min(1.5, effFps / 30));
  else if (effFps < 30) kbps = Math.round(kbps * Math.max(0.55, effFps / 30));
  return Math.min(12000, Math.max(500, kbps));
}
function effectiveBitrateKbps() {
  if (quality.bitrate === 'auto') return autoBitrateKbps(quality.resolution, effectiveFps(), quality.profile);
  const spec = BITRATE_OPTIONS.find((o) => o.value === quality.bitrate);
  return spec && spec.kbps ? spec.kbps : autoBitrateKbps(quality.resolution, effectiveFps(), quality.profile);
}
function effectiveFps() {
  // Texto trava em 30: cada bit vai pra nitidez, não pra quadro extra.
  // tela9: 2K também trava em 30 — 1440p60 codificando derrete o PC
  // (incidente 2026-12-27); 1440p só como escolha explícita e a 30 fps.
  if (quality.resolution === '1440p') return Math.min(quality.fps, 30);
  return quality.profile === 'text' ? Math.min(quality.fps, 30) : quality.fps;
}

function readStoredQuality(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStoredQuality(key, value) {
  try {
    localStorage.setItem(key, String(value));
  } catch { /* ignore */ }
}

let qualityMigrationNotice = '';
function loadQuality() {
  // migração tela9: NUNCA sobe. 2160p (escada velha) cai pra 1080p, não
  // pra 2K — a migração tela8 2160p→1440p sem avisar/gravar foi uma das
  // causas do incidente (pílula 2K sem o Goenji ter escolhido 2K).
  // Valor desconhecido também cai pra 1080p (antes resolutionSpec
  // desconhecido caía na ÚLTIMA opção = 1440p). Mudou → grava e avisa.
  const resMap = { '576p': '480p', '2160p': '1080p' };
  // bitrate da escada velha (maximo/extremo) NÃO vira teto manual de
  // 12 Mbps: cai pra Automático (pelo preset), grava e avisa — tribunal
  // tela9 pegou isso na prova independente (12/13).
  const bitMap = { maximo: 'auto', extremo: 'auto' };
  const storedRes = readStoredQuality(QUALITY_STORAGE.resolution);
  let res = storedRes;
  if (resMap[res]) res = resMap[res];
  if (res && !RESOLUTION_OPTIONS.some((o) => o.value === res)) res = DEFAULT_QUALITY.resolution;
  if (storedRes && res !== storedRes) {
    writeStoredQuality(QUALITY_STORAGE.resolution, res);
    qualityMigrationNotice = `Qualidade ajustada pra ${res} (o valor salvo ${storedRes} não é mais usado). `
      + 'Pra mudar, abra o botão de qualidade.';
  }
  let rawFps = Number(readStoredQuality(QUALITY_STORAGE.fps));
  if (rawFps > 60) rawFps = 60;
  const storedBit = readStoredQuality(QUALITY_STORAGE.bitrate);
  let bit = storedBit;
  if (bitMap[bit]) bit = bitMap[bit];
  if (storedBit && bit !== storedBit) {
    writeStoredQuality(QUALITY_STORAGE.bitrate, bit);
    qualityMigrationNotice += `${qualityMigrationNotice ? ' ' : ''}Bitrate ajustado pra Automático `
      + `(o valor salvo ${storedBit} não é mais usado).`;
  }
  // quem nunca mexeu no bitrate na mão vira Automático (antes o acoplado
  // gravava um valor fixo e parecia manual pra sempre)
  if (readStoredQuality(QUALITY_STORAGE.bitrateManual) !== '1') bit = 'auto';
  const prof = readStoredQuality(QUALITY_STORAGE.profile);
  const smart = readStoredQuality(QUALITY_STORAGE.smartQuality);
  return {
    resolution: RESOLUTION_OPTIONS.some((o) => o.value === res) ? res : DEFAULT_QUALITY.resolution,
    fps: FPS_OPTIONS.includes(rawFps) ? rawFps : DEFAULT_QUALITY.fps,
    bitrate: BITRATE_OPTIONS.some((o) => o.value === bit) ? bit : DEFAULT_QUALITY.bitrate,
    profile: PROFILE_OPTIONS.some((o) => o.value === prof) ? prof : DEFAULT_QUALITY.profile,
    smartQuality: smart === null ? DEFAULT_QUALITY.smartQuality : smart !== '0',
    forceRelay: readStoredQuality(QUALITY_STORAGE.forceRelay) === '1'
  };
}

const quality = loadQuality();
/** caps por espectador recebidos pelo controle inteligente: `${peerId}|${media}` → {height} */
const viewCaps = new Map();
const senderParamQueues = new WeakMap(); // sender -> {chain, seq}
const trackConstraintQueues = new WeakMap(); // track -> {chain, seq, sig}

/** @type {Map<string, {pc: RTCPeerConnection, peerId: string, media: string, pending: any[]}>} */
const outConns = new Map();
/** @type {Map<string, {pc: RTCPeerConnection, peerId: string, media: string, pending: any[]}>} */
const inConns = new Map();
/** @type {Map<string, {root: HTMLElement, video: HTMLVideoElement, placeholder: HTMLElement, nameEl: HTMLElement, kindEl: HTMLElement, peerId: string, media: string}>} */
const tiles = new Map();
/** @type {Map<string, HTMLAudioElement>} */
const audioEls = new Map();

const ICONS = {
  crown:
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 7.5 7.2 11 12 4.8 16.8 11 21 7.5l-1.6 10.2a1.2 1.2 0 0 1-1.2 1H5.8a1.2 1.2 0 0 1-1.2-1L3 7.5Z"/></svg>',
  screen:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  camera:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="6.5" width="13" height="11" rx="2"/><path d="m15.5 10.5 6-3.5v10l-6-3.5"/></svg>',
  micOn:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2.5" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/></svg>',
  micOff:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 9v1.5a3 3 0 0 0 5.2 2M15 10V5.5a3 3 0 0 0-5.6-1.5M5.5 11a6.5 6.5 0 0 0 10.4 5.2M18.5 11A6.5 6.5 0 0 1 17 15M12 17.5V21M8.5 21h7M4 4l16 16"/></svg>'
};

const KIND_LABEL = { screen: 'Tela', camera: 'Câmera' };

/* ------------------------------------------------------------------ */
/* UI básica                                                           */
/* ------------------------------------------------------------------ */

function showScreen(name) {
  for (const key of Object.keys(screens)) screens[key].hidden = key !== name;
}

let toastTimer = null;
function toast(message) {
  const el = $('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

function formatTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function initialOf(name) {
  const s = String(name || '?').trim();
  return s ? Array.from(s)[0].toUpperCase() : '?';
}

function showSoundBanner() {
  const b = $('sound-banner');
  if (b) b.hidden = false;
}

function resumeAllMedia(hideBanner = true) {
  const tryPlay = (el) => {
    const p = el.play?.();
    if (p && typeof p.catch === 'function') {
      p.catch((err) => {
        if (err && err.name === 'NotAllowedError') showSoundBanner();
      });
    }
  };
  for (const t of tiles.values()) tryPlay(t.video);
  for (const a of audioEls.values()) tryPlay(a);
  if (hideBanner) $('sound-banner').hidden = true;
}

$('sound-banner').addEventListener('click', () => resumeAllMedia(true));
// qualquer toque/clique é gesto: aproveita para destravar vídeo/áudio que o
// navegador tenha bloqueado (autoplay com som no celular)
document.addEventListener('pointerdown', () => resumeAllMedia(true), { passive: true });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') resumeAllMedia(false);
});

function roomLabelVisibility(visibility) {
  return visibility === 'private' ? 'Privada' : 'Pública';
}

/* ------------------------------------------------------------------ */
/* Entrada na sala (gate)                                              */
/* ------------------------------------------------------------------ */

function setGateError(message) {
  const el = $('gate-error');
  el.textContent = message || '';
  el.hidden = !message;
}

function setGateBusy(busy) {
  $('gate-btn').disabled = busy || !$('gate-name').value.trim();
  $('gate-spinner').hidden = !busy;
  $('gate-btn-label').textContent = busy ? 'Entrando…' : 'Entrar na sala';
  $('gate-name').readOnly = busy;
}

function showGateError(message) {
  state.connecting = false;
  showScreen('gate');
  setGateBusy(false);
  setGateError(message);
  $('gate-name').focus();
  try {
    state.ws?.close();
  } catch { /* ignore */ }
  state.ws = null;
}

function showFatalError(title, text) {
  $('error-title').textContent = title;
  $('error-text').textContent = text;
  showScreen('error');
  document.title = `${title} — cosmic live`;
}

function staticHandleFromLocation() {
  try {
    const fromQuery = (new URLSearchParams(location.search).get('room') || '').trim();
    if (fromQuery) return fromQuery.slice(0, 80);
  } catch { /* ignore */ }
  const parts = location.pathname.split('/').filter(Boolean).map((p) => {
    try { return decodeURIComponent(p); } catch { return p; }
  });
  const i = parts.lastIndexOf('watch');
  if (i >= 0 && parts[i + 1]) return parts[i + 1].slice(0, 80);
  return parts.find((p) => /^priv-/i.test(p)) || '';
}

async function init() {
  const params = new URLSearchParams(location.search);
  let inputHandle = '';
  if (IS_STATIC) {
    inputHandle = staticHandleFromLocation();
  } else {
    const parts = location.pathname.split('/').filter(Boolean).map((p) => {
      try { return decodeURIComponent(p); } catch { return p; }
    });
    inputHandle = parts[1] || '';
  }
  if (!inputHandle) {
    showFatalError('Link incompleto', 'O endereço não aponta para nenhuma sala. Volte ao início e crie ou entre em uma sala.');
    return;
  }

  if (IS_STATIC) {
    if (!window.CosmicPeer) {
      showFatalError('Não foi possível carregar', 'O componente de conexão PeerJS não carregou. Verifique sua internet e recarregue a página.');
      return;
    }
    state.iceServers = window.CosmicPeer.iceServers();
    state.iceHasTurn = hasTurnServer(state.iceServers);
    syncQualityUi();
  } else {
    // ICE servers (STUN/TURN fornecidos pelo próprio servidor, se houver)
    fetch('/api/ice-servers')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && Array.isArray(data.iceServers) && data.iceServers.length) {
          state.iceServers = data.iceServers;
          state.iceHasTurn = hasTurnServer(state.iceServers);
          syncQualityUi();
        }
      })
      .catch(() => {});
  }

  // Nome salvo de visitas anteriores
  try {
    const saved = sessionStorage.getItem('cosmic:name') || '';
    if (saved) $('gate-name').value = saved.slice(0, 24);
  } catch { /* ignore */ }

  $('gate-btn').disabled = !$('gate-name').value.trim();

  let info;
  if (IS_STATIC) {
    try {
      // PeerJS Cloud pode demorar/falhar na 1ª conexão: tenta até 3x
      // antes de mostrar erro (não desiste na primeira).
      let lastErr;
      for (let i = 0; i < 3 && !info; i++) {
        try {
          info = await window.CosmicPeer.prepareRoom(inputHandle);
        } catch (err) {
          lastErr = err;
          if (err && err.code === 'not-found') throw err;
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
      if (!info) throw lastErr;
    } catch (err) {
      if (err && err.code === 'not-found') {
        showFatalError('Sala não encontrada', 'Essa sala não existe mais ou o link está incorreto. Confira com quem te convidou.');
      } else {
        console.error('[cosmic live] prepareRoom', err);
        showFatalError('Não foi possível conectar', 'Verifique sua conexão e recarregue a página para tentar de novo.');
      }
      return;
    }
  } else {
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(inputHandle)}`, { headers: { accept: 'application/json' } });
      if (res.status === 404) {
        showFatalError('Sala não encontrada', 'Essa sala não existe mais ou o link está incorreto. Confira com quem te convidou.');
        return;
      }
      if (!res.ok) throw new Error('http ' + res.status);
      info = await res.json();
    } catch {
      showFatalError('Não foi possível conectar', 'Verifique sua conexão e recarregue a página para tentar de novo.');
      return;
    }
  }

  state.handle = info.handle || inputHandle;
  state.room = info;

  try {
    const key = sessionStorage.getItem('cosmic:owner:' + state.handle.toLowerCase()) || '';
    if (key) state.ownerKey = key;
  } catch { /* ignore */ }

  document.title = `${info.name || state.handle} — cosmic live`;

  $('gate-title').textContent = `Entrar na sala ${info.name || ''}`.trim();
  $('gate-visibility').textContent = roomLabelVisibility(info.visibility);
  $('gate-visibility').className = 'badge ' + (info.visibility === 'private' ? 'badge-private' : 'badge-public');
  $('gate-people').textContent = `${info.people || 0} na sala`;

  const auto = params.get('auto') === '1';
  const name = $('gate-name').value.trim();

  if (auto && name) {
    startConnecting(name);
    return;
  }

  showScreen('gate');
  $('gate-name').focus();
}

$('gate-name').addEventListener('input', () => {
  setGateError('');
  $('gate-btn').disabled = state.connecting || !$('gate-name').value.trim();
});

$('gate-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (state.connecting) return;
  const name = $('gate-name').value.replace(/\s+/g, ' ').trim().slice(0, 24);
  if (!name) {
    setGateError('Escolha um nome para entrar.');
    return;
  }
  $('gate-name').value = name;
  startConnecting(name);
});

function startConnecting(name) {
  state.connecting = true;
  state.desiredName = name;
  state.manualLeave = false;
  state.joined = false;
  try { sessionStorage.setItem('cosmic:name', name); } catch { /* ignore */ }
  setGateError('');
  setGateBusy(true);
  showScreen('gate');
  connect();
}

/* ------------------------------------------------------------------ */
/* WebSocket                                                           */
/* ------------------------------------------------------------------ */

function wsUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws`;
}

function send(message) {
  const ws = state.ws;
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
    return true;
  }
  return false;
}

const signalOutbox = []; // sinais que não saíram: retry por ~30s
let signalOutboxTimer = null;

function sendSignal(to, data) {
  // Caminho principal (tela4): direto pro tópico MQTT do peer, sem
  // repasse do host e sem depender do transporte da sala. Fallback:
  // repasse pelo host (transporte da sala), como antes.
  const peer = state.peers.get(to);
  const directOff = window.COSMIC_STATIC && window.COSMIC_STATIC.mediaSignal === 'host-relay';
  if (!directOff && mediaChannel && peer && peer.mediaId && mediaChannel.brokersUp() > 0) {
    if (mediaChannel.sendSignal(peer.mediaId, data) > 0) return true;
  }
  if (send({ type: 'signal', to, data })) return true;
  // nada saiu: enfileira em vez de perder (antes o retorno era ignorado)
  if (signalOutbox.length < 100) {
    signalOutbox.push({ to, data, ts: Date.now() });
    if (!signalOutboxTimer) {
      signalOutboxTimer = setInterval(() => {
        const now = Date.now();
        for (let i = signalOutbox.length - 1; i >= 0; i--) {
          const item = signalOutbox[i];
          if (now - item.ts > 30000) { signalOutbox.splice(i, 1); continue; }
          const p2 = state.peers.get(item.to);
          let ok = false;
          if (mediaChannel && p2 && p2.mediaId && mediaChannel.brokersUp() > 0) {
            ok = mediaChannel.sendSignal(p2.mediaId, item.data) > 0;
          }
          if (!ok) ok = send({ type: 'signal', to: item.to, data: item.data });
          if (ok) signalOutbox.splice(i, 1);
        }
        if (!signalOutbox.length) {
          clearInterval(signalOutboxTimer);
          signalOutboxTimer = null;
        }
      }, 2000);
    }
  }
  return false;
}

function sessionIdForMediaId(mediaId) {
  for (const p of state.peers.values()) if (p.mediaId === mediaId) return p.id;
  return null;
}

function onDirectSignal(fromMediaId, data) {
  if (!data || typeof data !== 'object') return;
  const from = sessionIdForMediaId(fromMediaId);
  if (!from) {
    // peer ainda não apareceu na lista (room-state a caminho): guarda
    if (pendingMediaSignals.length < 100) pendingMediaSignals.push([fromMediaId, data]);
    return;
  }
  if (!state.joined) {
    if (pendingSignals.length < 200) pendingSignals.push([from, data]);
    return;
  }
  queueSignal(from, data);
}

function onDirectAck(fromMediaId, data) {
  const from = sessionIdForMediaId(fromMediaId);
  if (!from || !data) return;
  const prev = peerDiag.get(from) || {};
  peerDiag.set(from, { ...prev, lastAck: `${data.stage || '?'} ${new Date().toLocaleTimeString('pt-BR')}` });
  renderParticipants();
}

function ensureMediaChannel() {
  if (!IS_STATIC || !window.CosmicMediaSignal || !state.handle) return;
  if (mediaChannel && mediaChannelHandle === state.handle) return;
  try { mediaChannel?.close(); } catch { /* ignore */ }
  mediaChannelHandle = state.handle;
  mediaChannel = window.CosmicMediaSignal.create({
    handle: state.handle,
    mediaId: MY_MEDIA_ID,
    onSignal: onDirectSignal,
    onAck: onDirectAck
  });
}

function drainPendingMediaSignals() {
  if (!pendingMediaSignals.length) return;
  const keep = [];
  for (const [fromMediaId, data] of pendingMediaSignals.splice(0)) {
    const from = sessionIdForMediaId(fromMediaId);
    if (from && state.joined) queueSignal(from, data);
    else if (from) pendingSignals.push([from, data]);
    else keep.push([fromMediaId, data]);
  }
  pendingMediaSignals.push(...keep.slice(-100));
}

function connect() {
  clearTimeout(state.reconnectTimer);
  ensureMediaChannel();
  // estado de sinalização de uma entrada anterior não pode envenenar a
  // próxima (epoch visto, órfãos e buffer pré-joined velhos)
  seenOfferEpochs.clear();
  orphanCandidates.clear();
  pendingSignals.length = 0;
  try {
    state.ws?.close();
  } catch { /* ignore */ }
  const ws = IS_STATIC && window.CosmicPeer
    ? window.CosmicPeer.createSocket(state.handle)
    : new WebSocket(wsUrl());
  state.ws = ws;
  let opened = false;

  ws.onopen = () => {
    opened = true;
    state.reconnectAttempts = 0;
    const sendRegister = () => {
      if (state.joined || state.ws !== ws) return;
      send({ type: 'register', name: state.desiredName, mediaId: MY_MEDIA_ID, proto: PROTO });
      // register/join perdidos (host ainda não assinou o tópico MQTT,
      // QoS1 sem assinante some) não podem travar a entrada pra sempre
      if (state.selfId) send({ type: 'join', room: state.handle, ownerKey: state.ownerKey || undefined });
    };
    sendRegister();
    if (state.registerTimer) clearInterval(state.registerTimer);
    state.registerTimer = setInterval(() => {
      if (state.joined || state.ws !== ws) {
        clearInterval(state.registerTimer);
        state.registerTimer = null;
        return;
      }
      sendRegister();
    }, 1000);
  };

  ws.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    handleMessage(msg).catch((err) => console.error('[cosmic live] erro ao tratar mensagem', msg.type, err));
  };

  ws.onclose = () => {
    if (state.ws !== ws) return;
    state.ws = null;
    if (state.manualLeave) return;
    if (!opened && !state.joined && state.connecting) {
      // falhou antes de entrar: volta ao gate com aviso
      state.connecting = false;
      if (screens.gate.hidden === false) {
        setGateBusy(false);
        setGateError('Não foi possível conectar. Tente novamente.');
      }
      return;
    }
    scheduleReconnect();
  };

  ws.onerror = () => {
    /* onclose cuida do resto */
  };
}

function scheduleReconnect() {
  if (state.manualLeave) return;
  clearTimeout(state.reconnectTimer);
  const wasJoined = state.joined;
  teardownRemote();
  state.joined = false;
  if (wasJoined) toast('Conexão caiu. Reconectando…');
  state.reconnectAttempts += 1;
  const delay = Math.min(8000, 800 * state.reconnectAttempts);
  state.reconnectTimer = setTimeout(() => {
    if (state.manualLeave) return;
    connect();
  }, delay);
}

setInterval(() => {
  if (state.joined) send({ type: 'ping' });
}, 20000);

const pendingSignals = [];
const signalChains = new Map(); // connId -> promise (serializa por conexão)
function queueSignal(from, data) {
  const key = typeof data.connId === 'string' && data.connId ? data.connId : 'misc';
  const prev = signalChains.get(key) || Promise.resolve();
  const next = prev.then(() => Promise.race([
    handleSignal(from, data),
    new Promise((r) => setTimeout(r, 10000)) // await pendurado não trava a fila
  ])).catch((err) => console.error('[cosmic live] signal', err));
  signalChains.set(key, next);
  next.finally(() => { if (signalChains.get(key) === next) signalChains.delete(key); });
}

async function handleMessage(msg) {
  switch (msg.type) {
    case 'welcome':
      // O servidor cumprimenta assim que conecta; o register vai em seguida.
      break;

    case 'registered':
      state.selfId = msg.id;
      state.selfName = msg.name || state.desiredName;
      if (msg.nameColor) state.selfColor = safeNameColor(msg.nameColor);
      send({ type: 'join', room: state.handle, ownerKey: state.ownerKey || undefined });
      break;

    case 'register-error':
      if (!state.joined) showGateError(msg.message || 'Não foi possível usar esse nome.');
      else toast(msg.message || 'Não foi possível mudar o nome.');
      break;

    case 'join-error':
      handleJoinError(msg);
      break;

    case 'room-state':
      onRoomState(msg);
      break;

    case 'peer-joined':
      onPeerJoined(msg);
      break;

    case 'peer-left':
      onPeerLeft(msg.id);
      break;

    case 'peer-renamed':
      onPeerRenamed(msg);
      break;

    case 'peer-sharing':
      onPeerSharing(msg);
      break;

    case 'peer-mic':
      onPeerMic(msg);
      break;

    case 'room-owner':
      state.ownerId = msg.ownerId;
      renderParticipants();
      renderTileLabels();
      break;

    case 'chat-message':
      onChatMessage(msg);
      break;

    case 'chat-blocked':
      showChatBlocked(msg.message || 'Calma lá! Espere alguns segundos antes de mandar mais mensagens.');
      break;

    case 'signal':
      if (typeof msg.from === 'string' && msg.data && typeof msg.data === 'object') {
        if (!state.joined) {
          // MQTT multi-broker pode entregar a oferta ANTES do room-state;
          // processar agora criaria a conexão e o teardownRemote do
          // onRoomState a destruiria (answer nunca sairia). Guarda e
          // processa depois de entrar.
          if (pendingSignals.length < 200) pendingSignals.push([msg.from, msg.data]);
          break;
        }
        queueSignal(msg.from, msg.data);
      }
      break;

    case 'view-quality':
      onViewQuality(msg);
      break;

    case 'refresh-conns':
      onRefreshConns(msg);
      break;

    case 'room-removed':
      showFatalError('Você saiu da sala', 'Você foi removido desta sala.');
      break;

    default:
      break;
  }
}

function handleJoinError(msg) {
  const reason = msg.reason || 'error';
  const messages = {
    'not-found': 'Sala não encontrada ou já foi encerrada.',
    full: 'A sala está cheia. Tente novamente mais tarde.',
    'name-taken': 'Já tem alguém com esse nome na sala. Escolha outro.',
    banned: 'Você foi banido desta sala.',
    'rate-limited': 'Muitas tentativas seguidas. Espere um pouco e tente de novo.',
    'other-device': 'Sua conta já está conectada em outro dispositivo.'
  };
  const text = msg.message || messages[reason] || 'Não foi possível entrar na sala.';

  if (reason === 'not-found') {
    state.manualLeave = true;
    showFatalError('Sala não encontrada', text);
    return;
  }
  // name-taken e afins: fecha a conexão atual e deixa tentar outro nome no gate
  state.manualLeave = true;
  state.joined = false;
  state.connecting = false;
  showGateError(text);
  state.manualLeave = false;
  state.connecting = false;
}

/* ------------------------------------------------------------------ */
/* Estado da sala                                                      */
/* ------------------------------------------------------------------ */

function onRoomState(msg) {
  state.joined = true;
  state.connecting = false;
  state.selfId = msg.selfId;
  if (msg.selfName) state.selfName = msg.selfName;
  if (msg.selfColor) state.selfColor = safeNameColor(msg.selfColor);
  state.ownerId = msg.ownerId || null;
  state.room = { ...(state.room || {}), ...(msg.room || {}) };
  state.handle = state.room.handle || state.handle;

  // reseta tudo que é remoto (também cobre reconexão)
  teardownRemote(true);
  state.peers.clear();
  viewCaps.clear();

  for (const p of Array.isArray(msg.peers) ? msg.peers : []) {
    if (!p || p.id === state.selfId) continue;
    state.peers.set(p.id, normalizePeer(p));
  }

  // chat
  state.messages = [];
  const chatBox = $('chat-messages');
  chatBox.textContent = '';
  chatBox.append(chatEmptyEl);
  const msgs = Array.isArray(msg.messages) ? msg.messages.slice(-MAX_CHAT_MESSAGES) : [];
  for (const m of msgs) appendMessage(m, false);
  ensureChatEmpty();
  scrollChat(true);

  // interface
  document.title = `${state.room.name || state.handle} — cosmic live`;
  $('room-name-top').textContent = state.room.name || state.handle;
  $('room-handle').textContent = state.handle;
  syncRoomCodeLabel();
  const badge = $('room-badge');
  badge.textContent = roomLabelVisibility(state.room.visibility);
  badge.className = 'badge ' + (state.room.visibility === 'private' ? 'badge-private' : 'badge-public');
  showScreen('app');

  renderParticipants();
  // quem já estava transmitindo quando entrei: cria o tile e pede a mídia
  // (antes só aparecia se chegasse peer-sharing ou ontrack — podia ficar sem nada)
  for (const p of state.peers.values()) {
    for (const kind of ['screen', 'camera']) {
      if (p.sharing && p.sharing[kind]) {
        ensureTile(p.id, kind);
        sendSignal(p.id, { kind: 'restart-request', media: kind });
      }
    }
  }
  renderTileLabels();
  updateStageVisibility();
  syncControlButtons();

  // se estamos reconectando com mídia local ativa, reanuncia e refaz as conexões
  if (local.screen.active || local.camera.active || local.mic.active) {
    for (const [kind, item] of Object.entries(local)) {
      if (item.active && item.stream) ensureOwnTile(kind);
    }
    announceSharing();
    announceMic();
    for (const kind of ['screen', 'camera', 'mic']) {
      if (!local[kind].active) continue;
      for (const peerId of state.peers.keys()) {
        startOutgoingForPeer(peerId, kind).catch((err) => console.error('[cosmic live] outgoing', err));
      }
    }
  }

  $('chat-input').focus({ preventScroll: true });

  // sinais que chegaram antes do room-state (reordenação MQTT)
  if (pendingSignals.length) {
    const queued = pendingSignals.splice(0);
    for (const [from, data] of queued) queueSignal(from, data);
  }
  drainPendingMediaSignals();
  warnProtoMismatch();
}

function warnProtoMismatch() {
  // Banner persistente (tela8): toast de 3s ninguém via. Sem proto =
  // aba de antes do handshake, também conta como versão antiga.
  const outdated = [...state.peers.values()].some((peer) => peer.proto !== PROTO);
  if (!outdated) {
    if (protoBannerEl) protoBannerEl.hidden = true;
    return;
  }
  if (!protoBannerEl) {
    protoBannerEl = document.createElement('div');
    protoBannerEl.id = 'proto-banner';
    protoBannerEl.setAttribute('role', 'alert');
    protoBannerEl.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);'
      + 'top:calc(10px + env(safe-area-inset-top, 0px));z-index:120;max-width:min(560px,94vw);'
      + 'display:flex;gap:10px;align-items:center;padding:10px 12px;border-radius:12px;'
      + 'background:#2a1538;border:1px solid #a855f7;color:#f3e8ff;font-size:0.82rem;line-height:1.35;'
      + 'box-shadow:0 12px 32px rgba(0,0,0,.55)';
    const text = document.createElement('span');
    text.textContent = 'Alguém está numa versão antiga do Cosmic Live (aba em cache). '
      + 'Peça pra essa pessoa recarregar a página — se foi você que ficou pra trás:';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Recarregar';
    btn.style.cssText = 'flex:0 0 auto;min-height:40px;padding:6px 14px;border-radius:9px;'
      + 'border:0;background:#a855f7;color:#fff;font-weight:700;cursor:pointer';
    btn.addEventListener('click', () => location.reload());
    protoBannerEl.append(text, btn);
    document.body.append(protoBannerEl);
  }
  protoBannerEl.hidden = false;
}

function normalizePeer(p) {
  const sharing = p.sharing && typeof p.sharing === 'object' ? p.sharing : {};
  const screen = Boolean(sharing.screen);
  const camera = Boolean(sharing.camera);
  return {
    id: p.id,
    name: typeof p.name === 'string' && p.name ? p.name : 'Convidado',
    nameColor: safeNameColor(p.nameColor),
    mic: Boolean(p.mic),
    sharing: { sharing: Boolean(sharing.sharing) || screen || camera, screen, camera },
    mediaId: typeof p.mediaId === 'string' ? p.mediaId : null,
    proto: typeof p.proto === 'string' ? p.proto : null,
    owner: Boolean(p.owner)
  };
}

function onPeerJoined(msg) {
  if (!msg || !msg.id || msg.id === state.selfId) return;
  state.peers.set(msg.id, normalizePeer(msg));
  renderParticipants();
  drainPendingMediaSignals();
  warnProtoMismatch();
  // se estamos transmitindo ou com mic ligado, manda a mídia para o recém-chegado
  for (const kind of ['screen', 'camera', 'mic']) {
    if (!local[kind].active) continue;
    startOutgoingForPeer(msg.id, kind).catch((err) => console.error('[cosmic live] outgoing', err));
  }
  // tela10: convidado novo = mais um encode no mesh; redivide o
  // orçamento entre TODOS os envios (os antigos também descem)
  if (local.screen.active || local.camera.active) applyQualityToAll();
}

function onPeerLeft(id) {
  if (!id) return;
  state.peers.delete(id);
  for (const key of [...viewCaps.keys()]) {
    if (key.startsWith(id + '|')) viewCaps.delete(key);
  }
  closeConnsByPeer(id);
  for (const key of [...tiles.keys()]) {
    if (key.startsWith(id + ':')) removeTile(key);
  }
  removePeerAudios(id);
  renderParticipants();
  updateStageVisibility();
  warnProtoMismatch();
  // tela10: saiu um encode do mesh, o orçamento volta pros que ficaram
  if (local.screen.active || local.camera.active) applyQualityToAll();
}

function onPeerRenamed(msg) {
  const peer = state.peers.get(msg.id);
  if (!peer) return;
  peer.name = msg.name || peer.name;
  if (msg.nameColor) peer.nameColor = safeNameColor(msg.nameColor);
  renderParticipants();
  renderTileLabels();
}

function onPeerSharing(msg) {
  if (!msg || msg.id === state.selfId) return;
  const peer = state.peers.get(msg.id);
  if (!peer) return;
  const screen = Boolean(msg.screen);
  const camera = Boolean(msg.camera);
  peer.sharing = { sharing: Boolean(msg.sharing) || screen || camera, screen, camera };
  renderParticipants();

  for (const kind of ['screen', 'camera']) {
    const active = peer.sharing[kind];
    if (active) {
      ensureTile(msg.id, kind);
    } else {
      closeIncomingByPeer(msg.id, kind);
      removeTile(tileKey(msg.id, kind));
      removeAudio(`${msg.id}:${kind}`);
    }
  }
  updateStageVisibility();
}

function onPeerMic(msg) {
  if (!msg || msg.id === state.selfId) return;
  const peer = state.peers.get(msg.id);
  if (!peer) return;
  peer.mic = Boolean(msg.mic);
  renderParticipants();
  if (!peer.mic) {
    closeIncomingByPeer(msg.id, 'mic');
    removeAudio(msg.id);
  }
}

/* ------------------------------------------------------------------ */
/* Participantes                                                       */
/* ------------------------------------------------------------------ */

function participantIcons(entry) {
  const icons = [];
  if (entry.owner) icons.push(`<span class="owner" title="Anfitrião">${ICONS.crown}</span>`);
  if (entry.sharing.screen) icons.push(`<span class="on" title="Transmitindo a tela">${ICONS.screen}</span>`);
  if (entry.sharing.camera) icons.push(`<span class="on" title="Câmera ligada">${ICONS.camera}</span>`);
  icons.push(entry.mic ? `<span class="on" title="Microfone ligado">${ICONS.micOn}</span>` : `<span class="off" title="Microfone desligado">${ICONS.micOff}</span>`);
  return icons.join('');
}

let diagStyleInjected = false;
function ensureDiagStyle() {
  if (diagStyleInjected) return;
  diagStyleInjected = true;
  const st = document.createElement('style');
  st.textContent = '.person{flex-wrap:wrap}.person:has(.person-diag){border-radius:16px;align-items:flex-start;max-width:min(320px,92vw)}.person-diag{flex-basis:100%;order:4;font-size:10px;line-height:1.35;opacity:.75;word-break:break-word;padding:2px 4px 4px 34px}';
  document.head.append(st);
}

function renderParticipants() {
  const list = $('people-list');
  list.textContent = '';

  const entries = [];
  const selfPeer = {
    id: state.selfId,
    name: state.selfName || state.desiredName || 'Você',
    nameColor: state.selfColor,
    mic: local.mic.active,
    sharing: {
      sharing: local.screen.active || local.camera.active,
      screen: local.screen.active,
      camera: local.camera.active
    },
    owner: state.selfId && state.ownerId === state.selfId,
    isSelf: true
  };
  entries.push(selfPeer);
  for (const p of state.peers.values()) entries.push({ ...p, owner: state.ownerId ? state.ownerId === p.id : p.owner });

  // anfitrião primeiro, depois você, depois os demais
  entries.sort((a, b) => {
    if (a.owner !== b.owner) return a.owner ? -1 : 1;
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    return a.name.localeCompare(b.name, 'pt-BR');
  });

  for (const entry of entries) {
    const pill = document.createElement('div');
    pill.className = 'person' + (entry.isSelf ? ' self' : '');
    if (entry.owner) pill.title = 'Anfitrião da sala';

    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    avatar.style.background = safeNameColor(entry.nameColor);
    avatar.textContent = initialOf(entry.name);

    const name = document.createElement('span');
    name.className = 'person-name';
    name.textContent = entry.isSelf ? `${entry.name} (você)` : entry.name;

    const icons = document.createElement('span');
    icons.className = 'person-icons';
    icons.innerHTML = participantIcons(entry);

    pill.append(avatar, name, icons);
    ensureDiagStyle();
    const diag = !entry.isSelf && peerDiag.get(entry.id);
    if (diag && diag.summary) {
      const d = document.createElement('span');
      d.className = 'person-diag';
      d.textContent = diag.summary;
      d.title = diag.summary;
      pill.append(d);
    } else if (diag && diag.lastAck) {
      pill.title = `Mídia: ${diag.lastAck}`;
    }
    list.append(pill);
  }

  $('people-count').textContent = String(entries.length);
  const self = state.selfId ? state.selfId : null;
  if (self) {
    // nada extra
  }
}

/* ------------------------------------------------------------------ */
/* Palco / tiles                                                       */
/* ------------------------------------------------------------------ */

function tileKey(peerId, media) {
  return `${peerId}:${media}`;
}

function createTileElement(peerId, media) {
  const root = document.createElement('div');
  root.className = 'tile' + (peerId === state.selfId ? ' tile-own' : '');
  root.dataset.peer = peerId;
  root.dataset.media = media;

  const video = document.createElement('video');
  video.autoplay = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  // vídeo sempre muted: no celular, vídeo remoto COM som é bloqueado pelo
  // autoplay e o tile fica preto. O som (tela/mic) chega por <audio> separado.
  video.muted = true;
  video.setAttribute('muted', '');

  const placeholder = document.createElement('div');
  placeholder.className = 'tile-placeholder';
  // o <video> é absolute e cobria o placeholder (spinner/texto invisíveis)
  placeholder.style.position = 'relative';
  placeholder.style.zIndex = '2';
  const spinner = document.createElement('div');
  spinner.className = 'spinner sm';
  const text = document.createElement('span');
  text.textContent = peerId === state.selfId ? 'Preparando transmissão…' : 'Conectando transmissão…';
  // tela9: botão Parar dentro do placeholder do tile próprio de tela
  // (preview oculto — sem vídeo, o Parar precisa estar no tile)
  const stopBtn = document.createElement('button');
  stopBtn.type = 'button';
  stopBtn.className = 'tile-stop-btn';
  stopBtn.textContent = 'Parar transmissão';
  stopBtn.hidden = true;
  stopBtn.style.cssText = 'min-height:40px;padding:6px 16px;border-radius:9px;border:1px solid rgba(168,85,247,.6);'
    + 'background:rgba(88,28,135,.55);color:#f3e8ff;font-weight:700;cursor:pointer';
  stopBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (peerId === state.selfId) stopLocal(media);
  });
  placeholder.append(spinner, text, stopBtn);

  const label = document.createElement('div');
  label.className = 'tile-label';
  const dot = document.createElement('span');
  dot.className = 'tile-live-dot';
  const kindEl = document.createElement('span');
  kindEl.className = 'tile-kind';
  kindEl.textContent = KIND_LABEL[media] || media;
  const nameEl = document.createElement('span');
  nameEl.className = 'tile-name';
  const statsEl = document.createElement('span');
  statsEl.className = 'tile-stats';
  label.append(dot, kindEl, nameEl, statsEl);

  // tela cheia: botão próprio no canto, stopPropagation pra não matar o
  // toque-diagnóstico do tile (recuperação quando trava)
  const fsBtn = document.createElement('button');
  fsBtn.type = 'button';
  fsBtn.className = 'tile-fs-btn';
  fsBtn.setAttribute('aria-label', 'Tela cheia');
  fsBtn.title = 'Tela cheia';
  fsBtn.innerHTML = FS_ICON_EXPAND;
  fsBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    toggleTileFullscreen(root);
  });

  root.append(video, placeholder, label, fsBtn);
  return { root, video, placeholder, placeholderText: text, spinner, stopBtn, nameEl, kindEl, statsEl, fsBtn };
}

function ensureTile(peerId, media, stream = null, opts = {}) {
  const key = tileKey(peerId, media);
  let tile = tiles.get(key);
  if (!tile) {
    const parts = createTileElement(peerId, media);
    tile = { ...parts, peerId, media, hasFrame: false, frameWatchdog: null };
    tiles.set(key, tile);
    $('stage-grid').append(tile.root);
    // placeholder só some quando chega frame de verdade (antes sumia ao
    // atribuir o stream e o convidado via um tile preto silencioso)
    const onFrame = () => {
      if (tile.video.videoWidth > 0) {
        if (!tile.hasFrame && peerId !== state.selfId) {
          const d = diagFor(peerId, media);
          if (d.offerAt && !d.frameMs) d.frameMs = Date.now() - d.offerAt;
          reportDiag(peerId, media);
        }
        tile.hasFrame = true;
        tile.placeholder.hidden = true;
        if (tile.frameWatchdog) { clearTimeout(tile.frameWatchdog); tile.frameWatchdog = null; }
      }
    };
    tile.video.addEventListener('loadeddata', onFrame);
    tile.video.addEventListener('playing', onFrame);
    tile.video.addEventListener('resize', onFrame);
    if (peerId !== state.selfId && (media === 'screen' || media === 'camera')) {
      observeRemoteTile(tile, peerId, media);
      // se a oferta nem chegar, o watchdog pede a mídia de novo (antes só
      // armava quando o stream chegava: spinner infinito sem recuperação)
      armFrameWatchdog(tile);
      tile.root.addEventListener('click', () => showTileDiag(tile));
    }
  }
  if (opts.hideOwnPreview) {
    // tela9 — GARANTIA anti-recursão: tile próprio de tela monitor/janela
    // (ou superfície desconhecida) NÃO recebe srcObject e o <video> fica
    // display:none: nada decodifica/renderiza a própria tela dentro dela
    // mesma (era a recursão que derreteu o PC no incidente). Só o
    // placeholder estático + pílula de stats + Parar. Sem fullscreen.
    tile.ownPreviewHidden = true;
    tile.hasFrame = false;
    try { tile.video.pause(); } catch { /* ignore */ }
    tile.video.srcObject = null;
    tile.video.style.display = 'none';
    tile.placeholder.hidden = false;
    tile.spinner.hidden = true;
    tile.placeholderText.textContent = 'Você está transmitindo — preview oculto pra não travar o PC';
    tile.stopBtn.hidden = false;
    tile.fsBtn.hidden = true;
    renderTileLabels();
    updateStageVisibility();
    return tile;
  }
  tile.ownPreviewHidden = false;
  tile.video.style.display = '';
  tile.spinner.hidden = false;
  tile.stopBtn.hidden = true;
  tile.fsBtn.hidden = false;
  if (stream && tile.video.srcObject !== stream) {
    tile.video.srcObject = stream;
    tile.hasFrame = tile.video.videoWidth > 0;
    tile.placeholder.hidden = tile.hasFrame;
    if (!tile.hasFrame) {
      tile.placeholderText.textContent = peerId === state.selfId
        ? 'Preparando transmissão…' : 'Conectando transmissão…';
    }
    armFrameWatchdog(tile);
  }
  if (stream) {
    const p = tile.video.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  }
  renderTileLabels();
  updateStageVisibility();
  return tile;
}

/* Diagnóstico de mídia: contadores por peer/mídia pra separar "oferta não
   chegou" de "answer não saiu" de "candidato não entrou" — antes tudo era
   só ICE:new e cada rodada era um chute. O convidado reporta pro remetente
   (kind:'diag') e o host mostra na pill do participante. */
const mediaDiag = new Map(); // `${peerId}:${media}` -> contadores
function diagFor(peerId, media) {
  const key = `${peerId}:${media}`;
  let d = mediaDiag.get(key);
  if (!d) {
    d = { offers: 0, remoteDesc: 0, answers: 0, candRecv: 0, candAdded: 0, candErr: 0, localCand: 0, embedded: 0, gather: '-', policy: '-', lastError: '', offerAt: 0, frameMs: 0 };
    mediaDiag.set(key, d);
  }
  return d;
}
function diagSummary(peerId, media) {
  const d = diagFor(peerId, media);
  let ice = 'sem-conexao';
  let sinal = '-';
  for (const c of inConns.values()) {
    if (c.peerId === peerId && c.media === media) { ice = c.pc.iceConnectionState; sinal = c.pc.signalingState; }
  }
  const transport = (state.ws && state.ws._transport) || '?';
  const brokers = mediaChannel ? mediaChannel.brokersUp() : 0;
  const tempo = d.frameMs ? ` frame:${(d.frameMs / 1000).toFixed(1)}s`
    : (d.offerAt ? ` aguardando:${Math.round((Date.now() - d.offerAt) / 1000)}s` : '');
  const tile = tiles.get(tileKey(peerId, media));
  const recv = tile && tile.video.videoWidth > 0
    ? ` recv:${tile.video.videoWidth}x${tile.video.videoHeight}` : '';
  return `ICE:${ice} sinal:${sinal} ofertas:${d.offers} desc:${d.remoteDesc} resp:${d.answers} cand:${d.candAdded}/${d.candRecv} emb:${d.embedded} loc:${d.localCand} gather:${d.gather} pol:${d.policy} err:${d.candErr} via:${transport} brokers:${brokers}${tempo}${recv}${d.lastError ? ' erro:' + d.lastError : ''}`;
}
function reportDiag(peerId, media) {
  if (!state.joined || peerId === state.selfId) return;
  sendSignal(peerId, { kind: 'diag', media, summary: diagSummary(peerId, media) });
}

// Se o stream chegou mas nenhum frame aparece, não deixa preto silencioso:
// mostra "Reconectando…" e pede para o remetente refazer a conexão.
function armFrameWatchdog(tile) {
  if (tile.frameWatchdog) clearTimeout(tile.frameWatchdog);
  if (tile.peerId === state.selfId) return;
  tile.frameWatchdog = setTimeout(() => {
    tile.frameWatchdog = null;
    if (!tiles.has(tileKey(tile.peerId, tile.media))) return;
    if (tile.hasFrame && tile.video.videoWidth > 0) return;
    tile.placeholder.hidden = false;
    tile.placeholderText.textContent = 'Reconectando transmissão… ' + tileDiagSummary(tile);
    reportDiag(tile.peerId, tile.media);
    scheduleIncomingRecovery(tile.peerId, tile.media);
    armFrameWatchdog(tile);
  }, 6000);
}

function tileDiagSummary(tile) {
  return `(${diagSummary(tile.peerId, tile.media)} · toque para detalhes)`;
}

async function showTileDiag(tile) {
  let conn = null;
  for (const c of inConns.values()) {
    if (c.peerId === tile.peerId && c.media === tile.media) conn = c;
  }
  const showOverlay = (text) => {
    tile.placeholderText.textContent = text;
    tile.placeholder.hidden = false;
    tile.placeholder.style.background = 'rgba(5,5,8,0.78)';
    tile.placeholder.style.padding = '10px';
    tile.placeholder.style.textAlign = 'center';
    clearTimeout(tile.diagTimer);
    tile.diagTimer = setTimeout(() => {
      tile.placeholder.style.background = '';
      tile.placeholder.style.padding = '';
      if (tile.hasFrame && tile.video.videoWidth > 0) tile.placeholder.hidden = true;
    }, 7000);
  };
  if (!conn) {
    showOverlay('Sem conexão de mídia ainda — pedindo de novo…');
    scheduleIncomingRecovery(tile.peerId, tile.media);
    return;
  }
  const pc = conn.pc;
  let extra = '';
  try {
    const stats = await pc.getStats();
    stats.forEach((r) => {
      if (r.type === 'candidate-pair' && (r.nominated || r.state === 'succeeded')) {
        const l = stats.get(r.localCandidateId);
        const rem = stats.get(r.remoteCandidateId);
        extra += ` par:${l?.candidateType || '?'}>${rem?.candidateType || '?'}`;
      }
      if (r.type === 'inbound-rtp' && r.kind === 'video') {
        extra += ` bytes:${r.bytesReceived || 0} frames:${r.framesDecoded || 0}`;
        if (tile.video.videoWidth > 0) extra += ` recv:${tile.video.videoWidth}x${tile.video.videoHeight}`;
        const mbps = tileStatsMbps(tile, r.bytesReceived || 0);
        if (mbps) extra += ` ${mbps} Mbps`;
        if (r.framesPerSecond) extra += ` ${Math.round(r.framesPerSecond)}fps`;
        const codec = r.codecId ? stats.get(r.codecId) : null;
        if (codec?.mimeType) extra += ` codec:${codec.mimeType.split('/')[1]}`;
      }
    });
  } catch (err) {
    console.warn('[cosmic live] diag getStats', err);
  }
  // tela8: toque mostra o diag MESMO com o vídeo tocando (antes só sem frame)
  showOverlay(`ICE:${pc.iceConnectionState} conn:${pc.connectionState} sinal:${pc.signalingState}${extra}`);
}

function removeTile(key) {
  const tile = tiles.get(key);
  if (!tile) return;
  if (tile.frameWatchdog) clearTimeout(tile.frameWatchdog);
  if (typeof tile.cleanupSize === 'function') tile.cleanupSize();
  try { tile.video.pause(); } catch { /* ignore */ }
  tile.video.srcObject = null;
  tile.root.remove();
  tiles.delete(key);
  updateStageVisibility();
}

function attachStream(peerId, media, stream) {
  if (!stream) return;
  if (media === 'mic') {
    attachAudio(peerId, stream, peerId);
    return;
  }
  if (media !== 'screen' && media !== 'camera') return;
  ensureTile(peerId, media, stream);
  // o som da tela/câmera sai por <audio> separado (o vídeo é muted para o
  // autoplay do celular não bloquear); chave própria, sem duplicar com o mic
  if (stream.getAudioTracks().length > 0) {
    attachAudio(`${peerId}:${media}`, stream, null);
  }
}

function attachAudio(key, stream, micPeerId) {
  let el = audioEls.get(key);
  if (!el) {
    el = document.createElement('audio');
    el.autoplay = true;
    el.dataset.peer = key;
    $('audio-sink').append(el);
    audioEls.set(key, el);
  }
  if (el.srcObject !== stream) el.srcObject = stream;
  const p = el.play();
  if (p && typeof p.catch === 'function') {
    p.catch((err) => {
      if (err && err.name === 'NotAllowedError') showSoundBanner();
    });
  }
  if (micPeerId) {
    const peer = state.peers.get(micPeerId);
    if (peer && !peer.mic) {
      peer.mic = true;
      renderParticipants();
    }
  }
}

function removeAudio(key) {
  const el = audioEls.get(key);
  if (!el) return;
  try { el.pause(); } catch { /* ignore */ }
  el.srcObject = null;
  el.remove();
  audioEls.delete(key);
}

function removePeerAudios(peerId) {
  removeAudio(peerId);
  removeAudio(`${peerId}:screen`);
  removeAudio(`${peerId}:camera`);
}

function renderTileLabels() {
  for (const tile of tiles.values()) {
    let name;
    if (tile.peerId === state.selfId) name = 'Você';
    else name = state.peers.get(tile.peerId)?.name || 'Convidado';
    tile.nameEl.textContent = name;
    tile.kindEl.textContent = KIND_LABEL[tile.media] || tile.media;
    tile.root.classList.toggle('tile-own', tile.peerId === state.selfId);
  }
}

function updateStageVisibility() {
  const grid = $('stage-grid');
  const empty = $('stage-empty');
  const count = tiles.size;
  grid.hidden = count === 0;
  empty.hidden = count > 0;
  grid.classList.toggle('single', count === 1);
}

function ensureOwnTile(kind) {
  if (!state.selfId) return;
  const stream = local[kind]?.stream;
  if (!stream) return;
  if (kind !== 'screen' && kind !== 'camera') return;
  if (kind === 'screen') {
    // displaySurface é a peça central (pesquisa tela9): só 'browser'
    // (outra aba) ganha preview ao vivo. 'monitor', 'window' e
    // desconhecido/ausente = placeholder sem vídeo — capturar o monitor
    // mostrando a própria página é recursão + loop de carga de GPU.
    const track = stream.getVideoTracks()[0];
    let surface = local.screen.surface;
    if (!surface && track && typeof track.getSettings === 'function') {
      try { surface = track.getSettings().displaySurface || null; } catch { /* ignore */ }
      local.screen.surface = surface;
    }
    if (surface !== 'browser') {
      ensureTile(state.selfId, kind, null, { hideOwnPreview: true });
      return;
    }
  }
  ensureTile(state.selfId, kind, stream);
}

function removeOwnTile(kind) {
  if (!state.selfId) return;
  removeTile(tileKey(state.selfId, kind));
}

/* ------------------------------------------------------------------ */
/* WebRTC — conexões unidirecionais por (remetente → destinatário, tipo) */
/* ------------------------------------------------------------------ */

function closeConn(map, connId) {
  const conn = map.get(connId);
  if (!conn) return;
  map.delete(connId);
  if (conn.offerTimer) clearInterval(conn.offerTimer);
  if (conn.answerTimer) clearInterval(conn.answerTimer);
  if (conn.candTimer) clearInterval(conn.candTimer);
  if (conn.relayZeroTimer) clearTimeout(conn.relayZeroTimer);
  if (conn.connectWatchdog) clearTimeout(conn.connectWatchdog);
  try { conn.pc.onicecandidate = null; conn.pc.ontrack = null; } catch { /* ignore */ }
  try { conn.pc.close(); } catch { /* ignore */ }
}

function closeConnsByPeer(peerId) {
  for (const [id, c] of [...outConns]) if (c.peerId === peerId) closeConn(outConns, id);
  for (const [id, c] of [...inConns]) if (c.peerId === peerId) closeConn(inConns, id);
}

function closeIncomingByPeer(peerId, media) {
  for (const [id, c] of [...inConns]) {
    if (c.peerId === peerId && (!media || c.media === media)) closeConn(inConns, id);
  }
}

function closeIncomingByMedia(peerId, media) {
  closeIncomingByPeer(peerId, media);
}

function closeOutgoingByMedia(media, peerId = null) {
  for (const [id, c] of [...outConns]) {
    if (c.media === media && (!peerId || c.peerId === peerId)) closeConn(outConns, id);
  }
}

function teardownRemote(keepTiles = false) {
  for (const id of [...outConns.keys()]) closeConn(outConns, id);
  for (const id of [...inConns.keys()]) closeConn(inConns, id);
  for (const a of [...audioEls.keys()]) removeAudio(a);
  if (!keepTiles) {
    for (const key of [...tiles.keys()]) {
      const tile = tiles.get(key);
      if (tile && tile.peerId === state.selfId && (tile.media === 'screen' || tile.media === 'camera')) continue;
      removeTile(key);
    }
  } else {
    // remove apenas tiles remotos; os próprios serão recriados em seguida
    for (const key of [...tiles.keys()]) {
      const tile = tiles.get(key);
      if (tile && tile.peerId === state.selfId) continue;
      removeTile(key);
    }
  }
  updateStageVisibility();
}

function tracksFor(kind) {
  const stream = local[kind]?.stream;
  if (!stream) return [];
  if (kind === 'screen') return stream.getTracks().filter((t) => t.readyState === 'live');
  if (kind === 'camera') return stream.getVideoTracks().filter((t) => t.readyState === 'live');
  if (kind === 'mic') return stream.getAudioTracks().filter((t) => t.readyState === 'live');
  return [];
}

/* Recuperação de mídia: antes, ICE failed fechava a conexão e sumia com o
   tile, sem tentar de novo — convidado ficava no preto. Agora os dois lados
   tentam refazer a conexão com espera crescente (backoff), sem duplicar. */
const recoveryState = new Map(); // chave -> { attempts, timer, lastRedo }
// tela6: backoff curto. O antigo [4,6,10,15,30]s + watchdog assassinando
// tentativa em checking + alternância relay contra TURN morto = ciclos
// mortos em série somando ~5 min até uma tentativa sobreviver.
const RECOVERY_DELAYS = [2000, 3000, 5000, 8000, 12000];

function recoveryEntry(key) {
  let entry = recoveryState.get(key);
  if (!entry) {
    entry = { attempts: 0, timer: null, lastRedo: 0 };
    recoveryState.set(key, entry);
  }
  return entry;
}

function resetRecovery(key) {
  const entry = recoveryState.get(key);
  if (!entry) return;
  entry.attempts = 0;
  entry.redoCount = 0;
  if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
}

function redoOutgoing(peerId, kind) {
  const entry = recoveryEntry(`out:${peerId}:${kind}`);
  const now = Date.now();
  if (now - entry.lastRedo < 1500) return; // anti-loop: no máx. 1 refazer a cada 1,5s
  entry.lastRedo = now;
  entry.redoCount = (entry.redoCount || 0) + 1;
  for (const [id, c] of [...outConns]) {
    if (c.peerId === peerId && c.media === kind) closeConn(outConns, id);
  }
  if (!state.joined || !local[kind]?.active || !state.peers.has(peerId)) return;
  // tela6: SEM alternância relay-only. A tentativa normal já inclui
  // candidatos relay quando há TURN; relay-only contra TURN morto era
  // metade das tentativas jogadas fora. Relay forçado só se o usuário
  // ligar "Impedir conexões diretas" com um TURN de verdade configurado.
  relayOnlyNextAttempt = false;
  startOutgoingForPeer(peerId, kind)
    .catch((err) => console.error('[cosmic live] outgoing', err))
    .finally(() => { relayOnlyNextAttempt = false; });
}

function scheduleOutgoingRecovery(peerId, kind) {
  const entry = recoveryEntry(`out:${peerId}:${kind}`);
  if (entry.timer) return;
  const delay = RECOVERY_DELAYS[Math.min(entry.attempts, RECOVERY_DELAYS.length - 1)];
  entry.attempts += 1;
  // tela6 anti-assassinato: o timer antigo matava a tentativa SEGUINTE
  // (criada pelo watchdog) com 4s de idade, antes da answer chegar.
  // Agora ele só refaz se a tentativa atual for a mesma de quando foi
  // agendado — ou se a nova já teve tempo de sobra (12s) e não conectou.
  const knownIds = new Set([...outConns.keys()]);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    if (!state.joined || !local[kind]?.active || !state.peers.has(peerId)) return;
    for (const [id, c] of outConns) {
      if (c.peerId !== peerId || c.media !== kind) continue;
      if (c.pc.connectionState === 'connected') return;
      const age = Date.now() - (c.createdAt || 0);
      if (!knownIds.has(id) && age < 12000) {
        // tentativa mais nova que este timer, ainda jovem: reagenda a
        // checagem em vez de assassinar no meio do ICE checking
        entry.attempts = Math.max(0, entry.attempts - 1);
        scheduleOutgoingRecovery(peerId, kind);
        return;
      }
    }
    redoOutgoing(peerId, kind);
  }, delay);
}

function scheduleIncomingRecovery(peerId, media) {
  const entry = recoveryEntry(`in:${peerId}:${media}`);
  if (entry.timer) return;
  const delay = RECOVERY_DELAYS[Math.min(entry.attempts, RECOVERY_DELAYS.length - 1)];
  entry.attempts += 1;
  entry.timer = setTimeout(() => {
    entry.timer = null;
    if (!state.joined || !state.peers.has(peerId)) return;
    // conectado mas sem frame (codec/keyframe) também precisa refazer:
    // o guard antigo desistia se connectionState==='connected' e o tile
    // ficava preto para sempre mesmo com ICE ok
    const tile = tiles.get(tileKey(peerId, media));
    if (tile && tile.hasFrame && tile.video.videoWidth > 0) return;
    // tela6: não pede restart com ICE checking jovem — era o convidado
    // assassinando a tentativa boa do host a cada poucos segundos
    for (const c of inConns.values()) {
      if (c.peerId === peerId && c.media === media &&
          c.pc.iceConnectionState === 'checking' &&
          Date.now() - (c.createdAt || 0) < 15000) {
        scheduleIncomingRecovery(peerId, media);
        return;
      }
    }
    // quem oferece é o remetente: pede para ele refazer a conexão
    sendSignal(peerId, { kind: 'restart-request', media });
    scheduleIncomingRecovery(peerId, media);
  }, delay);
}

/* Nao-trickle (tela5): a oferta/answer que o codigo antigo mandava tinha
   ZERO candidatos embutidos (snapshot logo apos setLocalDescription) e o
   trickle era o unico caminho — no aparelho real os candidatos nao
   chegaram em nenhum sentido (cand:0/0, ICE:new pra sempre), mesmo com
   oferta/answer atravessando. Agora espera o gathering (complete ou
   timeout) antes de capturar o SDP: os candidatos vao EMBUTIDOS na
   descricao, que comprovadamente atravessa. Trickle avulso continua
   como reforco pra candidato tardio. Servidor ICE morto trava o
   gathering por >8s, entao o timeout e obrigatorio. */
/* Trickle-first (tela6): esperar gathering completo custava 2,5s da
   oferta + 2,5s da answer EM SÉRIE em toda tentativa (servidor ICE morto
   nunca completa). Agora a descrição sai assim que existe candidato útil
   (srflx/relay + 150ms de graça, ou gathering completo), com teto de
   700ms — candidatos já embutidos no SDP parcial e o resto vai por
   trickle + lote reenviado, como o GoLive faz pelo WS dele. */
const ICE_GATHER_TIMEOUT_MS = 700;
function waitIceGathering(pc, existingCandidates = [], timeoutMs = ICE_GATHER_TIMEOUT_MS) {
  if (!pc || pc.iceGatheringState === 'complete') return Promise.resolve('complete');
  return new Promise((resolve) => {
    let done = false;
    let graceTimer = null;
    const finish = (how) => {
      if (done) return;
      done = true;
      if (graceTimer) clearTimeout(graceTimer);
      try { pc.removeEventListener('icegatheringstatechange', check); } catch { /* ignore */ }
      try { pc.removeEventListener('icecandidate', onCand); } catch { /* ignore */ }
      resolve(how);
    };
    const check = () => { if (pc.iceGatheringState === 'complete') finish('complete'); };
    const onCand = (ev) => {
      const c = ev && ev.candidate;
      if (!c) { finish('complete'); return; }
      const type = c.type || (String(c.candidate || '').match(/ typ (\w+)/) || [])[1];
      if ((type === 'srflx' || type === 'relay') && !graceTimer) {
        graceTimer = setTimeout(() => finish('util'), 150);
      }
    };
    try { pc.addEventListener('icegatheringstatechange', check); } catch { /* ignore */ }
    try { pc.addEventListener('icecandidate', onCand); } catch { /* ignore */ }
    setTimeout(() => finish('timeout'), timeoutMs);
    // candidato util pode ter chegado durante createOffer/createAnswer,
    // antes deste listener existir: olha os ja colhidos tambem
    for (const c of existingCandidates || []) onCand({ candidate: c });
    check();
  });
}
function embeddedCandidateCount(sdp) {
  if (typeof sdp !== 'string') return 0;
  return (sdp.match(/^a=candidate:/gm) || []).length;
}

async function startOutgoingForPeer(peerId, kind) {
  if (!state.joined || !peerId || peerId === state.selfId) return;
  const tracks = tracksFor(kind);
  if (!tracks.length) return;

  // evita duplicar conexão do mesmo tipo para o mesmo peer (PC morto
  // remanescente não pode travar a transmissão pra sempre)
  for (const [oldId, c] of [...outConns]) {
    if (c.peerId !== peerId || c.media !== kind) continue;
    if (c.pc.signalingState === 'closed' || c.pc.connectionState === 'closed') closeConn(outConns, oldId);
    else return;
  }

  const connId = typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `c-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  let pc;
  try {
    pc = new RTCPeerConnection(rtcConfig());
  } catch (err) {
    console.error('[cosmic live] RTCPeerConnection', err);
    scheduleOutgoingRecovery(peerId, kind);
    return;
  }
  const conn = { pc, peerId, media: kind, pending: [], localCandidates: [], createdAt: Date.now() };
  const outDiag = diagFor(peerId, kind);
  outDiag.policy = (!relayZeroFallback && (forceRelayActive() || relayOnlyNextAttempt)) ? 'relay' : 'direto';
  conn.relayOnly = outDiag.policy === 'relay';
  try {
    pc.addEventListener('icecandidateerror', (ev) => {
      outDiag.lastError = 'icecand:' + (ev && ev.errorCode ? ev.errorCode : 'erro');
    });
  } catch { /* ignore */ }
  outConns.set(connId, conn);
  adoptOrphanCandidates(connId, conn);

  pc.onicecandidate = (ev) => {
    if (ev.candidate) {
      const cand = ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate;
      conn.localCandidates.push(cand);
      diagFor(peerId, kind).localCand += 1;
      sendSignal(peerId, { kind: 'candidate', connId, candidate: cand });
    }
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') {
      resetRecovery(`out:${peerId}:${kind}`);
      recoveryEntry(`out:${peerId}:${kind}`).failStreak = 0;
    } else if (pc.connectionState === 'failed') {
      if (outConns.get(connId)?.pc === pc) {
        closeConn(outConns, connId);
        // tela6: failed refaz ja nas 2 primeiras; depois backoff, senao
        // rede impossivel vira churn infinito de PC/oferta a cada 1,5s
        const entry = recoveryEntry(`out:${peerId}:${kind}`);
        entry.failStreak = (entry.failStreak || 0) + 1;
        if (entry.failStreak <= 2) redoOutgoing(peerId, kind);
        else scheduleOutgoingRecovery(peerId, kind);
      }
    } else if (pc.connectionState === 'disconnected') {
      // disconnected pode voltar sozinho: espera a graça do backoff
      scheduleOutgoingRecovery(peerId, kind);
    }
  };

  try {
    const stream = new MediaStream(tracks);
    for (const track of tracks) pc.addTrack(track, stream);
    preferSafeCodecs(pc, kind);
    applyQualityToConn(conn);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    applyQualityToConn(conn);
    outDiag.gather = await waitIceGathering(pc, conn.localCandidates);
    if (outConns.get(connId)?.pc !== pc) return; // refeita/fechada durante a espera
    const epochKey = `${peerId}:${kind}`;
    // base temporal: epoch nunca volta pra 1 quando o convidado reconecta
    // (antes as ofertas novas eram descartadas como "velhas" pelo guard)
    const epoch = Math.max((offerEpochs.get(epochKey) || 0) + 1, Date.now() * 1000);
    offerEpochs.set(epochKey, epoch);
    const offerMsg = {
      kind: 'description',
      connId,
      media: kind,
      epoch,
      description: { type: pc.localDescription.type, sdp: pc.localDescription.sdp }
    };
    sendSignal(peerId, offerMsg);
    // sinalização por broker público pode perder a oferta: reenvia a mesma
    // até vir answer (o receptor trata oferta repetida da mesma connId)
    let resends = 0;
    conn.offerTimer = setInterval(() => {
      if (outConns.get(connId)?.pc !== pc || pc.signalingState !== 'have-local-offer' || resends >= 8) {
        clearInterval(conn.offerTimer);
        return;
      }
      resends += 1;
      sendSignal(peerId, offerMsg);
      // candidato perdido não tinha reenvio nenhum: vai junto no lote
      if (conn.localCandidates.length) {
        sendSignal(peerId, { kind: 'candidates', connId, list: conn.localCandidates });
      }
    }, 1200);
    // Lote de candidatos reenviado ate o ICE comecar a checar, independente
    // da answer (antes o host so reenviava junto do reenvio da oferta e,
    // quando a answer chegava, nunca mais — candidato perdido era definitivo)
    let candResends = 0;
    conn.candTimer = setInterval(() => {
      const ice = pc.iceConnectionState;
      if (outConns.get(connId)?.pc !== pc || ice === 'checking' || ice === 'connected' ||
          ice === 'completed' || candResends >= 10) {
        clearInterval(conn.candTimer);
        conn.candTimer = null;
        return;
      }
      candResends += 1;
      if (conn.localCandidates.length) {
        sendSignal(peerId, { kind: 'candidates', connId, list: conn.localCandidates });
      }
    }, 1200);
    // Relay-only com ZERO candidatos = TURN nao concedeu (staticauth morto
    // ou forceRelay persistido): nao espera 14s de spinner, refaz direto ja
    if (conn.relayOnly) {
      conn.relayZeroTimer = setTimeout(() => {
        if (outConns.get(connId)?.pc !== pc) return;
        if (conn.localCandidates.length > 0 || pc.iceConnectionState === 'connected') return;
        outDiag.lastError = 'relay-sem-candidato';
        relayZeroFallback = true;
        toast('Relay não respondeu: tentando conexão direta…');
        redoOutgoing(peerId, kind);
      }, 5000);
    }
    // ICE preso em checking nunca vira failed sozinho em alguns casos:
    // se não conectar em 14s, refaz (alternando relay nas tentativas pares)
    conn.connectWatchdog = setTimeout(() => {
      if (outConns.get(connId)?.pc !== pc) return;
      if (pc.connectionState === 'connected') return;
      // tela6: UMA ação só. Antes agendava recuperação E refazia junto;
      // o timer agendado depois assassinava a tentativa nova.
      redoOutgoing(peerId, kind);
    }, 14000);
  } catch (err) {
    console.error('[cosmic live] falha ao criar oferta', err);
    diagFor(peerId, kind).lastError = 'oferta:' + (err && err.name || 'erro');
    closeConn(outConns, connId);
    scheduleOutgoingRecovery(peerId, kind);
  }
}

function flushPending(conn) {
  if (!conn || !conn.pc.remoteDescription) return;
  const list = conn.pending || [];
  conn.pending = [];
  const d = diagFor(conn.peerId, conn.media);
  for (const cand of list) {
    conn.pc.addIceCandidate(cand)
      .then(() => { d.candAdded += 1; })
      .catch(() => { d.candErr += 1; });
  }
}

function sendAckTo(peerId, stage, connId, media) {
  const peer = state.peers.get(peerId);
  if (mediaChannel && peer && peer.mediaId && mediaChannel.brokersUp() > 0) {
    mediaChannel.sendAck(peer.mediaId, { stage, connId, media });
  }
}

const offerEpochs = new Map(); // remetente->destinatário:mídia -> epoch
const seenOfferEpochs = new Map(); // remetente:mídia -> maior epoch aceito
const orphanCandidates = new Map(); // connId -> { list, ts }
function bufferOrphanCandidate(connId, candidate) {
  const now = Date.now();
  for (const [id, e] of orphanCandidates) if (now - e.ts > 30000) orphanCandidates.delete(id);
  let e = orphanCandidates.get(connId);
  if (!e) { e = { list: [], ts: now }; orphanCandidates.set(connId, e); }
  if (e.list.length < 60) e.list.push(candidate);
}
function adoptOrphanCandidates(connId, conn) {
  const e = orphanCandidates.get(connId);
  if (!e) return;
  orphanCandidates.delete(connId);
  for (const c of e.list) conn.pending.push(c);
}

// Codec (tela8, decidido por medição 1080p30/7Mbps texto: H264 nitidez
// 9,65 a ~2,1 Mbps sem ramp; VP8 9,26 a ~3,9 Mbps com ramp — prova8/
// codec-ab.json). Tela: H264 primeiro igual GoLive, packetization-mode=1
// + Constrained Baseline (42e01f) na frente, pm=0 por último; nível 3.1
// NÃO travou 1080p no harness (1920x1080 entregue), sem munge de nível.
// Câmera mantém VP8 primeiro. AV1 fora: negocia e não decodifica em
// muito celular (preto com bytes).
function orderedCodecs(media) {
  const caps = RTCRtpSender.getCapabilities && RTCRtpSender.getCapabilities('video');
  if (!caps || !caps.codecs) return [];
  const fmtp = (c) => String(c.sdpFmtpLine || '').toLowerCase();
  const h264Rank = (c) => {
    const f = fmtp(c);
    const pm = /packetization-mode=1/.test(f) ? 0 : 6; // pm=0 por último entre H264
    const profile = /profile-level-id=42e0/.test(f) ? 0
      : /profile-level-id=4200/.test(f) ? 1
      : /profile-level-id=4d00/.test(f) ? 2 : 3;
    return pm + profile;
  };
  const rank = (c) => {
    const m = String(c.mimeType || '').toLowerCase();
    if (m.endsWith('/av1')) return 99;
    if (media === 'screen') {
      if (m.endsWith('/h264')) return h264Rank(c);
      if (m.endsWith('/vp8')) return 20;
      if (m.endsWith('/vp9')) return 30;
      return 25; // rtx/red/ulpfec acompanham
    }
    if (m.endsWith('/vp8')) return 0;
    if (m.endsWith('/h264')) return 10 + h264Rank(c);
    if (m.endsWith('/vp9')) return 30;
    return 25;
  };
  return caps.codecs.filter((c) => rank(c) < 99)
    .sort((a, b) => rank(a) - rank(b));
}
function preferSafeCodecs(pc, media) {
  try {
    const codecs = orderedCodecs(media);
    if (!codecs.length) return;
    for (const tr of pc.getTransceivers()) {
      // receptor recvonly não tem sender.track: o guard antigo fazia a
      // preferência do convidado ser no-op silencioso
      const kind = (tr.sender && tr.sender.track && tr.sender.track.kind)
        || (tr.receiver && tr.receiver.track && tr.receiver.track.kind);
      if (kind === 'video' && typeof tr.setCodecPreferences === 'function') {
        try { tr.setCodecPreferences(codecs); } catch (err) {
          console.warn('[cosmic live] setCodecPreferences', media, err);
        }
      }
    }
  } catch (err) {
    console.warn('[cosmic live] preferSafeCodecs', media, err);
  }
}

/* Fast-start (ideia do GoLive): x-google-start-bitrate no answer faz o
   encoder já nascer em ~2,5 Mbps em vez de ramp-up borrado nos 1ºs segundos. */
function mungeStartBitrate(sdp) {
  if (typeof sdp !== 'string' || sdp.includes('x-google-start-bitrate')) return sdp;
  const lines = sdp.split(/\r\n|\n/);
  const videoCodecs = new Set();
  let inVideo = false;
  for (const line of lines) {
    if (line.startsWith('m=')) inVideo = line.startsWith('m=video');
    if (!inVideo) continue;
    const m = line.match(/^a=rtpmap:(\d+) (VP8|VP9|H264|AV1)\//i);
    if (m) videoCodecs.add(m[1]);
  }
  inVideo = false;
  return lines.map((line) => {
    if (line.startsWith('m=')) inVideo = line.startsWith('m=video');
    if (!inVideo) return line;
    const m = line.match(/^a=fmtp:(\d+) /);
    if (m && videoCodecs.has(m[1])) return line + ';x-google-start-bitrate=2500';
    return line;
  }).join('\r\n');
}

async function handleSignal(from, data) {
  if (data.kind === 'diag') {
    const prev = peerDiag.get(from) || {};
    peerDiag.set(from, { ...prev, summary: String(data.summary || '').slice(0, 220) });
    renderParticipants();
    return;
  }
  if (data.kind === 'restart-request') {
    const media = data.media === 'screen' || data.media === 'camera' || data.media === 'mic' ? data.media : '';
    if (media && state.joined && local[media]?.active && state.peers.has(from)) {
      redoOutgoing(from, media);
    }
    return;
  }
  const connId = typeof data.connId === 'string' ? data.connId : '';
  if (!connId) return;

  if (data.kind === 'description') {
    const desc = data.description;
    if (!desc || typeof desc.sdp !== 'string') return;

    if (desc.type === 'offer') {
      const media = data.media === 'screen' || data.media === 'camera' || data.media === 'mic' ? data.media : 'camera';
      const diag = diagFor(from, media);
      diag.offers += 1;
      if (!diag.offerAt || diag.frameMs) { diag.offerAt = Date.now(); diag.frameMs = 0; }
      sendAckTo(from, 'offer-received', connId, media);
      // reordenação MQTT: oferta velha chegando depois da nova fecharia a
      // conexão boa. Epoch monotônico por remetente/mídia resolve.
      const epoch = Number(data.epoch) || 0;
      if (epoch > 0) {
        const eKey = `${from}:${media}`;
        const seen = seenOfferEpochs.get(eKey) || 0;
        if (epoch < seen) return;
        seenOfferEpochs.set(eKey, epoch);
      }
      // nova oferta do mesmo remetente/mídia (ex.: ele ligou "Impedir conexões
      // diretas" e refez as conexões) substitui a conexão de entrada antiga
      for (const [oldId, old] of [...inConns]) {
        if (oldId !== connId && old.peerId === from && old.media === media) closeConn(inConns, oldId);
      }
      let conn = inConns.get(connId);
      if (conn && (conn.pc.signalingState === 'closed' || conn.pc.connectionState === 'closed')) {
        closeConn(inConns, connId);
        conn = null;
      }
      if (!conn) {
        let pc;
        try {
          pc = new RTCPeerConnection(rtcConfig(true));
        } catch (err) {
          console.error('[cosmic live] RTCPeerConnection', err);
          return;
        }
        conn = { pc, peerId: from, media, pending: [], localCandidates: [], createdAt: Date.now() };
        diag.policy = 'direto';
        try {
          pc.addEventListener('icecandidateerror', (ev) => {
            diag.lastError = 'icecand:' + (ev && ev.errorCode ? ev.errorCode : 'erro');
          });
        } catch { /* ignore */ }
        inConns.set(connId, conn);
        adoptOrphanCandidates(connId, conn);
        pc.onicecandidate = (ev) => {
          if (ev.candidate) {
            const cand = ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate;
            conn.localCandidates.push(cand);
            diag.localCand += 1;
            sendSignal(from, { kind: 'candidate', connId, candidate: cand });
          }
        };
        pc.ontrack = (ev) => {
          try { if (ev.receiver) ev.receiver.playoutDelayHint = 0.1; } catch { /* ignore */ }
          diag.trackAt = diag.trackAt || Date.now();
          let stream = ev.streams && ev.streams[0];
          if (!stream) {
            stream = conn.remoteStream || new MediaStream();
            conn.remoteStream = stream;
            if (!stream.getTracks().includes(ev.track)) stream.addTrack(ev.track);
          }
          attachStream(from, media, stream);
        };
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === 'connected') {
            resetRecovery(`in:${from}:${media}`);
          } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
            if (inConns.get(connId)?.pc !== pc) return;
            if (pc.connectionState === 'failed') closeConn(inConns, connId);
            if (media !== 'mic') {
              const tile = tiles.get(tileKey(from, media));
              if (tile && !(tile.hasFrame && tile.video.videoWidth > 0)) {
                tile.placeholder.hidden = false;
                tile.placeholderText.textContent = 'Reconectando transmissão…';
              }
            }
            scheduleIncomingRecovery(from, media);
          }
        };
      }
      try {
        if (conn.pc.signalingState === 'stable' && conn.pc.remoteDescription) {
          // oferta reenviada (retransmissão): só reenvia a answer atual
          if (conn.pc.localDescription) {
            sendSignal(from, {
              kind: 'description',
              connId,
              media: conn.media,
              description: { type: conn.pc.localDescription.type, sdp: conn.pc.localDescription.sdp }
            });
          }
          return;
        }
        diag.embedded = embeddedCandidateCount(desc.sdp);
        await conn.pc.setRemoteDescription({ type: 'offer', sdp: desc.sdp });
        diag.remoteDesc += 1;
        preferSafeCodecs(conn.pc, media);
        flushPending(conn);
        const answer = await conn.pc.createAnswer();
        await conn.pc.setLocalDescription(answer);
        diag.gather = await waitIceGathering(conn.pc, conn.localCandidates);
        if (inConns.get(connId)?.pc !== conn.pc) return; // substituida durante a espera
        const answerMsg = {
          kind: 'description',
          connId,
          media: conn.media,
          description: { type: conn.pc.localDescription.type, sdp: conn.pc.localDescription.sdp }
        };
        diag.answers += 1;
        sendSignal(from, answerMsg);
        sendAckTo(from, 'answer-sent', connId, media);
        // answer/candidato perdidos não tinham reenvio: repete o lote
        // até o ICE começar a checar/conectar (máx. 4x a cada 4s)
        let resends = 0;
        if (conn.answerTimer) clearInterval(conn.answerTimer);
        conn.answerTimer = setInterval(() => {
          const ice = conn.pc.iceConnectionState;
          if (inConns.get(connId)?.pc !== conn.pc || ice === 'checking' || ice === 'connected' ||
              ice === 'completed' || resends >= 8) {
            clearInterval(conn.answerTimer);
            conn.answerTimer = null;
            return;
          }
          resends += 1;
          sendSignal(from, answerMsg);
          if (conn.localCandidates.length) {
            sendSignal(from, { kind: 'candidates', connId, list: conn.localCandidates });
          }
        }, 1200);
      } catch (err) {
        console.error('[cosmic live] falha ao responder oferta', err);
        diag.lastError = 'responder:' + (err && err.name || 'erro');
        // antes: PC ficava em inConns com ICE:new pra sempre, sem answer.
        // Agora fecha, reporta e pede pro remetente refazer na hora.
        closeConn(inConns, connId);
        reportDiag(from, media);
        sendSignal(from, { kind: 'restart-request', media });
      }
      return;
    }

    if (desc.type === 'answer') {
      const conn = outConns.get(connId);
      if (!conn) return;
      diagFor(from, conn.media).answers += 1;
      try {
        if (conn.pc.signalingState === 'have-local-offer') {
          try {
            await conn.pc.setRemoteDescription({ type: 'answer', sdp: mungeStartBitrate(desc.sdp) });
          } catch (err) {
            // enfeite nao pode derrubar a conexao: SDP cru na hora
            diagFor(from, conn.media).lastError = 'munge:' + (err && err.name || 'erro');
            await conn.pc.setRemoteDescription({ type: 'answer', sdp: desc.sdp });
          }
          flushPending(conn);
        }
      } catch (err) {
        console.error('[cosmic live] falha ao aplicar resposta', err);
      }
    }
    return;
  }

  if ((data.kind === 'candidate' && data.candidate) ||
      (data.kind === 'candidates' && Array.isArray(data.list))) {
    const list = data.kind === 'candidates' ? data.list.slice(0, 60) : [data.candidate];
    const conn = inConns.get(connId) || outConns.get(connId);
    for (const candidate of list) {
      if (!candidate || typeof candidate !== 'object') continue;
      if (!conn) {
        // MQTT multi-broker entrega fora de ordem: candidato pode chegar
        // antes da oferta. Guardar e aplicar quando a conexão nascer.
        // Conta no diag: cand:0/0 tem que significar zero de verdade.
        diagFor(from, 'screen').candRecv += 1;
        bufferOrphanCandidate(connId, candidate);
        continue;
      }
      const d = diagFor(conn.peerId, conn.media);
      d.candRecv += 1;
      if (!conn.pc.remoteDescription || !conn.pc.remoteDescription.type) {
        conn.pending.push(candidate);
        continue;
      }
      try {
        await conn.pc.addIceCandidate(candidate);
        d.candAdded += 1;
      } catch { d.candErr += 1; }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Qualidade da transmissão                                            */
/* ------------------------------------------------------------------ */

function resolutionSpec(value) {
  // tela9: desconhecido = 1080p seguro, NUNCA a última opção (1440p)
  return RESOLUTION_OPTIONS.find((o) => o.value === value)
    || RESOLUTION_OPTIONS.find((o) => o.value === DEFAULT_QUALITY.resolution);
}
function targetWidthForHeight(height) {
  const spec = RESOLUTION_OPTIONS.find((o) => o.height === height);
  return spec ? spec.width : Math.round(height * 16 / 9);
}

function bitrateSpec(value) {
  return BITRATE_OPTIONS.find((o) => o.value === value) || BITRATE_OPTIONS[0];
}

function hasTurnServer(servers) {
  return (servers || []).some((s) => {
    if (!s) return false;
    const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
    return urls.some((u) => typeof u === 'string' && /^turns?:/i.test(u));
  });
}

let relayOnlyNextAttempt = false;
let relayZeroFallback = false; // relay rendeu 0 candidatos: proxima tentativa vai direta mesmo com forceRelay ligado
function forceRelayActive() {
  return Boolean(quality.forceRelay && state.iceHasTurn);
}

// Configuração de todo RTCPeerConnection: com "Impedir conexões diretas" ligado
// e um TURN disponível, só candidatos relay são usados (esconde o IP, como no Go Live Pro).
function rtcConfig(incoming = false) {
  // TURN sem username/credential faz o RTCPeerConnection lançar erro e mata
  // a mídia inteira: descarta entradas quebradas e segue com o resto.
  const iceServers = (state.iceServers || []).filter((entry) => {
    if (!entry) return false;
    const urls = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
    const hasTurn = urls.some((u) => typeof u === 'string' && /^turns?:/i.test(u));
    return !hasTurn || (entry.username && entry.credential);
  });
  const config = {
    iceServers: iceServers.length ? iceServers : [{ urls: 'stun:stun.l.google.com:19302' }],
    bundlePolicy: 'max-bundle',
    rtcpMuxPolicy: 'require',
    iceCandidatePoolSize: 1
  };
  if (!incoming && !relayZeroFallback && (forceRelayActive() || relayOnlyNextAttempt)) config.iceTransportPolicy = 'relay';
  if (!incoming && relayZeroFallback) relayZeroFallback = false; // vale so pra uma tentativa
  return config;
}

function persistQuality() {
  writeStoredQuality(QUALITY_STORAGE.resolution, quality.resolution);
  writeStoredQuality(QUALITY_STORAGE.fps, quality.fps);
  writeStoredQuality(QUALITY_STORAGE.bitrate, quality.bitrate);
  writeStoredQuality(QUALITY_STORAGE.profile, quality.profile);
  writeStoredQuality(QUALITY_STORAGE.smartQuality, quality.smartQuality ? '1' : '0');
  writeStoredQuality(QUALITY_STORAGE.forceRelay, quality.forceRelay ? '1' : '0');
}

function degradationFor(profile) {
  // Texto e Equilibrado seguram resolução (sob congestionamento cai o
  // fps, não o texto); Fluidez segura o fps e deixa a resolução cair.
  if (profile === 'motion') return 'maintain-framerate';
  return 'maintain-resolution';
}

function hintFor(profile, media) {
  if (media === 'screen') {
    if (profile === 'text') return 'text';
    if (profile === 'motion') return 'motion';
    return 'detail';
  }
  return profile === 'motion' ? 'motion' : 'detail';
}
function applyContentHint(kind) {
  const hint = hintFor(quality.profile, kind);
  for (const track of local[kind]?.stream?.getVideoTracks?.() || []) {
    if (track.contentHint !== hint) {
      try { track.contentHint = hint; } catch (err) {
        console.warn('[cosmic live] contentHint', kind, err);
      }
    }
  }
}

// tela9: teto DURO de captura do preset — width/height {ideal, max} e
// frameRate {ideal, max}. Escolheu 1080p = captura ≤1920×1080 (antes só
// ideal: monitor 1440p capturava 1440p mesmo com preset 1080p).
// level 0 = duro; 1 = mantém max de tamanho, afrouxa fps; 2 = só ideal
// (fallback macio — mesmo aí o scaleResolutionDownBy garante o encode
// ≤ preset, e a pílula mostra a captura real).
function captureConstraints(level = 0, kind = 'screen') {
  const spec = resolutionSpec(quality.resolution);
  const fps = effectiveFps();
  const size = level >= 2
    ? { width: { ideal: spec.width }, height: { ideal: spec.height } }
    : { width: { ideal: spec.width, max: spec.width }, height: { ideal: spec.height, max: spec.height } };
  const constraints = {
    ...size,
    frameRate: level >= 1 ? { ideal: fps } : { ideal: fps, max: fps }
  };
  if (kind === 'screen' && level < 2) constraints.cursor = 'always';
  return constraints;
}

async function captureScreenStream() {
  // selfBrowserSurface:'exclude' tira ESTA aba do seletor (não salva
  // monitor — quem salva é o placeholder sem preview); surfaceSwitching
  // 'exclude' impede trocar de superfície no meio sem passar pelo
  // displaySurface de novo. Fallbacks só em Overconstrained/TypeError:
  // NotAllowedError = usuário cancelou o seletor, NUNCA reabrir.
  const attempts = [
    { video: captureConstraints(0, 'screen'), audio: true, selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude' },
    { video: captureConstraints(1, 'screen'), audio: true, selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude' },
    // tela10: fallback NUNCA remove o exclude — sem ele o usuário pode
    // escolher a PRÓPRIA aba, displaySurface vira 'browser', o preview
    // ao vivo volta e a recursão do incidente reabre por essa porta
    { video: captureConstraints(2, 'screen'), audio: true, selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude' }
  ];
  let lastErr = null;
  for (const opts of attempts) {
    try {
      return await navigator.mediaDevices.getDisplayMedia(opts);
    } catch (err) {
      if (!err || (err.name !== 'OverconstrainedError' && err.name !== 'TypeError')) throw err;
      console.warn('[cosmic live] getDisplayMedia recusou constraints, afrouxando', err.name);
      lastErr = err;
    }
  }
  throw lastErr;
}

async function captureCameraStream(facingMode) {
  const facing = facingMode ? { facingMode: { ideal: facingMode } } : {};
  try {
    return await navigator.mediaDevices.getUserMedia({ video: { ...captureConstraints(0, 'camera'), ...facing }, audio: false });
  } catch (err) {
    if (!err || (err.name !== 'OverconstrainedError' && err.name !== 'TypeError')) throw err;
    try {
      return await navigator.mediaDevices.getUserMedia({ video: { ...captureConstraints(1, 'camera'), ...facing }, audio: false });
    } catch (err2) {
      if (!err2 || (err2.name !== 'OverconstrainedError' && err2.name !== 'TypeError')) throw err2;
      return navigator.mediaDevices.getUserMedia({ video: { ...captureConstraints(2, 'camera'), ...facing }, audio: false });
    }
  }
}

// Controle inteligente (tela8): pra TELA ele NÃO reduz abaixo do preset
// escolhido — resolução, fps e bitrate do preset chegam ao espectador
// mesmo no tile retrato do celular (era a causa do "opção só de nome").
// Exceção única: grade com 3+ tiles e sem tela cheia, onde o tile é
// quadradinho de verdade. Câmera continua capando pelo tamanho do tile.
function smartCapForTile(height) {
  if (!(height > 0)) return null;
  if (height <= 240) return { height: 360, fps: 24 };
  if (height <= 432) return { height: 480, fps: 30 };
  if (height <= 576) return { height: 576, fps: 30 };
  if (height <= 720) return { height: 720, fps: 30 };
  if (height <= 900) return { height: 900, fps: 60 };
  if (height <= 1080) return { height: 1080, fps: 60 };
  if (height <= 1440) return { height: 1440, fps: 60 };
  return null;
}

/* Orçamento TOTAL de encode (tela10): no mesh cada convidado é um
   RTCPeerConnection com encoder PRÓPRIO (o navegador não codifica uma
   vez e distribui) e uma cópia no upload. A tela9 capava cada envio no
   preset, mas 3 convidados a 1080p30 = 3 encodes + 21 Mbps de teto —
   a mesma família do derretimento, multiplicada. Agora o total de
   pixels/segundo de TODOS os envios de vídeo (tela+câmera ×
   convidados) fica no orçamento de um 1080p60, e o teto somado de
   bitrate em 12 Mbps, dividido entre os envios e ROTULADO na pílula.
   Com 1 envio nada muda: preset inteiro, como o Goenji escolheu. */
const ENCODE_BUDGET_PX_S = 1920 * 1080 * 60;
const ENCODE_BUDGET_KBPS = 12000;
function outgoingVideoSenders() {
  const medias = (local.screen.active ? 1 : 0) + (local.camera.active ? 1 : 0);
  if (!medias) return 1;
  let existing = 0;
  for (const c of outConns.values()) {
    if ((c.media === 'screen' || c.media === 'camera')
        && c.pc && c.pc.signalingState !== 'closed') existing += 1;
  }
  return Math.max(1, existing, state.peers.size * medias);
}
function meshCapFor(media) {
  const senders = outgoingVideoSenders();
  if (senders <= 1 || media === 'mic') return null;
  const spec = resolutionSpec(quality.resolution);
  const fps0 = effectiveFps();
  const perPx = ENCODE_BUDGET_PX_S / senders;
  const heights = [1440, 1080, 900, 720, 480, 360].filter((h) => h <= spec.height);
  if (!heights.includes(spec.height)) heights.unshift(spec.height);
  const fpsOpts = [...new Set([fps0, 30, 24, 15].filter((f) => f <= fps0))];
  let best = null;
  const combos = [];
  for (const h of heights) for (const f of fpsOpts) combos.push({ height: h, fps: f });
  // Texto/Equilibrado: nitidez primeiro. Vídeo/jogo: fluidez primeiro.
  combos.sort((a, b) => quality.profile === 'motion'
    ? (b.fps - a.fps) || (b.height - a.height)
    : (b.height - a.height) || (b.fps - a.fps));
  // piso de fluidez: não troca 900p24 por 1080p15 (slideshow nítido);
  // só desce abaixo de 24fps se nenhum combo ≥24 couber no orçamento
  const ordered = fps0 >= 24
    ? [...combos.filter((c) => c.fps >= 24), ...combos.filter((c) => c.fps < 24)]
    : combos;
  for (const c of ordered) {
    if (targetWidthForHeight(c.height) * c.height * c.fps <= perPx) { best = c; break; }
  }
  if (!best) best = { height: 360, fps: 15 };
  const kbps = Math.max(700, Math.floor(ENCODE_BUDGET_KBPS / senders));
  if (best.height >= spec.height && best.fps >= fps0
      && kbps >= effectiveBitrateKbps()) return null;
  return { ...best, kbps, senders };
}
function meshLabel() {
  const cap = meshCapFor(local.screen.active ? 'screen' : 'camera');
  return cap ? ` · ${cap.senders} envios: orçamento dividido` : '';
}

/* Freio automático de CPU (tela9): se o encoder disser
   qualityLimitationReason='cpu' em 3 amostras seguidas (~6s) ou o tempo
   médio de encode passar do orçamento do frame, desce um degrau
   (1440→1080→720→720p15) via setParameters — sem renegociar, sem subir
   de volta na mesma sessão de compartilhamento. Trocar o preset na mão
   reseta o freio (a escolha manual vale na hora, como na tela8). */
const cpuBrake = { level: 0, streak: 0, cooldownUntil: 0, prevEncode: new Map() };
function brakeSteps() {
  const chosen = resolutionSpec(quality.resolution);
  const steps = [{ height: chosen.height, fps: effectiveFps() }];
  for (const h of [1080, 720]) {
    if (h < chosen.height) steps.push({ height: h, fps: Math.min(effectiveFps(), 30) });
  }
  steps.push({ height: Math.min(chosen.height, 720), fps: 15 });
  return steps.filter((st, i) => i === 0
    || st.height !== steps[i - 1].height || st.fps !== steps[i - 1].fps);
}
function brakeCap() {
  if (!cpuBrake.level) return null;
  const steps = brakeSteps();
  return steps[Math.min(cpuBrake.level, steps.length - 1)];
}
function brakeLabel() {
  const cap = brakeCap();
  if (!cap) return '';
  return `${cap.height}p${cap.fps < 30 ? cap.fps : ''}`;
}
function resetCpuBrake() {
  cpuBrake.level = 0;
  cpuBrake.streak = 0;
  cpuBrake.cooldownUntil = 0;
  cpuBrake.prevEncode.clear();
}
async function sampleCpuBrake() {
  if (!local.screen.active && !local.camera.active) return;
  const now = Date.now();
  let achou = false;
  let cpuLimited = false;
  let maxAvgEncodeMs = 0;
  for (const c of outConns.values()) {
    if (c.media !== 'screen' && c.media !== 'camera') continue;
    let stats;
    try { stats = await c.pc.getStats(); } catch { continue; }
    stats.forEach((r) => {
      if (r.type !== 'outbound-rtp' || r.kind !== 'video') return;
      achou = true;
      if (r.qualityLimitationReason === 'cpu') cpuLimited = true;
      const prev = cpuBrake.prevEncode.get(`${c.peerId}|${c.media}`);
      cpuBrake.prevEncode.set(`${c.peerId}|${c.media}`, {
        totalEncodeTime: r.totalEncodeTime || 0, framesEncoded: r.framesEncoded || 0
      });
      if (prev && r.framesEncoded > prev.framesEncoded + 4
          && typeof r.totalEncodeTime === 'number') {
        const avgMs = ((r.totalEncodeTime - prev.totalEncodeTime)
          / (r.framesEncoded - prev.framesEncoded)) * 1000;
        if (avgMs > maxAvgEncodeMs) maxAvgEncodeMs = avgMs;
      }
    });
  }
  if (!achou) return;
  if (now < cpuBrake.cooldownUntil) { cpuBrake.streak = 0; return; }
  // encode comendo >120% do orçamento do frame = não sustenta o fps
  const brakeFps = Math.min(effectiveFps(), brakeCap()?.fps || effectiveFps());
  const encodeBudgetMs = (1000 / Math.max(1, brakeFps)) * 1.2;
  const overloaded = cpuLimited || maxAvgEncodeMs > encodeBudgetMs;
  cpuBrake.streak = overloaded ? cpuBrake.streak + 1 : 0;
  if (cpuBrake.streak < 2) return; // tela10: ~4s, não ~6s
  cpuBrake.streak = 0;
  const steps = brakeSteps();
  if (cpuBrake.level >= steps.length - 1) {
    cpuBrake.cooldownUntil = now + 30000; // já no fundo: não spammar
    return;
  }
  cpuBrake.level += 1;
  cpuBrake.cooldownUntil = now + 10000;
  console.warn('[cosmic live] freio de CPU: descendo pra', brakeLabel(),
    cpuLimited ? "(qualityLimitationReason='cpu')" : `(encode médio ${maxAvgEncodeMs.toFixed(1)}ms)`);
  toast(`PC no limite: baixei a transmissão pra ${brakeLabel()} pra não travar. `
    + 'Trocar a qualidade na mão volta ao normal.');
  for (const c of outConns.values()) {
    if (c.media === 'screen' || c.media === 'camera') applyQualityToConn(c);
  }
  // tela10: a captura desce junto — só capar o encode mantinha o
  // compositor capturando/escalando o preset cheio por baixo
  applyTrackQuality('screen');
  applyTrackQuality('camera');
}
setInterval(() => { sampleCpuBrake().catch((err) => console.warn('[cosmic live] freio CPU', err)); }, 2000);

function effectiveQualityFor(media, peerId) {
  const spec = resolutionSpec(quality.resolution);
  let base = {
    height: spec.height,
    fps: effectiveFps(),
    kbps: effectiveBitrateKbps(),
    profile: quality.profile
  };
  // tela10: freio vale pra tela E câmera; câmera com tela ativa capa
  // em 720p30 (dois encodes cheios por convidado era multiplicador);
  // orçamento do mesh divide entre todos os envios
  const caps = [brakeCap(), meshCapFor(media)];
  if (media === 'camera' && local.screen.active) caps.push({ height: 720, fps: 30 });
  for (const cap of caps) {
    if (!cap) continue;
    const height = Math.min(base.height, cap.height);
    const fps = Math.min(base.fps, cap.fps);
    const resValue = (RESOLUTION_OPTIONS.find((o) => o.height === height) || {}).value
      || quality.resolution;
    base = {
      ...base, height, fps,
      kbps: Math.min(base.kbps, cap.kbps || autoBitrateKbps(resValue, fps, base.profile))
    };
  }
  if (!quality.smartQuality || media === 'mic' || !peerId) return base;
  const cap = viewCaps.get(`${peerId}|${media}`);
  if (!cap) return base;
  if (media === 'screen') {
    const grid = (cap.tiles || 1) >= 3 && !cap.fullscreen;
    if (!grid) return base; // tile principal/único/fullscreen: preset inteiro
  }
  const limit = smartCapForTile(cap.height);
  if (!limit) return base;
  const height = Math.min(base.height, limit.height);
  const fps = Math.min(base.fps, limit.fps);
  if (height === base.height && fps === base.fps) return base;
  const refKbps = height <= 360 ? 1200 : height <= 480 ? 1800 : height <= 576 ? 2500
    : height <= 720 ? 4000 : height <= 900 ? 5500 : height <= 1080 ? 7000 : 10000;
  const kbps = Math.max(180, Math.min(base.kbps, Math.round(refKbps * Math.sqrt(fps / 30))));
  return { ...base, height, fps, kbps };
}

// applyConstraints ÚNICO {width,height,frameRate}, serializado por track
// (separados se revertiam) e conferido com getSettings depois.
function applyTrackQuality(kind) {
  const spec0 = resolutionSpec(quality.resolution);
  // tela10: captura segue o teto efetivo (freio/mesh/câmera-com-tela),
  // não o preset cheio — capturar 1440p pra codificar 720p é carga à toa
  const eff = effectiveQualityFor(kind, null);
  const height = Math.min(spec0.height, eff.height);
  const spec = { width: height === spec0.height ? spec0.width : targetWidthForHeight(height), height };
  const fps = Math.min(effectiveFps(), eff.fps);
  const sig = `${spec.width}x${spec.height}@${fps}`;
  const tracks = local[kind]?.stream?.getVideoTracks?.() || [];
  const chains = [];
  for (const track of tracks) {
    if (!track || track.readyState !== 'live') continue;
    let q = trackConstraintQueues.get(track);
    if (!q) { q = { chain: Promise.resolve(), seq: 0, sig: '' }; trackConstraintQueues.set(track, q); }
    if (q.sig === sig) continue;
    q.sig = sig;
    const seq = ++q.seq;
    q.chain = q.chain.then(async () => {
      if (seq !== q.seq || track.readyState !== 'live') return; // só o último vale
      let base = {};
      try { base = track.getConstraints ? track.getConstraints() || {} : {}; } catch { /* ignore */ }
      // tela9: mesmo teto duro da captura (ideal+max de tamanho e fps),
      // afrouxando em degraus só se o navegador recusar
      const attempt = (level) => track.applyConstraints({
        ...base,
        ...(level >= 2
          ? { width: { ideal: spec.width }, height: { ideal: spec.height } }
          : { width: { ideal: spec.width, max: spec.width }, height: { ideal: spec.height, max: spec.height } }),
        frameRate: level >= 1 ? { ideal: fps } : { ideal: fps, max: fps }
      });
      try {
        await attempt(0);
      } catch (err) {
        console.warn('[cosmic live] applyConstraints duro recusado', kind, sig, err);
        try { await attempt(1); } catch (err2) {
          console.warn('[cosmic live] applyConstraints médio recusado', kind, sig, err2);
          try { await attempt(2); } catch (err3) {
            console.warn('[cosmic live] applyConstraints recusado', kind, sig, err3);
            if (q.sig === sig) q.sig = '';
            return;
          }
        }
      }
      let settings = {};
      try { settings = track.getSettings ? track.getSettings() : {}; } catch { /* ignore */ }
      if ((settings.height && settings.height > spec.height + 2)
          || (settings.width && settings.width > spec.width + 2)) {
        // navegador ignorou o max: captura acima do preset, mas o encode
        // continua ≤ preset pelo scaleResolutionDownBy (applyQualityToConn)
        console.warn('[cosmic live] captura ACIMA do preset (max ignorado)', kind,
          `${settings.width}x${settings.height}@${settings.frameRate || '?'}`, 'preset', sig);
      }
      if (settings.height && Math.abs(settings.height - spec.height) > 2
          && settings.height < spec.height) {
        // fonte menor que o preset (tela 1080p com preset 2K): normal,
        // sender não inventa pixel; só registra pra diag não ser chute
        console.info('[cosmic live] captura abaixo do preset', kind,
          `${settings.width}x${settings.height}@${settings.frameRate || '?'}`, 'preset', sig);
      }
      for (const conn of outConns.values()) {
        if (conn.media === kind) applyQualityToConn(conn);
      }
    }).catch((err) => console.warn('[cosmic live] applyTrackQuality', kind, err));
    chains.push(q.chain);
  }
  return Promise.all(chains);
}

// setParameters serializado por sender: fila, sempre o ÚLTIMO valor,
// parâmetros relidos na hora de aplicar (retry com parâmetro velho
// revertia a troca nova) e erro logado (nada de catch vazio).
function queueSenderParams(sender, conn, build) {
  let q = senderParamQueues.get(sender);
  if (!q) { q = { chain: Promise.resolve(), seq: 0 }; senderParamQueues.set(sender, q); }
  const seq = ++q.seq;
  q.chain = q.chain.then(async () => {
    if (seq !== q.seq) return;
    const attempt = async (strip) => {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
      build(params);
      if (strip) {
        delete params.degradationPreference;
        for (const e of params.encodings) { delete e.priority; delete e.networkPriority; }
      }
      await sender.setParameters(params);
    };
    try {
      await attempt(false);
      if (conn) conn.lastQualityError = '';
    } catch (err) {
      console.warn('[cosmic live] setParameters', conn?.media, err);
      try {
        await attempt(true); // sem degradation/priority, valores ATUAIS
        if (conn) conn.lastQualityError = 'sem-prioridade:' + (err?.name || 'erro');
      } catch (err2) {
        console.warn('[cosmic live] setParameters retry', conn?.media, err2);
        if (conn) conn.lastQualityError = 'setParameters:' + (err2?.name || 'erro');
      }
    }
  }).catch((err) => console.warn('[cosmic live] fila setParameters', err));
  return q.chain;
}

function applyQualityToConn(conn) {
  if (!conn || !conn.pc || conn.media === 'mic') return;
  const pc = conn.pc;
  if (!pc || pc.signalingState === 'closed') return;
  const eff = effectiveQualityFor(conn.media, conn.peerId);
  conn.effectiveQuality = eff;

  let senders = [];
  try {
    senders = pc.getSenders();
  } catch (err) {
    console.warn('[cosmic live] getSenders', conn.media, err);
    return;
  }

  for (const sender of senders) {
    const track = sender.track;
    if (!track || track.kind !== 'video') continue;
    let settings = {};
    try {
      settings = track.getSettings ? track.getSettings() : {};
    } catch { /* ignore */ }
    // tela9: scale SEMPRE da fonte real (largura E altura — ultrawide
    // 3440×1440 com preset 1080p precisa descer pela largura também).
    // Sem settings: usa o teto das capabilities; sem nada, assume fonte
    // grande (1440p) — nunca o caminho antigo scale=1 codificando acima
    // do preset escolhido.
    let srcHeight = Number(settings.height) || 0;
    let srcWidth = Number(settings.width) || 0;
    if (!srcHeight || !srcWidth) {
      try {
        const caps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : null;
        if (!srcHeight) srcHeight = Number(caps?.height?.max) || 0;
        if (!srcWidth) srcWidth = Number(caps?.width?.max) || 0;
      } catch { /* ignore */ }
    }
    if (!srcHeight) srcHeight = Math.max(eff.height, 1440);
    if (!srcWidth) srcWidth = Math.round(srcHeight * 16 / 9);
    // ceil (não round): 1440/1080=1,3333 arredondado pra 1,33 codificava
    // 1925×1083 — acima do preset escolhido. ceil garante ≤ preset.
    const scale = Math.ceil(Math.min(8, Math.max(1,
      srcHeight / eff.height, srcWidth / targetWidthForHeight(eff.height))) * 10000) / 10000;
    const hint = hintFor(eff.profile, conn.media);
    if (track.contentHint !== hint) {
      try { track.contentHint = hint; } catch (err) {
        console.warn('[cosmic live] contentHint', conn.media, err);
      }
    }
    queueSenderParams(sender, conn, (params) => {
      params.encodings[0].active = true;
      params.encodings[0].maxBitrate = Math.round(eff.kbps * 1000);
      params.encodings[0].maxFramerate = eff.fps;
      params.encodings[0].scaleResolutionDownBy = scale;
      if (conn.media === 'screen') {
        params.encodings[0].priority = 'high';
        params.encodings[0].networkPriority = 'high';
      }
      params.degradationPreference = degradationFor(eff.profile);
    });
  }
}

function applyQualityToAll() {
  applyContentHint('screen');
  applyContentHint('camera');
  for (const conn of outConns.values()) applyQualityToConn(conn);
  applyTrackQuality('screen');
  applyTrackQuality('camera');
  syncQualityUi();
}

function setQuality(patch) {
  let changed = false;
  if (patch.resolution && patch.resolution !== quality.resolution && RESOLUTION_OPTIONS.some((o) => o.value === patch.resolution)) {
    quality.resolution = patch.resolution;
    changed = true;
  }
  if (patch.fps && patch.fps !== quality.fps && FPS_OPTIONS.includes(patch.fps)) {
    quality.fps = patch.fps;
    changed = true;
  }
  if (patch.bitrate && patch.bitrate !== quality.bitrate && BITRATE_OPTIONS.some((o) => o.value === patch.bitrate)) {
    quality.bitrate = patch.bitrate;
    // Automático é o caminho de volta; manual fica até escolher Automático
    writeStoredQuality(QUALITY_STORAGE.bitrateManual, patch.bitrate === 'auto' ? '0' : '1');
    changed = true;
  }
  if (patch.profile && patch.profile !== quality.profile && PROFILE_OPTIONS.some((o) => o.value === patch.profile)) {
    quality.profile = patch.profile;
    changed = true;
  }
  if (typeof patch.smartQuality === 'boolean' && patch.smartQuality !== quality.smartQuality) {
    quality.smartQuality = patch.smartQuality;
    changed = true;
  }
  let relayChanged = false;
  if (typeof patch.forceRelay === 'boolean' && patch.forceRelay !== quality.forceRelay) {
    quality.forceRelay = patch.forceRelay;
    changed = true;
    relayChanged = true;
  }
  if (!changed) {
    syncQualityUi();
    return;
  }
  // tela9: troca manual de preset vale na hora e reseta o freio de CPU
  if (patch.resolution || patch.fps || patch.profile || patch.bitrate) resetCpuBrake();
  persistQuality();
  if (relayChanged) {
    restartAllConnections();
    if (state.joined && state.ws && state.ws.readyState === WebSocket.OPEN) send({ type: 'refresh-conns' });
  }
  applyQualityToAll();
}

function restartOutgoingForPeer(peerId) {
  for (const [id, c] of [...outConns]) {
    if (c.peerId === peerId) closeConn(outConns, id);
  }
  for (const kind of ['screen', 'camera', 'mic']) {
    if (!local[kind].active) continue;
    startOutgoingForPeer(peerId, kind).catch((err) => console.error('[cosmic live] outgoing', err));
  }
}

// Só as conexões de saída (as que eu ofereço): as de entrada serão refeitas
// pelos outros quando receberem meu "refresh-conns" / novas ofertas.
function restartAllConnections() {
  for (const peerId of state.peers.keys()) restartOutgoingForPeer(peerId);
}

function onRefreshConns(msg) {
  if (!msg || typeof msg.from !== 'string' || msg.from === state.selfId) return;
  if (!state.peers.has(msg.from)) return;
  restartOutgoingForPeer(msg.from);
}

function observeRemoteTile(tile, peerId, media) {
  let last = '';
  let timer = null;
  let closed = false;

  const report = () => {
    timer = null;
    if (closed || !tiles.has(tileKey(peerId, media))) return;
    const rect = tile.video.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const height = Math.round(rect.height * dpr);
    if (height <= 0) return;
    const remoteTiles = [...tiles.values()].filter((t) => t.peerId !== state.selfId).length;
    const fullscreen = document.fullscreenElement === tile.root
      || tile.root.classList.contains('tile-pseudo-fs');
    const sig = `${height}|${remoteTiles}|${fullscreen ? 1 : 0}`;
    if (last === sig) return;
    if (typeof last === 'string' && last.split('|')[1] === String(remoteTiles)
        && last.split('|')[2] === (fullscreen ? '1' : '0')) {
      const prevH = Number(last.split('|')[0]);
      if (prevH > 0 && Math.abs(height - prevH) < Math.max(24, prevH * 0.08)) return;
    }
    last = sig;
    if (!state.joined || !state.selfId) return;
    send({ type: 'view-quality', to: peerId, media, height, tiles: remoteTiles, fullscreen });
  };

  const schedule = () => {
    if (closed || timer) return;
    timer = setTimeout(report, 250);
  };

  if (typeof ResizeObserver === 'function') {
    tile.sizeObserver = new ResizeObserver(schedule);
    tile.sizeObserver.observe(tile.video);
  }
  window.addEventListener('resize', schedule);
  tile.cleanupSize = () => {
    closed = true;
    if (timer) clearTimeout(timer);
    timer = null;
    if (tile.sizeObserver) {
      tile.sizeObserver.disconnect();
      tile.sizeObserver = null;
    }
    window.removeEventListener('resize', schedule);
  };
  tile.reportViewQuality = () => { last = ''; schedule(); };
  schedule();
}

function onViewQuality(msg) {
  if (!msg || typeof msg.from !== 'string' || msg.from === state.selfId) return;
  const media = msg.media === 'screen' || msg.media === 'camera' ? msg.media : '';
  if (!media) return;
  const height = Number(msg.height);
  if (!Number.isFinite(height) || height <= 0) return;
  const tilesCount = Math.max(1, Math.min(24, Number(msg.tiles) || 1));
  const fullscreen = msg.fullscreen === true;
  const key = `${msg.from}|${media}`;
  const prev = viewCaps.get(key);
  if (prev && prev.height === height && prev.tiles === tilesCount
      && prev.fullscreen === fullscreen) return;
  viewCaps.set(key, { height, tiles: tilesCount, fullscreen });
  if (!quality.smartQuality) return;
  for (const conn of outConns.values()) {
    if (conn.peerId === msg.from && conn.media === media) applyQualityToConn(conn);
  }
}

let qualityUiReady = false;

function setQualityPanelOpen(open) {
  const panel = $('quality-panel');
  if (!panel) return;
  panel.hidden = !open;
  $('btn-quality').setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) syncQualityUi();
}

function syncQualityUi() {
  if (!qualityUiReady) return;
  const resSel = $('q-resolution');
  const fpsSel = $('q-fps');
  const bitSel = $('q-bitrate');
  resSel.value = quality.resolution;
  fpsSel.value = String(quality.fps);
  bitSel.value = quality.bitrate;
  $('q-smart').checked = quality.smartQuality;
  for (const btn of $('q-profile').querySelectorAll('.quality-profile')) {
    btn.setAttribute('aria-checked', btn.dataset.value === quality.profile ? 'true' : 'false');
  }
  $('q-profile-warning').hidden = !(quality.profile === 'text' && quality.fps > 30);
  $('q-profile-warning').textContent = 'Perfil Texto entrega no máximo 30 fps (nitidez primeiro). Pra 60 fps, use Equilibrado ou Vídeo / jogo.';

  const relayBox = $('q-force-relay');
  const relayRow = $('q-relay-row');
  const relayHint = $('q-force-relay-hint');
  relayBox.checked = quality.forceRelay && state.iceHasTurn;
  relayBox.disabled = !state.iceHasTurn;
  relayRow.dataset.unavailable = state.iceHasTurn ? 'false' : 'true';
  relayHint.textContent = state.iceHasTurn
    ? 'Força as transmissões a passar por um servidor TURN (relay), sem revelar seu IP. As opções de qualidade continuam valendo nas conexões relay, sem limite. Ao mudar, as conexões atuais são reiniciadas.'
    : 'Indisponível: nenhum servidor TURN configurado. Defina TURN_URLS no servidor para usar.';

  const spec = resolutionSpec(quality.resolution);
  const kbps = effectiveBitrateKbps();
  const bitLabel = kbps >= 1000
    ? `~${(kbps / 1000).toFixed(1).replace('.', ',').replace(',0', '')} Mbps`
    : `~${kbps} kbps`;
  const autoLabel = quality.bitrate === 'auto' ? ' (automático)' : '';
  const capNote = quality.resolution === '1440p' && quality.fps > 30
    ? ` (você escolheu ${quality.fps}fps; em 2K o teto é 30fps por segurança)` : '';
  const meshNote = meshLabel() ? ` (${meshLabel().replace(' · ', '')} por segurança: cada convidado é um encode)` : '';
  $('quality-summary').textContent = `${spec.label} · ${effectiveFps()} fps · ${bitLabel}${autoLabel}${capNote}${meshNote} — do que você transmite`;
  $('btn-quality').title = `Qualidade do que você transmite — ${spec.label} · ${effectiveFps()} fps · ${bitLabel}${autoLabel}`;
}

function initQualityUi() {
  if (qualityUiReady) return;
  qualityUiReady = true;

  const resSel = $('q-resolution');
  resSel.innerHTML = '';
  for (const o of RESOLUTION_OPTIONS) {
    const opt = document.createElement('option');
    opt.value = o.value;
    opt.textContent = o.label;
    resSel.append(opt);
  }

  const fpsSel = $('q-fps');
  fpsSel.innerHTML = '';
  for (const fps of FPS_OPTIONS) {
    const opt = document.createElement('option');
    opt.value = String(fps);
    opt.textContent = `${fps} fps`;
    fpsSel.append(opt);
  }

  const bitSel = $('q-bitrate');
  bitSel.innerHTML = '';
  for (const o of BITRATE_OPTIONS) {
    const opt = document.createElement('option');
    opt.value = o.value;
    opt.textContent = o.label;
    bitSel.append(opt);
  }

  const profWrap = $('q-profile');
  profWrap.innerHTML = '';
  for (const o of PROFILE_OPTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quality-profile';
    btn.dataset.value = o.value;
    btn.setAttribute('role', 'radio');
    const strong = document.createElement('strong');
    strong.textContent = o.label;
    const small = document.createElement('small');
    small.textContent = o.hint;
    btn.append(strong, small);
    btn.addEventListener('click', () => setQuality({ profile: o.value }));
    profWrap.append(btn);
  }

  resSel.addEventListener('change', () => setQuality({ resolution: resSel.value }));
  fpsSel.addEventListener('change', () => setQuality({ fps: Number(fpsSel.value) }));
  bitSel.addEventListener('change', () => setQuality({ bitrate: bitSel.value }));
  $('q-smart').addEventListener('change', (ev) => setQuality({ smartQuality: Boolean(ev.target.checked) }));
  $('q-force-relay').addEventListener('change', (ev) => {
    if (!state.iceHasTurn) {
      ev.target.checked = false;
      syncQualityUi();
      return;
    }
    setQuality({ forceRelay: Boolean(ev.target.checked) });
  });

  $('btn-quality').addEventListener('click', () => {
    setQualityPanelOpen($('quality-panel').hidden);
  });
  $('quality-close').addEventListener('click', () => setQualityPanelOpen(false));
  document.addEventListener('pointerdown', (ev) => {
    const panel = $('quality-panel');
    if (panel.hidden) return;
    const target = ev.target;
    if (panel.contains(target) || $('btn-quality').contains(target)) return;
    setQualityPanelOpen(false);
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !$('quality-panel').hidden) setQualityPanelOpen(false);
  });

  syncQualityUi();
  if (qualityMigrationNotice) {
    toast(qualityMigrationNotice);
    qualityMigrationNotice = '';
  }
}

/* ------------------------------------------------------------------ */
/* Mídia local (tela, câmera, microfone)                               */
/* ------------------------------------------------------------------ */

function syncControlButtons() {
  // tela9: cosmic-fx pausa o canvas de estrelas enquanto compartilha
  document.body.classList.toggle('is-sharing', Boolean(local.screen.active || local.camera.active));
  $('btn-screen').setAttribute('aria-pressed', local.screen.active ? 'true' : 'false');
  $('btn-camera').setAttribute('aria-pressed', local.camera.active ? 'true' : 'false');
  $('btn-mic').setAttribute('aria-pressed', local.mic.active ? 'true' : 'false');
  $('btn-screen-label').textContent = local.screen.active ? 'Parar tela' : 'Tela';
  renderParticipants();
}

function announceSharing() {
  const screen = local.screen.active;
  const camera = local.camera.active;
  send({ type: 'sharing', sharing: screen || camera, screen, camera });
}

function announceMic() {
  send({ type: 'mic', mic: local.mic.active });
}

async function toggleScreen() {
  if (local.screen.active) {
    await stopLocal('screen');
    return;
  }
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
    // celular: o navegador não deixa compartilhar a tela — explica curto
    // e oferece a câmera (traseira/frontal), sem erro feio nem promessa
    openScreenSheet();
    return;
  }
  const btn = $('btn-screen');
  btn.disabled = true;
  try {
    const stream = await captureScreenStream();
    local.screen.stream = stream;
    local.screen.active = true;
    resetCpuBrake();
    const [capturedTrack] = stream.getVideoTracks();
    try {
      local.screen.surface = capturedTrack?.getSettings?.().displaySurface || null;
    } catch { local.screen.surface = null; }
    console.info('[cosmic live] captura de tela', local.screen.surface || 'superfície desconhecida',
      capturedTrack?.getSettings?.());
    applyContentHint('screen');
    await Promise.race([applyTrackQuality('screen'), new Promise((r) => setTimeout(r, 800))]);

    const [videoTrack] = stream.getVideoTracks();
    if (videoTrack) {
      videoTrack.addEventListener('ended', () => {
        // usuário parou pelo aviso do navegador
        if (local.screen.active) stopLocal('screen');
      });
    }

    ensureOwnTile('screen');
    syncControlButtons();
    announceSharing();
    await Promise.all([...state.peers.keys()].map((peerId) => startOutgoingForPeer(peerId, 'screen')));
    applyQualityToAll(); // tela10: câmera já ativa redivide o orçamento
    if (state.peers.size === 0) toast('Você está transmitindo. Quem entrar na sala já vê.');
  } catch (err) {
    if (err && (err.name === 'NotAllowedError' || err.name === 'AbortError')) {
      // usuário cancelou o seletor de tela: sem erro
    } else if (err && err.name === 'NotFoundError') {
      toast('Nenhuma tela disponível para compartilhar.');
    } else {
      console.error('[cosmic live] getDisplayMedia', err);
      toast('Não foi possível compartilhar a tela.');
    }
  } finally {
    btn.disabled = false;
    syncControlButtons();
  }
}

async function toggleCamera(facingMode) {
  if (local.camera.active) {
    await stopLocal('camera');
    return;
  }
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    toast('Seu navegador não suporta acesso à câmera.');
    return;
  }
  const btn = $('btn-camera');
  btn.disabled = true;
  try {
    const stream = await captureCameraStream(facingMode);
    local.camera.stream = stream;
    local.camera.active = true;
    applyContentHint('camera');
    await Promise.race([applyTrackQuality('camera'), new Promise((r) => setTimeout(r, 800))]);
    for (const track of stream.getVideoTracks()) {
      track.addEventListener('ended', () => {
        if (local.camera.active) stopLocal('camera');
      });
    }
    ensureOwnTile('camera');
    syncControlButtons();
    announceSharing();
    await Promise.all([...state.peers.keys()].map((peerId) => startOutgoingForPeer(peerId, 'camera')));
    applyQualityToAll(); // tela10: tela já ativa redivide o orçamento
  } catch (err) {
    if (err && err.name === 'NotAllowedError') {
      toast('Permissão de câmera negada. Libere o acesso no navegador e tente de novo.');
    } else if (err && err.name === 'NotFoundError') {
      toast('Nenhuma câmera encontrada neste dispositivo.');
    } else {
      console.error('[cosmic live] getUserMedia câmera', err);
      toast('Não foi possível ligar a câmera.');
    }
  } finally {
    btn.disabled = false;
    syncControlButtons();
  }
}

async function toggleMic() {
  if (local.mic.active) {
    await stopLocal('mic');
    return;
  }
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    toast('Seu navegador não suporta acesso ao microfone.');
    return;
  }
  const btn = $('btn-mic');
  btn.disabled = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false
    });
    local.mic.stream = stream;
    local.mic.active = true;
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => {
        if (local.mic.active) stopLocal('mic');
      });
    }
    syncControlButtons();
    announceMic();
    await Promise.all([...state.peers.keys()].map((peerId) => startOutgoingForPeer(peerId, 'mic')));
  } catch (err) {
    if (err && err.name === 'NotAllowedError') {
      toast('Permissão de microfone negada. Libere o acesso no navegador e tente de novo.');
    } else if (err && err.name === 'NotFoundError') {
      toast('Nenhum microfone encontrado neste dispositivo.');
    } else {
      console.error('[cosmic live] getUserMedia microfone', err);
      toast('Não foi possível ligar o microfone.');
    }
  } finally {
    btn.disabled = false;
    syncControlButtons();
  }
}

async function stopLocal(kind) {
  const item = local[kind];
  if (!item.active) return;
  item.active = false;
  if (kind === 'screen') { resetCpuBrake(); local.screen.surface = null; }

  closeOutgoingByMedia(kind);
  if (kind === 'screen' || kind === 'camera') removeOwnTile(kind);

  const stream = item.stream;
  item.stream = null;
  if (stream) {
    try {
      for (const track of stream.getTracks()) track.stop();
    } catch { /* ignore */ }
  }

  if (kind === 'mic') announceMic();
  else announceSharing();
  syncControlButtons();
  // tela10: parou uma mídia, o orçamento volta pra que ficou
  if (kind === 'screen' || kind === 'camera') applyQualityToAll();
}

function stopAllLocal() {
  resetCpuBrake();
  local.screen.surface = null;
  for (const kind of ['screen', 'camera', 'mic']) {
    const item = local[kind];
    if (!item) continue;
    item.active = false;
    if (kind === 'screen' || kind === 'camera') removeOwnTile(kind);
    if (item.stream) {
      try {
        for (const track of item.stream.getTracks()) track.stop();
      } catch { /* ignore */ }
    }
    item.stream = null;
  }
}

$('btn-screen').addEventListener('click', toggleScreen);
$('btn-camera').addEventListener('click', () => toggleCamera());
$('btn-mic').addEventListener('click', toggleMic);

/* ------------------------------------------------------------------ */
/* Chat                                                                */
/* ------------------------------------------------------------------ */

function ensureChatEmpty() {
  const box = $('chat-messages');
  if (state.messages.length === 0) {
    chatEmptyEl.hidden = false;
  } else {
    chatEmptyEl.hidden = true;
  }
  if (!chatEmptyEl.isConnected) box.append(chatEmptyEl);
}

function scrollChat(force = false) {
  const box = $('chat-messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  if (force || nearBottom) box.scrollTop = box.scrollHeight;
}

function onChatMessage(msg) {
  if (!msg || typeof msg.text !== 'string') return;
  const message = {
    id: msg.id || `${Date.now()}-${Math.random()}`,
    from: msg.from,
    name: typeof msg.name === 'string' ? msg.name : 'Convidado',
    nameColor: safeNameColor(msg.nameColor),
    text: msg.text.slice(0, 800),
    ts: Number(msg.ts) || Date.now()
  };
  appendMessage(message, true);
  ensureChatEmpty();
  scrollChat();
  noteChatUnread(message);
}

function appendMessage(message, live) {
  if (state.messages.length >= MAX_CHAT_MESSAGES) {
    state.messages.shift();
    const first = $('chat-messages').querySelector('.chat-msg');
    if (first) first.remove();
  }
  state.messages.push(message);

  const own = message.from === state.selfId;
  const wrap = document.createElement('div');
  wrap.className = 'chat-msg' + (own ? ' own' : '');

  const header = document.createElement('div');
  header.className = 'chat-author';

  const author = document.createElement('span');
  author.style.color = safeNameColor(message.nameColor);
  author.textContent = own ? `${message.name} (você)` : message.name;

  const time = document.createElement('span');
  time.className = 'chat-time';
  time.textContent = formatTime(message.ts);

  header.append(author, time);

  const text = document.createElement('p');
  text.className = 'chat-text';
  text.textContent = message.text;

  wrap.append(header, text);
  $('chat-messages').insertBefore(wrap, chatEmptyEl);
}

let chatBlockedTimer = null;
function showChatBlocked(text) {
  const el = $('chat-blocked');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(chatBlockedTimer);
  chatBlockedTimer = setTimeout(() => { el.hidden = true; }, 4500);
}

$('chat-input').addEventListener('input', () => {
  $('chat-send').disabled = !$('chat-input').value.trim() || !state.joined;
});

$('chat-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const input = $('chat-input');
  const text = input.value.replace(/\r\n?/g, '\n').trim();
  if (!text || !state.joined) return;
  if (!send({ type: 'chat', text: text.slice(0, 800) })) {
    toast('Sem conexão com o servidor.');
    return;
  }
  input.value = '';
  $('chat-send').disabled = true;
  input.focus();
});

/* ------------------------------------------------------------------ */
/* Topbar / convite / sair                                             */
/* ------------------------------------------------------------------ */

async function copyText(text, okMsg, failMsg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg);
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      toast(ok ? okMsg : failMsg);
    } catch {
      toast(failMsg);
    }
  }
}

function roomCode() {
  const code = String(state.handle || '').slice(-6);
  return /^\d{6}$/.test(code) ? code : '';
}

function syncRoomCodeLabel() {
  const code = roomCode();
  const label = $('room-code-label');
  if (label) label.textContent = code || 'Código';
  const btn = $('copy-code');
  if (btn) btn.disabled = !code;
}

$('copy-invite').addEventListener('click', () => {
  const url = IS_STATIC
    ? new URL(`./watch.html?room=${encodeURIComponent(state.handle)}`, location.href).href
    : `${location.origin}/watch/${encodeURIComponent(state.handle)}`;
  copyText(url, 'Link de convite copiado!', 'Copie o endereço da página para convidar.');
});

$('copy-code').addEventListener('click', () => {
  const code = roomCode();
  if (!code) { toast('Código da sala ainda não disponível.'); return; }
  copyText(code, `Código ${code} copiado!`, `O código da sala é ${code}.`);
});

function leaveRoom() {
  state.manualLeave = true;
  clearTimeout(state.reconnectTimer);
  try { stopAllLocal(); } catch { /* ignore */ }
  try { send({ type: 'leave' }); } catch { /* ignore */ }
  try { state.ws?.close(); } catch { /* ignore */ }
  state.ws = null;
  location.href = IS_STATIC ? './index.html' : '/';
}

$('leave-btn').addEventListener('click', leaveRoom);

window.addEventListener('pagehide', () => {
  state.manualLeave = true;
  try { stopAllLocal(); } catch { /* ignore */ }
  try { state.ws?.close(); } catch { /* ignore */ }
});

/* ------------------------------------------------------------------ */
/* Início                                                              */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Mobile (tela7): chat em folha, modo cinema, tela cheia, sheet tela  */
/* Detecção por capacidade/largura/altura — nunca user-agent.          */
/* ------------------------------------------------------------------ */

const MQ_PORTRAIT = '(max-width: 700px), (pointer: coarse) and (max-width: 960px) and (orientation: portrait)';
const MQ_CINEMA = '(pointer: coarse) and (orientation: landscape) and (max-height: 500px)';
const mqPortrait = window.matchMedia(MQ_PORTRAIT);
const mqCinema = window.matchMedia(MQ_CINEMA);
const isMobileUi = () => mqPortrait.matches || mqCinema.matches;

const FS_ICON_EXPAND = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3"/></svg>';
const FS_ICON_SHRINK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3"/></svg>';

/* --- chat recolhível ---
   Sala vazia em retrato: folha fechada. Retrato COM transmissão: chat
   inline abaixo dos participantes (CSS), aberto sozinho ao surgir o
   tile — senão sobra um vazio gigante. Botão Chat / × alternam e a
   escolha explícita manda: escondeu, continua escondido nas próximas
   transmissões; abriu na sala vazia, continua aberto. Paisagem cinema:
   painel lateral, como antes. */
const mqInlineChat = window.matchMedia(
  '(max-width: 700px) and (orientation: portrait), ' +
  '(pointer: coarse) and (max-width: 960px) and (orientation: portrait)');
let chatOpen = false;
let chatUnread = 0;
let chatChoice = null; // null = sem escolha explícita; true/false = usuário decidiu

function syncChatBadge() {
  const badge = $('chat-badge');
  badge.hidden = chatUnread === 0;
  badge.textContent = chatUnread > 9 ? '9+' : String(chatUnread);
  $('btn-chat').setAttribute('aria-label',
    chatUnread > 0 ? `Chat, ${chatUnread} ${chatUnread === 1 ? 'mensagem nova' : 'mensagens novas'}` : 'Chat');
}

function setChatOpen(open, explicit = true) {
  if (explicit) chatChoice = open;
  chatOpen = open;
  document.body.classList.toggle('chat-open', open);
  $('btn-chat').setAttribute('aria-expanded', open ? 'true' : 'false');
  $('btn-chat').title = open ? 'Esconder o chat' : 'Abrir o chat';
  if (open) {
    chatUnread = 0;
    syncChatBadge();
    scrollChat(true);
  }
  pokeChrome();
}

function noteChatUnread(message) {
  if (!message || message.from === state.selfId) return;
  if (!isMobileUi() || chatOpen) return;
  chatUnread += 1;
  syncChatBadge();
}

$('btn-chat').addEventListener('click', () => setChatOpen(!chatOpen));
$('chat-close').addEventListener('click', () => setChatOpen(false));
// toque fora da folha fecha (o palco continua visível atrás);
// no inline (retrato com transmissão) tocar fora NÃO fecha, é o layout
document.addEventListener('pointerdown', (ev) => {
  if (!chatOpen || !isMobileUi()) return;
  if (mqInlineChat.matches && tiles.size > 0) return;
  const t = ev.target;
  if (t.closest('.sidebar') || t.closest('#btn-chat')) return;
  setChatOpen(false);
});
// tile surgiu/sumiu ou girou pra retrato: sincroniza o inline sem
// atropelar a escolha explícita do usuário
function syncInlineChat() {
  if (!mqInlineChat.matches) return; // cinema/desktop: não mexe
  if (tiles.size > 0) {
    if (chatChoice !== false && !chatOpen) setChatOpen(true, false);
  } else if (chatChoice === null && chatOpen) {
    setChatOpen(false, false); // sala vazia volta pra folha fechada
  }
}
new MutationObserver(syncInlineChat)
  .observe($('stage-grid'), { attributes: true, attributeFilter: ['hidden'] });
mqInlineChat.addEventListener?.('change', syncInlineChat);
// girar/redimensionar pra desktop: chat volta a ser coluna, sem estado preso
const onMqChange = () => { if (!isMobileUi() && chatOpen) setChatOpen(false, false); pokeChrome(); };
mqPortrait.addEventListener?.('change', onMqChange);
mqCinema.addEventListener?.('change', onMqChange);

/* --- chrome que some sozinho (cinema/tela cheia, só assistindo) --- */
let chromeTimer = null;
function fsActive() {
  return Boolean(document.fullscreenElement || document.querySelector('.tile-pseudo-fs'));
}
function pokeChrome() {
  document.body.classList.remove('chrome-hidden');
  clearTimeout(chromeTimer);
  chromeTimer = null;
  const podeSumir = (mqCinema.matches || fsActive())
    && tiles.size > 0
    && !chatOpen
    && $('quality-panel').hidden
    && $('screen-sheet').hidden
    // só foco de teclado segura o chrome; foco de toque (ex.: tocou em
    // Chat pra esconder e girou pro cinema) não pode travar o some-sozinho
    && !document.querySelector('.controls-bar :focus-visible');
  if (!podeSumir) return;
  chromeTimer = setTimeout(() => {
    chromeTimer = null;
    document.body.classList.add('chrome-hidden');
  }, 3000);
}
document.addEventListener('pointerdown', (ev) => {
  if (!mqCinema.matches && !fsActive()) return;
  if (chatOpen || !$('quality-panel').hidden || !$('screen-sheet').hidden) { pokeChrome(); return; }
  const t = ev.target;
  if (t.closest('button, a, input, select, .sidebar, .quality-panel, .screen-sheet, .controls-bar, .room-topbar')) {
    pokeChrome();
    return;
  }
  // toque no palco: mostra/esconde o chrome (o diagnóstico do tile continua)
  if (document.body.classList.contains('chrome-hidden')) {
    pokeChrome();
  } else {
    clearTimeout(chromeTimer);
    chromeTimer = null;
    document.body.classList.add('chrome-hidden');
  }
});

/* --- tela cheia do tile --- */
function syncFsButtons() {
  const active = fsActive();
  for (const tile of tiles.values()) {
    if (!tile.fsBtn) continue;
    const neste = document.fullscreenElement === tile.root || tile.root.classList.contains('tile-pseudo-fs');
    tile.fsBtn.innerHTML = neste ? FS_ICON_SHRINK : FS_ICON_EXPAND;
    tile.fsBtn.setAttribute('aria-label', neste ? 'Sair da tela cheia' : 'Tela cheia');
    tile.fsBtn.title = neste ? 'Sair da tela cheia' : 'Tela cheia';
  }
  return active;
}

async function toggleTileFullscreen(root) {
  // sair: botão de novo (Esc/gesto do sistema também, via fullscreenchange)
  if (document.fullscreenElement) {
    try { await document.exitFullscreen(); } catch { /* ignore */ }
    return;
  }
  if (root.classList.contains('tile-pseudo-fs')) {
    root.classList.remove('tile-pseudo-fs');
    syncFsButtons();
    pokeChrome();
    return;
  }
  if (typeof root.requestFullscreen === 'function') {
    try {
      await root.requestFullscreen({ navigationUI: 'hide' });
      return;
    } catch { /* tenta sem opções, depois pseudo */ }
    try {
      await root.requestFullscreen();
      return;
    } catch { /* cai pro pseudo */ }
  }
  // iPhone: sem fullscreen de elemento — pseudo mantém chat/controles
  // (webkitEnterFullscreen abriria o player nativo e perderia os dois)
  root.classList.add('tile-pseudo-fs');
  syncFsButtons();
  pokeChrome();
}

document.addEventListener('fullscreenchange', () => {
  const active = syncFsButtons();
  if (active && screen.orientation && typeof screen.orientation.lock === 'function') {
    // Android: trava em paisagem (bônus; rejeição é silenciosa)
    screen.orientation.lock('landscape').catch(() => {});
  } else if (!active && screen.orientation && typeof screen.orientation.unlock === 'function') {
    try { screen.orientation.unlock(); } catch { /* ignore */ }
  }
  pokeChrome();
  for (const tile of tiles.values()) {
    if (tile.peerId !== state.selfId && tile.reportViewQuality) tile.reportViewQuality();
  }
});
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return;
  const pseudo = document.querySelector('.tile-pseudo-fs');
  if (pseudo) { pseudo.classList.remove('tile-pseudo-fs'); syncFsButtons(); pokeChrome(); return; }
  if (!$('screen-sheet').hidden) { closeScreenSheet(); return; }
  if (chatOpen && isMobileUi()) setChatOpen(false);
});

/* --- sheet honesto: tela pelo celular --- */
function openScreenSheet() {
  $('screen-sheet').hidden = false;
  pokeChrome();
}
function closeScreenSheet() {
  $('screen-sheet').hidden = true;
  pokeChrome();
}
$('screen-sheet-close').addEventListener('click', closeScreenSheet);
$('screen-sheet').addEventListener('click', (ev) => {
  if (ev.target === $('screen-sheet')) closeScreenSheet();
});
for (const btn of document.querySelectorAll('#screen-sheet [data-facing]')) {
  btn.addEventListener('click', async () => {
    const facing = btn.dataset.facing;
    closeScreenSheet();
    if (local.camera.active) await stopLocal('camera');
    toggleCamera(facing);
  });
}
if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
  $('btn-screen').setAttribute('aria-haspopup', 'dialog');
  const emptyText = document.querySelector('.stage-empty p');
  if (emptyText) emptyText.innerHTML = 'Quando alguém compartilhar a tela pelo PC, aparece aqui na hora. '
    + 'Deste aparelho você pode assistir, conversar e ligar a <strong>Câmera</strong>.';
}

/* --- diag ao vivo na pílula (tela8) ---
   Convidado: resolução recebida · Mbps · codec · fps.
   Host (tile próprio): preset · perfil · teto efetivo · enviando ·
   qualityLimitationReason quando a rede/CPU limita. */
function tileStatsMbps(tile, bytes) {
  const now = Date.now();
  const prev = tile._statsPrev;
  tile._statsPrev = { bytes, ts: now };
  if (!prev || bytes < prev.bytes || now - prev.ts < 400) return '';
  const mbps = ((bytes - prev.bytes) * 8) / ((now - prev.ts) / 1000) / 1e6;
  return mbps >= 0.05 ? mbps.toFixed(1).replace('.', ',') : '';
}
const PROFILE_LABEL = { text: 'Texto', balanced: 'Equilibrado', motion: 'Vídeo/jogo' };
const QLR_LABEL = { bandwidth: 'limite: banda', cpu: 'limite: CPU' };
setInterval(async () => {
  if (document.hidden) return;
  for (const tile of tiles.values()) {
    if (!tile.statsEl) continue;
    if (tile.peerId === state.selfId) {
      // host (tela9): escolhido E real — captura (track settings),
      // encode (outbound frameWidth/Height/fps), encoder e limite.
      // Antes a pílula mostrava só o preset: no incidente dizia 2K/12Mbps
      // enquanto enviava 0,1 Mbps a 680×384.
      if (!local[tile.media]?.active) { tile.statsEl.textContent = ''; continue; }
      const spec = resolutionSpec(quality.resolution);
      const kbps = effectiveQualityFor(tile.media, null).kbps;
      const teto = kbps >= 1000
        ? `${(kbps / 1000).toFixed(1).replace('.', ',').replace(',0', '')} Mbps`
        : `${kbps} kbps`;
      let captura = '';
      const track = local[tile.media]?.stream?.getVideoTracks?.()[0];
      if (track && typeof track.getSettings === 'function') {
        try {
          const st = track.getSettings();
          if (st.width && st.height) {
            captura = ` · captura ${st.width}×${st.height}`
              + `${st.frameRate ? `@${Math.round(st.frameRate)}` : ''}`
              + `${st.displaySurface ? ` (${st.displaySurface})` : ''}`;
          }
        } catch { /* ignore */ }
      }
      let enviando = '';
      let qlr = '';
      let encoder = '';
      let bytes = 0;
      let achou = false;
      for (const c of outConns.values()) {
        if (c.media !== tile.media) continue;
        try {
          const stats = await c.pc.getStats();
          stats.forEach((r) => {
            if (r.type === 'outbound-rtp' && r.kind === 'video') {
              bytes += r.bytesSent || 0;
              achou = true;
              if (r.frameWidth && r.frameHeight) {
                enviando = ` · enviando ${r.frameWidth}×${r.frameHeight}`
                  + `${r.framesPerSecond ? ` ${Math.round(r.framesPerSecond)}fps` : ''}`;
              }
              if (r.encoderImplementation) {
                // tela10: HW/SW mesmo sem powerEfficientEncoder —
                // OpenH264/libvpx/libaom = software (CPU); MediaFoundation/
                // ExternalEncoder/VideoToolbox = bloco de hardware da placa
                const impl = String(r.encoderImplementation);
                const hw = typeof r.powerEfficientEncoder === 'boolean'
                  ? r.powerEfficientEncoder
                  : /mediafoundation|externalencoder|videotoolbox|vaapi|nvenc|amf|quicksync/i.test(impl)
                    ? true
                    : /openh264|libvpx|libaom/i.test(impl) ? false : null;
                encoder = ` · enc ${impl.slice(0, 28)}`
                  + `${hw === null ? '' : hw ? ' (HW)' : ' (SW)'}`;
              }
              if (r.qualityLimitationReason && r.qualityLimitationReason !== 'none') {
                qlr = QLR_LABEL[r.qualityLimitationReason] || `limite: ${r.qualityLimitationReason}`;
              }
            }
          });
        } catch (err) {
          console.warn('[cosmic live] pill host getStats', err);
        }
      }
      let mbpsLabel = '';
      if (achou) {
        const mbps = tileStatsMbps(tile, bytes);
        if (mbps) mbpsLabel = ` ${mbps} Mbps`;
      } else {
        enviando = ' · aguardando convidado';
      }
      const freio = brakeLabel() ? ` · freio CPU: ${brakeLabel()}` : '';
      const mesh = meshLabel();
      tile.statsEl.textContent = `escolhido ${spec.label} ${effectiveFps()}fps${captura}`
        + `${enviando}${mbpsLabel} · teto ${teto} · ${PROFILE_LABEL[quality.profile] || quality.profile}`
        + `${encoder}${qlr ? ` · ${qlr}` : ''}${freio}${mesh}`;
      continue;
    }
    if (!tile.hasFrame || tile.video.videoWidth === 0) { tile.statsEl.textContent = ''; continue; }
    let conn = null;
    for (const c of inConns.values()) {
      if (c.peerId === tile.peerId && c.media === tile.media) conn = c;
    }
    let mbps = '';
    let codec = '';
    let fps = '';
    if (conn) {
      try {
        const stats = await conn.pc.getStats();
        stats.forEach((r) => {
          if (r.type === 'inbound-rtp' && r.kind === 'video') {
            mbps = tileStatsMbps(tile, r.bytesReceived || 0);
            if (r.framesPerSecond) fps = `${Math.round(r.framesPerSecond)}fps`;
            const c = r.codecId ? stats.get(r.codecId) : null;
            if (c?.mimeType) codec = c.mimeType.split('/')[1];
          }
        });
      } catch (err) {
        console.warn('[cosmic live] pill getStats', err);
      }
    }
    tile.statsEl.textContent = `${tile.video.videoWidth}×${tile.video.videoHeight}`
      + `${mbps ? ` · ${mbps} Mbps` : ''}${codec ? ` · ${codec}` : ''}${fps ? ` · ${fps}` : ''}`;
  }
}, 2000);


initQualityUi();

init().catch((err) => {
  console.error('[cosmic live] init', err);
  showFatalError('Algo deu errado', 'Não foi possível carregar a sala. Recarregue a página para tentar de novo.');
});
