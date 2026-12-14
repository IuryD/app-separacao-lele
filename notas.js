/* =====================================================================
   Lelê Supermercados — Notas que chegaram (confirmação do recebimento)
   Módulo extra do app. Carregado depois de financeiro.js:
   <script src="notas.js"></script>

   - Lista as NF-e de fornecedores que estão no Avanço como PRÉ-NOTA
     (vindas do manifesto do destinatário) e que ainda vão chegar na loja.
   - Quem recebe entra com PIN de 4 números (igual ao recebimento do
     hortifruti) e marca o check "Chegou". Fica gravado quem recebeu e a hora.
   - Dá para bipar o código de barras da DANFE (chave de 44 números):
     o app acha a nota e já abre a confirmação.
   - PINs próprios desta aba (config/pinsNotas). O gerente cadastra/remove
     aqui mesmo ou copia os PINs do hortifruti.
   - Lista vem do Avanço: NT.sincronizar([...]) com o gerente logado
     (rotina do Claude). Não mexe no que já foi confirmado.
   - Link direto: .../#notas
   - Dados: coleção "notasEntrada" (id = chave de acesso).
   ===================================================================== */
(function(){
  if (typeof S === 'undefined' || typeof render !== 'function') return;

  // pins/pinsHorti: listas antigas em config · lista/listaHorti: o que o gerente vê (ver pins.js)
  const NT = {sess: null, pins: [], pinsHorti: [], lista: [], listaHorti: [], subG: null, notas: new Map(), sub: null, subPins: null, filtro: 'chegar', busca: '', pin: '', abrir: null, aviso: ''};
  window.NT = NT;
  // Só entram notas emitidas a partir desta data (as de novembro/2026 ficam de fora)
  NT.desde = '2026-12-01';
  try{ const ss = JSON.parse(localStorage.getItem('nt.sess') || 'null'); if (ss && Date.now() - ss.t < 12 * 3600e3) NT.sess = ss; }catch(e){}

  const real = v => 'R$ ' + (+v || 0).toLocaleString('pt-BR', {minimumFractionDigits: 2, maximumFractionDigits: 2});
  const dig = s => String(s || '').replace(/\D/g, '');
  const dataBR = iso => iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) : '';
  const horaBR = iso => { if (!iso) return ''; const d = new Date(iso); return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const diasDesde = iso => iso ? Math.floor((Date.now() - new Date(iso)) / 864e5) : 0;
  const quem = () => NT.sess ? NT.sess.nome : (S.admin ? 'Gerente' : '');
  const liberado = () => !!NT.sess || S.admin;

  /* ---------- Dados ---------- */
  function assinar(){
    if (!S.db || !S.uid) return;
    if (!NT.subPins){
      NT.subPins = [
        S.db.collection('config').doc('pinsNotas').onSnapshot(d => { NT.pins = (d.exists && d.data().lista) || []; if (NT.subG) NT.subG.forEach(x => x.juntar()); else redesenhar(); }, () => {}),
        S.db.collection('config').doc('pinsHorti').onSnapshot(d => { NT.pinsHorti = (d.exists && d.data().lista) || []; if (NT.subG) NT.subG.forEach(x => x.juntar()); }, () => {})
      ];
    }
    if (S.admin && !NT.subG) NT.subG = [PINS.assinarGerente('notas', () => NT.pins, l => { NT.lista = l; redesenhar(); }),
                                        PINS.assinarGerente('horti', () => NT.pinsHorti, l => { NT.listaHorti = l; redesenhar(); })];
    if (!S.admin && NT.subG){ NT.subG.forEach(x => x.parar()); NT.subG = null; NT.lista = []; NT.listaHorti = []; }
    if (!NT.sub && liberado()){
      // Para chegar: todas · Chegaram: só os últimos 15 dias
      const desde = new Date(Date.now() - 15 * 864e5).toISOString();
      // cada consulta guarda o que ela vê; a lista é a união das três (nota que sai de uma consulta só some se não estiver em outra)
      const vistas = [new Map(), new Map(), new Map()];
      const juntar = () => { NT.notas = new Map(); vistas.forEach(m => m.forEach((v, k) => NT.notas.set(k, v))); };
      const aplicar = q => snap => { vistas[q] = new Map(snap.docs.map(d => [d.id, {id: d.id, ...d.data()}])); juntar(); NT.aviso = ''; redesenhar(); };
      const erro = e => { NT.sub = null; NT.aviso = 'Não consegui ler as notas (' + (e.code || e.message) + '). Se aparecer "permission-denied", falta publicar a regra "notasEntrada" no Firebase.'; redesenhar(); };
      NT.sub = [S.db.collection('notasEntrada').where('status', '==', 'aguardando').onSnapshot(aplicar(0), erro),
                S.db.collection('notasEntrada').where('semBoleto', '==', true).onSnapshot(aplicar(1), erro),
                S.db.collection('notasEntrada').where('recebidoEm', '>=', desde).onSnapshot(aplicar(2), erro)];
    }
  }
  const aChegar = () => [...NT.notas.values()].filter(n => n.status === 'aguardando' && (n.emissao || '') >= NT.desde).sort((a, b) => (b.emissao || '').localeCompare(a.emissao || ''));
  const chegaram = () => [...NT.notas.values()].filter(n => n.status === 'chegou').sort((a, b) => (b.recebidoEm || '').localeCompare(a.recebidoEm || ''));

  /* ---------- PIN ---------- */
  async function digitarPin(d){
    if (d === 'C') NT.pin = ''; else if (d === '<') NT.pin = NT.pin.slice(0, -1); else if (NT.pin.length < 4) NT.pin += d;
    const el = $('#ntDots'); if (el) el.textContent = '●'.repeat(NT.pin.length) + '○'.repeat(4 - NT.pin.length);
    if (NT.pin.length === 4){
      const pin = NT.pin; NT.pin = '';
      const nome = await PINS.conferir('notas', pin, NT.pins);
      if (nome === null){ toast('PIN incorreto.', 'err'); try{ beep(false); }catch(e){} render(); return; }
      NT.sess = {nome, t: Date.now()}; localStorage.setItem('nt.sess', JSON.stringify(NT.sess)); render();
    }
  }

  /* ---------- Confirmar chegada ---------- */
  function acharPorCodigo(code){
    const c = dig(code);
    if (c.length === 44) return NT.notas.get(c) || null;
    if (!c) return null;
    const l = aChegar().filter(n => dig(n.numero) === c.replace(/^0+/, '') || dig(n.numero).replace(/^0+/, '') === c.replace(/^0+/, ''));
    return l.length === 1 ? l[0] : null;
  }
  function bipar(code){
    if ($('#cam') && typeof fecharCamera === 'function') fecharCamera();
    const n = acharPorCodigo(code);
    if (!n){ toast(dig(code).length === 44 ? 'Essa nota não está na lista do Avanço. Avise o gerente.' : 'Nota não encontrada.', 'err'); try{ beep(false); }catch(e){} return; }
    if (n.status === 'chegou'){ toast('NF ' + n.numero + ' já foi recebida por ' + (n.recebidoPor || '—') + ' em ' + horaBR(n.recebidoEm) + '.', 'warn'); return; }
    try{ beep(true); }catch(e){}
    NT.abrir = n.id; NT.busca = ''; render();
  }
  async function confirmar(id){
    const n = NT.notas.get(id); if (!n) return;
    const conf = $('#ntConf')?.value || 'ok';
    const obs = ($('#ntObs')?.value || '').trim();
    const semBoleto = !!$('#ntSemBoleto')?.checked;
    if (conf !== 'ok' && !obs){ toast('Escreva o que aconteceu (ex.: faltou 1 caixa).', 'err'); $('#ntObs')?.focus(); return; }
    const btn = $('#ntOk'); if (btn) btn.disabled = true;
    try{
      await S.db.collection('notasEntrada').doc(id).update({status: 'chegou', recebidoPor: quem(), recebidoEm: new Date().toISOString(), conf, obs, semBoleto, boletoEm: '', boletoPor: ''});
      toast('Recebida: NF ' + n.numero + ' · ' + n.fornecedor + (semBoleto ? ' · SEM BOLETO' : ''), semBoleto ? 'warn' : 'ok'); NT.abrir = null; render();
    }catch(e){ toast('Não salvou: ' + e.message, 'err'); if (btn) btn.disabled = false; }
  }
  function desfazer(id){
    const n = NT.notas.get(id); if (!n) return;
    if (!S.admin && n.recebidoPor !== quem()){ toast('Só quem recebeu ou o gerente pode desfazer.', 'err'); return; }
    if (!confirm('Desfazer o recebimento da NF ' + n.numero + ' (' + n.fornecedor + ')?')) return;
    S.db.collection('notasEntrada').doc(id).update({status: 'aguardando', recebidoPor: '', recebidoEm: '', conf: '', obs: '', semBoleto: false, boletoEm: '', boletoPor: ''}).catch(e => toast('Erro: ' + e.message, 'err'));
  }

  function boletoChegou(id){
    const n = NT.notas.get(id); if (!n) return;
    if (!confirm('O boleto da NF ' + n.numero + ' (' + n.fornecedor + ') chegou?')) return;
    S.db.collection('notasEntrada').doc(id).update({semBoleto: false, boletoEm: new Date().toISOString(), boletoPor: quem()}).then(() => toast('Boleto anotado.', 'ok')).catch(e => toast('Erro: ' + e.message, 'err'));
  }

  /* ---------- Sincronizar com o Avanço (gerente / rotina do Claude) ----------
     lista: [{chave, numero, serie, fornecedor, valor, emissao (ISO ou dd/mm/aaaa hh:mm), manif, situacao}]
     - Nota nova entra como "aguardando".
     - Nota que já existe: atualiza só os dados do Avanço (não mexe em status/quem recebeu).
     - Nota aguardando que saiu da pré-nota no Avanço fica marcada lancadaAvanco = true (continua na lista até alguém confirmar). */
  NT.sincronizar = async (lista, opc = {}) => {
    if (!S.admin) throw new Error('Entre como gerente.');
    const agora = new Date().toISOString();
    const isoDe = s => { if (!s) return ''; if (/^\d{4}-/.test(s)) return s; const m = String(s).match(/(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2}))?/); return m ? `${m[3]}-${m[2]}-${m[1]}T${m[4] || '00'}:${m[5] || '00'}:00` : ''; };
    const existentes = new Map((await S.db.collection('notasEntrada').where('status', '==', 'aguardando').get()).docs.map(d => [d.id, d.data()]));
    const vistos = new Set(); let novas = 0, atual = 0, saiu = 0;
    let lote = S.db.batch(), n = 0;
    const flush = async () => { if (n){ await lote.commit(); lote = S.db.batch(); n = 0; } };
    for (const x of lista){
      const id = dig(x.chave); if (id.length !== 44) continue;
      if (isoDe(x.emissao) && isoDe(x.emissao) < NT.desde) continue;
      vistos.add(id);
      const dados = {chave: id, numero: String(x.numero || ''), serie: String(x.serie ?? ''), fornecedor: String(x.fornecedor || '').replace(/&amp;/g, '&'), cnpj: id.slice(6, 20),
        valor: +x.valor || 0, emissao: isoDe(x.emissao), manif: x.manif || '', situacao: x.situacao || 'Pré Nota', lancadaAvanco: false, sincEm: agora};
      const ref = S.db.collection('notasEntrada').doc(id);
      const doc = existentes.get(id) || (await ref.get().then(d => d.exists ? d.data() : null));
      if (doc){ lote.set(ref, dados, {merge: true}); atual++; }
      else { lote.set(ref, {...dados, status: 'aguardando', recebidoPor: '', recebidoEm: '', conf: '', obs: '', criadoEm: agora}); novas++; }
      if (++n >= 400) await flush();
    }
    if (opc.completa !== false){
      for (const [id, d] of existentes){ if (!vistos.has(id) && !d.lancadaAvanco){ lote.set(S.db.collection('notasEntrada').doc(id), {lancadaAvanco: true, situacao: 'Lançada no Avanço', sincEm: agora}, {merge: true}); saiu++; if (++n >= 400) await flush(); } }
    }
    await flush();
    await S.db.collection('config').doc('notasSync').set({em: agora, qtd: lista.length});
    return {novas, atualizadas: atual, saiuDaPreNota: saiu};
  };

  /* ---------- Tela ---------- */
  function cartaoNota(n){
    const atraso = diasDesde(n.emissao);
    const tag = n.lancadaAvanco ? '<span class="st" style="background:var(--blue-bg);color:var(--blue)">já lançada no Avanço</span>'
      : atraso >= 7 ? `<span class="st" style="background:var(--red-bg);color:var(--red)">${atraso} dias</span>` : '';
    if (n.status === 'chegou'){
      const prob = n.conf && n.conf !== 'ok';
      return `<div class="item ${prob || n.semBoleto ? 'parcial' : 'ok'}"><div><div class="d"><b>${esc(n.fornecedor)}</b></div>
        <div class="e">NF ${esc(n.numero)} · ${real(n.valor)} · emitida ${dataBR(n.emissao)}</div>
        <div class="e" style="color:var(--green)">✓ ${esc(n.recebidoPor || '—')} · ${horaBR(n.recebidoEm)}${prob ? ` · <b style="color:var(--amber)">${n.conf === 'falta' ? 'Faltou mercadoria' : n.conf === 'avaria' ? 'Avaria' : 'Divergência'}</b>` : ''}</div>
        ${n.semBoleto ? `<div class="e"><span class="st" style="background:var(--amber-bg);color:var(--amber)">⚠ SEM BOLETO</span> <a href="#" onclick="NT.boletoChegou('${n.id}');return false" style="color:var(--blue)">boleto chegou</a></div>` : n.boletoEm ? `<div class="e">Boleto chegou depois · ${esc(n.boletoPor || '')} · ${horaBR(n.boletoEm)}</div>` : ''}
        ${n.obs ? `<div class="e">“${esc(n.obs)}”</div>` : ''}</div>
        ${(S.admin || n.recebidoPor === quem()) ? `<button class="ghost" onclick="NT.desfazer('${n.id}')" style="font-size:13px;min-height:36px">Desfazer</button>` : '<span></span>'}</div>`;
    }
    if (NT.abrir === n.id){
      return `<div class="card" style="border:2px solid var(--green)"><div style="font-weight:700;font-size:18px">${esc(n.fornecedor)}</div>
        <div class="mut">NF ${esc(n.numero)} · série ${esc(n.serie)} · ${real(n.valor)} · emitida ${dataBR(n.emissao)}</div>
        <div style="margin-top:10px;display:grid;gap:6px">
          <label style="display:flex;gap:8px;align-items:center"><input type="radio" name="ntc" value="ok" checked onchange="$('#ntConf').value=this.value"> Chegou tudo certo</label>
          <label style="display:flex;gap:8px;align-items:center"><input type="radio" name="ntc" value="falta" onchange="$('#ntConf').value=this.value"> Chegou, mas faltou mercadoria</label>
          <label style="display:flex;gap:8px;align-items:center"><input type="radio" name="ntc" value="avaria" onchange="$('#ntConf').value=this.value"> Chegou com avaria / produto errado</label>
          <input type="hidden" id="ntConf" value="ok">
          <label style="display:flex;gap:8px;align-items:center;margin-top:4px;padding:10px;border-radius:10px;background:var(--amber-bg);color:var(--amber);font-weight:600"><input type="checkbox" id="ntSemBoleto" style="width:22px;height:22px"> Nota veio SEM boleto</label>
          <input id="ntObs" placeholder="Observação (obrigatória se teve problema)" style="padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink)">
        </div>
        <div class="row" style="margin-top:10px"><button onclick="NT.fechar()" style="flex:1">Cancelar</button><button class="pri" id="ntOk" onclick="NT.confirmar('${n.id}')" style="flex:2">✓ Confirmar chegada</button></div>
        <div class="mut" style="margin-top:6px">Recebendo como <b>${esc(quem())}</b></div></div>`;
    }
    return `<div class="item"><div><div class="d"><b>${esc(n.fornecedor)}</b> ${tag}</div>
      <div class="e">NF ${esc(n.numero)} · ${real(n.valor)} · emitida ${dataBR(n.emissao)}</div></div>
      <button onclick="NT.abrirNota('${n.id}')" aria-label="Marcar que chegou" style="min-width:96px;font-weight:600;border:2px solid var(--green);color:var(--green)">☐ Chegou</button></div>`;
  }

  function renderNotas(app){
    $('#title').textContent = 'Notas que chegaram';
    assinar();
    if (!liberado()){
      app.innerHTML = `<div class="card" style="text-align:center;max-width:340px;margin:20px auto">
        <div style="font-size:34px">📦</div><b style="font-size:18px">Digite seu PIN</b>
        <div class="mut">Confirmação das notas que chegaram na loja</div>
        <div id="ntDots" style="font-size:30px;letter-spacing:10px;margin:12px 0">○○○○</div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">${['1','2','3','4','5','6','7','8','9','C','0','<'].map(k => `<button data-k="${k}" style="font-size:24px;min-height:60px">${k === '<' ? '⌫' : k}</button>`).join('')}</div>
        <p class="mut" style="margin-top:12px">Sem PIN? O gerente cadastra nesta mesma tela.</p></div>`;
      app.querySelectorAll('[data-k]').forEach(b => b.onclick = () => digitarPin(b.dataset.k));
      return;
    }
    app.innerHTML = `<div id="ntRoot"></div>`;
    desenhar();
  }

  function desenhar(){
    const root = $('#ntRoot'); if (!root) return;
    const ac = aChegar(), ch = chegaram(), hj = new Date().toDateString();
    const hoje = ch.filter(n => new Date(n.recebidoEm).toDateString() === hj);
    const sb = [...NT.notas.values()].filter(n => n.status === 'chegou' && n.semBoleto).sort((a, b) => (a.recebidoEm || '').localeCompare(b.recebidoEm || ''));
    let h = `<div class="row" style="margin-bottom:8px"><span class="mut" style="flex:1">Recebendo como <b>${esc(quem())}</b></span>${NT.sess ? `<button onclick="NT.sair()" style="min-height:36px;padding:6px 12px;font-size:14px">Sair</button>` : ''}</div>`;
    if (NT.aviso) h += `<div class="msg err" style="margin-bottom:8px">${esc(NT.aviso)}</div>`;
    h += `<div class="scan"><div class="scanrow"><input id="ntScan" inputmode="search" autocomplete="off" placeholder="Bipe a DANFE ou busque fornecedor / nº da NF" value="${esc(NT.busca)}"><button class="cam" onclick="abrirCamera()" aria-label="Ler a DANFE com a câmera"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#1D1F24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><circle cx="12" cy="12" r="3.5"/></svg></button></div></div>`;
    // recebidas: todos veem só as de hoje (zera na virada do dia); o gerente tem a aba Últimos 15 dias
    if (NT.filtro === 'historico' && !S.admin) NT.filtro = 'chegaram';
    h += `<div class="tabs" style="margin:10px 0"><button class="${NT.filtro === 'chegar' ? 'on' : ''}" onclick="NT.aba('chegar')">Para chegar (${ac.length})</button><button class="${NT.filtro === 'chegaram' ? 'on' : ''}" onclick="NT.aba('chegaram')">Chegaram hoje (${hoje.length})</button>${S.admin ? `<button class="${NT.filtro === 'historico' ? 'on' : ''}" onclick="NT.aba('historico')">Últimos 15 dias (${ch.length})</button>` : ''}${sb.length ? `<button class="${NT.filtro === 'semboleto' ? 'on' : ''}" onclick="NT.aba('semboleto')" style="${NT.filtro === 'semboleto' ? '' : 'color:var(--amber);border-color:var(--amber)'}">Sem boleto (${sb.length})</button>` : ''}</div>`;
    const q = NT.busca.toLowerCase();
    const filtrar = l => q && !/^\d{44}$/.test(dig(q)) ? l.filter(n => (n.fornecedor || '').toLowerCase().includes(q) || String(n.numero).includes(q)) : l;
    let lista = filtrar(NT.filtro === 'chegar' ? ac : NT.filtro === 'semboleto' ? sb : NT.filtro === 'historico' ? ch : hoje);
    if (NT.abrir && NT.filtro === 'chegar'){ const a = NT.notas.get(NT.abrir); if (a && a.status === 'aguardando') lista = [a, ...lista.filter(n => n.id !== a.id)]; }
    h += lista.length ? lista.map(cartaoNota).join('') : `<div class="mut" style="padding:10px 2px">${NT.filtro === 'chegar' ? (NT.notas.size || NT.sub ? 'Nenhuma nota esperando chegar.' : 'Carregando…') : NT.filtro === 'semboleto' ? 'Nenhuma nota sem boleto.' : NT.filtro === 'historico' ? 'Nenhuma nota recebida nos últimos 15 dias.' : 'Nenhuma nota recebida hoje.'}</div>`;
    if (S.admin){
      const pinsTxt = NT.lista.length ? `<table style="margin-top:6px">${NT.lista.map((p, i) => `<tr><td>${esc(p.nome)}</td><td class="num"><button class="ghost" onclick="NT.removerPin(${i})" style="color:var(--red);min-height:32px">Remover</button></td></tr>`).join('')}</table>` : '<div class="mut" style="margin:6px 0">Nenhum cadastrado.</div>';
      h += `<div class="card" style="margin-top:14px"><b>Quem pode receber nota (PIN)</b>${pinsTxt}
        <div class="row" style="margin-top:8px;flex-wrap:nowrap"><input id="ntNome" placeholder="Nome" style="flex:2;min-width:0;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink)">
        <input id="ntPin" inputmode="numeric" maxlength="4" placeholder="PIN" style="flex:1;min-width:0;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink)">
        <button class="pri" onclick="NT.addPin()" style="min-height:40px">Adicionar</button></div>
        ${NT.listaHorti.some(p => !NT.lista.some(x => x.hash === p.hash)) ? `<button onclick="NT.copiarHorti()" style="margin-top:8px;width:100%">Copiar os PINs do recebimento do hortifruti (${NT.listaHorti.length})</button>` : ''}
        <p class="mut" style="margin:8px 0 0">A lista de notas vem do Avanço (pré-notas do manifesto). Peça ao Claude "atualizar notas do recebimento" para puxar as novas.${NT.syncEm ? ' Última atualização: ' + horaBR(NT.syncEm) + '.' : ''}</p></div>`;
    }
    root.innerHTML = h;
    const sc = $('#ntScan');
    sc.oninput = () => { const v = sc.value; if (/^\d{44}$/.test(dig(v)) && dig(v).length === v.trim().length) return; NT.busca = v.trim(); desenhar(); const n = $('#ntScan'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); };
    sc.onkeydown = e => { if (e.key === 'Enter'){ const v = sc.value.trim(); sc.value = ''; NT.busca = ''; if (dig(v).length === 44 || /^\d+$/.test(v)) bipar(v); else desenhar(); } };
    if (NT.abrir) setTimeout(() => $('#ntObs')?.scrollIntoView({block: 'center'}), 50);
  }

  function redesenhar(){
    if (S.view === 'menu'){ $('#ntAtalho')?.remove(); cartaoMenu(); return; }
    if (S.view !== 'notas') return;
    if (!$('#ntRoot') || !liberado()) return render();
    if (document.activeElement && document.activeElement.id === 'ntObs') return;   // não apaga o que está sendo digitado
    desenhar();
  }

  NT.abrirNota = id => { NT.abrir = id; desenhar(); };
  NT.fechar = () => { NT.abrir = null; desenhar(); };
  NT.confirmar = confirmar;
  NT.desfazer = desfazer;
  NT.boletoChegou = boletoChegou;
  NT.aba = f => { NT.filtro = f; NT.abrir = null; desenhar(); };
  NT.sair = () => { NT.sess = null; localStorage.removeItem('nt.sess'); render(); };
  NT.addPin = async () => {
    const nome = $('#ntNome').value.trim(), pin = $('#ntPin').value.trim();
    if (!nome || !/^\d{4}$/.test(pin)){ toast('Digite o nome e um PIN de 4 números.', 'err'); return; }
    const hash = await PINS.hash(pin);
    if (NT.lista.some(p => p.hash === hash)){ toast('Esse PIN já é de outra pessoa. Escolha outro.', 'err'); return; }
    await PINS.adicionar('notas', nome, hash, NT.pins).then(() => toast('PIN de ' + nome + ' cadastrado.', 'ok')).catch(e => toast('Erro: ' + e.message, 'err'));
  };
  NT.removerPin = i => { const p = NT.lista[i]; if (!confirm('Remover o PIN de ' + p.nome + '?')) return; PINS.remover('notas', p, NT.pins).catch(e => toast('Erro: ' + e.message, 'err')); };
  NT.copiarHorti = async () => {
    const novos = NT.listaHorti.filter(p => !NT.lista.some(x => x.hash === p.hash));
    if (!confirm('Copiar ' + novos.length + ' PIN(s) do hortifruti: ' + novos.map(p => p.nome).join(', ') + '?')) return;
    try{
      if (PINS.regraOk){ for (const p of novos) await PINS.adicionar('notas', p.nome, p.hash, NT.pins); }
      else await S.db.collection('config').doc('pinsNotas').set({lista: [...NT.pins, ...novos.map(p => ({nome: p.nome, hash: p.hash}))]});
      toast('PINs copiados.', 'ok');
    }catch(e){ toast('Erro: ' + e.message, 'err'); }
  };

  /* ---------- Atalho na tela inicial ---------- */
  function cartaoMenu(){
    const app = $('#app'); if (!app || app.querySelector('#ntAtalho')) return;
    const ats = app.querySelectorAll('.atalho'); if (!ats.length) return;
    const n = aChegar().length;
    const d = document.createElement('div');
    d.className = 'card pedido atalho'; d.id = 'ntAtalho'; d.onclick = () => go('notas');
    d.innerHTML = `<div class="ic" style="background:#E4EDF8"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#1D4F91" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7l9-4 9 4v10l-9 4-9-4z"/><path d="M8 12l3 3 5-6"/></svg></div>
      <div style="flex:1"><h3>Notas que chegaram</h3><div class="mut">${liberado() && n ? `<b>${n}</b> nota(s) para chegar · ` : ''}Confirmar a entrega dos fornecedores (entra com PIN).</div></div><b style="font-size:22px;color:var(--mut)">›</b>`;
    const horti = [...ats].find(a => /go\('horti'\)/.test(a.getAttribute('onclick') || ''));
    (horti || ats[ats.length - 1]).after(d);
  }

  /* ---------- Encaixe no app ---------- */
  const renderAnt = render, biparAnt = window.bipar, backAnt = $('#back').onclick;
  render = function(){
    if (S.view === 'notas'){ $('#back').classList.remove('hide'); return renderNotas($('#app')); }
    const r = renderAnt.apply(this, arguments);
    if (S.view === 'menu') cartaoMenu();
    return r;
  };
  if (typeof biparAnt === 'function') window.bipar = bipar_ => S.view === 'notas' && liberado() ? bipar(bipar_) : biparAnt(bipar_);
  $('#back').onclick = () => S.view === 'notas' ? go('menu') : backAnt && backAnt();
  // Última atualização vinda do Avanço (para o gerente)
  const syncT = setInterval(() => { if (S.db && S.uid && S.admin){ clearInterval(syncT); S.db.collection('config').doc('notasSync').onSnapshot(d => { NT.syncEm = d.exists ? d.data().em : ''; }, () => {}); } }, 2000);

  // Link direto .../#notas
  if (location.hash === '#notas' && !/shared=1/.test(location.search)) S.view = 'notas';
  render();
})();
