/* App de separação — código principal (antes ficava dentro do index.html; saiu na Etapa 4 da segurança para a CSP proibir script embutido). */
/* ===================== Estado ===================== */
const S = {
  pedidos: new Map(),   // id -> pedido
  depara: new Map(),    // ean Be Honest -> produto Lelê
  lib: new Map(),       // id -> liberação
  fardos: new Map(),    // ean Be Honest -> {tam} cadastrado pelo gerente
  hist: new Map(),      // id -> resumo do pedido (relatório do gerente)
  cfg: {nFardo: 2, descPadrao: 12, precos: {}, descLoja: {}},     // configurações do gerente
  view: 'inicio', cur: null, filtro: 'pend',
  db: null, user: null, admin: true, mode: 'local', loaded: false
};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const normEan = e => String(e ?? '').trim().replace(/^0+/, '');

/* ===================== Botões (Etapa 4 da segurança) =====================
   Nada de JavaScript dentro do HTML (onclick="..."): dentro do onclick o esc() não protege, porque o navegador
   transforma &#39; de volta em aspas antes de rodar. Cada botão diz só o NOME da ação (data-on) e os valores
   (data-a, data-b) como texto puro; quem roda é sempre o código abaixo. Assim a política de segurança (CSP)
   pode proibir qualquer script embutido na página.
   Ações "BX.apagar" etc. chamam o método do módulo (só os módulos da lista). */
const ON = {};
const MODULOS = ['BX', 'HZ', 'CT', 'VD', 'NT', 'FIN', 'EQ', 'CX'];
function acaoDe(nome){
  if (Object.prototype.hasOwnProperty.call(ON, nome)) return ON[nome];
  const [m, f] = String(nome).split('.');
  if (MODULOS.includes(m) && window[m] && f && Object.prototype.hasOwnProperty.call(window[m], f) && typeof window[m][f] === 'function') return window[m][f].bind(window[m]);
  return null;
}
document.addEventListener('click', ev => {
  const el = ev.target.closest && ev.target.closest('[data-on]'); if (!el || el.disabled) return;
  if (el.tagName === 'A') ev.preventDefault();
  const f = acaoDe(el.dataset.on); if (!f){ console.warn('ação desconhecida', el.dataset.on); return; }
  ev.stopPropagation();
  f(el.dataset.a, el.dataset.b, el, ev);
});
document.addEventListener('change', ev => {
  const el = ev.target.closest && ev.target.closest('[data-onchange]'); if (!el) return;
  const f = acaoDe(el.dataset.onchange); if (f) f(el.dataset.a, el.dataset.b, el, ev);
});
// Imagem que não carregou: data-erro="outra.png" troca a imagem; data-erro="" tira a imagem.
document.addEventListener('error', ev => {
  const el = ev.target; if (!el || el.tagName !== 'IMG' || !el.hasAttribute('data-erro')) return;
  const alt = el.getAttribute('data-erro'); el.removeAttribute('data-erro');
  if (alt) el.src = alt; else el.remove();
}, true);
const pedAtual = () => S.pedidos.get(S.cur);
const itemDe = k => { const p = pedAtual(); return p && p.itens.find(x => x.k === k); };
Object.assign(ON, {
  nada: () => {},
  fechar: () => closeModal(),
  clicar: id => { const el = document.getElementById(id); if (el) el.click(); },
  go: (v, c) => go(v, c || null),
  camera: () => abrirCamera(),
  fecharCamera: () => fecharCamera(),
  copiarDe: id => { const el = document.getElementById(id); if (el) copiar(el.value); },
  filtro: k => { if (['pend', 'div', 'ok', 'todos'].includes(k)){ S.filtro = k; render(); } },
  editarDesconto: loja => editarDesconto(loja),
  mostrarForaTabela: () => mostrarForaTabela(),
  editarN: () => editarN(),
  encerrarDia: d => encerrarDia(d),
  editarFardo: k => editarFardo(k),
  editarPreco: k => editarPreco(k),
  editarEanLele: k => editarEanLele(k),
  editQtd: k => editQtd(k),
  sepMenos: k => { const it = itemDe(k); if (it) setSep(pedAtual(), k, it.sep - 1, !!it.falta); },
  sepMais: k => { const it = itemDe(k); if (it) setSep(pedAtual(), k, it.sep + 1, !!it.falta); },
  sepCompletar: k => { const it = itemDe(k); if (it) setSep(pedAtual(), k, it.qtd); },
  sepFalta: k => { const it = itemDe(k); if (it) setSep(pedAtual(), k, it.sep, true); },
  escolherMarca: (k, ean) => escolherMarca(k, ean),
  pegarFardo: k => pegarFardo(k),
  acrescentar: k => acrescentar(k),
  limparItem: k => limparItem(k),
  finalizar: () => finalizar(pedAtual()),
  excluir: () => excluir(pedAtual()),
  liberar: () => liberar(pedAtual()),
  desfazerLib: () => desfazerLib(pedAtual()),
  trocaFmt: (fmt, _b, el) => trocaFmt(fmt, el),
  baixar: () => baixar(),
});

/* Pedido lido do banco: cada campo vira o tipo certo antes de ir para a tela
   (um número "envenenado" com HTML no lugar da quantidade vira 0). */
const nOk = v => { const n = Number(v); return isFinite(n) ? n : 0; };
const tOk = v => v == null ? '' : String(v);
function limparPedido(p){
  p = p || {};
  const q = {...p};
  // só converte os campos que já existem (criar campo novo faria a regra do banco recusar a gravação do separador)
  for (const c of ['id', 'picklist', 'loja', 'aba', 'codPdv', 'criadoEm', 'importadoEm', 'inicioEm', 'finalizadoEm', 'status', 'criadoPor']) if (c in q) q[c] = tOk(q[c]);
  return {...q, loja: tOk(q.loja), picklist: tOk(q.picklist), id: tOk(q.id),
    itens: (Array.isArray(p.itens) ? p.itens : []).map(it => {
      it = it || {}; const l = {};
      if (it.lidos && typeof it.lidos === 'object') for (const [k, v] of Object.entries(it.lidos)) l[k] = nOk(v);
      return {...it, k: tOk(it.k), ean: tOk(it.ean), desc: tOk(it.desc), cat: tOk(it.cat || 'OUTROS'), qtd: nOk(it.qtd), sep: nOk(it.sep),
        extra: nOk(it.extra), falta: !!it.falta, marca: tOk(it.marca), lidos: l};
    })};
}
// Histórico do relatório: mesmos cuidados (números viram número, texto vira texto).
function limparHist(h){
  h = h || {}; const v = h.valor || null;
  const dur = h.durMin === null || h.durMin === undefined ? null : nOk(h.durMin);
  return {...h, id: tOk(h.id), loja: tOk(h.loja), picklist: tOk(h.picklist), data: tOk(h.data), durMin: dur,
    itens: nOk(h.itens), pedidoU: nOk(h.pedidoU), sepU: nOk(h.sepU), extraU: nOk(h.extraU),
    valor: v ? {bruto: nOk(v.bruto), pct: nOk(v.pct), desc: nOk(v.desc), liq: nOk(v.liq), semPreco: nOk(v.semPreco)} : null,
    faltas: (Array.isArray(h.faltas) ? h.faltas : []).map(f => ({ean: tOk(f && f.ean), desc: tOk(f && f.desc), qtd: nOk(f && f.qtd), falta: nOk(f && f.falta)})),
    extras: (Array.isArray(h.extras) ? h.extras : []).map(x => ({ean: tOk(x && x.ean), desc: tOk(x && x.desc), extra: nOk(x && x.extra)}))};
}

/* ===================== Armazenamento ===================== */
function lsGet(k, d){ try{ return JSON.parse(localStorage.getItem(k)) ?? d }catch(e){ return d } }
function lsSet(k, v){ try{ localStorage.setItem(k, JSON.stringify(v)) }catch(e){} }

function loadLocal(){
  S.pedidos = new Map(Object.entries(lsGet('sep_pedidos', {})).map(([k, p]) => [k, limparPedido(p)]));
  S.lib = new Map(Object.entries(lsGet('sep_lib', {})));
  S.depara = new Map(Object.entries(lsGet('sep_depara', {})));
  S.fardos = new Map(Object.entries(lsGet('sep_fardos', {})));
  S.hist = new Map(Object.entries(lsGet('sep_hist', {})).map(([k, h]) => [k, limparHist(h)]));
  S.cfg = Object.assign({nFardo: 2, descPadrao: 12, precos: {}, descLoja: {}}, lsGet('sep_cfg', {}));
}
function saveLocal(){
  lsSet('sep_pedidos', Object.fromEntries(S.pedidos));
  lsSet('sep_lib', Object.fromEntries(S.lib));
  lsSet('sep_fardos', Object.fromEntries(S.fardos));
  lsSet('sep_hist', Object.fromEntries(S.hist));
  lsSet('sep_cfg', S.cfg);
}

// uma gravação por documento de cada vez, agrupando toques rápidos
const writeQ = {};
function persistPedido(p){
  if (S.mode !== 'db'){ saveLocal(); return; }
  const q = writeQ[p.id] ||= {timer:null, busy:false, again:false};
  clearTimeout(q.timer);
  q.timer = setTimeout(() => flush(p.id), 450);
}
async function flush(id){
  const q = writeQ[id]; if (!q) return;
  if (q.busy){ q.again = true; return; }
  const p = S.pedidos.get(id); if (!p) return;
  q.busy = true;
  try { await fsDoc('pedidos', id).set(JSON.parse(JSON.stringify(p))); }
  catch(e){ toast('Não consegui salvar: ' + (e.code||e.message), 'err'); }
  q.busy = false;
  if (q.again){ q.again = false; flush(id); }
}


const CFG = window.APP_CONFIG || {firebase:{}, gerentes:[]};
// Etapa 6 (cliente fora do código): textos e partes do app de cada cliente vêm do config.js da pasta do cliente.
//   textos.loja = nome curto da loja ("Lelê") · textos.cliente = quem compra pela separação ("Be Honest") · textos.erp = sistema da loja ("Avanço")
//   modulos.<nome> = false desliga a parte (separacao, financeiro, baixas, horti, notas, contagem, validade, caixa)
const TX = Object.assign({loja: CFG.nomeLoja || 'loja', cliente: 'cliente', erp: 'sistema'}, CFG.textos || {});
const modOn = m => !(CFG.modulos && CFG.modulos[m] === false);
// App Check: o Firebase só atende pedidos que vêm deste site (bloqueia scripts de fora).
// Chave e tipo ficam no config.js (appCheck). Se não carregar, o app segue funcionando:
// enquanto o App Check não estiver em "Aplicar" no Firebase, ele só mede.
async function ligarAppCheck(){
  const ac = CFG.appCheck;
  if (!ac || !ac.chave) return;
  try{
    await loadScript(FB + 'firebase-app-check-compat.js');
    // no computador de teste (localhost) usa o modo de depuração: o token aparece no console e é cadastrado no Firebase > App Check
    if (location.hostname === 'localhost') self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
    const Prov = ac.tipo === 'v3' ? firebase.appCheck.ReCaptchaV3Provider : firebase.appCheck.ReCaptchaEnterpriseProvider;
    firebase.appCheck().activate(new Prov(ac.chave), true);
  }catch(e){ console.warn('App Check não ligou:', e); }
}
function loadScript(src){ return new Promise((ok, err) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => err(new Error('falha ao carregar ' + src)); document.head.appendChild(s); }); }
const FB = 'https://www.gstatic.com/firebasejs/10.12.2/';

async function initStore(){
  $('#title').textContent = 'Separação';
  if (!CFG.firebase || !CFG.firebase.apiKey){
    S.mode = 'local'; S.admin = true; loadLocal(); S.loaded = true;
    $('#modeBadge').textContent = 'Modo local';
    render(); return;
  }
  try{
    await loadScript(FB + 'firebase-app-compat.js');
    await Promise.all([loadScript(FB + 'firebase-auth-compat.js'), loadScript(FB + 'firebase-firestore-compat.js')]);
    // Teste no computador com o emulador do Firebase: http://127.0.0.1:5000/?emu=1 (não toca no banco de verdade)
    S.emu = ['localhost', '127.0.0.1'].includes(location.hostname) && /[?&]emu=1/.test(location.search);
    firebase.initializeApp(S.emu ? {...CFG.firebase, projectId: 'demo-separacao'} : CFG.firebase);
    if (!S.emu) await ligarAppCheck();
    S.auth = firebase.auth();
    S.db = firebase.firestore();
    if (S.emu){ S.auth.useEmulator('http://127.0.0.1:9099'); S.db.useEmulator('127.0.0.1', 8080); }
    try{ await S.db.enablePersistence({synchronizeTabs:true}); }catch(e){}
    // App escondido (tela apagada, minimizado, outra aba) por 2 minutos: desliga a conexão com o banco.
    // Celular em segundo plano reconecta toda hora e relê os dados; isso gastava a cota a noite inteira.
    // Ao voltar para a tela religa sozinho (o que foi gravado nesse meio tempo sobe na hora).
    let pausaT = null;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden){ clearTimeout(pausaT); pausaT = setTimeout(() => { S.offPausa = true; S.db.disableNetwork().catch(() => {}); }, 120000); }
      else { clearTimeout(pausaT); if (S.offPausa){ S.offPausa = false; S.db.enableNetwork().catch(() => {}); } }
    });
    S.mode = 'db';
  }catch(e){
    toast('Sem internet para conectar ao servidor. Abrindo em modo local.', 'warn');
    S.mode = 'local'; S.admin = true; loadLocal(); S.loaded = true; $('#modeBadge').textContent = 'Modo local'; render(); return;
  }
  let subs = [];
  S.auth.onAuthStateChanged(async u => {
    subs.forEach(f => f()); subs = [];
    if (!u){
      S.uid = null; S.role = ''; S.admin = false;
      // Etapa 1 da segurança: cada funcionário entra com usuário e senha (equipe.js).
      // Só durante a troca (config.js > transicao.anonimo = true) quem não entrou continua anônimo, como antes.
      if (CFG.transicao && CFG.transicao.anonimo){ try{ await S.auth.signInAnonymously(); }catch(e){ toast('Não consegui entrar no servidor: ' + e.message, 'err'); } }
      else { $('#modeBadge').textContent = 'Entrar'; if (window.EQ) EQ.mostrarLogin(); }
      return;
    }
    // Troca terminada: celular que ainda estava anônimo sai e cai na tela "Entrar".
    if (u.isAnonymous && !(CFG.transicao && CFG.transicao.anonimo)){ await S.auth.signOut(); return; }
    // Trocou de conta com o app aberto: recarrega para cada tela abrir só o que a conta nova pode ver.
    if (S.uidAnterior && S.uidAnterior !== u.uid){ location.reload(); return; }
    S.uidAnterior = u.uid;
    S.funcaoOk = false; S.admin = false;   // até ler a função no servidor, ninguém é gerente
    S.uid = u.uid;
    // Função vem do servidor (custom claims gravadas pela Cloud Function): gerente, separador, recebimento ou caixa.
    let claims = {};
    try{ claims = (await u.getIdTokenResult()).claims || {}; }catch(e){}
    S.role = claims.loja === (CFG.loja || '') ? (claims.role || '') : '';
    S.nome = u.displayName || '';
    // Gerente: função "gerente" (novo) ou, durante a troca, e-mail da lista (antigo).
    const gerenteAntigo = !u.isAnonymous && (CFG.gerentes || []).map(x=>x.toLowerCase()).includes((u.email||'').toLowerCase());
    S.admin = S.role === 'gerente' || (!S.role && gerenteAntigo);
    S.funcaoOk = true;
    // A regra do Firebase só reconhece o gerente antigo com o e-mail CONFIRMADO (sem isso, alguém de fora poderia criar uma conta com o e-mail do gerente).
    S.emailOk = !!u.emailVerified || S.role === 'gerente';
    const nomeRole = {gerente: 'Gerente', separador: 'Separador', recebimento: 'Recebimento', caixa: 'Caixa'}[S.role];
    $('#modeBadge').textContent = S.admin ? (S.emailOk ? 'Gerente ✓' : 'Gerente · confirmar e-mail') : nomeRole ? nomeRole + ' · ' + (S.nome.split(' ')[0] || '') : 'Separador · entrar';
    if (S.admin && !S.emailOk) toast('Confirme o seu e-mail de gerente: toque em "Gerente · confirmar e-mail" no topo.', 'warn');
    if (window.EQ) EQ.aoEntrar(u, claims);
    // Pedidos, liberações, de-para e fardos só são baixados quando a separação é usada (ou pelo gerente):
    // quem abre só Contagem, Validade, Perda ou Hortifruti não lê a tabela de-para inteira (economiza a cota do Firebase).
    S.sepOn = false;
    S.ligarSep = () => {
      if (S.sepOn || !S.db) return; S.sepOn = true;
      const timer = setTimeout(() => { if(!S.loaded) toast('Ainda não consegui carregar os pedidos. Verifique a internet.', 'warn'); }, 10000);
      // Separador só recebe os pedidos dos últimos 10 dias; o gerente recebe todos (relatório e acumulado do mês).
      const qPed = S.admin ? S.db.collection('pedidos') : S.db.collection('pedidos').where('criadoEm', '>=', new Date(Date.now() - 10 * 864e5).toISOString());
      subs.push(qPed.onSnapshot({includeMetadataChanges:false}, snap => {
        S.pedidos = new Map(snap.docs.map(d => [d.id, limparPedido(d.data())]));
        S.loaded = true; clearTimeout(timer); render();
      }, e => toast('Erro ao ler pedidos: ' + e.message, 'err')));
      subs.push(S.db.collection('liberacoes').onSnapshot(snap => {
        S.lib = new Map(snap.docs.map(d => [d.id, d.data()])); render();
      }, () => {}));
      // Tabela de-para: fica guardada no aparelho. Só baixa de novo quando o gerente muda algo (config/deparaVer).
      subs.push(S.db.collection('config').doc('deparaVer').onSnapshot(async d => {
        const ver = d.exists ? String(d.data().em || '0') : '0';
        if (lsGet('sep_dpVer', null) === ver){ const g = lsGet('sep_depara', null); if (g && Object.keys(g).length){ if (!S.depara.size){ S.depara = new Map(Object.entries(g)); render(); } return; } }
        try{
          const snap = await S.db.collection('depara2').get();
          S.depara = new Map(snap.docs.map(x => [x.id, x.data()]));
          lsSet('sep_depara', Object.fromEntries(S.depara)); lsSet('sep_dpVer', ver); render();
        }catch(e){ console.warn('depara', e); }
      }, () => {}));
      subs.push(S.db.collection('config').doc('marcasExtra').onSnapshot(d => {
        const m = d.exists && d.data().marcas; MARCAS_EXTRA = (m && typeof m === 'object') ? m : {}; render();
      }, () => {}));
      subs.push(S.db.collection('fardos').onSnapshot(snap => {
        S.fardos = new Map(snap.docs.map(d => [d.id, d.data()])); render();
      }, () => {}));
    };
    if (S.admin || ['inicio','pedido','lote','relatorio'].includes(S.view) && !['#contagem','#validade','#baixas','#horti','#notas'].includes(location.hash)) S.ligarSep();
    // Etapa 3: config/geral tem preços e descontos da Be Honest = só gerente.
    // A equipe lê config/separacao, que só tem o que a separação precisa (nFardo).
    subs.push(S.db.collection('config').doc(S.admin ? 'geral' : 'separacao').onSnapshot(d => {
      S.cfg = Object.assign({nFardo: 2, descPadrao: 12, precos: {}, descLoja: {}}, d.exists ? d.data() : {}); S.cfg.nFardo = nOk(S.cfg.nFardo); S.cfg.descPadrao = nOk(S.cfg.descPadrao); render();
      // gerente mantém config/separacao igual ao config/geral
      if (S.admin && d.exists && d.data().nFardo !== undefined && S.cfgSep !== d.data().nFardo){ S.cfgSep = d.data().nFardo; fsDoc('config', 'separacao').set({nFardo: d.data().nFardo}).catch(() => {}); }
    }, () => {}));
    if (S.admin) subs.push(S.db.collection('historico').onSnapshot(snap => {
      S.hist = new Map(snap.docs.map(d => [d.id, limparHist(d.data())])); render();
    }, () => {}));
    render();
  });
}
const fsDoc = (col, id) => S.db.collection(col).doc(id);
// Avisa os aparelhos que a tabela de-para mudou (eles baixam de novo uma vez só)
const marcarDepara = () => S.db.collection('config').doc('deparaVer').set({em: new Date().toISOString()}).catch(e => console.warn('deparaVer', e));

$('#modeBadge').onclick = () => {
  if (S.mode !== 'db'){ modal(`<b>Modo local</b><p class="mut">Os pedidos ficam salvos só neste aparelho. Para sincronizar entre celulares e liberar com senha de gerente, preencha o Firebase no arquivo config.js (veja o LEIA-ME).</p><div class="row" style="justify-content:flex-end"><button data-on="fechar">OK</button></div>`); return; }
  const u = S.auth.currentUser;
  if (u && !u.isAnonymous && !u.emailVerified){
    modal(`<b>Confirmar o e-mail do gerente</b><p class="mut">Conectado como ${esc(u.email)}. Por segurança, o banco só aceita o gerente com o e-mail confirmado.</p>
      <p class="mut">1. Toque em "Enviar e-mail". 2. Abra o e-mail do Firebase e clique no link. 3. Volte aqui e toque em "Já confirmei".</p>
      <div class="row" style="margin-top:12px;justify-content:flex-end;flex-wrap:wrap"><button id="vSair">Sair</button><button id="vEnv">Enviar e-mail</button><button class="pri" id="vOk">Já confirmei</button></div>`);
    $('#vSair').onclick = async () => { closeModal(); await S.auth.signOut(); };
    $('#vEnv').onclick = async () => { try{ await u.sendEmailVerification(); toast('E-mail enviado para ' + u.email + '. Veja também o spam.', 'ok'); }catch(e){ toast('Não enviei: ' + (e.code || e.message), 'err'); } };
    $('#vOk').onclick = async () => {
      try{ await u.reload(); }catch(e){}
      if (!S.auth.currentUser.emailVerified){ toast('Ainda não aparece confirmado. Clique no link do e-mail e tente de novo.', 'err'); return; }
      await S.auth.currentUser.getIdToken(true); closeModal(); toast('E-mail confirmado.', 'ok'); setTimeout(() => location.reload(), 800);
    };
    return;
  }
  if (u && !u.isAnonymous){
    const quem = S.role && S.role !== 'gerente' ? (S.nome || 'funcionário') : u.email;
    confirmar('Conectado como ' + quem + '. Sair deste celular?', 'Sair', async () => { await S.auth.signOut(); });
    return;
  }
  modal(`<b>Entrar como gerente</b><p class="mut">Funcionários entram com usuário e senha na tela "Entrar".</p>
    <input id="lgE" type="email" placeholder="e-mail" autocomplete="username" style="width:100%;padding:12px;margin-bottom:8px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink);font-size:16px">
    <input id="lgS" type="password" placeholder="senha" autocomplete="current-password" style="width:100%;padding:12px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink);font-size:16px">
    <div class="row" style="margin-top:12px;justify-content:flex-end"><button data-on="fechar">Cancelar</button><button class="pri" id="lgOk">Entrar</button></div>`);
  $('#lgOk').onclick = async () => {
    try{ await S.auth.signInWithEmailAndPassword($('#lgE').value.trim(), $('#lgS').value); closeModal(); toast('Modo gerente ativado.', 'ok'); }
    catch(e){ toast('E-mail ou senha inválidos.', 'err'); }
  };
};

/* ===================== Regras do pedido ===================== */
function statusItem(it){
  if (it.sep >= it.qtd) return 'ok';
  if (it.falta) return it.sep === 0 ? 'falta' : 'parcial';
  return 'pend';
}
function statusPedido(p){
  if (S.lib.has(p.id)) return 'liberado';
  return p.status === 'aguardando' ? 'aguardando' : 'separando';
}
function resumo(p){
  let pedidoU=0, sepU=0, ok=0, falta=0, parcial=0, pend=0, extraU=0, nExtra=0;
  for (const it of p.itens){
    pedidoU += it.qtd; sepU += Math.min(it.sep, it.qtd);
    if (it.extra > 0){ extraU += it.extra; nExtra++; }
    const s = statusItem(it);
    if (s==='ok') ok++; else if (s==='falta') falta++; else if (s==='parcial') parcial++; else pend++;
  }
  return {pedidoU, sepU, ok, falta, parcial, pend, extraU, nExtra, total: p.itens.length, pct: pedidoU ? Math.round(100*sepU/pedidoU) : 0};
}
const travado = p => statusPedido(p) === 'liberado';

/* ===================== Importação da planilha ===================== */
$('#file').addEventListener('change', ev => { const f = ev.target.files[0]; ev.target.value = ''; if (f) importarArquivo(f); });

async function importarArquivo(f){
  if (!window.XLSX){ toast('Não consegui carregar o leitor de planilhas. Recarregue a página.', 'err'); return; }
  try{
    const wb = XLSX.read(await f.arrayBuffer(), {type:'array', cellDates:true});
    const novos = [];
    for (const nome of wb.SheetNames){
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[nome], {header:1, raw:true, defval:null});
      const p = parseSheet(nome, rows);
      if (p) novos.push(p);
    }
    if (!novos.length){ toast('Não encontrei nenhum pedido nessa planilha.', 'err'); return; }
    const dup = novos.filter(p => S.pedidos.has(p.id));
    const go = async () => {
      for (const p of novos){
        S.pedidos.set(p.id, p);
        if (S.mode === 'db'){
          p.criadoPor = S.uid || '';
          try{ await fsDoc('pedidos', p.id).set(p); }catch(e){ toast('Erro ao salvar '+p.loja+': '+(e.code === 'permission-denied' && S.pedidos.has(p.id) ? 'só o gerente importa de novo um pedido que já existe' : (e.code||e.message)), 'err'); }
        }
      }
      if (S.mode !== 'db') saveLocal();
      toast(novos.length + ' pedido(s) importado(s): ' + novos.map(p=>p.loja).join(', '), 'ok');
      render();
    };
    if (dup.length) confirmar('Já existe(m) ' + dup.length + ' pedido(s) com o mesmo número (' + dup.map(p=>p.loja).join(', ') + '). Substituir e perder o que já foi separado neles?', 'Substituir', go);
    else go();
  }catch(e){ toast('Erro ao ler a planilha: ' + e.message, 'err'); }
}

// Importa a tabela de-para (aba "Tabela app" da planilha ou .json)
$('#fileDp').addEventListener('change', async ev => {
  const f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
  try{
    let rows;
    if (/\.json$/i.test(f.name)) rows = JSON.parse(await f.text());
    else {
      const wb = XLSX.read(await f.arrayBuffer(), {type:'array'});
      const ws = wb.Sheets['Tabela app'] || wb.Sheets[wb.SheetNames[0]];
      rows = XLSX.utils.sheet_to_json(ws, {defval:''}).map(r => ({
        ean_bh:String(r['EAN Be Honest']||'').trim(), desc_bh:r['Descrição Be Honest']||'', cod:String(r['Código Lelê']||'').trim(),
        desc_lele:r['Descrição Lelê']||'', ean_lele:String(r['EAN Lelê']||'').trim(),
        aceita:String(r['EANs aceitos na bipagem']||'').split(/[;, ]+/).filter(Boolean),
        alt: r['Alternativo (código|descrição|EAN)'] ? String(r['Alternativo (código|descrição|EAN)']).split(';').map(s=>{const [cod,desc,ean]=s.split('|'); return {cod,desc,ean};}) : [],
        situacao:r['Situação']||'' }));
    }
    rows = rows.filter(r => r.ean_bh);
    if (!rows.length){ toast('Não encontrei linhas na tabela.', 'err'); return; }
    confirmar('Atualizar a tabela de-para com ' + rows.length + ' produtos?', 'Atualizar', async () => {
      const m = new Map(rows.map(r => [normEan(r.ean_bh), r]));
      if (S.mode === 'db'){
        try{
          const arr=[...m.entries()];
          for (let i=0;i<arr.length;i+=400){ const b=S.db.batch(); arr.slice(i,i+400).forEach(([k,v])=>b.set(S.db.collection('depara2').doc(k), JSON.parse(JSON.stringify(v)))); await b.commit(); }
          marcarDepara(); toast('Tabela atualizada: ' + m.size + ' produtos.', 'ok');
        }catch(e){ toast('Não consegui salvar a tabela: ' + (e.code||e.message) + '. Entre como gerente.', 'err'); }
      } else { S.depara = m; lsSet('sep_depara', Object.fromEntries(m)); toast('Tabela atualizada (só neste aparelho).', 'ok'); render(); }
    });
  }catch(e){ toast('Erro ao ler a tabela: ' + e.message, 'err'); }
});

// Arquivo recebido pelo "Compartilhar" do WhatsApp (o service worker guarda e abre o app com ?shared=1)
async function checarCompartilhado(){
  if (!/[?&]shared=1/.test(location.search)) return;
  history.replaceState(null, '', location.pathname);
  const t0 = Date.now();
  while (!S.loaded && Date.now() - t0 < 15000) await new Promise(r => setTimeout(r, 200));
  for (let i = 0; i < 50 && !window.XLSX; i++) await new Promise(r => setTimeout(r, 200));
  try{
    const c = await caches.open('compartilhado');
    const r = await c.match('arquivo');
    if (!r){ toast('Não encontrei o arquivo compartilhado. Tente de novo.', 'warn'); return; }
    const nome = decodeURIComponent(r.headers.get('x-nome') || 'picklist.xlsx');
    const f = new File([await r.blob()], nome);
    await c.delete('arquivo');
    toast('Importando ' + nome + '…', 'ok');
    await importarArquivo(f);
  }catch(e){ toast('Erro ao receber o arquivo: ' + e.message, 'err'); }
}

function parseSheet(nome, rows){
  const hi = rows.findIndex(r => r && r.some(c => /c[oó]d.*barras/i.test(String(c??''))));
  if (hi < 0) return null;
  const h = rows[hi].map(c => String(c??'').toLowerCase());
  const col = re => h.findIndex(c => re.test(c));
  const cId = col(/id produto/), cEan = col(/barras/), cDesc = col(/descri/), cCat = col(/categ/);
  let cQtd = col(/quant/); if (cQtd < 0) cQtd = cCat + 1;
  const meta = rows[hi-3] && rows[hi-2] ? rows[hi-2] : (rows[1] || []);
  const pdv = String(meta[0] ?? '').trim();
  const lojaNome = pdv ? pdv.replace(/^\d+\s*-\s*/, '').trim() : String(rows[hi-1]?.[1] ?? nome).trim() || nome;
  const picklist = meta[1] ? String(meta[1]) : (nome + '-' + Date.now());
  const criado = meta[2] instanceof Date ? meta[2].toISOString() : new Date().toISOString();
  const itens = [];
  for (let i = hi+1; i < rows.length; i++){
    const r = rows[i]; if (!r) continue;
    const ean = String(r[cEan] ?? '').trim();
    const qtd = Number(r[cQtd]);
    if (!ean || !(qtd > 0)) continue;
    itens.push({ k: String(r[cId] ?? ean) + '_' + i, idp: r[cId] ?? null, ean, desc: String(r[cDesc] ?? '').trim(), cat: String(r[cCat] ?? 'OUTROS').trim(), qtd, sep: 0, falta: false });
  }
  if (!itens.length) return null;
  return { id: picklist.replace(/[^A-Za-z0-9_\-]/g,''), picklist, loja: lojaNome, aba: nome, codPdv: pdv.match(/^\d+/)?.[0] || '', criadoEm: criado, importadoEm: new Date().toISOString(), status: 'separando', itens };
}

/* ===================== Ações ===================== */
function setSep(p, k, val, falta=false){
  if (travado(p)) return;
  const it = p.itens.find(x => x.k === k); if (!it) return;
  it.sep = Math.min(it.qtd, Math.max(0, Math.round(val))); it.falta = !!falta && it.sep < it.qtd;
  if (it.sep > 0) marcarInicio(p);
  if (p.status === 'aguardando') p.status = 'separando';
  persistPedido(p); render();
}
function marcarInicio(p){ if (!p.inicioEm) p.inicioEm = new Date().toISOString(); }

/* ===================== Acréscimos (unidades a mais) ===================== */
function setExtra(p, k, val){
  if (travado(p)) return;
  const it = p.itens.find(x => x.k === k); if (!it) return;
  it.extra = Math.max(0, Math.round(val) || 0);
  if (it.extra > 0) marcarInicio(p);
  if (p.status === 'aguardando') p.status = 'separando';
  persistPedido(p); render();
}
function acrescentar(k){
  const p = S.pedidos.get(S.cur); const it = p.itens.find(x => x.k === k); if (!it) return;
  modal(`<b>${esc(it.desc)}</b><p class="mut">Pedido: ${it.qtd}. Quantas unidades <b>a mais</b> vão junto? (0 = nenhuma)</p>
    <input id="xIn" type="number" inputmode="numeric" min="0" value="${(it.extra||0) || 1}" style="width:100%;font-size:24px;padding:12px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink)">
    <div class="row" style="margin-top:12px;justify-content:flex-end"><button data-on="fechar">Cancelar</button><button class="pri" id="xOk">Salvar</button></div>`);
  const inp = $('#xIn'); inp.select();
  const ok = () => { const v = Math.max(0, parseInt(inp.value) || 0); closeModal(); setExtra(p, k, v); toast(v ? '+' + v + ' a mais · ' + it.desc : 'Acréscimo removido.', 'ok'); };
  $('#xOk').onclick = ok; inp.onkeydown = e => { if (e.key === 'Enter') ok(); };
}

/* ===================== Marca (itens com dois produtos no Lelê, ex.: creme de leite Italac x Piracanjuba) ===================== */
function marcaBipada(it){ const d = dp(it.ean); if (!d) return ''; const ops = opcoesLele(d).filter(o => o.ean); const lidos = it.lidos || {};
  const usados = ops.filter(o => (lidos[normEan(o.ean)] || 0) > 0); return usados.length === 1 ? normEan(usados[0].ean) : ''; }
function escolherMarca(k, ean){
  const p = S.pedidos.get(S.cur); if (travado(p)) return; const it = p.itens.find(x => x.k === k); if (!it) return;
  it.marca = (normEan(it.marca) === normEan(ean)) ? '' : ean;  // tocar de novo desmarca
  persistPedido(p); render();
}
const precisaMarca = it => { const d = dp(it.ean); return !!d && opcoesLele(d).filter(o => o.cod).length > 1; };


/* ===================== Valores (total e desconto) ===================== */
const pctf = v => String(v).replace('.', ',');
const brl = v => (Number(v)||0).toLocaleString('pt-BR', {style:'currency', currency:'BRL'});
const lojaKey = n => String(n||'').toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim().replace(/ /g,'_').slice(0,60);
const precoReg = it => (S.cfg.precos||{})[normEan(it.ean)];
const precoDe = it => { const r = precoReg(it); const v = Number(r && typeof r === 'object' ? r.v : r); return v > 0 ? v : 0; };
// preço no clube de desconto (Avanço). Sem preço de clube, usa o desconto padrão.
const clubeDe = it => { const r = precoReg(it), v = precoDe(it); const c = Number(r && typeof r === 'object' ? r.c : 0); return c > 0 ? c : v * (1 - (Number(S.cfg.descPadrao) || 0) / 100); };
const temDescLoja = loja => { const m = (S.cfg.descLoja||{})[lojaKey(loja)]; return !(m === undefined || m === null || m === ''); };
const descPct = loja => { const m = (S.cfg.descLoja||{})[lojaKey(loja)]; const v = (m === undefined || m === null || m === '') ? S.cfg.descPadrao : m; return Math.max(0, Math.min(100, Number(v) || 0)); };
// valor da venda = o que realmente vai (separado limitado ao pedido + acréscimos), a preço de tabela
function valorPedido(p){
  let bruto = 0, liqClube = 0, semPreco = 0, un = 0;
  for (const it of p.itens){
    const q = Math.min(it.sep, it.qtd) + (it.extra > 0 ? it.extra : 0); if (q <= 0) continue;
    const pr = precoDe(it); un += q;
    if (pr > 0){ bruto += q * pr; liqClube += q * Math.round(clubeDe(it) * 100) / 100; } else semPreco++;
  }
  bruto = Math.round(bruto * 100) / 100;
  let desc, pct;
  if (temDescLoja(p.loja)){ pct = descPct(p.loja); desc = Math.round(bruto * pct) / 100; }   // desconto fixo do condomínio
  else { desc = Math.round((bruto - liqClube) * 100) / 100; pct = bruto ? Math.round(desc / bruto * 1000) / 10 : (Number(S.cfg.descPadrao) || 0); }  // preço do clube, item a item
  return {bruto, pct, desc, liq: Math.round((bruto - desc) * 100) / 100, semPreco, un};
}
async function salvarCfg(patch, msg){
  Object.assign(S.cfg, patch);
  if (S.mode === 'db'){ try{ await fsDoc('config','geral').set(patch, {merge:true}); if (msg) toast(msg, 'ok'); }catch(e){ toast('Não consegui salvar: ' + (e.code||e.message) + '. Entre como gerente.', 'err'); } }
  else { saveLocal(); if (msg) toast(msg, 'ok'); }
  render();
}
function editarPreco(k){
  const p = S.pedidos.get(S.cur); const it = p.itens.find(x => x.k === k); if (!it) return;
  const id = normEan(it.ean), atual = precoDe(it);
  modal(`<b>Preço de ${esc(it.desc)}</b><p class="mut">Preço de tabela (unitário) cobrado do condomínio, antes do desconto. Fica salvo para os próximos pedidos.</p>
    <input id="pIn" type="text" inputmode="decimal" value="${atual ? String(atual).replace('.', ',') : ''}" placeholder="ex.: 4,99" style="width:100%;font-size:24px;padding:12px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink)">
    <div class="row" style="margin-top:12px;justify-content:space-between">${atual ? '<button class="ghost mut" id="pDel">Remover preço</button>' : '<span></span>'}<span class="row"><button data-on="fechar">Cancelar</button><button class="pri" id="pOk">Salvar</button></span></div>`);
  const inp = $('#pIn'); inp.select();
  const ok = v => { closeModal(); const pr = {...(S.cfg.precos||{})}; if (v > 0) pr[id] = v; else delete pr[id]; 
    if (S.mode === 'db' && v <= 0) { Object.assign(S.cfg, {precos: pr}); fsDoc('config','geral').update({['precos.'+id]: firebase.firestore.FieldValue.delete()}).then(()=>toast('Preço removido.','ok')).catch(e=>toast('Erro: '+(e.code||e.message),'err')); render(); }
    else if (S.mode === 'db') { Object.assign(S.cfg, {precos: pr}); fsDoc('config','geral').set({precos: {[id]: v}}, {merge:true}).then(()=>toast('Preço salvo.','ok')).catch(e=>toast('Erro: '+(e.code||e.message)+'. Entre como gerente.','err')); render(); }
    else salvarCfg({precos: pr}, 'Preço salvo.'); };
  const lerV = () => Math.max(0, parseFloat(String(inp.value).replace(/\./g,'').replace(',', '.')) || 0);
  $('#pOk').onclick = () => ok(lerV()); inp.onkeydown = e => { if (e.key === 'Enter') ok(lerV()); };
  if ($('#pDel')) $('#pDel').onclick = () => ok(0);
}
function editarDesconto(loja){
  const k = lojaKey(loja), tem = (S.cfg.descLoja||{})[k] !== undefined;
  modal(`<b>Desconto – ${esc(loja)}</b><p class="mut">Percentual de desconto fixo para este condomínio, sobre o total. ${tem ? '' : 'Hoje usa o preço do clube de desconto de cada produto (padrão ' + (S.cfg.descPadrao ?? 12) + '% para os que não têm preço de clube).'}</p>
    <input id="dIn" type="text" inputmode="decimal" value="${tem ? descPct(loja) : (S.cfg.descPadrao ?? 12)}" style="width:100%;font-size:24px;padding:12px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink)">
    <label class="mut" style="display:flex;gap:8px;align-items:center;margin-top:10px"><input type="checkbox" id="dAll"> Usar como desconto padrão (produtos sem preço de clube)</label>
    <div class="row" style="margin-top:12px;justify-content:space-between">${tem ? '<button class="ghost mut" id="dDel">Voltar ao padrão</button>' : '<span></span>'}<span class="row"><button data-on="fechar">Cancelar</button><button class="pri" id="dOk">Salvar</button></span></div>`);
  const inp = $('#dIn'); inp.select();
  const lerV = () => Math.max(0, Math.min(100, parseFloat(String(inp.value).replace(',', '.')) || 0));
  const ok = () => { const v = lerV(); closeModal();
    if ($('#dAll')?.checked) return salvarCfg({descPadrao: v}, 'Desconto padrão: ' + v + '%.');
    const m = {...(S.cfg.descLoja||{}), [k]: v};
    if (S.mode === 'db'){ Object.assign(S.cfg, {descLoja: m}); fsDoc('config','geral').set({descLoja: {[k]: v}}, {merge:true}).then(()=>toast('Desconto salvo.','ok')).catch(e=>toast('Erro: '+(e.code||e.message),'err')); render(); }
    else salvarCfg({descLoja: m}, 'Desconto salvo.'); };
  $('#dOk').onclick = ok; inp.onkeydown = e => { if (e.key === 'Enter') ok(); };
  if ($('#dDel')) $('#dDel').onclick = () => { closeModal(); const m = {...(S.cfg.descLoja||{})}; delete m[k];
    if (S.mode === 'db'){ Object.assign(S.cfg, {descLoja: m}); fsDoc('config','geral').update({['descLoja.'+k]: firebase.firestore.FieldValue.delete()}).then(()=>toast('Voltou ao padrão.','ok')).catch(e=>toast('Erro: '+(e.code||e.message),'err')); render(); }
    else salvarCfg({descLoja: m}, 'Voltou ao padrão.'); };
}
// Importa preços: planilha com uma coluna de código de barras e uma de preço
$('#filePr').addEventListener('change', async ev => {
  const f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
  try{
    const wb = XLSX.read(await f.arrayBuffer(), {type:'array'});
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], {header:1, defval:''});
    const hi = rows.findIndex(r => r.some(c => /barras|ean/i.test(String(c))) && r.some(c => /pre[cç]o|valor|venda/i.test(String(c))));
    if (hi < 0){ toast('Não achei as colunas “código de barras/EAN” e “preço” na planilha.', 'err'); return; }
    const h = rows[hi].map(c => String(c).toLowerCase());
    const cE = h.findIndex(c => /barras|ean/.test(c)), cC = h.findIndex(c => /clube/.test(c)), cP = h.findIndex((c,i) => i !== cC && /pre[cç]o|valor|venda/.test(c));
    const num = v => typeof v === 'string' ? parseFloat(v.replace(/[^\d,.-]/g,'').replace(/\./g,'').replace(',', '.')) : Number(v);
    const pr = {}; let n = 0;
    for (let i = hi+1; i < rows.length; i++){
      const e = normEan(rows[i][cE]); const v = num(rows[i][cP]); const c = cC >= 0 ? num(rows[i][cC]) : 0;
      if (e && v > 0){ pr[e] = c > 0 ? {v: Math.round(v*100)/100, c: Math.round(c*100)/100} : Math.round(v*100)/100; n++; }
    }
    if (!n){ toast('Nenhum preço válido encontrado.', 'err'); return; }
    confirmar('Importar ' + n + ' preço(s)? Os produtos que já têm preço serão atualizados.', 'Importar', async () => {
      if (S.mode === 'db'){ Object.assign(S.cfg.precos ||= {}, pr); try{ await fsDoc('config','geral').set({precos: pr}, {merge:true}); toast(n + ' preço(s) importado(s).', 'ok'); }catch(e){ toast('Erro: '+(e.code||e.message)+'. Entre como gerente.', 'err'); } render(); }
      else salvarCfg({precos: {...(S.cfg.precos||{}), ...pr}}, n + ' preço(s) importado(s).');
    });
  }catch(e){ toast('Erro ao ler a planilha de preços: ' + e.message, 'err'); }
});
function painelValores(p){
  const v = valorPedido(p);
  return `<div class="card" style="margin-bottom:8px"><div class="row"><b style="flex:1">💰 Valor da venda</b><a href="#" data-on="editarDesconto" data-a="${esc(p.loja)}" style="color:var(--blue)">desconto ${pctf(v.pct)}% · alterar</a></div>
    <table style="margin-top:6px"><tr><td>Total (preço de tabela)</td><td class="num"><b>${brl(v.bruto)}</b></td></tr><tr><td>Desconto (${pctf(v.pct)}%${temDescLoja(p.loja) ? '' : ' · clube'})</td><td class="num" style="color:var(--red)">− ${brl(v.desc)}</td></tr><tr><td><b>Total a cobrar</b></td><td class="num"><b style="font-size:22px;color:var(--green)">${brl(v.liq)}</b></td></tr><tr><td class="mut" style="font-size:12px">Acumulado ${esc(p.loja)} · no mês</td><td class="num mut" style="font-size:12px">${(()=>{const a=acumulado30().por[p.loja]||{l:0,n:0};return brl(a.l)+' · '+a.n+' ped.';})()}</td></tr></table>
    ${v.semPreco ? `<p class="mut" style="margin:8px 0 0;color:var(--amber)">⚠ ${v.semPreco} item(ns) sem preço cadastrado — não entraram na conta. Toque em “preço: cadastrar” no item.</p>` : ''}</div>`;
}
function acumulado30(){
  // Soma do mês atual por condomínio (zera todo dia 1º): histórico salvo + pedidos na tela, sem contar duas vezes.
  const hj = new Date(); const lim = hj.getFullYear() + '-' + String(hj.getMonth()+1).padStart(2,'0') + '-01';
  const m = new Map();
  for (const [id, h] of (S.hist || new Map())) if (h && h.valor && (h.data||'') >= lim) m.set(id, {loja: h.loja, l: h.valor.liq || 0});
  for (const p of S.pedidos.values()) if ((p.criadoEm||'').slice(0,10) >= lim) m.set(p.id, {loja: p.loja, l: valorPedido(p).liq});
  const por = {}; let T = 0, N = 0;
  for (const x of m.values()){ const k = por[x.loja] ||= {l:0, n:0}; k.l += x.l; k.n++; T += x.l; N++; }
  return {por, T, N, desde: lim};
}
const ac30 = (v, n) => `<div class="mut" style="font-size:11px;font-weight:400;white-space:nowrap">No mês: ${brl(v)}${n!=null?` · ${n} ped.`:''}</div>`;
function painelValoresGeral(ps){
  const por = {}; let B = 0, D = 0, L = 0, sp = 0;
  for (const p of ps){ const v = valorPedido(p); const m = por[p.loja] ||= {n:0, b:0, d:0, l:0, pct:v.pct, sp:0}; m.n++; m.b += v.bruto; m.d += v.desc; m.l += v.liq; m.sp += v.semPreco; B += v.bruto; D += v.desc; L += v.liq; sp += v.semPreco; }
  const linhas = Object.entries(por).sort((a,b)=>a[0].localeCompare(b[0]));
  return {por: linhas, B, D, L, sp};
}

/* ===================== Fardos ===================== */
// Lê o tamanho do fardo da descrição: "C/12", "FD 6", "FARDO 12", "CX 24", "6X350ML", "12 X 1L"...
function fardoDaDescricao(txt){
  const t = String(txt || '').toUpperCase();
  const pats = [/\bFD\.?\s*(?:C\/\s*)?(\d{1,3})\b/, /\bFARDO\s*(?:C\/\s*|COM\s*)?(\d{1,3})\b/, /\bCX\.?\s*(?:C\/\s*)?(\d{1,3})\b/, /\bC\/\s*(\d{1,3})\b/, /\b(\d{1,2})\s*X\s*\d+(?:[.,]\d+)?\s*(?:ML|L|LT|G|KG|GR)\b/];
  for (const re of pats){ const m = t.match(re); if (m){ const n = parseInt(m[1]); if (n >= 2 && n <= 120) return n; } }
  return 0;
}
function fardoDe(it){
  const f = S.fardos.get(normEan(it.ean));
  if (f && f.tam >= 0) return {tam: f.tam, origem: 'gerente'};
  const d = dp(it.ean);
  const n = fardoDaDescricao(it.desc) || fardoDaDescricao(d?.desc_lele);
  return n ? {tam: n, origem: 'descricao'} : {tam: 0, origem: ''};
}
// Sugestão: o pedido fica a até N unidades de completar um fardo
function sugestaoFardo(it){
  const f = fardoDe(it); const Y = f.tam; const N = Number(S.cfg.nFardo ?? 2);
  if (!(Y >= 2) || !(N > 0) || it.extra > 0) return null;
  const resto = it.qtd % Y; if (resto === 0) return null;
  const faltam = Y - resto; if (faltam > N) return null;
  const alvo = it.qtd + faltam;
  return {faltam, alvo, Y, fardos: alvo / Y};
}
function pegarFardo(k){
  const p = S.pedidos.get(S.cur); const it = p.itens.find(x => x.k === k); const sg = it && sugestaoFardo(it); if (!sg) return;
  if (travado(p)) return;
  it.sep = it.qtd; it.falta = false; it.extra = sg.faltam; marcarInicio(p);
  if (p.status === 'aguardando') p.status = 'separando';
  persistPedido(p); render(); flashItem(k);
  toast('Fardo: ' + sg.alvo + ' un (' + it.qtd + ' do pedido + ' + sg.faltam + ' a mais).', 'ok');
}
/* Trocar o EAN do produto Lelê na tabela de-para (vale para os próximos pedidos) */
function editarEanLele(k){
  if (!S.admin) return;
  const p = S.pedidos.get(S.cur); const it = p?.itens.find(x => x.k === k); const d = it && dp(it.ean); if (!d) return;
  const ops = opcoesLele(d);
  modal(`<b>${esc(it.desc)}</b><p class="mut">Novo EAN do produto no ${esc(TX.loja)}. Vale para este e os próximos pedidos.</p>
    ${ops.length > 1 ? `<select id="eSel" style="width:100%;font-size:16px;padding:10px;border-radius:10px;margin-bottom:8px">${ops.map((o,i)=>`<option value="${i}">${esc(o.cod)} – ${esc(o.desc)} (${esc(o.ean||'sem EAN')})</option>`).join('')}</select>` : `<p class="mut" style="margin:0 0 8px">${esc(ops[0]?.desc||'')} · atual: ${esc(ops[0]?.ean||'sem EAN')}</p>`}
    <input id="eIn" inputmode="numeric" placeholder="EAN novo" style="width:100%;font-size:22px;padding:12px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink)">
    <div class="row" style="margin-top:12px;justify-content:flex-end"><button data-on="fechar">Cancelar</button><button class="pri" id="eOk">Salvar</button></div>`);
  const inp = $('#eIn'); inp.focus();
  const ok = async () => {
    const novo = String(inp.value).replace(/\D/g, ''); if (novo.length < 8){ toast('EAN inválido.', 'err'); return; }
    const i = ops.length > 1 ? Number($('#eSel').value) : 0; closeModal();
    const nd = JSON.parse(JSON.stringify(d)); let antigo = '';
    if (i === 0){ antigo = nd.ean_lele || ''; nd.ean_lele = novo; }
    else { const a = nd.alt[i-1]; antigo = a.ean || ''; a.ean = novo; }
    nd.aceita = [...new Set([...(nd.aceita||[]), novo])];
    nd.trocaEan = {de: antigo, para: novo, em: new Date().toISOString()};
    const key = normEan(it.ean);
    if (S.mode === 'db'){
      try{ await S.db.collection('depara2').doc(key).set(nd); marcarDepara(); }
      catch(e){ toast('Não consegui salvar: ' + (e.code||e.message) + '. Entre como gerente.', 'err'); return; }
    } else { S.depara.set(key, nd); lsSet('sep_depara', Object.fromEntries(S.depara)); }
    S.depara.set(key, nd); toast('EAN trocado: ' + (antigo||'—') + ' → ' + novo, 'ok'); render();
  };
  $('#eOk').onclick = ok; inp.onkeydown = e => { if (e.key === 'Enter') ok(); };
}
function editarFardo(k){
  const p = S.pedidos.get(S.cur); const it = p.itens.find(x => x.k === k); if (!it) return;
  const f = fardoDe(it);
  modal(`<b>Fardo de ${esc(it.desc)}</b><p class="mut">Quantas unidades vêm em um fardo/caixa? ${f.origem==='descricao' ? 'Lido da descrição: <b>'+f.tam+'</b>. ' : ''}Use 0 para “não vende em fardo”. Fica salvo para os próximos pedidos.</p>
    <input id="fIn" type="number" inputmode="numeric" min="0" value="${f.tam || ''}" placeholder="ex.: 12" style="width:100%;font-size:24px;padding:12px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink)">
    <div class="row" style="margin-top:12px;justify-content:space-between">${S.fardos.has(normEan(it.ean)) ? '<button class="ghost mut" id="fDel">Voltar ao automático</button>' : '<span></span>'}<span class="row"><button data-on="fechar">Cancelar</button><button class="pri" id="fOk">Salvar</button></span></div>`);
  const inp = $('#fIn'); inp.select();
  const salvar = async (tam) => {
    closeModal(); const id = normEan(it.ean);
    if (tam === null) S.fardos.delete(id); else S.fardos.set(id, {tam, desc: it.desc, em: new Date().toISOString()});
    if (S.mode === 'db'){
      try{ if (tam === null) await fsDoc('fardos', id).delete(); else await fsDoc('fardos', id).set({tam, desc: it.desc, em: new Date().toISOString(), por: S.auth?.currentUser?.email || ''}); toast('Fardo salvo.', 'ok'); }
      catch(e){ toast('Não consegui salvar o fardo: ' + (e.code||e.message) + '. Entre como gerente.', 'err'); }
    } else { saveLocal(); toast('Fardo salvo.', 'ok'); }
    render();
  };
  $('#fOk').onclick = () => salvar(Math.max(0, parseInt(inp.value) || 0));
  inp.onkeydown = e => { if (e.key === 'Enter') salvar(Math.max(0, parseInt(inp.value) || 0)); };
  if ($('#fDel')) $('#fDel').onclick = () => salvar(null);
}
function editarN(){
  modal(`<b>Sugestão de fardo</b><p class="mut">Sugerir “pegar o fardo” quando o pedido ficar a até quantas unidades de completar um fardo? (0 desliga)</p>
    <input id="nIn" type="number" inputmode="numeric" min="0" value="${S.cfg.nFardo ?? 2}" style="width:100%;font-size:24px;padding:12px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink)">
    <div class="row" style="margin-top:12px;justify-content:flex-end"><button data-on="fechar">Cancelar</button><button class="pri" id="nOk">Salvar</button></div>`);
  const inp = $('#nIn'); inp.select();
  const ok = async () => {
    const v = Math.max(0, parseInt(inp.value) || 0); closeModal(); S.cfg.nFardo = v;
    if (S.mode === 'db'){ try{ await fsDoc('config','geral').set({nFardo: v}, {merge:true}); toast('Salvo.', 'ok'); }catch(e){ toast('Não consegui salvar: ' + (e.code||e.message), 'err'); } }
    else { saveLocal(); toast('Salvo.', 'ok'); }
    render();
  };
  $('#nOk').onclick = ok; inp.onkeydown = e => { if (e.key === 'Enter') ok(); };
}

function foraTabela(){ if(!S.depara.size) return []; const m=new Map(); for(const p of S.pedidos.values()) for(const it of p.itens){ if(!dp(it.ean) && !m.has(normEan(it.ean))) m.set(normEan(it.ean),{ean:it.ean,desc:it.desc,cat:it.cat}); } return [...m.values()]; }
function mostrarForaTabela(){ const L=foraTabela(); const t='Produtos novos fora da tabela de-para ('+L.length+'):\n'+L.map(x=>x.ean+' – '+x.desc).join('\n');
  modal(`<b>${L.length} produto(s) fora da tabela</b><p class="mut">Copie e mande para o Claude atualizar a tabela.</p><textarea readonly id="ftTxt" style="min-height:200px">${esc(t)}</textarea><div class="row" style="justify-content:flex-end;margin-top:8px"><button data-on="fechar">Fechar</button><button class="pri" data-on="copiarDe" data-a="ftTxt">Copiar lista</button></div>`); }
/* ===================== Tabela de-para (EAN Be Honest -> produto Lelê) ===================== */
const dp = ean => S.depara.get(normEan(ean)) || S.depara.get(String(ean)) || null;
function aceitos(it){ const d = dp(it.ean); const s = new Set([normEan(it.ean)]); (d?.aceita || []).forEach(e => s.add(normEan(e))); if (d?.ean_lele) s.add(normEan(d.ean_lele)); if (d) opcoesLele(d).forEach(o => { if (o.ean) s.add(normEan(o.ean)); }); return s; }
function produtoLele(it){ const d = dp(it.ean); if (!d) return null; return d; }
// Marcas extras por código do produto (o separador escolhe qual marca separou). Ex.: óleo Soya x Veleiro x Liza.
// Etapa 6: vem do banco (config/marcasExtra = {marcas: {cod: [{cod, desc, ean}]}}), não mais do código.
let MARCAS_EXTRA = {};
function opcoesLele(d){ const o=[]; if (d.cod) o.push({cod:d.cod, desc:d.desc_lele, ean:d.ean_lele||''}); (d.alt||[]).forEach(a=>o.push(a));
  (Array.isArray(MARCAS_EXTRA[String(d.cod||'')]) ? MARCAS_EXTRA[String(d.cod||'')] : []).forEach(a => { if (!o.some(x => String(x.cod) === a.cod)) o.push({...a}); }); return o; }

function bipar(code){
  const p = S.pedidos.get(S.cur); if (!p) return;
  if (travado(p)){ msg('Pedido já liberado — não dá mais para alterar.', 'warn'); return; }
  const c = normEan(code); if (!c) return;
  const it = p.itens.find(x => normEan(x.ean) === c) || p.itens.find(x => aceitos(x).has(c));
  if (!it){ msg('✕ Código ' + code + ' NÃO está no pedido de ' + p.loja, 'err'); beep(false); return; }
  if (it.sep >= it.qtd){
    if ($('#modal')) return; // já perguntando
    beep(false); flashItem(it.k);
    msg('⚠ ' + it.desc + ' já completo (' + it.sep + '/' + it.qtd + (it.extra ? ' +' + it.extra : '') + ').', 'warn');
    modal(`<b>${esc(it.desc)}</b><p class="mut">Já está completo: ${it.sep}/${it.qtd}${it.extra ? ' e +' + it.extra + ' a mais' : ''}.</p><p style="font-size:18px;font-weight:700;margin:8px 0">Acrescentar +1?</p>
      <div class="row" style="justify-content:flex-end"><button id="aNo">Não</button><button class="pri" id="aYes">Acrescentar +1</button></div>`);
    const volta = () => setTimeout(() => $('#scanIn')?.focus(), 50);
    $('#aNo').onclick = () => { closeModal(); volta(); };
    $('#aYes').onclick = () => {
      closeModal(); it.extra = (it.extra || 0) + 1; it.lidos = it.lidos || {}; it.lidos[c] = (it.lidos[c] || 0) + 1;
      if (p.status === 'aguardando') p.status = 'separando';
      persistPedido(p); render(); flashItem(it.k); msg('+1 a mais · ' + it.desc + ' — ' + it.qtd + ' +' + it.extra, 'ok'); beep(true); volta();
    };
    return;
  }
  it.sep++; it.lidos = it.lidos || {}; it.lidos[c] = (it.lidos[c] || 0) + 1; marcarInicio(p);
  if (p.status === 'aguardando') p.status = 'separando';
  persistPedido(p);
  msg((it.sep >= it.qtd ? '✓ COMPLETO · ' : '+1 · ') + it.desc + ' — ' + it.sep + '/' + it.qtd, 'ok'); beep(true);
  render(); flashItem(it.k);
}

async function finalizar(p){
  const r = resumo(p);
  const semMarca = p.itens.filter(it => precisaMarca(it) && (Math.min(it.sep,it.qtd)+(it.extra||0)) > 0 && !it.marca && !marcaBipada(it));
  if (semMarca.length && !p._marcaOk){
    confirmar('Escolha a marca separada em: ' + semMarca.map(it=>it.desc).join(', ') + '. Se não escolher, sai com a marca principal.', 'Enviar assim mesmo', () => { p._marcaOk = true; finalizar(p); });
    return;
  }
  delete p._marcaOk;
  const fazer = () => { p.status = 'aguardando'; p.finalizadoEm = new Date().toISOString(); persistPedido(p); render(); toast('Pedido de ' + p.loja + ' enviado para liberação.', 'ok'); };
  if (r.pend) confirmar(r.pend + ' item(ns) ainda não completo(s). Eles vão como FALTA (com o que já foi separado). Continuar?', 'Enviar assim mesmo', () => {
    p.itens.forEach(it => { if (statusItem(it) === 'pend') it.falta = true; }); fazer();
  });
  else fazer();
}

async function liberar(p){
  const r = resumo(p);
  confirmar('Liberar o pedido de ' + p.loja + ' com ' + r.sepU + ' de ' + r.pedidoU + ' unidades' + ((r.falta+r.parcial) ? ' (' + (r.falta+r.parcial) + ' item(ns) com falta)' : '') + (r.extraU ? ' e +' + r.extraU + ' unidade(s) a mais em ' + r.nExtra + ' item(ns)' : '') + '? Depois disso a separação fica travada.', 'Liberar', async () => {
    const lib = { em: new Date().toISOString(), por: S.auth?.currentUser?.email || 'local', unidades: r.sepU + r.extraU };
    S.lib.set(p.id, lib);
    if (S.mode === 'db'){
      try{ await fsDoc('liberacoes', p.id).set(lib); }
      catch(e){ S.lib.delete(p.id); toast('Só o gerente pode liberar. Toque em "Separador · entrar" no topo e entre com seu e-mail.', 'err'); render(); return; }
      salvarHist([p]);
    } else { salvarHist([p]); saveLocal(); }
    try{ if (window.FIN) FIN.aoLiberar(p); }catch(e){}   // financeiro: vira título a receber (financeiro.js)
    toast('Pedido liberado. Copie os códigos para lançar no sistema.', 'ok'); render();
  });
}

async function desfazerLib(p){
  confirmar('Desfazer a liberação de ' + p.loja + '? A separação volta a ficar editável.', 'Desfazer', async () => {
    S.lib.delete(p.id);
    if (S.mode === 'db'){ try{ await fsDoc('liberacoes', p.id).delete(); }catch(e){ toast('Erro: '+(e.code||e.message),'err'); } }
    else saveLocal();
    render();
  });
}

async function encerrarDia(d){
  const ps = [...S.pedidos.values()].filter(p => (p.criadoEm||'').slice(0,10) === d);
  if (!ps.length) return;
  const dt = d ? d.split('-').reverse().join('/') : '';
  const abertos = ps.filter(p => statusPedido(p) !== 'liberado').length;
  confirmar('Encerrar o dia ' + dt + '? Os ' + ps.length + ' pedidos dessa pick list serão apagados de todos os celulares.' + (abertos ? ' Atenção: ' + abertos + ' ainda não foram liberados.' : '') + ' Isso não pode ser desfeito.', 'Encerrar dia', async () => {
    await salvarHist(ps);
    ps.forEach(p => { S.pedidos.delete(p.id); S.lib.delete(p.id); });
    if (S.mode === 'db'){
      try{
        const b = S.db.batch();
        ps.forEach(p => { b.delete(fsDoc('pedidos', p.id)); b.delete(fsDoc('liberacoes', p.id)); });
        await b.commit();
        toast('Dia ' + dt + ' encerrado: ' + ps.length + ' pedidos apagados.', 'ok');
      }catch(e){ toast('Erro: '+(e.code||e.message),'err'); }
    } else saveLocal();
    render();
  });
}

/* ===================== Histórico (relatório do gerente) ===================== */
function resumoHist(p){
  const r = resumo(p);
  const dur = (p.inicioEm && p.finalizadoEm) ? Math.max(0, (new Date(p.finalizadoEm) - new Date(p.inicioEm)) / 60000) : null;
  return { id: p.id, loja: p.loja, picklist: p.picklist, data: (p.criadoEm||'').slice(0,10), inicioEm: p.inicioEm || null, finalizadoEm: p.finalizadoEm || null,
    durMin: dur === null ? null : Math.round(dur*10)/10, liberadoEm: (S.lib.get(p.id) || {}).em || null, itens: r.total, pedidoU: r.pedidoU, sepU: r.sepU, extraU: r.extraU, valor: (()=>{ const v = valorPedido(p); return {bruto: v.bruto, pct: v.pct, desc: v.desc, liq: v.liq, semPreco: v.semPreco}; })(),
    faltas: p.itens.filter(it => it.sep < it.qtd).map(it => ({ean: normEan(it.ean), desc: it.desc, qtd: it.qtd, falta: it.qtd - it.sep})),
    extras: p.itens.filter(it => it.extra > 0).map(it => ({ean: normEan(it.ean), desc: it.desc, extra: it.extra})) };
}
async function salvarHist(ps){
  const L = ps.filter(p => p.finalizadoEm || p.itens.some(it => it.sep > 0)).map(resumoHist);
  L.forEach(h => S.hist.set(h.id, h));
  if (S.mode === 'db' && S.admin){
    try{ const b = S.db.batch(); L.forEach(h => b.set(fsDoc('historico', h.id), JSON.parse(JSON.stringify(h)))); await b.commit(); }
    catch(e){ toast('Aviso: não salvei o histórico do relatório (' + (e.code||e.message) + ').', 'warn'); }
  } else if (S.mode !== 'db') saveLocal();
}

async function excluir(p){
  confirmar('Excluir o pedido de ' + p.loja + ' (' + p.picklist + ')? Isso não pode ser desfeito.', 'Excluir', async () => {
    S.pedidos.delete(p.id); S.lib.delete(p.id);
    if (S.mode === 'db'){
      try{ await fsDoc('pedidos', p.id).delete(); await fsDoc('liberacoes', p.id).delete(); }catch(e){ toast('Erro: '+(e.code||e.message),'err'); }
    } else saveLocal();
    go('inicio');
  });
}

// Linhas para lançar no sistema, já com o código e o EAN do Lelê (de-para)
function linhasLele(p){
  const L = [];
  for (const it of p.itens){
    let q = Math.min(it.sep, it.qtd) + (it.extra > 0 ? it.extra : 0); if (q <= 0) continue;
    const d = dp(it.ean); const ops = d ? opcoesLele(d) : [];
    const lidos = it.lidos || {};
    if (it.marca && ops.length){ const o = ops.find(x => normEan(x.ean) === normEan(it.marca)) || ops.find(x => x.cod === it.marca);
      if (o){ L.push({cod:o.cod, ean:o.ean || it.ean, qtd:q, desc:o.desc}); continue; } }
    // primeiro, o que foi bipado com um EAN de produto específico (ex.: Piracanjuba x Italac)
    for (const o of ops){
      if (!o.ean) continue; const n = Math.min(q, lidos[normEan(o.ean)] || 0);
      if (n > 0){ L.push({cod:o.cod, ean:o.ean, qtd:n, desc:o.desc}); q -= n; }
    }
    if (q > 0){
      if (d && d.cod) L.push({cod:d.cod, ean:d.ean_lele || it.ean, qtd:q, desc:d.desc_lele});
      else L.push({cod:'', ean:it.ean, qtd:q, desc:it.desc, semCadastro:true});
    }
  }
  const e13 = e => { e = String(e||''); return e.length > 13 ? e.replace(/^0+/, '') : e; };
  const M = new Map();
  for (const l of L){ l.ean = e13(l.ean); const k = l.cod + '|' + l.ean; if (M.has(k)) M.get(k).qtd += l.qtd; else M.set(k, {...l}); }
  return [...M.values()];
}
function exportText(p, fmt){
  const L = linhasLele(p);
  const ok = L.filter(l => !l.semCadastro), sc = L.filter(l => l.semCadastro);
  const aviso = sc.length ? '\n\n# ATENÇÃO – sem cadastro no ' + TX.loja + ', lançar manualmente:\n' + sc.map(l => '# ' + l.qtd + ' x ' + l.desc + ' (EAN ' + TX.cliente + ' ' + l.ean + ')').join('\n') : '';
  if (fmt === 'csv') return 'codigo;codigo_barras;quantidade;descricao\n' + L.map(l => (l.cod||'SEM CADASTRO') + ';' + l.ean + ';' + l.qtd + ';' + String(l.desc).replace(/;/g, ',')).join('\n');
  if (fmt === 'pdv') return ok.map(l => l.qtd + '*' + l.ean).join('\n') + aviso;
  return ok.map(l => l.ean + '\t' + l.qtd).join('\n') + aviso;
}
function faltasText(p){
  return p.itens.filter(it => it.sep < it.qtd).map(it => (it.qtd - it.sep) + ' x ' + it.desc + ' (' + it.ean + ')').join('\n');
}

/* ===================== Telas ===================== */
const MOD_VIEW = {inicio: 'separacao', pedido: 'separacao', lote: 'separacao', relatorio: 'separacao', baixas: 'baixas', horti: 'horti', notas: 'notas', contagem: 'contagem', validade: 'validade', financeiro: 'financeiro', caixa: 'caixa'};
function go(view, cur=null){ if (MOD_VIEW[view] && !modOn(MOD_VIEW[view])){ view = 'menu'; cur = null; } S.view = view; S.cur = cur; S.filtro = 'pend'; render(); window.scrollTo(0,0); if (view==='pedido') setTimeout(()=>$('#scanIn')?.focus(), 50); }
$('#back').onclick = () => go('inicio');

function render(){
  const app = $('#app');
  if (S.ligarSep && ['inicio','pedido','lote','relatorio'].includes(S.view)) S.ligarSep();
  $('#back').classList.toggle('hide', S.view === 'inicio');
  if (S.view === 'pedido' && !S.pedidos.has(S.cur)) S.view = 'inicio';
  if (S.view === 'relatorio' && !S.admin) S.view = 'inicio';
  if (S.view === 'inicio') return renderInicio(app);
  if (S.view === 'pedido') return renderPedido(app);
  if (S.view === 'lote') return renderLote(app);
  if (S.view === 'relatorio') return renderRelatorio(app);
}

function renderInicio(app){
  $('#title').textContent = 'Separação';
  const lista = [...S.pedidos.values()].sort((a,b) => (b.importadoEm||'').localeCompare(a.importadoEm||'') || a.loja.localeCompare(b.loja));
  const grupos = {};
  lista.forEach(p => { const d = (p.criadoEm||'').slice(0,10); (grupos[d] ||= []).push(p); });
  const ger = S.admin || S.mode !== 'db';
  const btn = 'style="min-height:38px;padding:6px 12px;font-size:14px"';
  const ferr = `<details class="ferr"${!lista.length && S.loaded ? ' open' : ''}><summary>${S.admin ? 'Ferramentas do gerente' : 'Importar pick list'}</summary>
    <div class="lin"><span><b>Importar pick list</b><div class="mut">Planilha do cliente (${esc(TX.cliente)}). No Android: no WhatsApp, segure o arquivo › Compartilhar › Separação.</div></span><button class="pri" data-on="clicar" data-a="file" ${btn}>Escolher</button></div>
    ${S.admin ? `<div class="lin"><span><b>Tabela de-para</b><div class="mut">${S.depara.size} produtos${(()=>{const n=foraTabela().length; return n?` · <a href="#" data-on="mostrarForaTabela" style="color:var(--amber);font-weight:600">${n} fora da tabela</a>`:'';})()}</div></span><button data-on="clicar" data-a="fileDp" ${btn}>Atualizar</button></div>
    <div class="lin"><span><b>Preços</b><div class="mut">${Object.keys(S.cfg.precos||{}).length} cadastrados · desconto padrão ${S.cfg.descPadrao ?? 12}%</div></span><button data-on="clicar" data-a="filePr" ${btn}>Importar</button></div>
    <div class="lin"><span><b>Fardos</b><div class="mut">Sugerir fardo faltando até ${S.cfg.nFardo ?? 2} un. · ${S.fardos.size} cadastrado(s)</div></span><button data-on="editarN" ${btn}>Alterar</button></div>
    <div class="lin"><span><b>Relatório do gerente</b><div class="mut">Histórico dos pedidos</div></span><button data-on="go" data-a="relatorio" ${btn}>Abrir</button></div>` : ''}
  </details>`;
  let h = '';
  const dias = Object.keys(grupos);
  if (ger && dias.length){
    const ps0 = grupos[dias[0]], g0 = painelValoresGeral(ps0), a0 = acumulado30();
    const n = {separando:0, aguardando:0, liberado:0}; let faltas = 0;
    ps0.forEach(p => { n[statusPedido(p)]++; const r = resumo(p); faltas += r.falta + r.parcial; });
    h += `<div class="hero"><div class="row" style="justify-content:space-between;align-items:flex-end">
      <div><div style="font-size:14px;opacity:.92">A cobrar · pick list de ${esc((dias[0]||'').split('-').reverse().slice(0,2).join('/'))}</div><div class="v">${brl(g0.L)}</div></div>
      <div style="text-align:right"><div style="font-size:13px;opacity:.92">No mês</div><div class="val" style="font-size:20px">${brl(a0.T)}</div></div></div>
      <div class="chips">${n.separando ? `<span>${n.separando} separando</span>` : ''}${n.aguardando ? `<span class="y">${n.aguardando} para liberar</span>` : ''}${n.liberado ? `<span>${n.liberado} liberado${n.liberado>1?'s':''}</span>` : ''}${faltas ? `<span>${faltas} ${faltas>1?'itens':'item'} com falta</span>` : ''}</div></div>`;
  }
  h += `<button class="pri" style="width:100%;min-height:52px;margin:4px 0 10px;font-size:17px" data-on="clicar" data-a="file">Importar pick list (planilha)</button>`;
  if (!S.loaded) h += `<div class="empty mut">Carregando pedidos…</div>`;
  else if (!lista.length) h += `<div class="empty mut">Nenhum pedido ainda. Importe a pick list abaixo.</div>`;
  for (const [d, ps] of Object.entries(grupos)){
    const dt = d ? d.split('-').reverse().slice(0,2).join('/') : '';
    h += `<div class="secao"><b>Pedidos de ${esc(dt)}</b>${ps.length > 1 ? `<button data-on="go" data-a="lote" data-b="${esc(d)}">Lista consolidada</button>` : ''}</div>`;
    for (const p of ps){
      const r = resumo(p), st = statusPedido(p);
      const stTxt = {separando: r.sepU ? 'Separando' : 'Não começado', aguardando:'Para liberar', liberado:'Liberado'}[st];
      const v = ger ? valorPedido(p) : null;
      h += `<div class="card pedido" data-on="go" data-a="pedido" data-b="${esc(p.id)}">
        <div class="row" style="justify-content:space-between;align-items:baseline;flex-wrap:nowrap"><h3>${esc(p.loja)}</h3>${v && v.liq ? `<span class="val">${brl(v.liq)}</span>` : ''}</div>
        <div class="bar"><i style="width:${r.pct}%"></i></div>
        <div class="row" style="justify-content:space-between;flex-wrap:nowrap"><span class="mut">${r.sepU} de ${r.pedidoU} un.${r.pend ? ` · ${r.pend} a separar` : ''}${r.falta+r.parcial ? ` · <b style="color:var(--amber)">${r.falta+r.parcial} com falta</b>` : ''}${r.extraU ? ` · <span style="color:var(--blue)">+${r.extraU}</span>` : ''}</span><span class="st ${st}">${stTxt}</span></div>
      </div>`;
    }
    if (ger){ const g = painelValoresGeral(ps), a30 = acumulado30();
      h += `<div class="secao"><b>Valores por condomínio</b></div><div class="card" style="padding:6px 16px">${g.por.map(([l,m])=>`<div class="lin"><span>${esc(l)}${m.sp?`<div class="mut" style="color:var(--amber)">${m.sp} sem preço</div>`:''}</span><span style="text-align:right"><b style="font-size:16px">${brl(m.l)}</b><div class="mut" style="font-size:13px">bruto ${brl(m.b)} · desc. ${pctf(m.pct)}%</div><div class="mut" style="font-size:12px">no mês ${brl((a30.por[l]||{}).l||0)}</div></span></div>`).join('')}<div class="lin"><b>Total</b><span style="text-align:right"><span class="val" style="color:var(--green)">${brl(g.L)}</span><div class="mut" style="font-size:13px">bruto ${brl(g.B)} · desconto ${brl(g.D)}</div></span></div></div>${g.sp ? `<p class="mut" style="margin:6px 4px 0;color:var(--amber)">${g.sp} item(ns) sem preço ficaram fora da conta.</p>` : ''}
      <div style="text-align:right;margin:8px 0 0"><button class="ghost" data-on="encerrarDia" data-a="${esc(d)}" style="color:var(--red);min-height:38px;font-size:14px">Encerrar o dia ${esc(dt)}</button></div>`; }
  }
  h += ferr;
  if (S.mode === 'local') h += `<p class="mut" style="text-align:center">Modo local: os dados ficam só neste aparelho. Configure o Firebase (veja o LEIA-ME) para sincronizar celulares e computador.</p>`;
  app.innerHTML = h;
}

function renderPedido(app){
  const p = S.pedidos.get(S.cur); const r = resumo(p); const st = statusPedido(p); const lock = travado(p);
  $('#title').textContent = p.loja;
  const keepScan = document.activeElement?.id === 'scanIn';
  const oldVal = $('#scanIn')?.value || '';
  const oldMsg = $('#scanMsg')?.outerHTML || '<div class="msg" id="scanMsg"></div>';
  const counts = {pend: r.pend, div: r.falta + r.parcial, ok: r.ok, todos: r.total};
  const filt = it => { const s = statusItem(it); return S.filtro==='todos' || (S.filtro==='pend' && s==='pend') || (S.filtro==='div' && (s==='falta'||s==='parcial')) || (S.filtro==='ok' && s==='ok'); };

  let h = `<div class="card" style="margin-bottom:8px">
    <div class="row"><b style="flex:1">#${esc(p.picklist)}${p.codPdv ? ' · PDV '+esc(p.codPdv) : ''}</b><span class="st ${st}">${{separando:'Separando',aguardando:'Aguardando liberação',liberado:'Liberado'}[st]}</span></div>
    <div class="bar"><i style="width:${r.pct}%"></i></div>
    <div class="kpis"><div class="kpi"><b>${r.sepU}/${r.pedidoU}</b><span class="mut">unidades${r.extraU ? ` · <b style="display:inline;font-size:13px;color:var(--blue)">+${r.extraU} a mais</b>` : ''}</span></div>
      <div class="kpi"><b style="color:var(--green)">${r.ok}</b><span class="mut">completos</span></div>
      <div class="kpi"><b style="color:var(--red)">${r.falta + r.parcial}</b><span class="mut">com falta</span></div></div>
  </div>`;
  if (!lock) h += `<div class="scan"><div class="scanrow"><input id="scanIn" inputmode="numeric" autocomplete="off" placeholder="Bipe ou digite o código" value="${esc(oldVal)}"><button class="cam" data-on="camera" aria-label="Ler com a câmera"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#1D1F24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><circle cx="12" cy="12" r="3.5"/></svg></button></div>${oldMsg}</div>`;
  else h += oldMsg.replace('class="msg', 'class="msg hide');

  if (st !== 'separando' || lock) h += painelLiberacao(p, r, st);
  if (S.admin || S.mode !== 'db') h += painelValores(p);

  h += `<div class="tabs">${[['pend','A separar'],['div','Com falta'],['ok','Completos'],['todos','Todos']].map(([k,l]) => `<button class="${S.filtro===k?'on':''}" data-on="filtro" data-a="${k}">${l} (${counts[k]})</button>`).join('')}</div>`;

  const itens = p.itens.filter(filt);
  if (!itens.length) h += `<div class="empty mut">${S.filtro==='pend' ? '🎉 Nada pendente.' : 'Nada aqui.'}</div>`;
  let lastCat = null;
  for (const it of itens){
    if (it.cat !== lastCat){ h += `<div class="cat">${esc(it.cat)}</div>`; lastCat = it.cat; }
    const s = statusItem(it);
    h += `<div class="item ${s}${s==='pend'&&it.sep>0?' and':''}" id="it-${esc(it.k)}">
      <div><div class="d">${esc(it.desc)}</div><div class="e">${esc(it.ean)}</div>${it.extra > 0 ? `<span class="extra">+${it.extra} a mais</span>` : ''}${(()=>{ const f = fardoDe(it); if (S.admin) return `<div class="fdtag">Fardo: ${f.tam ? '<b>'+f.tam+'</b>'+(f.origem==='descricao'?' (lido da descrição)':'') : '—'} · <a href="#" data-on="editarFardo" data-a="${esc(it.k)}">${f.tam ? 'corrigir' : 'cadastrar'}</a></div>`; return f.tam ? `<div class="fdtag">Fardo: ${f.tam}</div>` : ''; })()}${(S.admin || S.mode !== 'db') ? `<div class="fdtag">Preço: ${precoDe(it) ? '<b>'+brl(precoDe(it))+'</b> · clube '+brl(clubeDe(it)) : '<span style="color:var(--amber)">—</span>'} · <a href="#" data-on="editarPreco" data-a="${esc(it.k)}">${precoDe(it) ? 'corrigir' : 'cadastrar'}</a></div>` : ''}${(()=>{ const d=produtoLele(it); if(!S.depara.size) return ''; if(!d) return '<div class="lele novo">● Produto novo – fora da tabela</div>'; if(!d.cod) return '<div class="lele sc">⚠ Sem cadastro no '+esc(TX.loja)+'</div>'; const o=opcoesLele(d); return '<div class="lele">'+esc(TX.loja)+': '+o.map(x=>esc(x.cod)+' – '+esc(x.desc)+(x.ean?' <span class="mut">('+esc(x.ean)+')</span>':'')).join(' <b>ou</b> ')+(S.admin?` · <a href="#" data-on="editarEanLele" data-a="${esc(it.k)}">trocar EAN</a>`:'')+'</div>'; })()}</div>
      <div class="qty">
        <button ${lock||it.sep<=0?'disabled':''} data-on="sepMenos" data-a="${esc(it.k)}" aria-label="menos">−</button>
        <div class="n" ${lock?'':`data-on="editQtd" data-a="${esc(it.k)}"`}><b>${it.sep}</b><span class="mut">/${it.qtd}</span>${it.extra>0?`<div style="font-size:12px;color:var(--blue);font-weight:700">+${it.extra}</div>`:''}</div>
        <button ${lock||it.sep>=it.qtd?'disabled':''} data-on="sepMais" data-a="${esc(it.k)}" aria-label="mais">+</button>
      </div>
      ${(()=>{ if (!precisaMarca(it)) return ''; const ops = opcoesLele(dp(it.ean)).filter(o => o.cod); const sel = normEan(it.marca || '') || marcaBipada(it);
        const pend = !sel && (it.sep > 0 || it.extra > 0);
        return `<div class="marcas${pend?' pendente':''}"><span class="mut" style="width:100%">${pend ? '<b style="color:var(--amber)">Qual marca você separou?</b>' : 'Marca separada:'}</span>${ops.map(o => { const on = sel && sel === normEan(o.ean || o.cod); return `<label class="${on?'on':''}"><input type="checkbox" ${on?'checked':''} ${lock?'disabled':''} data-onchange="escolherMarca" data-a="${esc(it.k)}" data-b="${esc(o.ean || o.cod)}"> ${esc(o.desc)}</label>`; }).join('')}${!it.marca && sel ? '<span class="mut">(pelo código bipado)</span>' : ''}</div>`; })()}
      ${(()=>{ if (lock) return ''; const sg = sugestaoFardo(it); return sg ? `<div class="fardo"><span>Faltam ${sg.faltam} para o fardo — sugerido pegar o fardo (${sg.alvo}${sg.fardos>1?' = '+sg.fardos+'×'+sg.Y:''})</span><button data-on="pegarFardo" data-a="${esc(it.k)}">Pegar fardo</button></div>` : ''; })()}
      ${lock ? '' : `<div class="acts">
        <button data-on="sepCompletar" data-a="${esc(it.k)}">Completar</button>
        <button data-on="acrescentar" data-a="${esc(it.k)}">${it.extra>0 ? '+' + it.extra + ' a mais' : '+ A mais'}</button>
        ${s==='ok' ? '' : `<button class="warn" data-on="sepFalta" data-a="${esc(it.k)}">${it.sep ? 'Faltou o resto' : 'Faltou'}</button>`}
        ${it.falta||it.sep||it.extra ? `<button class="ghost" data-on="limparItem" data-a="${esc(it.k)}">Limpar</button>` : ''}
      </div>`}
    </div>`;
  }
  if (!lock && st === 'separando') h += `<div class="fimsep"><button class="pri" data-on="finalizar">Terminei, mandar para o gerente</button>${r.pend ? `<div class="mut" style="text-align:center;margin-top:6px">Ainda faltam ${r.pend} itens para separar</div>` : ''}</div>`;
  if (S.admin) h += `<div style="text-align:center;margin:24px 0"><button class="ghost mut" data-on="excluir">Excluir pedido</button></div>`;
  app.innerHTML = h;

  const inp = $('#scanIn');
  if (inp){
    inp.addEventListener('keydown', e => { if (e.key === 'Enter'){ e.preventDefault(); const v = inp.value; inp.value=''; bipar(v); } });
    if (keepScan){ inp.focus(); }
  }
}

function painelLiberacao(p, r, st){
  const divs = p.itens.filter(it => it.sep < it.qtd);
  let h = `<div class="card" style="border-color:${st==='liberado'?'var(--green)':'var(--amber)'}">`;
  if (st === 'aguardando'){
    h += `<b>Aguardando liberação do gerente</b>
      <p class="mut" style="margin:6px 0 10px">${divs.length ? divs.length + ' item(ns) com falta:' : 'Tudo separado, sem faltas.'}</p>`;
    if (divs.length) h += `<table><tr><th>Produto</th><th class="num">Ped.</th><th class="num">Sep.</th></tr>${divs.map(it => `<tr><td>${esc(it.desc)}</td><td class="num">${it.qtd}</td><td class="num" style="color:var(--red);font-weight:700">${it.sep}</td></tr>`).join('')}</table>`;
    const semMarca = p.itens.filter(it => precisaMarca(it) && (Math.min(it.sep,it.qtd)+(it.extra||0)) > 0 && !it.marca && !marcaBipada(it));
    if (semMarca.length) h += `<p style="margin:12px 0 6px;color:var(--amber);font-weight:700">⚠ Marca não escolhida em ${semMarca.length} item(ns): ${semMarca.map(it=>esc(it.desc)).join(', ')} — vai sair com a marca principal.</p>`;
    const xs = p.itens.filter(it => it.extra > 0);
    if (xs.length) h += `<p class="mut" style="margin:12px 0 6px"><b style="color:var(--blue)">Acréscimos: +${r.extraU} unidade(s) a mais</b> — confira antes de liberar:</p><table><tr><th>Produto</th><th class="num">Ped.</th><th class="num">A mais</th><th class="num">Total</th></tr>${xs.map(it => `<tr><td>${esc(it.desc)}</td><td class="num">${it.qtd}</td><td class="num" style="color:var(--blue);font-weight:700">+${it.extra}</td><td class="num">${Math.min(it.sep,it.qtd)+it.extra}</td></tr>`).join('')}</table>`;
    h += `<div class="row" style="margin-top:12px">${S.admin ? `<button class="pri" style="flex:1" data-on="liberar">Liberar pedido</button>` : `<span class="mut">Só o gerente libera. Avise que o pedido está pronto.</span>`}</div>`;
  } else if (st === 'liberado'){
    const l = S.lib.get(p.id);
    h += `<b style="color:var(--green)">✓ Liberado</b> <span class="mut">${l?.em ? new Date(l.em).toLocaleString('pt-BR') : ''}</span>
      <p class="mut" style="margin:6px 0 10px">${r.sepU + r.extraU} unidades em ${p.itens.filter(i=>Math.min(i.sep,i.qtd)+(i.extra||0)>0).length} itens${r.extraU ? ' (já com +' + r.extraU + ' a mais)' : ''}. Copie a lista e lance no sistema.</p>
      <div class="tabs" id="fmtTabs">${[['csv','Planilha (código ' + TX.loja + ')'],['tab','EAN + qtd'],['pdv','qtd*EAN (PDV)']].map(([k,l],i)=>`<button class="${i===0?'on':''}" data-on="trocaFmt" data-a="${k}">${l}</button>`).join('')}</div>
      <textarea id="expTxt" readonly>${esc(exportText(p,'csv'))}</textarea>
      <div class="row" style="margin-top:8px">
        <button class="pri" style="flex:1" data-on="copiarDe" data-a="expTxt">Copiar lista</button>
        <button id="dlBtn" class="hide" data-on="baixar">Baixar CSV</button>
      </div>
      ${divs.length ? `<details style="margin-top:12px"><summary class="mut">Lista de faltas para mandar ao cliente (${divs.length})</summary><textarea readonly id="faltTxt">${esc('Faltas – ' + p.loja + ' – pedido ' + p.picklist + '\n' + faltasText(p))}</textarea><div class="row"><button data-on="copiarDe" data-a="faltTxt">Copiar faltas</button><a href="https://wa.me/?text=${encodeURIComponent('Faltas – ' + p.loja + ' – pedido ' + p.picklist + '\n' + faltasText(p))}" target="_blank" rel="noopener"><button>Enviar no WhatsApp</button></a></div></details>` : ''}
      ${S.admin ? `<div style="margin-top:10px"><button class="ghost mut" data-on="desfazerLib">Desfazer liberação</button></div>` : ''}`;
    setTimeout(initDownload, 0);
  }
  return h + `</div>`;
}

function limparItem(k){
  const p = S.pedidos.get(S.cur); if (travado(p)) return; const it = p.itens.find(x => x.k === k); if (!it) return;
  it.sep = 0; it.falta = false; it.extra = 0; it.lidos = {}; it.marca = '';
  persistPedido(p); render();
}

function fmtMin(m){ if (m === null || m === undefined || isNaN(m)) return '—'; m = Math.round(m); return m >= 60 ? Math.floor(m/60) + 'h' + String(m%60).padStart(2,'0') : m + ' min'; }
function renderRelatorio(app){
  $('#title').textContent = 'Relatório do gerente';
  // histórico salvo + pedidos atuais (o atual tem prioridade, está mais novo)
  const H = new Map(S.hist);
  for (const p of S.pedidos.values()) if (p.finalizadoEm || p.itens.some(it => it.sep > 0 || it.extra > 0)) H.set(p.id, resumoHist(p));
  const L = [...H.values()].sort((a,b) => (b.finalizadoEm||b.data||'').localeCompare(a.finalizadoEm||a.data||''));
  const comTempo = L.filter(h => h.durMin !== null && h.durMin !== undefined);
  const media = comTempo.length ? comTempo.reduce((s,h)=>s+h.durMin,0) / comTempo.length : null;
  const porLoja = {}; comTempo.forEach(h => { (porLoja[h.loja] ||= []).push(h.durMin); });
  const fal = new Map(), ext = new Map();
  for (const h of L){
    for (const f of (h.faltas||[])){ const m = fal.get(f.ean) || {desc:f.desc, vezes:0, un:0}; m.vezes++; m.un += f.falta; fal.set(f.ean, m); }
    for (const x of (h.extras||[])){ const m = ext.get(x.ean) || {desc:x.desc, vezes:0, un:0}; m.vezes++; m.un += x.extra; ext.set(x.ean, m); }
  }
  const topF = [...fal.values()].sort((a,b)=>b.vezes-a.vezes||b.un-a.un).slice(0,20);
  const topX = [...ext.values()].sort((a,b)=>b.un-a.un||b.vezes-a.vezes);
  const totF = L.reduce((s,h)=>s+(h.faltas||[]).reduce((t,f)=>t+f.falta,0),0), totX = L.reduce((s,h)=>s+(h.extraU||0),0);
  const dt = d => d ? d.slice(0,10).split('-').reverse().join('/') : '';
  const hr = d => d ? new Date(d).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'}) : '—';
  let h = `<div class="card"><b>${L.length} pedido(s) no histórico</b>
    <div class="kpis"><div class="kpi"><b>${fmtMin(media)}</b><span class="mut">tempo médio</span></div>
      <div class="kpi"><b style="color:var(--red)">${totF}</b><span class="mut">un. em falta</span></div>
      <div class="kpi"><b style="color:var(--blue)">+${totX}</b><span class="mut">un. a mais</span></div></div>
    <p class="mut" style="margin:0">Tempo = do primeiro item separado até “Terminei a separação”. O histórico fica guardado mesmo depois de “Encerrar dia”.</p></div>`;
  const vl = {}; let vB=0, vD=0, vL=0;
  for (const x of L){ if (!x.valor) continue; const m = vl[x.loja] ||= {n:0,b:0,d:0,l:0}; m.n++; m.b += x.valor.bruto; m.d += x.valor.desc; m.l += x.valor.liq; vB += x.valor.bruto; vD += x.valor.desc; vL += x.valor.liq; }
  if (Object.keys(vl).length) h += `<div class="card" style="padding:6px 10px"><b style="display:block;padding:8px 0 4px">💰 Vendas por condomínio (histórico)</b><table><tr><th>Condomínio</th><th class="num">Ped.</th><th class="num">Total</th><th class="num">Desconto</th><th class="num">A cobrar</th></tr>${Object.entries(vl).sort((a,b)=>b[1].l-a[1].l).map(([l,m])=>`<tr><td>${esc(l)}</td><td class="num">${m.n}</td><td class="num">${brl(m.b)}</td><td class="num" style="color:var(--red)">− ${brl(m.d)}</td><td class="num"><b>${brl(m.l)}</b></td></tr>`).join('')}<tr><td><b>Total</b></td><td></td><td class="num"><b>${brl(vB)}</b></td><td class="num" style="color:var(--red)"><b>− ${brl(vD)}</b></td><td class="num"><b style="color:var(--green)">${brl(vL)}</b></td></tr></table></div>`;
  if (Object.keys(porLoja).length > 1) h += `<div class="card"><b>Tempo médio por loja</b><table style="margin-top:6px">${Object.entries(porLoja).sort((a,b)=>a[0].localeCompare(b[0])).map(([l,v])=>`<tr><td>${esc(l)}</td><td class="num">${v.length} ped.</td><td class="num"><b>${fmtMin(v.reduce((s,x)=>s+x,0)/v.length)}</b></td></tr>`).join('')}</table></div>`;
  h += `<div class="card" style="padding:6px 10px"><b style="display:block;padding:8px 0 4px">Tempo de cada pedido</b><table><tr><th>Data</th><th>Loja</th><th class="num">Início</th><th class="num">Fim</th><th class="num">Tempo</th><th class="num">Unid.</th></tr>${L.map(x=>`<tr><td>${esc(dt(x.data))}</td><td>${esc(x.loja)}</td><td class="num">${hr(x.inicioEm)}</td><td class="num">${hr(x.finalizadoEm)}</td><td class="num"><b>${x.durMin===null||x.durMin===undefined ? '<span class="mut">em andamento</span>' : fmtMin(x.durMin)}</b></td><td class="num">${x.sepU}${x.extraU?` <span style="color:var(--blue)">+${x.extraU}</span>`:''}/${x.pedidoU}</td></tr>`).join('') || '<tr><td colspan="6" class="mut">Nenhum pedido ainda.</td></tr>'}</table></div>`;
  h += `<div class="card" style="padding:6px 10px"><b style="display:block;padding:8px 0 4px">Itens que mais faltam</b><table><tr><th>Produto</th><th class="num">Pedidos</th><th class="num">Un. faltando</th></tr>${topF.map(f=>`<tr><td>${esc(f.desc)}</td><td class="num"><b>${f.vezes}</b></td><td class="num" style="color:var(--red)">${f.un}</td></tr>`).join('') || '<tr><td colspan="3" class="mut">Nenhuma falta registrada.</td></tr>'}</table></div>`;
  h += `<div class="card" style="padding:6px 10px"><b style="display:block;padding:8px 0 4px">Unidades a mais por produto</b><table><tr><th>Produto</th><th class="num">Pedidos</th><th class="num">Un. a mais</th></tr>${topX.map(x=>`<tr><td>${esc(x.desc)}</td><td class="num">${x.vezes}</td><td class="num" style="color:var(--blue);font-weight:700">+${x.un}</td></tr>`).join('') || '<tr><td colspan="3" class="mut">Nenhum acréscimo registrado.</td></tr>'}</table></div>`;
  app.innerHTML = h;
}

function renderLote(app){
  const d = S.cur;
  const ps = [...S.pedidos.values()].filter(p => (p.criadoEm||'').slice(0,10) === d).sort((a,b)=>a.loja.localeCompare(b.loja));
  $('#title').textContent = 'Lista consolidada';
  const map = new Map();
  for (const p of ps) for (const it of p.itens){
    const k = normEan(it.ean);
    const m = map.get(k) || {ean: it.ean, desc: it.desc, cat: it.cat, tot: 0, sep: 0, por: {}};
    m.tot += it.qtd + (it.extra||0); m.sep += Math.min(it.sep, it.qtd) + (it.extra||0); m.por[p.loja] = (m.por[p.loja]||0) + it.qtd + (it.extra||0);
    map.set(k, m);
  }
  const rows = [...map.values()].sort((a,b) => a.cat.localeCompare(b.cat) || a.desc.localeCompare(b.desc));
  const totU = rows.reduce((s,r)=>s+r.tot,0);
  let h = `<div class="card"><b>${ps.length} lojas · ${rows.length} produtos · ${totU} unidades</b>
    <p class="mut" style="margin:6px 0 0">Pegue cada produto <b>uma vez</b> no total e depois distribua nas caixas de cada loja (em cada pedido você confere bipando).</p></div>`;
  let cat = null;
  h += `<div class="card" style="padding:6px 10px"><table><tr><th>Produto</th><th class="num">Total</th><th>Por loja</th></tr>`;
  for (const r of rows){
    if (r.cat !== cat){ h += `<tr><td colspan="3" class="cat" style="border:0;padding-top:14px">${esc(r.cat)}</td></tr>`; cat = r.cat; }
    const done = r.sep >= r.tot;
    h += `<tr style="${done?'opacity:.5':''}"><td><b>${esc(r.desc)}</b><div class="mut">${esc(r.ean)}</div></td><td class="num"><b style="font-size:18px">${r.tot}</b>${r.sep?`<div class="mut">${r.sep} sep.</div>`:''}</td>
      <td class="mut" style="font-size:13px">${Object.entries(r.por).map(([l,q])=>esc(l.split(' ')[0])+': <b>'+q+'</b>').join('<br>')}</td></tr>`;
  }
  app.innerHTML = h + `</table></div>`;
}

/* ===================== Utilidades de tela ===================== */
function editQtd(k){
  const p = S.pedidos.get(S.cur); const it = p.itens.find(x=>x.k===k);
  modal(`<b>${esc(it.desc)}</b><p class="mut">Pedido: ${it.qtd}. Quantas foram separadas?</p>
    <input id="qIn" type="number" inputmode="numeric" min="0" max="${it.qtd}" value="${it.sep||it.qtd}" style="width:100%;font-size:24px;padding:12px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink)">
    <div class="row" style="margin-top:12px;justify-content:flex-end"><button data-on="fechar">Cancelar</button><button class="pri" id="qOk">Salvar</button></div>`);
  const inp = $('#qIn'); inp.select();
  const ok = () => { const v = Math.min(it.qtd, Math.max(0, parseInt(inp.value)||0)); closeModal(); setSep(p, k, v, v < it.qtd); };
  $('#qOk').onclick = ok; inp.onkeydown = e => { if (e.key==='Enter') ok(); };
}
function trocaFmt(fmt, btn){
  document.querySelectorAll('#fmtTabs button').forEach(b=>b.classList.remove('on')); btn.classList.add('on');
  $('#expTxt').value = exportText(S.pedidos.get(S.cur), fmt);
}
function initDownload(){ $('#dlBtn')?.classList.remove('hide'); }
function baixar(){
  const p = S.pedidos.get(S.cur);
  const blob = new Blob(['\ufeff' + exportText(p,'csv')], {type:'text/csv;charset=utf-8'});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = 'pedido_' + p.picklist + '_' + p.loja.replace(/\W+/g,'_') + '.csv';
  document.body.appendChild(a); a.click(); setTimeout(()=>{ URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
async function copiar(t){
  try{ await navigator.clipboard.writeText(t); toast('Copiado!', 'ok'); }
  catch(e){ toast('Não consegui copiar automaticamente — selecione o texto e copie.', 'warn'); }
}
function msg(t, kind){ const m = $('#scanMsg'); if (!m) return; m.className = 'msg ' + kind; m.textContent = t; }
function flashItem(k){ const el = document.getElementById('it-'+k); if (!el) return; el.classList.add('flash'); el.scrollIntoView({block:'center', behavior:'smooth'}); setTimeout(()=>el.classList.remove('flash'), 900); }
let actx = null;
function beep(ok){
  try{ actx = actx || new (window.AudioContext||window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain(); o.connect(g); g.connect(actx.destination);
    o.frequency.value = ok ? 1250 : 220; g.gain.value = .08; o.start(); o.stop(actx.currentTime + (ok ? .08 : .35));
  }catch(e){}
  try{ navigator.vibrate && navigator.vibrate(ok ? 40 : [120,60,120]); }catch(e){}
}
function modal(html){ closeModal(); const d = document.createElement('div'); d.className='modal'; d.id='modal'; d.innerHTML = `<div class="card">${html}</div>`; d.onclick = e => { if (e.target===d) closeModal(); }; document.body.appendChild(d); }
function closeModal(){ $('#modal')?.remove(); }
function confirmar(texto, botao, fn){
  modal(`<p style="margin-top:0">${esc(texto)}</p><div class="row" style="justify-content:flex-end"><button data-on="fechar">Cancelar</button><button class="pri" id="cOk">${esc(botao)}</button></div>`);
  $('#cOk').onclick = () => { closeModal(); fn(); };
}
let toastT;
function toast(t, kind='ok'){
  let el = $('#toast'); if (!el){ el = document.createElement('div'); el.id='toast'; el.style.cssText='position:fixed;left:50%;bottom:18px;transform:translateX(-50%);max-width:92%;z-index:30;box-shadow:0 4px 16px rgba(0,0,0,.2)'; document.body.appendChild(el); }
  el.className = 'msg ' + kind; el.textContent = t; clearTimeout(toastT); toastT = setTimeout(()=>el.remove(), 4000);
}

/* ===================== Câmera (leitor de código de barras) ===================== */
let camStream = null, camLoop = null, camLast = {code:'', t:0}, zx = null;
async function abrirCamera(){
  const box = document.createElement('div'); box.id = 'cam';
  box.innerHTML = `<video playsinline muted></video><div class="alvo"></div>
    <div class="camtop"><button data-on="fecharCamera">✕ Fechar</button><span style="color:#fff;font-size:14px">Aponte para o código de barras</span></div>
    <div class="camlast"><div class="msg warn" id="camMsg">Procurando código…</div></div>`;
  document.body.appendChild(box);
  const video = box.querySelector('video');
  try{
    camStream = await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment', width:{ideal:1280}, height:{ideal:720}}, audio:false});
  }catch(e){ fecharCamera(); toast('Não consegui abrir a câmera. Libere a permissão de câmera para este app.', 'err'); return; }
  video.srcObject = camStream; await video.play().catch(()=>{});
  const onCode = code => {
    const now = Date.now();
    if (code === camLast.code && now - camLast.t < 1500) return; // evita contar 2x o mesmo bipe
    camLast = {code, t: now};
    bipar(code);
    const m = $('#scanMsg'), cm = $('#camMsg');
    if (m && cm){ cm.className = m.className; cm.textContent = m.textContent; }
  };
  if ('BarcodeDetector' in window){
    let det;
    try{ det = new BarcodeDetector({formats:['ean_13','ean_8','upc_a','upc_e','code_128','code_39','itf']}); }catch(e){ det = new BarcodeDetector(); }
    const tick = async () => {
      if (!camStream) return;
      try{ const r = await det.detect(video); if (r.length) onCode(r[0].rawValue); }catch(e){}
      camLoop = setTimeout(tick, 150);
    };
    tick();
  } else {
    try{
      if (!window.ZXing) await loadScript('https://unpkg.com/@zxing/library@0.21.3/umd/index.min.js');
      zx = new ZXing.BrowserMultiFormatReader();
      zx.decodeFromStream(camStream, video, (res) => { if (res) onCode(res.getText()); });
    }catch(e){ $('#camMsg').textContent = 'Este aparelho não lê código pela câmera. Use o leitor ou digite.'; }
  }
}
function fecharCamera(){
  clearTimeout(camLoop); camLoop = null;
  try{ zx && zx.reset(); }catch(e){} zx = null;
  if (camStream){ camStream.getTracks().forEach(t => t.stop()); camStream = null; }
  $('#cam')?.remove();
}

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')){
  navigator.serviceWorker.register('sw.js').catch(()=>{});
}

// Arrastar a planilha (do Downloads ou da barra de downloads) para dentro do app, no computador
let dragN = 0;
document.addEventListener('dragenter', e => { if ([...(e.dataTransfer?.types||[])].includes('Files')){ dragN++; document.body.classList.add('arrastando'); } });
document.addEventListener('dragleave', () => { if (--dragN <= 0){ dragN = 0; document.body.classList.remove('arrastando'); } });
document.addEventListener('dragover', e => { if ([...(e.dataTransfer?.types||[])].includes('Files')) e.preventDefault(); });
document.addEventListener('drop', e => {
  const f = e.dataTransfer?.files?.[0]; if (!f) return;
  e.preventDefault(); dragN = 0; document.body.classList.remove('arrastando');
  importarArquivo(f);
});

render();
initStore();
checarCompartilhado();
