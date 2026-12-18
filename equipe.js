/* =====================================================================
   Lelê Supermercados — Equipe e login por funcionário (Etapa 1 da segurança)
   Carregado depois do script principal: <script src="equipe.js"></script>

   - Tela de login (usuário + senha) quando o aparelho não está conectado.
     Cada funcionário tem a sua conta, criada pelo gerente na tela "Equipe".
   - Tela "Equipe" (só gerente): criar funcionário, trocar função, trocar senha,
     desativar / reativar. Tudo passa pelas Cloud Functions (functions/index.js):
     o navegador não consegue dar função a ninguém sozinho.
   - Funcionário desativado: o servidor bloqueia a conta e revoga o acesso;
     o próprio app também percebe e desconecta o celular.

   Transição (config.js > transicao.anonimo = true): enquanto estiver ligado,
   quem não entrou continua usando o app como antes (anônimo). No dia da troca,
   desliga (false) e todo mundo passa a entrar com usuário e senha.
   ===================================================================== */
(function(){
  if (typeof S === 'undefined') return;

  const EQ = {lista: [], sub: null, subEu: null};
  window.EQ = EQ;
  const ROLES = {gerente: 'Gerente', separador: 'Separador', recebimento: 'Recebimento', caixa: 'Caixa'};
  EQ.ROLES = ROLES;
  const loja = () => CFG.loja || 'lele';
  const emailDe = u => String(u || '').trim().toLowerCase() + '@' + loja() + '.equipe.invalid';
  EQ.emailDe = emailDe;
  const inp = 'width:100%;padding:12px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink);font-size:16px;margin-bottom:8px';

  /* ---------- Cloud Functions ---------- */
  let fnsP = null;
  function fns(){
    if (!fnsP) fnsP = loadScript(FB + 'firebase-functions-compat.js').then(() => {
      const f = firebase.app().functions('southamerica-east1');
      if (S.emu) f.useEmulator('127.0.0.1', 5001);
      return f;
    });
    return fnsP;
  }
  EQ.chamar = async (nome, dados) => (await (await fns()).httpsCallable(nome)(dados || {})).data;
  const erroFn = e => (e && e.message) || 'erro desconhecido';

  /* ---------- Depois de entrar (chamado pelo index.html) ---------- */
  EQ.aoEntrar = async (u, claims) => {
    EQ.esconderLogin();
    EQ.parar();
    if (!u || u.isAnonymous) return;
    // Funcionário: o nome dele passa a ser o "quem lançou" (antes era digitado no celular).
    if (claims.role && claims.role !== 'gerente' && u.displayName){
      try{ localStorage.setItem('bx.func', u.displayName); }catch(e){}
      if (window.BX) BX.func = u.displayName;
    }
    // Desativado pelo gerente: desconecta este celular na hora.
    if (claims.role) EQ.subEu = S.db.collection('equipe').doc(u.uid).onSnapshot(d => {
      if (d.exists && d.data().ativo === false){
        toast('Seu acesso foi desativado. Fale com o gerente.', 'err');
        S.auth.signOut();
      }
    }, () => {});
    // Gerente antigo (só e-mail da lista, sem função gravada): ganha a função "gerente" uma vez.
    const email = String(u.email || '').toLowerCase();
    const daLista = (CFG.gerentes || []).map(x => x.toLowerCase()).includes(email);
    if (!claims.role && daLista && u.emailVerified && !sessionStorage.getItem('eq.gi')){
      sessionStorage.setItem('eq.gi', '1');
      try{
        await EQ.chamar('gerenteInicial');
        await u.getIdToken(true);
        toast('Acesso de gerente atualizado.', 'ok');
        setTimeout(() => location.reload(), 800);
      }catch(e){ console.warn('gerenteInicial', e); }
    }
  };

  /* ---------- Tela de login ---------- */
  EQ.mostrarLogin = () => {
    EQ.parar();
    if ($('#eqLogin')) return;
    const d = document.createElement('div');
    d.id = 'eqLogin';
    d.style.cssText = 'position:fixed;inset:0;z-index:25;background:var(--bg);display:flex;align-items:center;justify-content:center;padding:16px;overflow:auto';
    d.innerHTML = `<div class="card" style="max-width:400px;width:100%">
      <div style="text-align:center;margin-bottom:10px"><img src="logo-lele.png" alt="" style="max-height:56px" onerror="this.remove()"></div>
      <b style="font-size:18px">Entrar</b>
      <p class="mut" style="margin:4px 0 12px">Use o usuário e a senha que o gerente te passou.</p>
      <form id="eqLgForm" autocomplete="on">
        <input id="eqLgU" name="username" placeholder="usuário (ex.: joao)" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" style="${inp}">
        <input id="eqLgS" name="password" type="password" placeholder="senha" autocomplete="current-password" style="${inp}">
        <button class="pri" type="submit" id="eqLgOk" style="width:100%">Entrar</button>
      </form>
      <p class="mut" style="text-align:center;margin:14px 0 0"><a href="#" id="eqLgGer" style="color:var(--mut)">Sou gerente (entrar com e-mail)</a></p></div>`;
    document.body.appendChild(d);
    $('#eqLgGer').onclick = ev => { ev.preventDefault(); $('#modeBadge').click(); };
    $('#eqLgForm').onsubmit = async ev => {
      ev.preventDefault();
      const u = $('#eqLgU').value.trim(), s = $('#eqLgS').value;
      if (!u || !s){ toast('Digite usuário e senha.', 'err'); return; }
      const b = $('#eqLgOk'); b.disabled = true;
      try{ await S.auth.signInWithEmailAndPassword(emailDe(u), s); }
      catch(e){
        const c = e.code || '';
        toast(c === 'auth/user-disabled' ? 'Seu acesso está desativado. Fale com o gerente.'
          : c === 'auth/too-many-requests' ? 'Muitas tentativas. Espere alguns minutos e tente de novo.'
          : c === 'auth/network-request-failed' ? 'Sem internet. Tente de novo.'
          : 'Usuário ou senha incorretos.', 'err');
        b.disabled = false;
      }
    };
    setTimeout(() => $('#eqLgU')?.focus(), 50);
  };
  EQ.esconderLogin = () => { $('#eqLogin')?.remove(); };
  // Troca de conta: para de acompanhar a equipe e o próprio cadastro
  EQ.parar = () => {
    if (EQ.subEu){ EQ.subEu(); EQ.subEu = null; }
    if (EQ.sub){ EQ.sub(); EQ.sub = null; EQ.lista = []; }
  };

  /* ---------- Tela Equipe (só gerente) ---------- */
  function assinar(){
    if (EQ.sub || !S.db || !S.admin) return;
    EQ.sub = S.db.collection('equipe').where('loja', '==', loja()).onSnapshot(snap => {
      EQ.lista = snap.docs.map(d => ({uid: d.id, ...d.data()})).sort((a, b) => (b.ativo - a.ativo) || String(a.nome).localeCompare(String(b.nome)));
      EQ.erro = ''; desenharLista();
    }, e => { EQ.erro = e.code || e.message; desenharLista(); });
  }

  const senhaAleatoria = () => { const a = new Uint32Array(1); crypto.getRandomValues(a); return String(a[0] % 1e8).padStart(8, '0'); };
  const opcoesRole = sel => Object.entries(ROLES).map(([k, v]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${esc(v)}</option>`).join('');

  function renderEquipe(app){
    $('#title').textContent = 'Equipe';
    if (!S.admin){ app.innerHTML = '<div class="card">Só o gerente vê esta tela.</div>'; return; }
    // Formulário desenhado uma vez só (não apaga o que está sendo digitado quando a lista muda)
    if (!app.querySelector('#eqForm')){
      app.innerHTML = `
      <div class="card" id="eqForm"><b>Novo funcionário</b>
        <p class="mut" style="margin:4px 0 10px">Cada pessoa entra com o próprio usuário e senha. Quem sai da loja: toque em "Desativar" (perde o acesso na hora).</p>
        <input id="eqNome" placeholder="nome (ex.: João Silva)" maxlength="40" style="${inp}">
        <input id="eqUser" placeholder="usuário para entrar (ex.: joao)" maxlength="20" autocapitalize="none" autocorrect="off" spellcheck="false" style="${inp}">
        <select id="eqRole" style="${inp}">${opcoesRole('separador')}</select>
        <div class="row" style="gap:8px"><input id="eqSenha" placeholder="senha (8 ou mais)" maxlength="64" style="${inp};flex:1;margin-bottom:0"><button id="eqGerar" type="button">Gerar</button></div>
        <button class="pri" id="eqCriar" style="width:100%;margin-top:10px">Criar acesso</button></div>
      <div id="eqLista"></div>`;
      $('#eqGerar').onclick = () => { $('#eqSenha').value = senhaAleatoria(); };
      $('#eqCriar').onclick = criar;
    }
    assinar();
    desenharLista();
  }

  function desenharLista(){
    const box = $('#eqLista'); if (!box || S.view !== 'equipe') return;
    const ativos = EQ.lista.filter(p => p.ativo !== false), inativos = EQ.lista.filter(p => p.ativo === false);
    const linha = p => `<div class="card" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap${p.ativo === false ? ';opacity:.6' : ''}">
        <div style="flex:1;min-width:160px"><b>${esc(p.nome)}</b><div class="mut">${esc(ROLES[p.role] || p.role)} · ${p.tipo === 'email' ? 'e-mail' : 'usuário'}: ${esc(p.usuario)}${p.ativo === false ? ' · <b style="color:var(--red)">desativado</b>' : ''}</div></div>
        ${p.uid === S.uid ? '<span class="mut">você</span>' : `
        <button data-eq="role" data-uid="${esc(p.uid)}" style="min-height:36px;padding:6px 10px">Função</button>
        ${p.tipo === 'email' ? '' : `<button data-eq="senha" data-uid="${esc(p.uid)}" style="min-height:36px;padding:6px 10px">Nova senha</button>`}
        <button data-eq="${p.ativo === false ? 'reativar' : 'desativar'}" data-uid="${esc(p.uid)}" class="${p.ativo === false ? '' : 'warn'}" style="min-height:36px;padding:6px 10px">${p.ativo === false ? 'Reativar' : 'Desativar'}</button>`}
      </div>`;
    box.innerHTML = `
      ${EQ.erro ?`<div class="msg err">Não consegui ler a equipe (${esc(EQ.erro)}). As regras novas já foram publicadas no Firebase?</div>` : ''}
      <h3 style="margin:16px 0 8px">Ativos (${ativos.length})</h3>${ativos.map(linha).join('') || '<p class="mut">Ninguém cadastrado ainda.</p>'}
      ${inativos.length ? `<h3 style="margin:16px 0 8px">Desativados (${inativos.length})</h3>${inativos.map(linha).join('')}` : ''}`;
    box.querySelectorAll('[data-eq]').forEach(b => b.onclick = () => acao(b.dataset.eq, b.dataset.uid));
  }

  async function criar(){
    const nome = $('#eqNome').value.trim(), usuario = $('#eqUser').value.trim().toLowerCase(), role = $('#eqRole').value, senha = $('#eqSenha').value;
    if (nome.length < 2){ toast('Digite o nome.', 'err'); return; }
    if (!/^[a-z0-9][a-z0-9._-]{2,19}$/.test(usuario)){ toast('Usuário: 3 a 20 letras sem acento ou números (ex.: joao.silva).', 'err'); return; }
    if (senha.length < 8){ toast('A senha precisa ter pelo menos 8 caracteres.', 'err'); return; }
    const b = $('#eqCriar'); b.disabled = true; b.textContent = 'Criando…';
    try{
      await EQ.chamar('equipeCriar', {nome, usuario, role, senha});
      ['#eqNome', '#eqUser', '#eqSenha'].forEach(s => { const el = $(s); if (el) el.value = ''; });
      modal(`<b>Acesso criado</b><p>Entregue para <b>${esc(nome)}</b>:</p>
        <div class="card" style="font-size:18px">Usuário: <b>${esc(usuario)}</b><br>Senha: <b>${esc(senha)}</b></div>
        <p class="mut">Anote agora: a senha não aparece de novo. Se esquecer, use "Nova senha".</p>
        <div class="row" style="justify-content:flex-end"><button class="pri" onclick="closeModal()">OK</button></div>`);
    }catch(e){ toast('Não criei: ' + erroFn(e), 'err'); }
    b.disabled = false; b.textContent = 'Criar acesso';
  }

  function acao(tipo, uid){
    const p = EQ.lista.find(x => x.uid === uid); if (!p) return;
    if (tipo === 'desativar') return confirmar('Desativar ' + p.nome + '? O celular dele perde o acesso na hora.', 'Desativar', () => atualizar(uid, {ativo: false}, 'Desativado.'));
    if (tipo === 'reativar') return atualizar(uid, {ativo: true}, 'Reativado.');
    if (tipo === 'senha'){
      const s = senhaAleatoria();
      return confirmar('Criar uma senha nova para ' + p.nome + '? A senha antiga deixa de funcionar.', 'Criar senha', async () => {
        if (await atualizar(uid, {senha: s}, '')) modal(`<b>Senha nova</b><div class="card" style="font-size:18px">Usuário: <b>${esc(p.usuario)}</b><br>Senha: <b>${esc(s)}</b></div><p class="mut">Anote e entregue.</p><div class="row" style="justify-content:flex-end"><button class="pri" onclick="closeModal()">OK</button></div>`);
      });
    }
    if (tipo === 'role'){
      modal(`<b>Função de ${esc(p.nome)}</b><select id="eqNovoRole" style="${inp};margin-top:10px">${opcoesRole(p.role)}</select>
        <div class="row" style="justify-content:flex-end"><button onclick="closeModal()">Cancelar</button><button class="pri" id="eqRoleOk">Salvar</button></div>`);
      $('#eqRoleOk').onclick = () => { const r = $('#eqNovoRole').value; closeModal(); if (r !== p.role) atualizar(uid, {role: r}, 'Função trocada. Vale da próxima vez que o celular dele abrir o app.'); };
    }
  }
  async function atualizar(uid, dados, ok){
    try{ await EQ.chamar('equipeAtualizar', {uid, ...dados}); if (ok) toast(ok, 'ok'); return true; }
    catch(e){ toast('Não salvei: ' + erroFn(e), 'err'); return false; }
  }

  /* ---------- Atalho no painel do gerente ---------- */
  function cartaoMenu(){
    const app = $('#app'); if (!S.admin || !app || app.querySelector('#eqAtalho')) return;
    const ats = app.querySelectorAll('.atalho'); if (!ats.length) return;
    const d = document.createElement('div');
    d.className = 'card pedido atalho'; d.id = 'eqAtalho'; d.onclick = () => go('equipe');
    d.innerHTML = `<div class="ic" style="background:#EEE"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#333" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3"/><path d="M3 20c0-3 3-5 6-5s6 2 6 5"/><circle cx="17" cy="9" r="2.5"/><path d="M16 15c3 0 5 2 5 4"/></svg></div>
      <div style="flex:1"><h3>Equipe</h3><div class="mut">Criar o acesso de cada funcionário, trocar senha, desativar quem saiu.</div></div><b style="font-size:22px;color:var(--mut)">›</b>`;
    ats[ats.length - 1].after(d);
  }

  /* ---------- Encaixe no app ---------- */
  const renderAnt = render, backAnt = $('#back').onclick;
  render = function(){
    if (S.view === 'equipe'){ $('#back').classList.remove('hide'); return renderEquipe($('#app')); }
    const r = renderAnt.apply(this, arguments);
    if (S.view === 'menu') cartaoMenu();
    return r;
  };
  $('#back').onclick = () => S.view === 'equipe' ? go('menu') : backAnt && backAnt();
  if (location.hash === '#equipe' && !/shared=1/.test(location.search)) S.view = 'equipe';
  render();
})();
