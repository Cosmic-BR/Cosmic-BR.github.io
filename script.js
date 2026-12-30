/* Cosmic BR — homepage do zero (Eclipse). Sem framework, sem GSAP.
   Chaves salvas mantidas da homepage anterior: cosmic-guardados, cosmic-config-v2. */
(function () {
  'use strict';
  var $ = function (s, c) { return (c || document).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || document).querySelectorAll(s)); };

  var APPS = {
    live: { name: 'Cosmic Live', state: 'No ar · grátis no navegador', art: 'live' },
    mic:  { name: 'Cosmic Mic',  state: 'Em breve' }
  };

  function store(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* sem armazenamento: segue sem salvar */ }
  }

  /* ---------- artes (assets.js reaproveitado como está) ---------- */
  var art = window.COSMIC_ART || {};
  $$('img[data-art]').forEach(function (img) {
    var src = art[img.getAttribute('data-art')];
    if (src) img.src = src;
  });

  /* ---------- configurações: animações + estrelas ---------- */
  var config = store('cosmic-config-v2', null);
  if (!config || typeof config !== 'object') {
    var old = store('cosmic-config', null);
    config = { anim: true, stars: (old && typeof old.stars === 'number') ? old.stars : 55 };
  }
  if (typeof config.anim !== 'boolean') config.anim = true;
  if (typeof config.stars !== 'number' || isNaN(config.stars)) config.stars = 55;
  config.stars = Math.max(0, Math.min(100, config.stars));

  var switchAnim = $('#switch-anim');
  var rangeEstrelas = $('#range-estrelas');
  var rangeValor = $('#range-valor');

  function applyConfig() {
    document.documentElement.classList.toggle('no-anim', !config.anim);
    document.documentElement.style.setProperty('--star-level', String(config.stars / 100));
    switchAnim.setAttribute('aria-checked', String(config.anim));
    rangeEstrelas.value = String(config.stars);
    rangeValor.textContent = String(config.stars);
  }
  applyConfig();

  switchAnim.addEventListener('click', function () {
    config.anim = !config.anim;
    save('cosmic-config-v2', config);
    applyConfig();
    toast(config.anim ? 'Animações ligadas.' : 'Animações desligadas.');
  });
  rangeEstrelas.addEventListener('input', function () {
    config.stars = Number(rangeEstrelas.value);
    save('cosmic-config-v2', config);
    applyConfig();
  });
  $('#btn-padrao').addEventListener('click', function () {
    config = { anim: true, stars: 55 };
    save('cosmic-config-v2', config);
    applyConfig();
    toast('Voltou ao padrão.');
  });

  /* pausa o céu com a aba oculta */
  document.addEventListener('visibilitychange', function () {
    document.documentElement.classList.toggle('sky-paused', document.hidden);
  });

  /* ---------- brilho no cromo: 1 passagem na entrada + no hover ---------- */
  var shine = $('.cl-shine');
  function runShine() {
    if (!config.anim || !shine || !art.live) return;
    shine.style.webkitMaskImage = 'url("' + art.live + '")';
    shine.style.maskImage = 'url("' + art.live + '")';
    shine.classList.remove('run');
    void shine.offsetWidth;
    shine.classList.add('run');
  }
  if (config.anim) setTimeout(runShine, 850);
  var eclipse = $('.eclipse');
  if (eclipse) eclipse.addEventListener('mouseenter', runShine);

  /* ---------- toast ---------- */
  var toastEl = $('#toast');
  var toastTimer = null;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, 3400);
  }

  /* ---------- navegação entre views ---------- */
  var VIEWS = ['inicio', 'apps', 'amigos', 'guardados'];
  var currentView = 'inicio';
  function showView(name, focusTitle) {
    if (VIEWS.indexOf(name) === -1) name = 'inicio';
    currentView = name;
    VIEWS.forEach(function (v) { $('#view-' + v).hidden = v !== name; });
    $$('[data-nav]').forEach(function (el) {
      if (el.getAttribute('data-nav') === name) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
    if (focusTitle) {
      var title = $('#view-' + name + ' .page-title');
      if (title) title.focus({ preventScroll: true });
    }
  }
  $$('[data-nav]').forEach(function (el) {
    el.addEventListener('click', function (ev) {
      ev.preventDefault();
      showView(el.getAttribute('data-nav'), false);
    });
  });
  $('#btn-busca').addEventListener('click', function () {
    showView('apps', false);
    $('#busca').focus();
  });

  /* ---------- guardados ---------- */
  var guardados = store('cosmic-guardados', []);
  if (!Array.isArray(guardados)) guardados = [];
  guardados = guardados.filter(function (id) { return APPS[id]; });

  function starSvg() {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M11.5 2.3a.5.5 0 0 1 .9 0l2.4 5.5 6 .6a.5.5 0 0 1 .3.9l-4.5 4 1.3 5.9a.5.5 0 0 1-.8.5L12 16.6l-5.1 3.1a.5.5 0 0 1-.8-.5l1.3-5.9-4.5-4a.5.5 0 0 1 .3-.9l6-.6Z');
    svg.appendChild(path);
    return svg;
  }

  function micSvg() {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    ['M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z',
     'M19 10v2a7 7 0 0 1-14 0v-2', 'M12 19v3'].forEach(function (d) {
      var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    });
    return svg;
  }

  function openApp(id) {
    if (id === 'live') { location.href = 'cosmic-live/'; return; }
    toast(APPS[id].name + ' — em breve. Ainda está em construção.');
  }

  function renderGuardados() {
    $$('[data-bookmark]').forEach(function (btn) {
      var id = btn.getAttribute('data-bookmark');
      var on = guardados.indexOf(id) !== -1;
      btn.setAttribute('aria-pressed', String(on));
      btn.setAttribute('aria-label', (on ? 'Tirar ' : 'Guardar ') + APPS[id].name + (on ? ' dos guardados' : ''));
      btn.title = on ? 'Guardado' : 'Guardar';
    });
    $$('[data-count-badge]').forEach(function (badge) {
      badge.textContent = String(guardados.length);
      badge.hidden = guardados.length === 0;
    });
    $$('[data-saved-count]').forEach(function (el) { el.textContent = String(guardados.length); });
    $$('[data-saved-count-word]').forEach(function (el) {
      el.textContent = guardados.length === 1 ? 'app guardado' : 'apps guardados';
    });

    /* faixa da página inicial */
    var chips = $('#saved-chips');
    chips.textContent = '';
    var label = document.createElement('span');
    label.className = 'chips-label';
    label.textContent = 'Guardados:';
    chips.appendChild(label);
    if (!guardados.length) {
      var none = document.createElement('span');
      none.className = 'chips-label';
      none.textContent = 'nenhum ainda — toque no marcador de um app';
      chips.appendChild(none);
    }
    guardados.slice(0, 3).forEach(function (id) {
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'saved-chip';
      chip.appendChild(starSvg());
      chip.appendChild(document.createTextNode(APPS[id].name));
      chip.addEventListener('click', function () { openApp(id); });
      chips.appendChild(chip);
    });

    /* view Guardados */
    var list = $('#saved-list');
    list.textContent = '';
    $('#saved-empty').hidden = guardados.length > 0;
    guardados.forEach(function (id) {
      var li = document.createElement('li');
      li.className = 'saved-row';
      var thumb = document.createElement('span');
      thumb.className = 'saved-thumb' + (id === 'live' ? ' saved-thumb-logo' : ' saved-thumb-mic');
      if (APPS[id].art && art[APPS[id].art]) {
        var img = document.createElement('img');
        img.alt = '';
        img.src = art[APPS[id].art];
        thumb.appendChild(img);
      } else {
        thumb.appendChild(micSvg());
      }
      var info = document.createElement('div');
      info.className = 'saved-info';
      var name = document.createElement('p');
      name.className = 'saved-name';
      name.textContent = APPS[id].name;
      var state = document.createElement('p');
      state.className = 'saved-state';
      state.textContent = APPS[id].state;
      info.appendChild(name);
      info.appendChild(state);
      var open = document.createElement('button');
      open.type = 'button';
      open.className = 'btn btn-ghost btn-small';
      open.textContent = id === 'live' ? 'Abrir' : 'Conhecer';
      open.setAttribute('aria-label', (id === 'live' ? 'Abrir o ' : 'Conhecer o ') + APPS[id].name);
      open.addEventListener('click', function () { openApp(id); });
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'icon-btn icon-btn-sm bookmark';
      remove.setAttribute('aria-pressed', 'true');
      remove.setAttribute('aria-label', 'Tirar ' + APPS[id].name + ' dos guardados');
      remove.title = 'Guardado';
      var bsvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      bsvg.setAttribute('viewBox', '0 0 24 24');
      bsvg.setAttribute('aria-hidden', 'true');
      var bpath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      bpath.setAttribute('d', 'm19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2Z');
      bsvg.appendChild(bpath);
      remove.appendChild(bsvg);
      remove.addEventListener('click', function () { toggleGuardado(id); });
      li.appendChild(thumb);
      li.appendChild(info);
      li.appendChild(open);
      li.appendChild(remove);
      list.appendChild(li);
    });
  }

  function toggleGuardado(id) {
    var i = guardados.indexOf(id);
    if (i === -1) {
      guardados.push(id);
      toast(APPS[id].name + ' guardado.');
    } else {
      guardados.splice(i, 1);
      toast(APPS[id].name + ' saiu dos guardados.');
    }
    save('cosmic-guardados', guardados);
    renderGuardados();
  }
  $$('[data-bookmark]').forEach(function (btn) {
    btn.addEventListener('click', function () { toggleGuardado(btn.getAttribute('data-bookmark')); });
  });
  $('#btn-limpar-guardados').addEventListener('click', function () {
    if (!guardados.length) { toast('Nenhum app guardado pra limpar.'); return; }
    guardados = [];
    save('cosmic-guardados', guardados);
    renderGuardados();
    toast('Guardados limpos.');
  });
  renderGuardados();

  /* ---------- entrar com código ou link (mesmo formato do Cosmic Live) ---------- */
  function extractHandle(input) {
    var s = String(input || '').trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) {
      try {
        var u = new URL(s);
        var fromQuery = (u.searchParams.get('room') || '').trim();
        if (fromQuery) return fromQuery.slice(0, 80);
        var parts = u.pathname.split('/').filter(Boolean).map(function (p) {
          try { return decodeURIComponent(p); } catch (e) { return p; }
        });
        var i = parts.lastIndexOf('watch');
        if (i >= 0 && parts[i + 1]) return parts[i + 1].slice(0, 80);
        return '';
      } catch (e) { return ''; }
    }
    var m = s.match(/[?&]room=([^&#]+)/i);
    if (m) {
      try { return decodeURIComponent(m[1]).slice(0, 80); } catch (e) { return m[1].slice(0, 80); }
    }
    m = s.match(/\/watch\/([^/?#]+)/i);
    if (m) {
      try { return decodeURIComponent(m[1]).slice(0, 80); } catch (e) { return m[1].slice(0, 80); }
    }
    s = s.split(/[?#]/)[0].replace(/^\/+|\/+$/g, '');
    if (/^watch\.html?$/i.test(s)) return '';
    return s.slice(0, 80);
  }
  $('#join-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var handle = extractHandle($('#join-input').value);
    if (!handle) {
      toast('Cole o código ou o link da sala.');
      $('#join-input').focus();
      return;
    }
    location.href = 'cosmic-live/watch.html?room=' + encodeURIComponent(handle);
  });

  /* ---------- em breve honesto ---------- */
  $$('[data-soon-btn]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      toast(btn.getAttribute('data-soon-btn') + ' — em breve. Ainda está em construção.');
    });
  });

  /* ---------- amigos: copiar link ---------- */
  $('#btn-copiar-link').addEventListener('click', function () {
    var url = location.href.split('#')[0];
    function fallback() { toast('Link do site: ' + url); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function () { toast('Link copiado!'); }, fallback);
    } else fallback();
  });

  /* ---------- busca + filtro de apps ---------- */
  var busca = $('#busca');
  var filtro = 'todos';
  var statusTimer = null;
  function normalize(s) {
    return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  }
  function applyFilter() {
    var terms = normalize(busca.value).split(/\s+/).filter(Boolean);
    var visible = 0;
    $$('#cards .card').forEach(function (card) {
      var soon = card.hasAttribute('data-soon');
      var okFilter = filtro === 'todos' || (filtro === 'breve' ? soon : !soon);
      var words = normalize(card.getAttribute('data-name')).split(/\s+/);
      var okSearch = terms.every(function (term) {
        return words.some(function (w) { return w.indexOf(term) === 0; });
      });
      var show = okFilter && okSearch;
      card.hidden = !show;
      if (show) visible++;
    });
    $('#apps-empty').hidden = visible > 0;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(function () {
      $('#busca-status').textContent = visible === 0
        ? 'Nada encontrado. Tente outro nome.'
        : visible + (visible === 1 ? ' app encontrado.' : ' apps encontrados.');
    }, 400);
  }
  busca.addEventListener('input', applyFilter);
  $$('.tabs [data-filter]').forEach(function (tab) {
    tab.addEventListener('click', function () {
      filtro = tab.getAttribute('data-filter');
      $$('.tabs [data-filter]').forEach(function (t) {
        t.setAttribute('aria-selected', String(t === tab));
      });
      applyFilter();
    });
  });
  $('#btn-limpar-busca').addEventListener('click', function () {
    busca.value = '';
    filtro = 'todos';
    $$('.tabs [data-filter]').forEach(function (t) {
      t.setAttribute('aria-selected', String(t.getAttribute('data-filter') === 'todos'));
    });
    applyFilter();
    busca.focus();
  });

  /* ---------- modal configurações / ajuda ---------- */
  var modal = $('#modal');
  function openModal(tab) {
    selectTab(tab);
    if (typeof modal.showModal === 'function') {
      if (!modal.open) modal.showModal();
    } else {
      modal.setAttribute('open', '');
    }
  }
  function selectTab(tab) {
    var isConfig = tab === 'config';
    $('#tab-config').setAttribute('aria-selected', String(isConfig));
    $('#tab-ajuda').setAttribute('aria-selected', String(!isConfig));
    $('#pane-config').hidden = !isConfig;
    $('#pane-ajuda').hidden = isConfig;
  }
  $('#tab-config').addEventListener('click', function () { selectTab('config'); });
  $('#tab-ajuda').addEventListener('click', function () { selectTab('ajuda'); });
  $('#btn-config').addEventListener('click', function () { openModal('config'); });
  $('#btn-config-mobile').addEventListener('click', function () { openModal('config'); });
  $('#btn-ajuda').addEventListener('click', function () { openModal('ajuda'); });
  $('#btn-mic').addEventListener('click', function () {
    openModal('ajuda');
    var faq = $('#faq-mic');
    if (faq) faq.open = true;
  });
  $('#btn-fechar-modal').addEventListener('click', function () { modal.close(); });
  modal.addEventListener('click', function (ev) {
    var r = modal.getBoundingClientRect();
    if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) modal.close();
  });

})();
