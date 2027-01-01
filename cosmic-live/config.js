// cosmic live — configuração do modo estático (GitHub Pages).
//
// Sinalização: PeerJS Cloud (0.peerjs.com), serviço público e gratuito, sem cadastro.
// ICE: só STUN (Google + Cloudflare), igual ao plano grátis do GoLive.
// O TURN staticauth.openrelay foi REMOVIDO na tela6: medido morto (blackhole,
// nem o 401 responde) — na config ele só travava o gathering de toda
// tentativa e gerava tentativas relay com zero candidatos (a tela demorava
// ~5 min pra aparecer). TURN público sem cadastro confiável não existe mais.
// NUNCA colar credencial fixa de TURN neste arquivo: ele e publico e
// qualquer um copiaria a credencial pra usar a conta alheia. Se um dia
// entrar TURN, a credencial tem que ser temporaria e emitida por um
// servidor proprio na hora do uso — nao embutida no cliente.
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
