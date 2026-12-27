// Cosmic Code — homepage v5: artes, estrelas, animacao GSAP original, busca e filtros reais.
(function () {
  'use strict';
  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var q = new URLSearchParams(location.search);
  var freeze = q.get('t');

  // artes embutidas (assets.js)
  document.querySelectorAll('img[data-art]').forEach(function (img) {
    var src = window.COSMIC_ART && window.COSMIC_ART[img.dataset.art];
    if (src) img.src = src;
  });

  // estrelas pontuais com deriva lenta e twinkle
  var cv = document.getElementById('stars'), cx = cv.getContext('2d');
  var W, H, stars = [];
  function size() {
    W = cv.width = innerWidth; H = cv.height = innerHeight;
    stars = Array.from({ length: 130 }, function () {
      return { x: Math.random() * W, y: Math.random() * H, r: Math.random() * 1.3 + .3,
               s: Math.random() * .06 + .015, p: Math.random() * 6.28 };
    });
  }
  size(); addEventListener('resize', size);
  function draw(t) {
    cx.clearRect(0, 0, W, H);
    for (var i = 0; i < stars.length; i++) {
      var s = stars[i];
      cx.globalAlpha = .35 + .65 * Math.abs(Math.sin(t / 1400 + s.p));
      cx.fillStyle = '#e9e2ff'; cx.beginPath();
      cx.arc(s.x, (s.y + t * s.s / 16) % H, s.r, 0, 6.28); cx.fill();
    }
    cx.globalAlpha = 1;
  }
  if (freeze !== null) { draw(+freeze * 1000); }
  else if (reduced) { draw(1200); }
  else {
    (function loop(t) {
      if (!document.hidden) draw(t);
      requestAnimationFrame(loop);
    })(0);
  }

  // animacao de verdade: GSAP original (arquivo local no repo)
  var hasGsap = typeof window.gsap !== 'undefined';
  if (hasGsap && !reduced) {
    var tl = gsap.timeline({ defaults: { ease: 'power3.out' } });
    tl.from('aside .anim', { y: 16, autoAlpha: 0, duration: .55, stagger: .05 })
      .from('main .top', { y: -14, autoAlpha: 0, duration: .5 }, '-=.35')
      .from('.hero', { y: 26, autoAlpha: 0, scale: .985, duration: .7 }, '-=.3')
      .from('.side .anim', { x: 26, autoAlpha: 0, duration: .6, stagger: .09 }, '-=.5')
      .from('.dots,.rowhead', { autoAlpha: 0, duration: .4 }, '-=.35')
      .from('.card', { y: 30, autoAlpha: 0, duration: .6, stagger: .08 }, '-=.25');
    // respiro lento da arte do hero
    gsap.to('.hero img', { scale: 1.045, duration: 9, ease: 'sine.inOut', yoyo: true, repeat: -1 });
    // hover: eleva + anel roxo (zoom da capa e CSS)
    document.querySelectorAll('.card,.thumbs button,.hero').forEach(function (el) {
      el.addEventListener('mouseenter', function () {
        gsap.to(el, { y: -5, duration: .28, ease: 'power2.out',
          boxShadow: '0 14px 34px rgba(0,0,0,.5),0 0 0 1.5px rgba(142,78,198,.75)' });
      });
      el.addEventListener('mouseleave', function () {
        gsap.to(el, { y: 0, duration: .32, ease: 'power2.out', boxShadow: 'none' });
      });
      el.addEventListener('pointerdown', function () { gsap.to(el, { scale: .985, duration: .12 }); });
      el.addEventListener('pointerup', function () { gsap.to(el, { scale: 1, duration: .2 }); });
    });
    if (freeze !== null) {
      tl.pause(); tl.seek(Math.min(+freeze, tl.duration()));
      if (q.get('hover')) {
        var c = document.querySelector('.card.wide');
        gsap.set(c, { y: -5, boxShadow: '0 14px 34px rgba(0,0,0,.5),0 0 0 1.5px rgba(142,78,198,.75)' });
        gsap.set(c.querySelector('img'), { scale: 1.05 });
      }
    }
  }

  // aviso honesto do que ainda nao existe
  var toast = document.getElementById('toast'), toastTimer = null;
  function avisa(msg) {
    toast.textContent = msg;
    toast.hidden = false;
    if (hasGsap && !reduced) gsap.fromTo(toast, { y: 14, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: .3, ease: 'power2.out' });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.hidden = true; }, 3200);
  }
  document.querySelectorAll('[data-soon]').forEach(function (el) {
    el.addEventListener('click', function () { avisa(el.dataset.soon + ' — em breve.'); });
  });

  // busca e filtros de verdade (comeco de palavra: "mic" acha Cosmic Mic, nao "amigos")
  var cards = Array.prototype.slice.call(document.querySelectorAll('.card'));
  var guardados = new Set();
  try { guardados = new Set(JSON.parse(localStorage.getItem('cosmic-guardados') || '[]')); } catch (e) {}
  function pintaGuardados() {
    cards.forEach(function (card) {
      var btn = card.querySelector('.save');
      if (btn) btn.classList.toggle('on', guardados.has(card.dataset.app));
    });
  }
  cards.forEach(function (card) {
    var btn = card.querySelector('.save');
    if (!btn) return;
    function alterna(ev) {
      ev.preventDefault(); ev.stopPropagation();
      if (guardados.has(card.dataset.app)) guardados.delete(card.dataset.app);
      else guardados.add(card.dataset.app);
      try { localStorage.setItem('cosmic-guardados', JSON.stringify(Array.from(guardados))); } catch (e) {}
      pintaGuardados(); aplica();
      avisa(guardados.has(card.dataset.app) ? 'Guardado. Acha em Guardados.' : 'Tirado dos guardados.');
    }
    btn.addEventListener('click', alterna);
    btn.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') alterna(ev); });
  });
  pintaGuardados();
  var nada = document.getElementById('nada');
  var busca = document.getElementById('busca');
  var filtro = 'inicio';
  function normaliza(s) {
    return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  }
  function aplica() {
    var termo = normaliza(busca.value.trim());
    var visiveis = 0;
    cards.forEach(function (card) {
      var ok = true;
      if (filtro === 'guardados' && !guardados.has(card.dataset.app)) ok = false;
      if (ok && termo) {
        var palavras = normaliza(card.dataset.name).split(/\s+/);
        ok = termo.split(/\s+/).every(function (parte) {
          return palavras.some(function (palavra) { return palavra.indexOf(parte) === 0; });
        });
      }
      card.hidden = !ok;
      if (ok) visiveis++;
    });
    nada.hidden = visiveis !== 0;
  }
  busca.addEventListener('input', aplica);

  function marcaNav(nome) {
    document.querySelectorAll('[data-nav]').forEach(function (a) {
      a.classList.toggle('on', a.dataset.nav === nome);
    });
  }
  document.querySelectorAll('[data-nav]').forEach(function (a) {
    a.addEventListener('click', function (ev) {
      ev.preventDefault();
      var nome = a.dataset.nav;
      if (nome === 'amigos') { avisa('Amigos — em breve.'); return; }
      filtro = nome;
      marcaNav(nome);
      if (nome === 'inicio') busca.value = '';
      aplica();
      if (nome === 'apps') {
        document.getElementById('cards').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' });
      }
      if (nome === 'guardados' && guardados.size === 0) avisa('Nada guardado ainda. Toca no marcador de um app pra guardar.');
    });
  });
  // dots de verdade: trocam o destaque do hero
  var slides = [
    { art: 'hero', eyebrow: 'TRANSMITA SUA TELA', title: 'COSMIC <em>LIVE</em>', href: 'cosmic-live/', pos: '64% 42%' },
    { art: 'mic', eyebrow: 'CELULAR VIRA MICROFONE', title: 'COSMIC <em>MIC</em>', soon: 'Cosmic Mic', pos: '50% 62%' },
    { art: 'lua', eyebrow: 'EM CONSTRUÇÃO', title: 'ESPAÇO <em>LIVRE</em>', soon: 'Espaço livre', pos: '50% 40%' }
  ];
  var hero = document.querySelector('.hero');
  document.querySelectorAll('.dots button').forEach(function (dot) {
    dot.addEventListener('click', function () {
      var slide = slides[+dot.dataset.slide];
      document.querySelectorAll('.dots button').forEach(function (d) { d.classList.toggle('on', d === dot); });
      function troca() {
        hero.querySelector('img').src = window.COSMIC_ART[slide.art];
        hero.querySelector('img').style.objectPosition = slide.pos;
        hero.querySelector('.herotitle').innerHTML = '<small>' + slide.eyebrow + '</small>' + slide.title;
        if (slide.href) { hero.setAttribute('href', slide.href); hero.onclick = null; }
        else {
          hero.setAttribute('href', '#');
          hero.onclick = function (ev) { ev.preventDefault(); avisa(slide.soon + ' — em breve.'); };
        }
      }
      if (hasGsap && !reduced) {
        gsap.to(hero, { autoAlpha: .25, scale: .992, duration: .22, ease: 'power2.in', onComplete: function () {
          troca(); gsap.to(hero, { autoAlpha: 1, scale: 1, duration: .45, ease: 'power3.out' });
        } });
      } else troca();
    });
  });
  document.getElementById('vertudo').addEventListener('click', function () {
    filtro = 'inicio'; busca.value = ''; marcaNav('inicio'); aplica();
  });
})();
