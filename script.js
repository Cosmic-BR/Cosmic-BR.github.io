// Cosmic BR — homepage v6: sem card roxo, nav viva, transicao GSAP, config de verdade.
(function () {
  'use strict';
  // O Windows pode reportar prefers-reduced-motion (animacoes do sistema
  // desligadas) e isso matava TODAS as animacoes do site em silencio.
  // Quem manda aqui e o interruptor em Configuracoes (padrao: ligado).
  var reducedOS = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var q = new URLSearchParams(location.search);
  var freeze = q.get('t');

  // config persistente (Configuracoes de verdade)
  var cfg = { anim: true, stars: 55 };
  // chave v2: um 'anim:false' salvo na v6 nao pode deixar o site parado pra sempre
  try {
    var salvo = JSON.parse(localStorage.getItem('cosmic-config-v2') || 'null');
    if (salvo) Object.assign(cfg, salvo);
    else { var velho = JSON.parse(localStorage.getItem('cosmic-config') || '{}');
           if (typeof velho.stars === 'number') cfg.stars = velho.stars; }
  } catch (e) {}
  function salvaCfg() { try { localStorage.setItem('cosmic-config-v2', JSON.stringify(cfg)); } catch (e) {} }
  var temGsap = typeof window.gsap !== 'undefined';
  function animOn() { return !!cfg.anim; }
  function aplicaClasses() {
    document.body.classList.toggle('no-anim', !cfg.anim);
    document.body.classList.toggle('no-gsap', !temGsap);
  }
  aplicaClasses();
  if (window.console) console.info('[Cosmic] animacoes:', cfg.anim ? 'ligadas' : 'desligadas (Configuracoes)',
    '| GSAP:', temGsap ? 'ok' : 'ausente, fallback CSS/WAAPI',
    '| reduced-motion do sistema:', reducedOS);

  document.querySelectorAll('img[data-art]').forEach(function (img) {
    var src = window.COSMIC_ART && window.COSMIC_ART[img.dataset.art];
    if (src) img.src = src;
  });

  // estrelas com intensidade configuravel
  var cv = document.getElementById('stars'), cx = cv.getContext('2d');
  var W, H, stars = [], starsOn = true;
  function size() {
    W = cv.width = innerWidth; H = cv.height = innerHeight;
    stars = Array.from({ length: 170 }, function () {
      var d = Math.random() * .75 + .25; // profundidade: perto anda mais (parallax)
      return { x: Math.random() * W, y: Math.random() * H, r: d * 1.5 + .3, d: d,
               p: Math.random() * 6.28 };
    });
  }
  size(); addEventListener('resize', function () { size(); posicionaPill(false); });
  function draw(t) {
    cx.clearRect(0, 0, W, H);
    cv.style.opacity = String(cfg.stars / 100);
    for (var i = 0; i < stars.length; i++) {
      var s = stars[i];
      cx.globalAlpha = .35 + .65 * Math.abs(Math.sin(t / 1400 + s.p));
      cx.fillStyle = '#e9e2ff'; cx.beginPath();
      var vx = s.d * 26, vy = s.d * 11; // px/s: estrela perto cruza a tela em ~1min
      var x = ((s.x - t / 1000 * vx) % W + W) % W;
      var y = ((s.y + t / 1000 * vy) % H + H) % H;
      cx.arc(x, y, s.r, 0, 6.28); cx.fill();
    }
    cx.globalAlpha = 1;
  }
  if (freeze !== null) { draw(+freeze * 1000); }
  else {
    (function loop(t) {
      if (!document.hidden && starsOn) draw(t);
      requestAnimationFrame(loop);
    })(0);
  }

  var toast = document.getElementById('toast'), toastTimer = null;
  function avisa(msg) {
    if (temGsap) gsap.killTweensOf(toast);
    document.getElementById('toasttexto').textContent = msg; toast.hidden = false;
    if (animOn() && temGsap) gsap.fromTo(toast, { y: 14, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: .3, ease: 'power2.out' });
    else if (animOn()) toast.animate(
      [{ opacity: 0, transform: 'translate(-50%,14px)' }, { opacity: 1, transform: 'translate(-50%,0)' }],
      { duration: 300, easing: 'cubic-bezier(.23,1,.32,1)' });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      if (animOn() && temGsap) gsap.to(toast, { y: 10, autoAlpha: 0, duration: .28, ease: 'power2.in',
        onComplete: function () { toast.hidden = true; gsap.set(toast, { clearProps: 'all' }); } });
      else if (animOn()) {
        var sai = toast.animate([{ opacity: 1 }, { opacity: 0, transform: 'translate(-50%,10px)' }],
          { duration: 260, easing: 'ease-in', fill: 'forwards' });
        sai.onfinish = function () { toast.hidden = true; sai.cancel(); };
      } else toast.hidden = true;
    }, 3200);
  }
  document.querySelectorAll('[data-soon]').forEach(function (el) {
    el.addEventListener('click', function () { avisa(el.dataset.soon + ' — em breve.'); });
  });

  // guardados reais + contador na nav
  var cards = Array.prototype.slice.call(document.querySelectorAll('.card'));
  var guardados = new Set();
  try { var _g = JSON.parse(localStorage.getItem('cosmic-guardados') || '[]');
    var _apps = cards.map(function (c) { return c.dataset.app; });
    guardados = new Set(Array.isArray(_g) ? _g.filter(function (id) { return _apps.indexOf(id) >= 0; }) : []); } catch (e) {}
  function pintaGuardados() {
    cards.forEach(function (card) {
      var btn = card.querySelector('.save');
      if (btn) { var _on = guardados.has(card.dataset.app); btn.classList.toggle('on', _on);
        btn.setAttribute('aria-pressed', String(_on)); }
    });
    var nc = document.getElementById('navcount');
    nc.hidden = guardados.size === 0; nc.textContent = String(guardados.size);
    var pc = document.getElementById('perfilcount');
    pc.hidden = guardados.size === 0; pc.textContent = String(guardados.size);
    var cg = document.getElementById('cfgguardados');
    cg.textContent = guardados.size === 0 ? 'Nenhum app guardado'
      : guardados.size + (guardados.size === 1 ? ' app guardado' : ' apps guardados');
  }

  // views + transicao animada (nunca corte seco)
  var view = 'inicio', trocando = false;
  var hero = document.getElementById('hero'), dots = document.querySelector('.dots');
  var rowhead = document.querySelector('.rowhead'), rowtitle = document.getElementById('rowtitle');
  var cardsBox = document.getElementById('cards'), painel = document.getElementById('amigospanel');
  var nada = document.getElementById('nada'), busca = document.getElementById('busca');
  function normaliza(s) { return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); }
  var filtroApps = 'todos';
  function aplicaCards(anunciar) {
    var termo = normaliza(busca.value.trim()), visiveis = 0;
    cards.forEach(function (card) {
      var ok = true;
      if (view === 'guardados' && !guardados.has(card.dataset.app)) ok = false;
      if (ok && view === 'apps' && filtroApps !== 'todos') {
        var breve = !!card.dataset.soon;
        if (filtroApps === 'breve' && !breve) ok = false;
        if (filtroApps === 'disponivel' && breve) ok = false;
      }
      if (ok && termo) {
        var palavras = normaliza(card.dataset.name).split(/\s+/);
        ok = termo.split(/\s+/).every(function (parte) {
          return palavras.some(function (palavra) { return palavra.indexOf(parte) === 0; });
        });
      }
      card.hidden = !ok; if (ok) visiveis++;
    });
    nada.hidden = visiveis !== 0 || view === 'amigos';
    // loop6: anuncia resultado da busca/filtro p/ leitor de tela (debounce)
    clearTimeout(aplicaCards._t);
    if (anunciar) aplicaCards._t = setTimeout(function () {
      var el = document.getElementById('buscastatus');
      if (el && view !== 'amigos') el.textContent = visiveis === 0
        ? 'Nenhum app encontrado.' : visiveis + (visiveis === 1 ? ' app encontrado.' : ' apps encontrados.');
    }, 400);
    cardsBox.hidden = view === 'amigos' || visiveis === 0;
    if (!nada.hidden) {
      var vazioGuardados = view === 'guardados' && guardados.size === 0 && !termo;
      document.getElementById('nadaico-guardados').hidden = !vazioGuardados;
      document.getElementById('nadaico-busca').hidden = vazioGuardados;
      document.getElementById('nadatitulo').textContent = vazioGuardados
        ? 'Nada guardado ainda' : 'Nenhum app com esse nome';
      document.getElementById('nadatexto').textContent = vazioGuardados
        ? 'Toca no marcador de um app pra ele ficar aqui, sempre à mão.'
        : 'Nada bateu com “' + busca.value.trim() + '”. Limpa a busca pra ver todos.';
      document.getElementById('nadaacao').textContent = vazioGuardados
        ? 'Explorar apps' : 'Limpar busca';
      if (animOn() && temGsap) gsap.fromTo(nada, { y: 16, autoAlpha: 0 },
        { y: 0, autoAlpha: 1, duration: .45, ease: 'power3.out', clearProps: 'transform,opacity,visibility' });
      else if (animOn()) nada.animate(
        [{ opacity: 0, transform: 'translateY(16px)' }, { opacity: 1, transform: 'none' }],
        { duration: 420, easing: 'cubic-bezier(.23,1,.32,1)' });
    }
  }
  function montaView(nome) {
    view = nome;
    var inicio = nome === 'inicio';
    hero.hidden = !inicio; dots.hidden = !inicio;
    painel.hidden = nome !== 'amigos';
    rowhead.hidden = nome === 'amigos';
    document.getElementById('apptabs').hidden = nome !== 'apps';
    if (nome === 'apps') posicionaTabPill(false);
    cardsBox.hidden = nome === 'amigos';
    cardsBox.classList.toggle('solo', nome !== 'inicio');
    rowtitle.textContent = nome === 'apps' ? 'Todos os apps'
      : nome === 'guardados' ? 'Guardados' : 'Meus apps';
    aplicaCards();
  }
  function marcaNav(nome) {
    document.querySelectorAll('[data-nav]').forEach(function (a) {
      if (a.closest('aside nav') || a.closest('.bottomnav'))
        var _on = a.dataset.nav === nome; a.classList.toggle('on', _on);
        if (_on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    posicionaPill(true);
  }
  var pill = document.querySelector('.navpill');
  function posicionaPill(anima) {
    var ativo = document.querySelector('aside nav a.on');
    if (!ativo || !pill) return;
    var alvo = { y: ativo.offsetTop, height: ativo.offsetHeight, opacity: 1 };
    if (anima && animOn() && temGsap) gsap.to(pill, Object.assign(alvo, { duration: .45, ease: 'power3.inOut' }));
    else if (typeof window.gsap !== 'undefined') gsap.set(pill, alvo);
    else { pill.style.transform = 'translateY(' + alvo.y + 'px)'; pill.style.opacity = '1'; }
  }
  function vaiPara(nome) {
    if (nome === view || trocando) { marcaNav(nome); return; }
    marcaNav(nome);
    var box = document.getElementById('view');
    if (!animOn()) { montaView(nome); return; }
    if (!temGsap) { // fallback nativo: nunca corte seco
      trocando = true;
      var sai = box.animate([{opacity:1,transform:'translateY(0)'},{opacity:0,transform:'translateY(16px)'}],
        {duration:220,easing:'ease-in',fill:'forwards'});
      sai.onfinish = function () {
        sai.cancel();
        montaView(nome);
        box.animate([{opacity:0,transform:'translateY(22px)'},{opacity:1,transform:'translateY(0)'}],
          {duration:480,easing:'cubic-bezier(.23,1,.32,1)'});
        box.querySelectorAll('.hero:not([hidden]),.amigospanel:not([hidden]),.card:not([hidden])')
          .forEach(function (el, i) {
            el.animate([{opacity:0,transform:'translateY(26px)'},{opacity:1,transform:'translateY(0)'}],
              {duration:520,delay:i*70,easing:'cubic-bezier(.23,1,.32,1)',fill:'backwards'});
          });
        setTimeout(function () { trocando = false; }, 560);
      };
      return;
    }
    trocando = true;
    gsap.to(box, { autoAlpha: 0, y: 18, duration: .26, ease: 'power2.in', onComplete: function () {
      montaView(nome);
      gsap.fromTo(box, { autoAlpha: 0, y: 22 }, { autoAlpha: 1, y: 0, duration: .5, ease: 'power3.out' });
      var itens = box.querySelectorAll('.hero:not([hidden]),.amigospanel:not([hidden]),.card:not([hidden])');
      gsap.from(itens, { y: 26, autoAlpha: 0, duration: .55, stagger: .07, ease: 'power3.out',
        clearProps: 'transform,opacity,visibility',
        onComplete: function () { trocando = false; } });
    } });
  }
  document.querySelectorAll('[data-nav]').forEach(function (a) {
    a.addEventListener('click', function (ev) {
      ev.preventDefault();
      if (a.dataset.nav === 'inicio') busca.value = '';
      vaiPara(a.dataset.nav);
    });
  });
  function resetaFiltro() { filtroApps = 'todos';
    document.querySelectorAll('#apptabs button[data-filtro]').forEach(function (b) {
      var on = b.dataset.filtro === 'todos'; b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on)); }); }
  document.getElementById('vertudo').addEventListener('click', function () {
    busca.value = ''; resetaFiltro(); vaiPara('apps');
  });
  busca.addEventListener('input', function () {
    if (busca.value.trim()) { resetaFiltro(); if (view !== 'apps' && view !== 'guardados') vaiPara('apps'); }
    aplicaCards(true);
  });
  cards.forEach(function (card) {
    var btn = card.querySelector('.save'); if (!btn) return;
    function alterna(ev) {
      ev.preventDefault(); ev.stopPropagation();
      if (guardados.has(card.dataset.app)) guardados.delete(card.dataset.app);
      else guardados.add(card.dataset.app);
      try { localStorage.setItem('cosmic-guardados', JSON.stringify(Array.from(guardados))); } catch (e) {}
      pintaGuardados(); aplicaCards();
      if (animOn() && temGsap) gsap.fromTo(btn, { scale: .7 }, { scale: 1, duration: .4, ease: 'back.out(2.5)' });
      else if (animOn()) btn.animate(
        [{ transform: 'scale(.7)' }, { transform: 'scale(1.18)', offset: .6 }, { transform: 'scale(1)' }],
        { duration: 380, easing: 'cubic-bezier(.23,1,.32,1)' });
      var nc2 = document.getElementById('navcount');
      if (animOn() && !nc2.hidden) nc2.animate(
        [{ transform: 'scale(.6)' }, { transform: 'scale(1.25)', offset: .6 }, { transform: 'scale(1)' }],
        { duration: 360, easing: 'cubic-bezier(.23,1,.32,1)' });
      avisa(guardados.has(card.dataset.app) ? 'Guardado. Acha em Guardados.' : 'Tirado dos guardados.');
    }
    btn.addEventListener('click', alterna);
    btn.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') alterna(ev); });
  });
  pintaGuardados(); montaView('inicio');

  document.getElementById('copiarlink').addEventListener('click', function () {
    var url = location.origin + location.pathname;
    function ok() { avisa('Link copiado. Manda pros amigos.'); }
    if (navigator.clipboard && navigator.clipboard.writeText)
      navigator.clipboard.writeText(url).then(ok, function () { avisa(url); });
    else avisa(url);
  });

  // hero: dots + thumbs trocam destaque com transicao
  var slides = [
    { art: 'live', eyebrow: 'TRANSMITA SUA TELA', titleA: 'COSMIC ', titleB: 'LIVE', cromo: true, href: 'cosmic-live/', cta: 'Abrir agora', pos: '50% 50%', chips: ['Tela ao vivo', 'Sala com código'], pill: 'grátis · direto do navegador', alt: 'Ícone do Cosmic Live' },
    { art: 'mic', eyebrow: 'CELULAR VIRA MICROFONE', titleA: 'COSMIC ', titleB: 'MIC', soon: 'Cosmic Mic', cta: 'Em breve', pos: '50% 62%', chips: ['Celular vira mic', 'Sem fio'], pill: 'em breve', alt: 'Arte do Cosmic Mic' },
    { art: 'lua', eyebrow: 'EM CONSTRUÇÃO', titleA: 'ESPAÇO ', titleB: 'LIVRE', soon: 'Espaço livre', cta: 'Em breve', pos: '50% 40%', chips: ['Em construção', 'Novidade'], pill: 'em breve', alt: 'Arte do Espaço livre' }
  ];
  var slideAtual = 0;
  function vaiSlide(i) {
    if (i === slideAtual) return;
    slideAtual = i;
    var slide = slides[i];
    document.querySelectorAll('.dots button').forEach(function (d) {
      d.classList.toggle('on', +d.dataset.slide === i);
    });
    function troca() {
      var img = hero.querySelector('img');
      var _src = window.COSMIC_ART && window.COSMIC_ART[slide.art];
      if (_src) img.src = _src; img.alt = slide.alt || '';
      img.style.objectPosition = slide.pos; hero.classList.toggle('live', i === 0);
      hero.querySelectorAll('.chips span').forEach(function (c, j) { c.textContent = slide.chips[j] || ''; });
      hero.querySelector('.herofoot .pill').textContent = slide.pill;
      var ht = hero.querySelector('.herotitle');
      ht.textContent = '';
      var sm = document.createElement('small'); sm.textContent = slide.eyebrow; ht.appendChild(sm);
      var em = document.createElement('em'); em.textContent = slide.titleB;
      if (slide.cromo) {
        var sp = document.createElement('span'); sp.className = 'cromo';
        sp.appendChild(document.createTextNode(slide.titleA)); sp.appendChild(em); ht.appendChild(sp);
      } else { ht.appendChild(document.createTextNode(slide.titleA)); ht.appendChild(em); }
      var cta = document.getElementById('herocta');
      cta.firstChild.textContent = slide.cta + ' ';
      if (slide.href) { cta.setAttribute('href', slide.href); cta.onclick = null; }
      else {
        cta.setAttribute('href', '#');
        cta.onclick = function (ev) { ev.preventDefault(); avisa(slide.soon + ' — em breve.'); };
      }
    }
    if (animOn() && temGsap) {
      gsap.to(hero, { autoAlpha: .2, scale: .992, duration: .24, ease: 'power2.in', onComplete: function () {
        troca(); gsap.to(hero, { autoAlpha: 1, scale: 1, duration: .5, ease: 'power3.out' });
      } });
    } else if (animOn()) {
      var sai = hero.animate([{opacity:1},{opacity:.15}], {duration:220,easing:'ease-in',fill:'forwards'});
      sai.onfinish = function () { sai.cancel(); troca();
        hero.animate([{opacity:.15,transform:'scale(.992)'},{opacity:1,transform:'scale(1)'}],
          {duration:480,easing:'cubic-bezier(.23,1,.32,1)'}); };
    } else troca();
  }
  document.querySelectorAll('[data-slide]').forEach(function (el) {
    el.addEventListener('click', function () { vaiSlide(+el.dataset.slide); });
  });

  // modal Configuracoes / Ajuda
  var backdrop = document.getElementById('backdrop'), focoAntes = null;
  function abreModal(qual) {
    document.getElementById('modaltitle').textContent = qual === 'ajuda' ? 'Ajuda' : 'Configurações';
    document.getElementById('modalconfig').hidden = qual === 'ajuda';
    document.getElementById('modalajuda').hidden = qual !== 'ajuda';
    focoAntes = document.activeElement; backdrop.hidden = false;
    if (animOn() && temGsap) {
      gsap.fromTo(backdrop, { autoAlpha: 0 }, { autoAlpha: 1, duration: .25 });
      gsap.fromTo('.modal', { y: 26, scale: .96, autoAlpha: 0 },
        { y: 0, scale: 1, autoAlpha: 1, duration: .42, ease: 'power3.out' });
    } else if (animOn()) {
      backdrop.animate([{opacity:0},{opacity:1}], {duration:240});
      document.querySelector('.modal').animate(
        [{opacity:0,transform:'translateY(26px) scale(.96)'},{opacity:1,transform:'none'}],
        {duration:400,easing:'cubic-bezier(.23,1,.32,1)'});
    }
    document.getElementById('modalclose').focus();
  }
  function fechaModal() {
    if (animOn() && temGsap) gsap.to(backdrop, { autoAlpha: 0, duration: .22, onComplete: function () {
      backdrop.hidden = true; gsap.set(backdrop, { clearProps: 'opacity,visibility' });
    } });
    else backdrop.hidden = true;
    if (focoAntes && focoAntes.focus) focoAntes.focus();
  }
  ['btnconfig', 'btnconfig3'].forEach(function (id) {
    var b = document.getElementById(id);
    if (b) b.addEventListener('click', function () { abreModal('config'); });
  });
  document.getElementById('btnajuda').addEventListener('click', function () { abreModal('ajuda'); });
  document.getElementById('modalclose').addEventListener('click', fechaModal);
  backdrop.addEventListener('click', function (ev) { if (ev.target === backdrop) fechaModal(); });
  addEventListener('keydown', function (ev) {
    if (backdrop.hidden) return;
    if (ev.key === 'Escape') fechaModal();
    if (ev.key === 'Tab') {
      var f = backdrop.querySelectorAll('button:not([disabled]),input:not([disabled]),a[href]');
      var vis = Array.prototype.filter.call(f, function (el) { return el.offsetParent !== null; });
      if (!vis.length) return;
      var primeiro = vis[0], ultimo = vis[vis.length - 1];
      if (ev.shiftKey && document.activeElement === primeiro) { ev.preventDefault(); ultimo.focus(); }
      else if (!ev.shiftKey && document.activeElement === ultimo) { ev.preventDefault(); primeiro.focus(); }
    }
  });

  var cfgAnim = document.getElementById('cfganim'), cfgStars = document.getElementById('cfgstars');
  var rapAnim = document.getElementById('rapidoanim'), rapStars = document.getElementById('rapidostars');
  function sincronizaCfg() {
    cfgAnim.checked = cfg.anim; rapAnim.checked = cfg.anim;
    cfgStars.value = cfg.stars; rapStars.value = cfg.stars;
  }
  sincronizaCfg();
  function mudaAnim(ligado) {
    cfg.anim = ligado; salvaCfg(); aplicaClasses(); sincronizaCfg();
    starsOn = cfg.anim;
    if (!cfg.anim && typeof window.gsap !== 'undefined') {
      gsap.globalTimeline.getChildren().forEach(function (t) { if (t !== gsap.globalTimeline) t.kill(); });
      gsap.set('#view,.hero,.card,.modal,#toast,.popover,.nada', { clearProps: 'transform,opacity,visibility' });
      trocando = false; montaView(view);
      draw(1200);
    }
    if (cfg.anim && temGsap) gsap.to('.hero img', { scale: 1.06, duration: 8, ease: 'sine.inOut', yoyo: true, repeat: -1 });
    avisa(cfg.anim ? 'Animações ligadas.' : 'Animações desligadas.');
  }
  cfgAnim.addEventListener('change', function () { mudaAnim(cfgAnim.checked); });
  rapAnim.addEventListener('change', function () { mudaAnim(rapAnim.checked); });
  function mudaStars(v) { cfg.stars = +v; salvaCfg(); sincronizaCfg(); draw(1200); }
  cfgStars.addEventListener('input', function () { mudaStars(cfgStars.value); });
  rapStars.addEventListener('input', function () { mudaStars(rapStars.value); });
  [cfgStars, rapStars].forEach(function (r) {
    r.addEventListener('change', function () { avisa('Estrelas salvas: ' + cfg.stars + '%.'); });
  });
  document.getElementById('cfglimpar').addEventListener('click', function () {
    guardados.clear();
    try { localStorage.setItem('cosmic-guardados', '[]'); } catch (e) {}
    pintaGuardados(); aplicaCards();
    avisa('Guardados limpos.');
  });
  if (!cfg.anim) starsOn = false;

  // entrada + hover (GSAP original; sem GSAP, CSS nativo assume via .no-gsap)
  if (animOn() && temGsap) {
    var tl = gsap.timeline({ defaults: { ease: 'power3.out' } });
    tl.from('aside .anim', { x: -26, autoAlpha: 0, duration: .6, stagger: .06 })
      .from('main .top', { y: -20, autoAlpha: 0, duration: .6 }, '-=.4')
      .from('.hero', { y: 40, autoAlpha: 0, scale: .975, duration: .85 }, '-=.35')
      .from('.dots,.rowhead', { autoAlpha: 0, y: 12, duration: .5 }, '-=.4')
      .from('.card', { y: 42, autoAlpha: 0, duration: .7, stagger: { each: .07, from: 'center' }, clearProps: 'transform' }, '-=.3')
      .add(function () { posicionaPill(true); }, '-=.45');
    gsap.to('.hero img', { scale: 1.06, duration: 8, ease: 'sine.inOut', yoyo: true, repeat: -1 });
  }
  if (temGsap) {
    document.querySelectorAll('.card,.thumbs button').forEach(function (el) {
      el.addEventListener('mouseenter', function () {
        if (!animOn()) return;
        gsap.to(el, { y: -5, duration: .28, ease: 'power2.out',
          boxShadow: el.classList.contains('wide')
            ? 'inset 0 0 0 1.5px rgba(190,225,255,.85),0 14px 34px rgba(0,10,40,.55)'
            : '0 14px 34px rgba(0,0,0,.5),0 0 0 1.5px rgba(142,78,198,.75)' });
      });
      el.addEventListener('mouseleave', function () {
        gsap.to(el, { y: 0, duration: .32, ease: 'power2.out', clearProps: 'boxShadow' });
      });
      el.addEventListener('pointerdown', function () { if (animOn()) gsap.to(el, { scale: .985, duration: .12 }); });
      el.addEventListener('pointerup', function () { gsap.to(el, { scale: 1, duration: .2 }); });
      el.addEventListener('pointercancel', function () { gsap.to(el, { scale: 1, y: 0, duration: .2, clearProps: 'boxShadow' }); });
    });
    if (freeze !== null && animOn()) {
      tl.pause(); tl.seek(Math.min(+freeze, tl.duration()));
      posicionaPill(false);
      if (q.get('hover')) {
        var c = document.querySelector('.card.wide');
        gsap.set(c, { y: -5, boxShadow: '0 14px 34px rgba(0,0,0,.5),0 0 0 1.5px rgba(142,78,198,.75)' });
        gsap.set(c.querySelector('img'), { scale: 1.05 });
      }
    }
  }
  // ---------- v8: sidebar recolhivel, popovers, tabs, empty state ----------
  var btnRecolher = document.getElementById('btnrecolher');
  function pintaRecolher() {
    var col = document.documentElement.classList.contains('colapsada');
    btnRecolher.setAttribute('aria-expanded', String(!col));
    btnRecolher.setAttribute('aria-label', col ? 'Expandir menu' : 'Recolher menu');
    btnRecolher.title = col ? 'Expandir menu' : 'Recolher menu';
  }
  pintaRecolher();
  btnRecolher.addEventListener('click', function () {
    var col = document.documentElement.classList.toggle('colapsada');
    try { localStorage.setItem('cosmic-sidebar', col ? 'recolhida' : 'aberta'); } catch (e) {}
    pintaRecolher();
    // pill acompanha a largura nova; posicao final conferida no fim da transicao
    var t0 = performance.now();
    (function acompanha(t) {
      posicionaPill(false);
      if (t - t0 < 420) requestAnimationFrame(acompanha);
    })(t0);
    avisa(col ? 'Menu recolhido.' : 'Menu expandido.');
  });

  // popover generico: simples, clica fora e sai (modal so pro complexo)
  var pops = [
    { btn: document.getElementById('btnperfil'), pop: document.getElementById('popperfil') },
    { btn: document.getElementById('btnrapido'), pop: document.getElementById('poprapido') }
  ];
  function fechaPops(exceto) {
    pops.forEach(function (p) {
      if (p.pop !== exceto && !p.pop.hidden) {
        p.pop.hidden = true; p.btn.setAttribute('aria-expanded', 'false');
      }
    });
  }
  pops.forEach(function (p) {
    p.btn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      var abrir = p.pop.hidden;
      fechaPops(null);
      if (!abrir) return;
      var r = p.btn.getBoundingClientRect();
      p.pop.hidden = false;
      p.pop.style.top = (r.bottom + 10) + 'px';
      p.pop.style.left = Math.max(12, Math.min(r.right - p.pop.offsetWidth, innerWidth - p.pop.offsetWidth - 12)) + 'px';
      p.btn.setAttribute('aria-expanded', 'true');
      if (animOn() && temGsap) gsap.fromTo(p.pop, { y: -8, scale: .96, autoAlpha: 0 },
        { y: 0, scale: 1, autoAlpha: 1, duration: .3, ease: 'power3.out',
          clearProps: 'transform,opacity,visibility' });
      else if (animOn()) p.pop.animate(
        [{ opacity: 0, transform: 'translateY(-8px) scale(.96)' }, { opacity: 1, transform: 'none' }],
        { duration: 280, easing: 'cubic-bezier(.23,1,.32,1)' });
    });
    p.pop.addEventListener('click', function (ev) { ev.stopPropagation(); });
  });
  document.addEventListener('click', function () { fechaPops(null); });
  addEventListener('keydown', function (ev) { if (ev.key === 'Escape') fechaPops(null); });
  addEventListener('resize', function () { fechaPops(null); });
  addEventListener('scroll', function () { fechaPops(null); }, true);

  document.getElementById('perfilguardados').addEventListener('click', function () {
    fechaPops(null); busca.value = ''; vaiPara('guardados');
  });
  document.getElementById('perfilconfig').addEventListener('click', function () {
    fechaPops(null); abreModal('config');
  });
  document.getElementById('rapidotodas').addEventListener('click', function () {
    fechaPops(null); abreModal('config');
  });

  // tabs de Apps com pill deslizante
  var tabPill = document.querySelector('.tabpill');
  function posicionaTabPill(anima) {
    var ativo = document.querySelector('#apptabs button.on');
    if (!ativo || !tabPill) return;
    var alvo = { x: ativo.offsetLeft - 3, width: ativo.offsetWidth };
    if (anima && animOn() && temGsap) gsap.to(tabPill, Object.assign(alvo, { duration: .35, ease: 'power3.inOut' }));
    else if (anima && animOn()) {
      tabPill.style.transition = 'transform .35s cubic-bezier(.65,0,.35,1),width .35s cubic-bezier(.65,0,.35,1)';
      tabPill.style.transform = 'translateX(' + alvo.x + 'px)'; tabPill.style.width = alvo.width + 'px';
    } else {
      tabPill.style.transition = 'none';
      if (temGsap) gsap.set(tabPill, alvo);
      else { tabPill.style.transform = 'translateX(' + alvo.x + 'px)'; tabPill.style.width = alvo.width + 'px'; }
    }
  }
  document.querySelectorAll('#apptabs button').forEach(function (b) {
    b.addEventListener('click', function () {
      if (b.dataset.filtro === filtroApps) return;
      filtroApps = b.dataset.filtro;
      document.querySelectorAll('#apptabs button').forEach(function (x) {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-selected', String(x === b));
      });
      posicionaTabPill(true);
      aplicaCards(true);
      var vis = cards.filter(function (c) { return !c.hidden; });
      if (animOn() && temGsap && vis.length) gsap.from(vis,
        { y: 18, autoAlpha: 0, duration: .45, stagger: .06, ease: 'power3.out',
          clearProps: 'transform,opacity,visibility' });
      else if (animOn()) vis.forEach(function (c, i) {
        c.animate([{ opacity: 0, transform: 'translateY(18px)' }, { opacity: 1, transform: 'none' }],
          { duration: 420, delay: i * 60, easing: 'cubic-bezier(.23,1,.32,1)', fill: 'backwards' });
      });
    });
  });

  // acao do empty state: explorar ou limpar busca (optimistic, na hora)
  document.getElementById('nadaacao').addEventListener('click', function () {
    if (view === 'guardados' && guardados.size === 0 && !busca.value.trim()) {
      vaiPara('apps');
    } else {
      busca.value = ''; aplicaCards(); busca.focus();
      avisa('Busca limpa. Todos os apps de volta.');
    }
  });

  posicionaPill(false);
})();
