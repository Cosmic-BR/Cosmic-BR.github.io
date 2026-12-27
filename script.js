// Cosmic Code — busca e filtros da homepage, sem biblioteca.
const covers=[...document.querySelectorAll('.cover')];
const busca=document.getElementById('busca');
const vazio=document.getElementById('vazio');
const live=document.getElementById('live');
const showcase=document.getElementById('showcase');
const rowtitle=document.getElementById('rowtitle');
const toast=document.getElementById('toast');
let filtro='inicio',toastTimer=0;
const norm=s=>(s||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase();
function aplicar(){
  const termo=norm(busca.value).trim();
  let visiveis=0;
  for(const c of covers){
    const okCat=filtro==='inicio'||(filtro==='apps'&&c.dataset.cat==='apps')||(filtro==='guardados'&&c.dataset.guardado==='1');
    const palavras=norm(c.dataset.nome+' '+c.textContent).split(/[^a-z0-9]+/);
    const okTermo=!termo||termo.split(/\s+/).every(t=>palavras.some(p=>p.startsWith(t)));
    c.hidden=!(okCat&&okTermo);
    if(!c.hidden)visiveis++;
  }
  // destaque só aparece sem busca ou quando a busca é do Cosmic Live
  showcase.style.display=(!termo||'cosmic live tela ao vivo sala'.includes(termo)||termo.split(' ').some(t=>t&&'cosmic live'.includes(t)))?'':'none';
  vazio.hidden=visiveis>0;
  live.textContent=visiveis+' app(s) visível(is)';
  rowtitle.textContent=filtro==='guardados'?'Guardados':filtro==='apps'?'Apps':'Meus apps';
}
function mostrarToast(msg){
  toast.textContent=msg;toast.hidden=false;
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>{toast.hidden=true},3200);
}
busca.addEventListener('input',aplicar);
for(const b of document.querySelectorAll('[data-nav]')){
  b.addEventListener('click',()=>{
    const id=b.dataset.nav;
    if(id==='amigos')return mostrarToast('Amigos: em breve. Por enquanto, chama a galera pelo Cosmic Live.');
    if(id==='config')return mostrarToast('Configurações: em breve.');
    if(id==='ajuda')return mostrarToast('Ajuda: abre o Cosmic Live, cria uma sala e manda o código pros amigos.');
    filtro=id;
    for(const x of document.querySelectorAll('[data-nav]')){
      const on=x.dataset.nav===id;
      x.classList.toggle('on',on);x.setAttribute('aria-pressed',on?'true':'false');
    }
    aplicar();
    document.getElementById('row').scrollIntoView({behavior:'smooth',block:'nearest'});
  });
}
for(const b of document.querySelectorAll('[data-soon]'))
  b.addEventListener('click',()=>mostrarToast(b.dataset.soon+': em breve.'));
document.getElementById('vertudo').addEventListener('click',()=>{
  filtro='inicio';busca.value='';
  for(const x of document.querySelectorAll('[data-nav]')){
    const on=x.dataset.nav==='inicio';
    x.classList.toggle('on',on);x.setAttribute('aria-pressed',on?'true':'false');
  }
  aplicar();
});
aplicar();
