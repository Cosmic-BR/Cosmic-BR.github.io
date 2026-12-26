// cosmic live — configuração do modo estático (GitHub Pages).
//
// Sinalização: PeerJS Cloud (0.peerjs.com), serviço público e gratuito, sem cadastro.
// ICE: só STUN (Google + Cloudflare), igual ao plano grátis do GoLive.
// O TURN staticauth.openrelay foi REMOVIDO na tela6: medido morto (blackhole,
// nem o 401 responde) — na config ele só travava o gathering de toda
// tentativa e gerava tentativas relay com zero candidatos (a tela demorava
// ~5 min pra aparecer). TURN público sem cadastro confiável não existe mais.
// Pra plugar um TURN próprio depois (conta grátis ExpressTURN/Metered),
// adicione aqui UMA entrada { urls:['turn:host:3478','turn:host:3478?transport=tcp'],
// username:'...', credential:'...' } — o resto do código já usa.
window.COSMIC_STATIC = {
  // sinalização de mídia: 'mqtt-direct' (tópico por peer, sem repasse do
  // host) ou 'host-relay' (caminho antigo, rollback de 1 linha)
  mediaSignal: 'mqtt-direct',
  peer: {
    host: '0.peerjs.com',
    port: 443,
    secure: true,
    path: '/',
    debug: 0
  },
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }
  ]
};
