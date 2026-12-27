// Cosmic Code — homepage v6: sem card roxo, nav viva, transicao GSAP, config de verdade.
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
    stars = Array.from({ length: 130 }, function () {
      return { x: Math.random() * W, y: Math.random() * H, r: Math.random() * 1.3 + .3,
               s: Math.random() * .06 + .015, p: Math.random() * 6.28 };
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
      cx.arc(s.x, (s.y + t * s.s / 16) % H, s.r, 0, 6.28); cx.fill();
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
    toast.textContent = msg; toast.hidden = false;
    if (animOn() && temGsap) gsap.fromTo(toast, { y: 14, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: .3, ease: 'power2.out' });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.hidden = true; }, 3200);
  }
  document.querySelectorAll('[data-soon]').forEach(function (el) {
    el.addEventListener('click', function () { avisa(el.dataset.soon + ' — em breve.'); });
  });

  // guardados reais + contador na nav
  var cards = Array.prototype.slice.call(document.querySelectorAll('.card'));
  var guardados = new Set();
  try { guardados = new Set(JSON.parse(localStorage.getItem('cosmic-guardados') || '[]')); } catch (e) {}
  function pintaGuardados() {
    cards.forEach(function (card) {
      var btn = card.querySelector('.save');
      if (btn) btn.classList.toggle('on', guardados.has(card.dataset.app));
    });
    var nc = document.getElementById('navcount');
    nc.hidden = guardados.size === 0; nc.textContent = String(guardados.size);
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
  function aplicaCards() {
    var termo = normaliza(busca.value.trim()), visiveis = 0;
    cards.forEach(function (card) {
      var ok = true;
      if (view === 'guardados' && !guardados.has(card.dataset.app)) ok = false;
      if (ok && termo) {
        var palavras = normaliza(card.dataset.name).split(/\s+/);
        ok = termo.split(/\s+/).every(function (parte) {
          return palavras.some(function (palavra) { return palavra.indexOf(parte) === 0; });
        });
      }
      card.hidden = !ok; if (ok) visiveis++;
    });
    nada.hidden = visiveis !== 0 || view === 'amigos';
    if (view === 'guardados' && guardados.size === 0 && !termo)
      nada.textContent = 'Nada guardado ainda. Toca no marcador de um app pra guardar.';
    else nada.textContent = 'Nenhum app com esse nome. Limpa a busca pra ver todos.';
  }
  function montaView(nome) {
    view = nome;
    var inicio = nome === 'inicio';
    hero.hidden = !inicio; dots.hidden = !inicio;
    painel.hidden = nome !== 'amigos';
    rowhead.hidden = nome === 'amigos';
    cardsBox.hidden = nome === 'amigos';
    cardsBox.classList.toggle('solo', nome !== 'inicio');
    rowtitle.textContent = nome === 'apps' ? 'Todos os apps'
      : nome === 'guardados' ? 'Guardados' : 'Meus apps';
    aplicaCards();
  }
  function marcaNav(nome) {
    document.querySelectorAll('[data-nav]').forEach(function (a) {
      if (a.closest('aside nav') || a.closest('.bottomnav'))
        a.classList.toggle('on', a.dataset.nav === nome);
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
  document.getElementById('vertudo').addEventListener('click', function () {
    busca.value = ''; vaiPara('apps');
  });
  busca.addEventListener('input', function () {
    if (busca.value.trim() && view !== 'apps' && view !== 'guardados') vaiPara('apps');
    aplicaCards();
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
    { art: 'hero', eyebrow: 'TRANSMITA SUA TELA', title: 'COSMIC <em>LIVE</em>', href: 'cosmic-live/', cta: 'Abrir agora', pos: '64% 42%' },
    { art: 'mic', eyebrow: 'CELULAR VIRA MICROFONE', title: 'COSMIC <em>MIC</em>', soon: 'Cosmic Mic', cta: 'Em breve', pos: '50% 62%' },
    { art: 'lua', eyebrow: 'EM CONSTRUÇÃO', title: 'ESPAÇO <em>LIVRE</em>', soon: 'Espaço livre', cta: 'Em breve', pos: '50% 40%' }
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
      img.src = window.COSMIC_ART[slide.art]; img.style.objectPosition = slide.pos;
      hero.querySelector('.herotitle').innerHTML = '<small>' + slide.eyebrow + '</small>' + slide.title;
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
  var backdrop = document.getElementById('backdrop');
  function abreModal(qual) {
    document.getElementById('modaltitle').textContent = qual === 'ajuda' ? 'Ajuda' : 'Configurações';
    document.getElementById('modalconfig').hidden = qual === 'ajuda';
    document.getElementById('modalajuda').hidden = qual !== 'ajuda';
    backdrop.hidden = false;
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
  }
  ['btnconfig', 'btnconfig2', 'btnconfig3'].forEach(function (id) {
    var b = document.getElementById(id);
    if (b) b.addEventListener('click', function () { abreModal('config'); });
  });
  document.getElementById('btnajuda').addEventListener('click', function () { abreModal('ajuda'); });
  document.getElementById('modalclose').addEventListener('click', fechaModal);
  backdrop.addEventListener('click', function (ev) { if (ev.target === backdrop) fechaModal(); });
  addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && !backdrop.hidden) fechaModal(); });

  var cfgAnim = document.getElementById('cfganim'), cfgStars = document.getElementById('cfgstars');
  cfgAnim.checked = cfg.anim; cfgStars.value = cfg.stars;
  cfgAnim.addEventListener('change', function () {
    cfg.anim = cfgAnim.checked; salvaCfg(); aplicaClasses();
    starsOn = cfg.anim;
    if (!cfg.anim && typeof window.gsap !== 'undefined') {
      gsap.globalTimeline.getChildren().forEach(function (t) { if (t !== gsap.globalTimeline) t.kill(); });
      gsap.set('#view,.hero,.card,.modal,#toast', { clearProps: 'all' });
      draw(1200);
    }
    avisa(cfg.anim ? 'Animações ligadas.' : 'Animações desligadas.');
  });
  cfgStars.addEventListener('input', function () {
    cfg.stars = +cfgStars.value; salvaCfg(); draw(1200);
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
      .from('.card', { y: 42, autoAlpha: 0, duration: .7, stagger: .1, clearProps: 'transform' }, '-=.3')
      .add(function () { posicionaPill(true); }, '-=.45');
    gsap.to('.hero img', { scale: 1.06, duration: 8, ease: 'sine.inOut', yoyo: true, repeat: -1 });
  }
  if (temGsap) {
    document.querySelectorAll('.card,.thumbs button').forEach(function (el) {
      el.addEventListener('mouseenter', function () {
        if (!animOn()) return;
        gsap.to(el, { y: -5, duration: .28, ease: 'power2.out',
          boxShadow: '0 14px 34px rgba(0,0,0,.5),0 0 0 1.5px rgba(142,78,198,.75)' });
      });
      el.addEventListener('mouseleave', function () {
        gsap.to(el, { y: 0, duration: .32, ease: 'power2.out', boxShadow: 'none' });
      });
      el.addEventListener('pointerdown', function () { if (animOn()) gsap.to(el, { scale: .985, duration: .12 }); });
      el.addEventListener('pointerup', function () { gsap.to(el, { scale: 1, duration: .2 }); });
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
  posicionaPill(false);
})();
