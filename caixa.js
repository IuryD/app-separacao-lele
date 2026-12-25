/* =====================================================================
   Lelê Supermercados — Frente de caixa (cancelamentos e fechamentos)
   Módulo extra do app. Carregado depois de notas.js:
   <script src="caixa.js"></script>

   - Aba CANCELAMENTOS: a fiscal registra cada cancelamento de cupom ou
     item (PDV, operadora, valor) e escolhe o MOTIVO. Fica gravado quem
     registrou e a hora.
   - Aba FECHAMENTOS: a fiscal manda a foto do cupom "Fechamento do
     Operador" de cada caixa (até 3 fotos), com dinheiro contado e
     sangria final opcionais. A rotina do Claude "Fechamento do dia"
     lê daqui (CX.resumoDia / CX.foto), sem o Iury mandar foto.
   - Painel do gerente: cartão "Cancelamentos hoje" com o valor ao vivo.
   - Entrada por PIN de 4 números (PINs próprios, tipo "caixa").
   - Link direto: .../#caixa
   - Dados: caixaCancel, caixaFech, caixaFotos (1 foto por documento,
     comprimida para caber no limite de 1 MB do Firestore).
   ===================================================================== */
(function(){
  if (typeof S === 'undefined' || typeof render !== 'function') return;

  const CX = {sess: null, pins: [], lista: [], subG: null, cancel: new Map(), fech: new Map(), desc: new Map(), abrirDesc: null, sub: null, aba: 'cancel', pin: '', form: null, aviso: '', enviando: false, preparando: 0};
  window.CX = CX;
  CX.motivosDesc = ['Preço da etiqueta / gôndola menor', 'Oferta não carregou no PDV', 'Produto avariado / perto do vencimento', 'Arredondamento / troco', 'Desconto autorizado pela gerência', 'Compra de funcionário', 'Outro'];
  CX.motivos = ['Cliente desistiu', 'Erro de bipagem / digitação', 'Preço diferente da gôndola', 'Pagamento recusado / faltou dinheiro', 'Produto com defeito / vencido', 'Teste / treinamento', 'Outro'];
  try{ const ss = JSON.parse(localStorage.getItem('cx.sess') || 'null'); if (ss && Date.now() - ss.t < 12 * 3600e3) CX.sess = ss; }catch(e){}

  const real = v => 'R$ ' + (+v || 0).toLocaleString('pt-BR', {minimumFractionDigits: 2, maximumFractionDigits: 2});
  const num = s => { s = String(s ?? '').trim().replace(/[^\d,.-]/g, ''); if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.'); return +s || 0; };
  const p2 = n => String(n).padStart(2, '0');
  const diaDe = d => d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
  const hoje = () => diaDe(new Date());
  const diaBR = d => d ? d.slice(8, 10) + '/' + d.slice(5, 7) : '';
  const hora = iso => { if (!iso) return ''; const d = new Date(iso); return p2(d.getHours()) + ':' + p2(d.getMinutes()); };
  const quem = () => CX.sess ? CX.sess.nome : (S.admin ? 'Gerente' : '');
  const liberado = () => !!CX.sess || S.admin;
  const inp = 'padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink);width:100%;box-sizing:border-box;font-size:16px';
  const lsG = (k, d) => { try{ return localStorage.getItem(k) || d; }catch(e){ return d; } };
  const lsS = (k, v) => { try{ localStorage.setItem(k, v); }catch(e){} };

  /* ---------- Dados ---------- */
  function assinar(){
    if (!S.db || !S.uid) return;
    if (S.admin && !CX.subG) CX.subG = PINS.assinarGerente('caixa', () => CX.pins, l => { CX.lista = l; redesenhar(); });
    if (!S.admin && CX.subG){ CX.subG.parar(); CX.subG = null; CX.lista = []; }
    if (!CX.sub && liberado()){
      // fiscal vê só o dia; gerente vê os últimos 31 dias
      const desde = S.admin ? diaDe(new Date(Date.now() - 31 * 864e5)) : hoje();
      CX.subAdmin = S.admin;
      const erro = e => { CX.sub = null; CX.aviso = 'Não consegui ler a frente de caixa (' + (e.code || e.message) + '). Se aparecer "permission-denied", falta publicar as regras caixaCancel / caixaFech / caixaFotos no Firebase.'; redesenhar(); };
      CX.sub = [
        S.db.collection('caixaCancel').where('dia', '>=', desde).onSnapshot(s => { CX.cancel = new Map(s.docs.map(d => [d.id, {id: d.id, ...d.data()}])); CX.aviso = ''; redesenhar(); }, erro),
        S.db.collection('caixaFech').where('dia', '>=', desde).onSnapshot({includeMetadataChanges: true}, s => { CX.fech = new Map(s.docs.map(d => [d.id, {id: d.id, ...d.data(), _subindo: d.metadata.hasPendingWrites}])); CX.aviso = ''; redesenhar(); }, erro),
        // descontos e cupons cancelados vindos do Avanço: a fiscal vê os últimos 7 dias (para justificar os que ficaram)
        S.db.collection('caixaDesc').where('dia', '>=', S.admin ? desde : diaDe(new Date(Date.now() - 7 * 864e5))).onSnapshot(s => { CX.desc = new Map(s.docs.map(d => [d.id, {id: d.id, ...d.data()}])); redesenhar(); }, () => {})
      ];
    }
  }
  const doDia = (m, dia) => [...m.values()].filter(x => x.dia === dia).sort((a, b) => (b.em || '').localeCompare(a.em || ''));
  const pendentes = () => [...CX.desc.values()].filter(d => !d.motivo).sort((a, b) => (b.dia + (b.hora || '')).localeCompare(a.dia + (a.hora || '')));
  const somaDesc = l => l.filter(d => d.tipo === 'desconto').reduce((s, d) => s + (+d.desconto || 0), 0);
  const somaCancel = l => l.reduce((s, c) => s + (+c.valor || 0), 0);
  function porMotivo(l){
    const m = {}; l.forEach(c => { (m[c.motivo] ||= {motivo: c.motivo, v: 0, n: 0}); m[c.motivo].v += +c.valor || 0; m[c.motivo].n++; });
    return Object.values(m).sort((a, b) => b.v - a.v);
  }

  /* ---------- PIN ---------- */
  async function digitarPin(d){
    if (d === 'C') CX.pin = ''; else if (d === '<') CX.pin = CX.pin.slice(0, -1); else if (CX.pin.length < 4) CX.pin += d;
    const el = $('#cxDots'); if (el) el.textContent = '●'.repeat(CX.pin.length) + '○'.repeat(4 - CX.pin.length);
    if (CX.pin.length === 4){
      const pin = CX.pin; CX.pin = '';
      const nome = await PINS.conferir('caixa', pin, CX.pins);
      if (nome === null){ toast('PIN incorreto.', 'err'); try{ beep(false); }catch(e){} render(); return; }
      CX.sess = {nome, t: Date.now()}; lsS('cx.sess', JSON.stringify(CX.sess)); render();
    }
  }

  /* ---------- Cancelamento ---------- */
  async function salvarCancel(){
    const f = {
      pdv: $('#cxPdv').value.trim(), operadora: $('#cxOp').value.trim(), tipo: $('#cxTipo').value,
      cupom: $('#cxCupom').value.trim(), produto: $('#cxProd').value.trim(), valor: num($('#cxValor').value),
      motivo: $('#cxMotivo').value, obs: $('#cxObs').value.trim()
    };
    if (!f.pdv){ toast('Qual caixa (PDV)?', 'err'); $('#cxPdv').focus(); return; }
    if (!f.operadora){ toast('Qual operadora?', 'err'); $('#cxOp').focus(); return; }
    if (!(f.valor > 0)){ toast('Digite o valor cancelado.', 'err'); $('#cxValor').focus(); return; }
    if (f.tipo === 'item' && !f.produto){ toast('Qual produto foi cancelado?', 'err'); $('#cxProd').focus(); return; }
    if (!f.motivo){ toast('Escolha o motivo do cancelamento.', 'err'); return; }
    if (f.motivo === 'Outro' && !f.obs){ toast('Explique o motivo na observação.', 'err'); $('#cxObs').focus(); return; }
    const btn = $('#cxSalvar'); if (btn) btn.disabled = true;
    try{
      const agora = new Date();
      await S.db.collection('caixaCancel').add({...f, dia: diaDe(agora), em: agora.toISOString(), registradoPor: quem()});
      lsS('cx.pdv', f.pdv); lsS('cx.op', f.operadora);
      toast('Cancelamento registrado: ' + real(f.valor) + ' · ' + f.motivo, 'ok');
      CX.form = null; desenhar();
    }catch(e){ toast('Não salvou: ' + e.message, 'err'); if (btn) btn.disabled = false; }
  }
  function apagarCancel(id){
    const c = CX.cancel.get(id); if (!c) return;
    if (!confirm('Apagar o cancelamento de ' + real(c.valor) + ' (' + c.operadora + ', PDV ' + c.pdv + ')?')) return;
    S.db.collection('caixaCancel').doc(id).delete().catch(e => toast('Erro: ' + e.message, 'err'));
  }

  /* ---------- Fechamento (fotos) ---------- */
  // Rascunho do fechamento guardado no celular: se o Android fechar a página quando abre a câmera,
  // ao tocar em "+ Fechamento" de novo as fotos e os campos voltam.
  const RASC = 'cx.rascFech';
  function guardarRascunho(){ try{ if (CX.form && CX.form.tipo === 'fech') sessionStorage.setItem(RASC, JSON.stringify({t: Date.now(), f: CX.form})); }catch(e){} }
  function lerRascunho(){ try{ const r = JSON.parse(sessionStorage.getItem(RASC) || 'null'); return r && Date.now() - r.t < 6 * 3600e3 ? r.f : null; }catch(e){ return null; } }
  function apagarRascunho(){ try{ sessionStorage.removeItem(RASC); }catch(e){} }
  const comPrazo = (p, ms, msg) => Promise.race([p, new Promise((_, n) => setTimeout(() => n(new Error(msg)), ms))]);

  // Abre a foto já reduzida (createImageBitmap com resize gasta pouca memória; foto de 50 MP travava o celular)
  async function abrirImagem(file){
    if (window.createImageBitmap){
      try{
        const b0 = await createImageBitmap(file);
        const k = Math.min(1, 1400 / Math.max(b0.width, b0.height));
        if (k >= 1) return b0;
        const w = Math.round(b0.width * k), h = Math.round(b0.height * k); b0.close && b0.close();
        return await createImageBitmap(file, {resizeWidth: w, resizeHeight: h, resizeQuality: 'high'});
      }catch(e){ /* cai no jeito antigo */ }
    }
    return await new Promise((ok, falha) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); ok(img); };
      img.onerror = () => { URL.revokeObjectURL(url); falha(new Error('não consegui abrir a foto')); };
      img.src = url;
    });
  }
  // Reduz a foto (~1400 px, até ~450 KB): dá para ler o cupom e sobe rápido mesmo com sinal fraco
  async function comprimir(file){
    const img = await abrirImagem(file);
    let lado = 1400, q = 0.7, out = '';
    for (let i = 0; i < 8; i++){
      const k = Math.min(1, lado / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      out = c.toDataURL('image/jpeg', q);
      c.width = c.height = 0;   // libera a memória do canvas
      if (out.length < 450000) break;
      if (q > 0.5) q -= 0.1; else lado = Math.round(lado * 0.85);
    }
    img.close && img.close();
    if (out.length >= 900000) throw new Error('foto grande demais');
    return out;
  }
  async function escolherFotos(input){
    guardarCamposFech();
    const fs = [...(input.files || [])].slice(0, 3 - (CX.form.fotos || []).length);
    input.value = '';
    CX.preparando = fs.length; desenhar();
    for (const f of fs){
      try{ CX.form.fotos.push(await comPrazo(comprimir(f), 30000, 'demorou demais para preparar, tire de novo')); }
      catch(e){ toast('Foto não entrou: ' + e.message, 'err'); }
      CX.preparando--; guardarRascunho(); desenhar();
    }
    CX.preparando = 0; desenhar();
  }
  function guardarCamposFech(){
    if (!CX.form || CX.form.tipo !== 'fech') return;
    ['dia', 'pdv', 'op', 'din', 'sang', 'obs'].forEach(k => { const el = $('#cxF_' + k); if (el) CX.form[k] = el.value; });
    guardarRascunho();
  }
  async function salvarFech(){
    guardarCamposFech();
    const f = CX.form;
    if (CX.preparando){ toast('Espere a foto terminar de preparar.', 'err'); return; }
    if (!f.pdv.trim()){ toast('Qual caixa (PDV)?', 'err'); return; }
    if (!f.op.trim()){ toast('Qual operadora?', 'err'); return; }
    if (!f.fotos.length){ toast('Tire ou importe a foto do cupom de fechamento.', 'err'); return; }
    CX.enviando = true; desenhar();
    // se o app ficou em segundo plano (câmera, WhatsApp) a conexão pode ter sido desligada: religa antes de enviar
    if (S.offPausa){ S.offPausa = false; }
    try{ await S.db.enableNetwork(); }catch(e){}
    const resumo = 'PDV ' + f.pdv.trim() + ' · ' + f.op.trim();
    let envio;
    try{
      const agora = new Date().toISOString();
      const ref = S.db.collection('caixaFech').doc();
      const b = S.db.batch(), ids = [];
      f.fotos.forEach((img, i) => { const r = S.db.collection('caixaFotos').doc(); ids.push(r.id); b.set(r, {fechId: ref.id, idx: i, img, dia: f.dia, em: agora}); });
      b.set(ref, {dia: f.dia, pdv: f.pdv.trim(), operadora: f.op.trim(), fotoIds: ids, dinheiro: f.din ? num(f.din) : null, sangriaFinal: f.sang ? num(f.sang) : null,
        obs: (f.obs || '').trim(), enviadoPor: quem(), em: agora, conferido: false, conferidoPor: '', conferidoEm: ''});
      envio = b.commit();   // fica guardado no celular na hora; sobe quando o servidor confirmar
    }catch(e){ toast('Não enviou: ' + e.message, 'err'); CX.enviando = false; desenhar(); return; }
    lsS('cx.pdv', f.pdv.trim()); lsS('cx.op', f.op.trim());
    let pronto = false;
    try{
      await comPrazo(envio, 20000, 'fila'); pronto = true;
      toast('Fechamento enviado: ' + resumo, 'ok');
    }catch(e){
      if (e.message !== 'fila'){ toast('Não enviou: ' + e.message, 'err'); CX.enviando = false; desenhar(); return; }
      // sinal fraco: não prende a tela; o fechamento fica na fila e sobe sozinho
      toast('Internet lenta: ' + resumo + ' ficou guardado e vai subir sozinho. Pode mandar o próximo, mas não feche o app até aparecer "no servidor".', 'warn');
      envio.then(() => toast('Fechamento subiu: ' + resumo, 'ok')).catch(er => toast('O fechamento ' + resumo + ' NÃO subiu: ' + er.message + '. Mande de novo.', 'err'));
    }
    apagarRascunho();
    CX.form = null; CX.enviando = false; desenhar();
    return pronto;
  }
  async function verFoto(id){
    modal('<div class="mut">Carregando foto…</div>');
    try{
      const img = await CX.foto(id);
      modal(`<img src="${img}" alt="Foto do fechamento" style="width:100%;height:auto;border-radius:8px"><button onclick="closeModal()" style="width:100%;margin-top:8px">Fechar</button>`);
    }catch(e){ modal('<div class="msg err">Não abriu a foto: ' + esc(e.message) + '</div><button onclick="closeModal()" style="width:100%;margin-top:8px">Fechar</button>'); }
  }
  function conferir(id){
    const f = CX.fech.get(id); if (!f) return;
    S.db.collection('caixaFech').doc(id).update(f.conferido ? {conferido: false, conferidoPor: '', conferidoEm: ''} : {conferido: true, conferidoPor: quem(), conferidoEm: new Date().toISOString()}).catch(e => toast('Erro: ' + e.message, 'err'));
  }
  async function apagarFech(id){
    const f = CX.fech.get(id); if (!f) return;
    if (!confirm('Apagar o fechamento do PDV ' + f.pdv + ' (' + f.operadora + ') de ' + diaBR(f.dia) + ', com as fotos?')) return;
    try{
      const b = S.db.batch();
      (f.fotoIds || []).forEach(x => b.delete(S.db.collection('caixaFotos').doc(x)));
      b.delete(S.db.collection('caixaFech').doc(id));
      await b.commit();
    }catch(e){ toast('Erro: ' + e.message, 'err'); }
  }

  /* ---------- Descontos e cupons cancelados vindos do Avanço ---------- */
  async function justificar(id){
    const d = CX.desc.get(id); if (!d) return;
    const motivo = $('#cxDMotivo')?.value || '', obs = ($('#cxDObs')?.value || '').trim();
    if (!motivo){ toast('Escolha o motivo.', 'err'); return; }
    if (motivo === 'Outro' && !obs){ toast('Explique o motivo na observação.', 'err'); $('#cxDObs')?.focus(); return; }
    try{
      await S.db.collection('caixaDesc').doc(id).update({motivo, obs, justificadoPor: quem(), justificadoEm: new Date().toISOString()});
      toast('Justificado: ' + (d.tipo === 'cancelado' ? 'cupom cancelado' : 'desconto de ' + real(d.desconto)), 'ok'); CX.abrirDesc = null; desenhar();
    }catch(e){ toast('Não salvou: ' + e.message, 'err'); }
  }
  /* Sincronizar (gerente / rotina do Claude):
     lista: [{dia:'aaaa-mm-dd', pdv, nnf, docPdv, chave, hora:'hh:mm', tipo:'desconto'|'cancelado', bruta, desconto, liquida,
              itens:[{cod, desc, qtd, un, vUn, vProd, vDesc}], pagamento:[{forma, valor}]}]
     Não mexe em motivo/obs/quem justificou. */
  CX.sincronizarDescontos = async lista => {
    if (!S.admin) throw new Error('Entre como gerente.');
    const agora = new Date().toISOString(); let novos = 0, atual = 0;
    let lote = S.db.batch(), n = 0;
    for (const x of lista){
      const id = String(x.chave || '').replace(/\D/g, '').length === 44 ? String(x.chave).replace(/\D/g, '') : `${x.dia}_${x.pdv}_${x.nnf}`;
      const dados = {dia: x.dia, pdv: String(x.pdv || ''), nnf: String(x.nnf || ''), docPdv: String(x.docPdv || ''), chave: String(x.chave || ''), hora: x.hora || '',
        tipo: x.tipo === 'cancelado' ? 'cancelado' : 'desconto', bruta: +x.bruta || 0, desconto: +x.desconto || 0, liquida: +x.liquida || 0,
        itens: (x.itens || []).slice(0, 80).map(i => ({cod: String(i.cod || ''), desc: String(i.desc || ''), qtd: +i.qtd || 0, un: i.un || '', vUn: +i.vUn || 0, vProd: +i.vProd || 0, vDesc: +i.vDesc || 0})),
        pagamento: (x.pagamento || []).map(p => ({forma: String(p.forma || ''), valor: +p.valor || 0})), sincEm: agora};
      const ref = S.db.collection('caixaDesc').doc(id);
      const ex = CX.desc.get(id) || (await ref.get().then(d => d.exists ? d.data() : null));
      if (ex){ lote.set(ref, dados, {merge: true}); atual++; }
      else { lote.set(ref, {...dados, motivo: '', obs: '', justificadoPor: '', justificadoEm: '', criadoEm: agora}); novos++; }
      if (++n >= 400){ await lote.commit(); lote = S.db.batch(); n = 0; }
    }
    if (n) await lote.commit();
    await S.db.collection('config').doc('caixaDescSync').set({em: agora, qtd: lista.length});
    return {novos, atualizados: atual, pendentes: pendentes().length};
  };

  /* ---------- Para a rotina do Claude (gerente logado) ---------- */
  CX.foto = async id => { const d = await S.db.collection('caixaFotos').doc(id).get(); if (!d.exists) throw new Error('foto não existe'); return d.data().img; };
  // Resumo do dia: cancelamentos (total, por motivo, por operadora) e fechamentos enviados
  CX.resumoDia = async (dia = hoje()) => {
    const [c, f, ds] = await Promise.all([S.db.collection('caixaCancel').where('dia', '==', dia).get(), S.db.collection('caixaFech').where('dia', '==', dia).get(), S.db.collection('caixaDesc').where('dia', '==', dia).get()]);
    const av = ds.docs.map(d => ({id: d.id, ...d.data()}));
    const canc = c.docs.map(d => ({id: d.id, ...d.data()}));
    const porOp = {}; canc.forEach(x => { (porOp[x.operadora] ||= {operadora: x.operadora, v: 0, n: 0}); porOp[x.operadora].v += +x.valor || 0; porOp[x.operadora].n++; });
    return {dia, cancelTotal: Math.round(somaCancel(canc) * 100) / 100, cancelQtd: canc.length, porMotivo: porMotivo(canc), porOperadora: Object.values(porOp).sort((a, b) => b.v - a.v),
      cancelamentos: canc, fechamentos: f.docs.map(d => ({id: d.id, ...d.data()})),
      descontoTotal: Math.round(somaDesc(av) * 100) / 100, descontos: av.filter(x => x.tipo === 'desconto'), cuponsCancelados: av.filter(x => x.tipo === 'cancelado'), semJustificativa: av.filter(x => !x.motivo).length};
  };
  // Mostra todas as fotos de fechamento do dia, grandes, numa tela só (para ler/print)
  CX.mostrarFotos = async (dia = hoje()) => {
    const r = await CX.resumoDia(dia); let h = '';
    for (const f of r.fechamentos){
      h += `<h3 style="margin:16px 0 4px">PDV ${esc(f.pdv)} · ${esc(f.operadora)}${f.dinheiro != null ? ' · dinheiro ' + real(f.dinheiro) : ''}${f.sangriaFinal != null ? ' · sangria ' + real(f.sangriaFinal) : ''}</h3>`;
      for (const id of f.fotoIds || []) h += `<img src="${await CX.foto(id)}" style="width:100%;max-width:900px;display:block;margin:6px 0">`;
    }
    const w = document.createElement('div'); w.id = 'cxFotosDia'; w.style.cssText = 'position:fixed;inset:0;overflow:auto;background:#fff;color:#000;z-index:9999;padding:12px';
    w.innerHTML = `<button onclick="this.parentNode.remove()" style="position:sticky;top:0">Fechar</button><h2>Fechamentos ${diaBR(dia)} (${r.fechamentos.length})</h2>` + (h || '<p>Nenhum fechamento enviado.</p>');
    $('#cxFotosDia')?.remove(); document.body.appendChild(w);
    return r.fechamentos.length;
  };

  /* ---------- Tela ---------- */
  function renderCaixa(app){
    $('#title').textContent = 'Frente de caixa';
    if (CX.sub && CX.subAdmin !== S.admin){ CX.sub.forEach(f => f()); CX.sub = null; }
    assinar();
    if (!liberado()){
      app.innerHTML = `<div class="card" style="text-align:center;max-width:340px;margin:20px auto">
        <div style="font-size:34px">🧾</div><b style="font-size:18px">Digite seu PIN</b>
        <div class="mut">Cancelamentos e fechamentos de caixa</div>
        <div id="cxDots" style="font-size:30px;letter-spacing:10px;margin:12px 0">○○○○</div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">${['1','2','3','4','5','6','7','8','9','C','0','<'].map(k => `<button data-k="${k}" style="font-size:24px;min-height:60px">${k === '<' ? '⌫' : k}</button>`).join('')}</div>
        <p class="mut" style="margin-top:12px">Sem PIN? O gerente cadastra nesta mesma tela.</p></div>`;
      app.querySelectorAll('[data-k]').forEach(b => b.onclick = () => digitarPin(b.dataset.k));
      return;
    }
    app.innerHTML = `<div id="cxRoot"></div>`;
    desenhar();
  }

  function formCancel(){
    return `<div class="card" style="border:2px solid var(--red)"><b style="font-size:17px">Novo cancelamento</b>
      <div style="display:grid;grid-template-columns:1fr 2fr;gap:8px;margin-top:10px">
        <input id="cxPdv" inputmode="numeric" placeholder="PDV nº" value="${esc(lsG('cx.pdv', ''))}" style="${inp}">
        <input id="cxOp" placeholder="Operadora" value="${esc(lsG('cx.op', ''))}" style="${inp}">
      </div>
      <div class="tabs" style="margin:10px 0"><button id="cxT_item" class="on" onclick="CX.tipo('item')">Item</button><button id="cxT_cupom" onclick="CX.tipo('cupom')">Cupom inteiro</button></div>
      <input type="hidden" id="cxTipo" value="item">
      <div style="display:grid;gap:8px">
        <input id="cxProd" placeholder="Produto cancelado" style="${inp}">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <input id="cxValor" inputmode="decimal" placeholder="Valor R$" style="${inp};font-weight:700">
          <input id="cxCupom" inputmode="numeric" placeholder="Nº cupom (opcional)" style="${inp}">
        </div>
        <b style="margin-top:4px">Por que cancelou?</b>
        <div style="display:flex;flex-wrap:wrap;gap:6px">${CX.motivos.map(m => `<button class="cxMot" data-m="${esc(m)}" onclick="CX.motivo(this)" style="min-height:40px;font-size:14px;padding:6px 10px">${esc(m)}</button>`).join('')}</div>
        <input type="hidden" id="cxMotivo" value="">
        <input id="cxObs" placeholder="Explique (obrigatório se for “Outro”)" style="${inp}">
      </div>
      <div class="row" style="margin-top:10px"><button onclick="CX.fecharForm()" style="flex:1">Voltar</button><button class="pri" id="cxSalvar" onclick="CX.salvarCancel()" style="flex:2">Registrar cancelamento</button></div>
      <div class="mut" style="margin-top:6px">Registrando como <b>${esc(quem())}</b></div></div>`;
  }

  function formFech(){
    const f = CX.form;
    return `<div class="card" style="border:2px solid var(--blue)"><b style="font-size:17px">Enviar fechamento de caixa</b>
      <div style="display:grid;grid-template-columns:1fr 1fr 2fr;gap:8px;margin-top:10px">
        <input id="cxF_dia" type="date" value="${esc(f.dia)}" style="${inp};grid-column:1/-1">
        <input id="cxF_pdv" inputmode="numeric" placeholder="PDV nº" value="${esc(f.pdv)}" style="${inp}">
        <input id="cxF_op" placeholder="Operadora" value="${esc(f.op)}" style="${inp};grid-column:2/-1">
      </div>
      <b style="display:block;margin-top:10px">Foto do cupom “Fechamento do Operador”</b>
      <div class="mut" style="font-size:13px">Tire na hora ou importe da galeria (ex.: fotos que chegaram pelo WhatsApp). Confira a data e o PDV/operadora impressos na fita.</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">
        ${f.fotos.map((img, i) => `<div style="position:relative"><img src="${img}" alt="Foto ${i + 1}" style="width:88px;height:118px;object-fit:cover;border-radius:8px;border:1px solid var(--line)"><button onclick="CX.tirarFoto(${i})" aria-label="Tirar esta foto" style="position:absolute;top:2px;right:2px;min-height:28px;padding:0 8px;background:#fff;color:var(--red)">✕</button></div>`).join('')}
        ${CX.preparando ? `<div style="width:88px;height:118px;border:2px dashed var(--blue);border-radius:8px;display:flex;align-items:center;justify-content:center;color:var(--blue);font-size:13px;text-align:center">⏳<br>Preparando foto…</div>` : ''}
        ${f.fotos.length < 3 && !CX.preparando ? `<label style="width:88px;height:118px;border:2px dashed var(--line);border-radius:8px;display:flex;flex-direction:column;align-items:center;justify-content:center;cursor:pointer;color:var(--mut);font-size:13px;text-align:center">📷<br>${f.fotos.length ? 'Mais uma' : 'Tirar foto'}<input type="file" accept="image/*" capture="environment" style="display:none" onchange="CX.escolherFotos(this)"></label><label style="width:88px;height:118px;border:2px dashed var(--line);border-radius:8px;display:flex;flex-direction:column;align-items:center;justify-content:center;cursor:pointer;color:var(--mut);font-size:13px;text-align:center">🖼️<br>Da galeria<input type="file" accept="image/*" multiple style="display:none" onchange="CX.escolherFotos(this)"></label>` : ''}
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px">
        <input id="cxF_din" inputmode="decimal" placeholder="Dinheiro contado R$" value="${esc(f.din)}" style="${inp}">
        <input id="cxF_sang" inputmode="decimal" placeholder="Sangria final R$" value="${esc(f.sang)}" style="${inp}">
        <input id="cxF_obs" placeholder="Observação (falta, sobra, POS, etc.)" value="${esc(f.obs)}" style="${inp};grid-column:1/-1">
      </div>
      <div class="row" style="margin-top:10px"><button onclick="CX.fecharForm()" style="flex:1" ${CX.enviando ? 'disabled' : ''}>Voltar</button><button class="pri" onclick="CX.salvarFech()" style="flex:2" ${CX.enviando || CX.preparando ? 'disabled' : ''}>${CX.enviando ? 'Enviando…' : CX.preparando ? 'Preparando foto…' : 'Enviar fechamento'}</button></div>
      <div class="mut" style="margin-top:6px">Enviando como <b>${esc(quem())}</b></div></div>`;
  }

  function cartaoCancel(c){
    return `<div class="item"><div><div class="d"><b>${real(c.valor)}</b> · ${c.tipo === 'cupom' ? 'Cupom inteiro' : esc(c.produto || 'Item')}</div>
      <div class="e">PDV ${esc(c.pdv)} · ${esc(c.operadora)}${c.cupom ? ' · cupom ' + esc(c.cupom) : ''} · ${hora(c.em)}${CX.aba === 'hist' ? ' · ' + diaBR(c.dia) : ''}</div>
      <div class="e"><span class="st" style="background:var(--red-bg);color:var(--red)">${esc(c.motivo)}</span>${c.obs ? ' “' + esc(c.obs) + '”' : ''}</div>
      <div class="e">Registrado por ${esc(c.registradoPor || '—')}</div></div>
      ${S.admin ? `<button class="ghost" onclick="CX.apagarCancel('${c.id}')" style="font-size:13px;min-height:36px;color:var(--red)">Apagar</button>` : '<span></span>'}</div>`;
  }

  function cartaoDesc(d){
    const canc = d.tipo === 'cancelado';
    const cab = `<div class="d"><b>${canc ? 'Cupom cancelado · ' + real(d.bruta) : 'Desconto ' + real(d.desconto)}</b> · PDV ${esc(d.pdv)} · ${diaBR(d.dia)} ${esc(d.hora || '')}</div>
      <div class="e">Cupom ${esc(d.docPdv || '')} · NFC-e ${esc(d.nnf)} · compra ${real(d.bruta)}${canc ? '' : ' → paga ' + real(d.liquida)}${(d.pagamento || []).length ? ' · ' + d.pagamento.map(p => esc(p.forma)).join(' + ') : ''}</div>`;
    const itens = (d.itens || []).length ? `<table style="margin-top:6px;font-size:13px">${d.itens.map(i => `<tr style="${i.vDesc ? 'background:var(--amber-bg);font-weight:600' : ''}"><td>${esc(i.desc)}</td><td class="num">${(+i.qtd).toLocaleString('pt-BR')} ${esc(i.un)}</td><td class="num">${real(i.vProd)}</td><td class="num" style="color:var(--red)">${i.vDesc ? '−' + real(i.vDesc) : ''}</td></tr>`).join('')}</table>` : '<div class="mut">Itens ainda não carregados.</div>';
    if (d.motivo) return `<div class="item ok"><div>${cab}<div class="e"><span class="st" style="background:var(--green-bg,#e3f1e8);color:var(--green)">${esc(d.motivo)}</span>${d.obs ? ' “' + esc(d.obs) + '”' : ''} · ${esc(d.justificadoPor || '')} ${hora(d.justificadoEm)}</div></div><span></span></div>`;
    if (CX.abrirDesc === d.id){
      const mots = canc ? CX.motivos : CX.motivosDesc;
      return `<div class="card" style="border:2px solid var(--amber)">${cab}${itens}
        <b style="display:block;margin-top:10px">Por que ${canc ? 'cancelou' : 'deu o desconto'}?</b>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">${mots.map(m => `<button class="cxDMot" data-m="${esc(m)}" onclick="CX.motivoDesc(this)" style="min-height:40px;font-size:14px;padding:6px 10px">${esc(m)}</button>`).join('')}</div>
        <input type="hidden" id="cxDMotivo" value="">
        <input id="cxDObs" placeholder="Observação (obrigatória se for “Outro”)" style="${inp};margin-top:8px">
        <div class="row" style="margin-top:10px"><button onclick="CX.fecharDesc()" style="flex:1">Voltar</button><button class="pri" onclick="CX.justificar('${d.id}')" style="flex:2">Salvar justificativa</button></div>
        <div class="mut" style="margin-top:6px">Justificando como <b>${esc(quem())}</b></div></div>`;
    }
    return `<div class="item"><div>${cab}${itens}</div><button onclick="CX.abrirD('${d.id}')" style="min-width:96px;font-weight:600;border:2px solid var(--amber);color:var(--amber)">Justificar</button></div>`;
  }

  function cartaoFech(f){
    const fotos = (f.fotoIds || []).map((id, i) => `<button onclick="CX.verFoto('${id}')" style="min-height:34px;padding:4px 10px;font-size:13px">📷 ${i + 1}</button>`).join(' ');
    return `<div class="item ${f.conferido ? 'ok' : ''}"><div><div class="d"><b>PDV ${esc(f.pdv)} · ${esc(f.operadora)}</b>${CX.aba === 'hist' ? ' · ' + diaBR(f.dia) : ''}</div>
      <div class="e">${f.dinheiro != null ? 'Dinheiro ' + real(f.dinheiro) + ' · ' : ''}${f.sangriaFinal != null ? 'Sangria final ' + real(f.sangriaFinal) + ' · ' : ''}enviado ${hora(f.em)} por ${esc(f.enviadoPor || '—')}</div>
      ${f.obs ? `<div class="e">“${esc(f.obs)}”</div>` : ''}
      <div class="e" style="margin-top:4px">${fotos}</div>
      <div class="e" style="color:${f._subindo ? 'var(--amber)' : 'var(--green)'}">${f._subindo ? '⏳ subindo… não feche o app' : '☁️ no servidor'}</div>
      ${f.conferido ? `<div class="e" style="color:var(--green)">✓ Conferido por ${esc(f.conferidoPor)} ${hora(f.conferidoEm)}</div>` : ''}</div>
      ${S.admin ? `<div style="display:grid;gap:4px"><button onclick="CX.conferir('${f.id}')" style="font-size:13px;min-height:36px">${f.conferido ? 'Desfazer' : '✓ Conferi'}</button><button class="ghost" onclick="CX.apagarFech('${f.id}')" style="font-size:13px;min-height:32px;color:var(--red)">Apagar</button></div>` : '<span></span>'}</div>`;
  }

  function desenhar(){
    const root = $('#cxRoot'); if (!root) return;
    const hj = hoje(), canc = doDia(CX.cancel, hj), fech = doDia(CX.fech, hj), pend = pendentes();
    if (CX.aba === 'hist' && !S.admin) CX.aba = 'cancel';
    let h = `<div class="row" style="margin-bottom:8px"><span class="mut" style="flex:1">Entrou como <b>${esc(quem())}</b></span>${CX.sess ? `<button onclick="CX.sair()" style="min-height:36px;padding:6px 12px;font-size:14px">Sair</button>` : ''}</div>`;
    if (CX.aviso) h += `<div class="msg err" style="margin-bottom:8px">${esc(CX.aviso)}</div>`;
    h += `<div class="tabs" style="margin:0 0 10px"><button class="${CX.aba === 'desc' ? 'on' : ''}" onclick="CX.mudarAba('desc')" style="${pend.length && CX.aba !== 'desc' ? 'color:var(--amber);border-color:var(--amber)' : ''}">Justificar (${pend.length})</button><button class="${CX.aba === 'cancel' ? 'on' : ''}" onclick="CX.mudarAba('cancel')">Cancelamentos (${canc.length})</button><button class="${CX.aba === 'fech' ? 'on' : ''}" onclick="CX.mudarAba('fech')">Fechamentos (${fech.length})</button>${S.admin ? `<button class="${CX.aba === 'hist' ? 'on' : ''}" onclick="CX.mudarAba('hist')">31 dias</button>` : ''}</div>`;

    if (CX.form && CX.form.tipo === 'cancel') h += formCancel();
    else if (CX.form && CX.form.tipo === 'fech') h += formFech();
    else if (CX.aba === 'cancel'){
      const tot = somaCancel(canc), pm = porMotivo(canc);
      h += `<div class="card" style="display:flex;align-items:center;gap:12px"><div style="flex:1"><div class="mut">Cancelado hoje</div><div style="font-family:var(--cond);font-size:28px;font-weight:700;color:var(--red)">${real(tot)}</div><div class="mut">${canc.length} registro${canc.length === 1 ? '' : 's'}</div></div>
        <button class="pri" onclick="CX.novo('cancel')" style="min-height:48px">+ Cancelamento</button></div>`;
      if (pm.length) h += `<div class="card"><b>Por motivo (hoje)</b><table style="margin-top:6px">${pm.map(m => `<tr><td>${esc(m.motivo)}</td><td class="num">${m.n}×</td><td class="num"><b>${real(m.v)}</b></td></tr>`).join('')}</table></div>`;
      h += canc.length ? canc.map(cartaoCancel).join('') : `<div class="mut" style="padding:10px 2px">${CX.sub ? 'Nenhum cancelamento registrado hoje.' : 'Carregando…'}</div>`;
    } else if (CX.aba === 'desc'){
      const dh = doDia(CX.desc, hj), feitos = dh.filter(d => d.motivo);
      h += `<div class="card"><div class="mut">Descontos e cupons cancelados que vieram do Avanço</div><div style="font-family:var(--cond);font-size:28px;font-weight:700">${pend.length} para justificar</div><div class="mut">Hoje: desconto ${real(somaDesc(dh))} · ${dh.filter(d => d.tipo === 'cancelado').length} cupom(ns) cancelado(s)${CX.descSyncEm ? ' · atualizado ' + hora(CX.descSyncEm) : ''}</div></div>`;
      h += pend.length ? pend.map(cartaoDesc).join('') : '<div class="mut" style="padding:10px 2px">Nada para justificar. 👍</div>';
      if (feitos.length) h += `<h3 style="margin:14px 0 6px">Justificados hoje</h3>` + feitos.map(cartaoDesc).join('');
    } else if (CX.aba === 'fech'){
      h += `<div class="card" style="display:flex;align-items:center;gap:12px"><div style="flex:1"><div class="mut">Fechamentos enviados hoje</div><div style="font-family:var(--cond);font-size:28px;font-weight:700">${fech.length}</div><div class="mut">A rotina do fechamento do dia lê as fotos daqui.</div></div>
        <button class="pri" onclick="CX.novo('fech')" style="min-height:48px">+ Fechamento</button></div>`;
      h += fech.length ? fech.map(cartaoFech).join('') : `<div class="mut" style="padding:10px 2px">${CX.sub ? 'Nenhum fechamento enviado hoje.' : 'Carregando…'}</div>`;
    } else {
      // Histórico do gerente: por dia
      const dias = [...new Set([...CX.cancel.values(), ...CX.fech.values()].map(x => x.dia))].sort().reverse();
      h += dias.length ? `<div class="card"><b>Cancelamentos e fechamentos por dia</b><table style="margin-top:6px"><tr><th style="text-align:left">Dia</th><th class="num">Cancelado</th><th class="num">Qtd</th><th class="num">Fech.</th></tr>${dias.map(d => { const c = doDia(CX.cancel, d); return `<tr onclick="CX.verDia('${d}')" style="cursor:pointer"><td>${diaBR(d)}</td><td class="num"><b>${real(somaCancel(c))}</b></td><td class="num">${c.length}</td><td class="num">${doDia(CX.fech, d).length}</td></tr>`; }).join('')}</table></div>` : '<div class="mut">Sem registros nos últimos 31 dias.</div>';
      if (CX.diaHist){ const d = CX.diaHist; h += `<h3 style="margin:14px 0 6px">${diaBR(d)}</h3>` + doDia(CX.cancel, d).map(cartaoCancel).join('') + doDia(CX.fech, d).map(cartaoFech).join(''); }
    }

    if (S.admin && !CX.form){
      const pinsTxt = CX.lista.length ? `<table style="margin-top:6px">${CX.lista.map((p, i) => `<tr><td>${esc(p.nome)}</td><td class="num"><button class="ghost" onclick="CX.removerPin(${i})" style="color:var(--red);min-height:32px">Remover</button></td></tr>`).join('')}</table>` : '<div class="mut" style="margin:6px 0">Nenhum cadastrado.</div>';
      h += `<div class="card" style="margin-top:14px"><b>Quem pode registrar na frente de caixa (PIN)</b>${pinsTxt}
        <div class="row" style="margin-top:8px;flex-wrap:nowrap"><input id="cxNome" placeholder="Nome" style="${inp};flex:2;min-width:0">
        <input id="cxPinNovo" inputmode="numeric" maxlength="4" placeholder="PIN" style="${inp};flex:1;min-width:0">
        <button class="pri" onclick="CX.addPin()" style="min-height:40px">Adicionar</button></div></div>`;
    }
    root.innerHTML = h;
  }

  function redesenhar(){
    if (S.view === 'menu'){ cartaoPainel(); return; }
    if (S.view !== 'caixa') return;
    if (!$('#cxRoot') || !liberado()) return render();
    if (CX.form || CX.abrirDesc) return;   // não apaga o que está sendo digitado
    desenhar();
  }

  CX.novo = t => { const r = t === 'fech' ? lerRascunho() : null; CX.form = t === 'fech' ? (r || {tipo: 'fech', dia: hoje(), pdv: lsG('cx.pdv', ''), op: lsG('cx.op', ''), fotos: [], din: '', sang: '', obs: ''}) : {tipo: 'cancel'}; if (r) toast('Voltou o fechamento que estava começado.', 'ok'); desenhar(); window.scrollTo(0, 0); };
  CX.fecharForm = () => { if (CX.form && CX.form.tipo === 'fech') apagarRascunho(); CX.form = null; desenhar(); };
  CX.tipo = t => { $('#cxTipo').value = t; $('#cxT_item').classList.toggle('on', t === 'item'); $('#cxT_cupom').classList.toggle('on', t === 'cupom'); $('#cxProd').style.display = t === 'item' ? '' : 'none'; };
  CX.motivo = b => { document.querySelectorAll('.cxMot').forEach(x => x.classList.toggle('pri', x === b)); $('#cxMotivo').value = b.dataset.m; if (b.dataset.m === 'Outro') $('#cxObs').focus(); };
  CX.salvarCancel = salvarCancel;
  CX.abrirD = id => { CX.abrirDesc = id; desenhar(); };
  CX.fecharDesc = () => { CX.abrirDesc = null; desenhar(); };
  CX.motivoDesc = b => { document.querySelectorAll('.cxDMot').forEach(x => x.classList.toggle('pri', x === b)); $('#cxDMotivo').value = b.dataset.m; if (b.dataset.m === 'Outro') $('#cxDObs').focus(); };
  CX.justificar = justificar;
  CX.apagarCancel = apagarCancel;
  CX.escolherFotos = escolherFotos;
  CX.tirarFoto = i => { guardarCamposFech(); CX.form.fotos.splice(i, 1); guardarRascunho(); desenhar(); };
  CX.salvarFech = salvarFech;
  CX.verFoto = verFoto;
  CX.conferir = conferir;
  CX.apagarFech = apagarFech;
  CX.verDia = d => { CX.diaHist = CX.diaHist === d ? null : d; desenhar(); };
  CX.mudarAba = a => { CX.aba = a; CX.form = null; CX.abrirDesc = null; desenhar(); };
  CX.sair = () => { CX.sess = null; localStorage.removeItem('cx.sess'); if (CX.sub){ CX.sub.forEach(f => f()); CX.sub = null; } render(); };
  CX.addPin = async () => {
    const nome = $('#cxNome').value.trim(), pin = $('#cxPinNovo').value.trim();
    if (!nome || !/^\d{4}$/.test(pin)){ toast('Digite o nome e um PIN de 4 números.', 'err'); return; }
    const hash = await PINS.hash(pin);
    if (CX.lista.some(p => p.hash === hash)){ toast('Esse PIN já é de outra pessoa. Escolha outro.', 'err'); return; }
    await PINS.adicionar('caixa', nome, hash, CX.pins).then(() => toast('PIN de ' + nome + ' cadastrado.', 'ok')).catch(e => toast('Erro: ' + e.message, 'err'));
  };
  CX.removerPin = i => { const p = CX.lista[i]; if (!confirm('Remover o PIN de ' + p.nome + '?')) return; PINS.remover('caixa', p, CX.pins).catch(e => toast('Erro: ' + e.message, 'err')); };

  /* ---------- Tela inicial: atalho (todos) e cartão no painel (gerente) ---------- */
  function cartaoMenu(){
    const app = $('#app'); if (!app || app.querySelector('#cxAtalho')) return;
    const ats = app.querySelectorAll('.atalho'); if (!ats.length) return;
    const d = document.createElement('div');
    d.className = 'card pedido atalho'; d.id = 'cxAtalho'; d.onclick = () => go('caixa');
    d.innerHTML = `<div class="ic" style="background:#FFF4D6"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#8A6100" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="10" width="18" height="10" rx="2"/><path d="M7 10V5h10v5M7 15h4"/></svg></div>
      <div style="flex:1"><h3>Frente de caixa</h3><div class="mut">Cancelamentos com motivo e fechamento de caixa com foto (entra com PIN).</div></div><b style="font-size:22px;color:var(--mut)">›</b>`;
    ats[ats.length - 1].after(d);
  }
  function cartaoPainel(){
    cartaoMenu();
    const app = $('#app'); if (!app || !S.admin) return;
    const k = app.querySelector('.kpis4'); if (!k) return;
    const hj = hoje(), canc = doDia(CX.cancel, hj), fech = doDia(CX.fech, hj), pm = porMotivo(canc), dh = doDia(CX.desc, hj), pend = pendentes();
    let d = $('#cxPainel');
    if (!d){ d = document.createElement('div'); d.id = 'cxPainel'; d.className = 'card'; d.style.cssText = 'display:flex;gap:12px;align-items:center;cursor:pointer;margin-bottom:12px'; d.onclick = () => { CX.aba = 'cancel'; go('caixa'); }; k.after(d); }
    d.innerHTML = `<div style="flex:1"><div class="mut" style="font-size:13px;font-weight:500">Cancelamentos hoje · ao vivo</div>
      <div style="font-family:var(--cond);font-size:28px;font-weight:700;color:${canc.length ? 'var(--red)' : 'var(--ink)'};font-variant-numeric:tabular-nums">${CX.sub ? real(somaCancel(canc)) : '…'}</div>
      <div class="mut" style="font-size:12px">${canc.length} registro${canc.length === 1 ? '' : 's'}${pm.length ? ' · mais comum: ' + esc(pm[0].motivo) : ''} · ${fech.length} fechamento${fech.length === 1 ? '' : 's'} enviado${fech.length === 1 ? '' : 's'}</div>
      <div style="font-size:13px;margin-top:4px">Descontos hoje <b>${real(somaDesc(dh))}</b> · cupons cancelados ${dh.filter(d => d.tipo === 'cancelado').length}${pend.length ? ` · <b style="color:var(--amber)">${pend.length} sem justificativa</b>` : ''}</div></div>
      <b style="font-size:22px;color:var(--mut)">›</b>`;
  }

  /* ---------- Encaixe no app ---------- */
  const renderAnt = render, backAnt = $('#back').onclick;
  render = function(){
    if (S.view === 'caixa'){ $('#back').classList.remove('hide'); return renderCaixa($('#app')); }
    const r = renderAnt.apply(this, arguments);
    if (S.view === 'menu'){ assinar(); cartaoPainel(); }
    return r;
  };
  $('#back').onclick = () => S.view === 'caixa' ? (CX.form ? CX.fecharForm() : go('menu')) : backAnt && backAnt();
  // gerente: começa a acompanhar os cancelamentos assim que entrar (para o painel ficar ao vivo)
  const t0 = setInterval(() => { if (S.db && S.uid){ clearInterval(t0); if (S.admin || CX.sess){ assinar(); if (S.view === 'menu') cartaoPainel(); } } }, 1500);

  const t1 = setInterval(() => { if (S.db && S.uid && S.admin){ clearInterval(t1); S.db.collection('config').doc('caixaDescSync').onSnapshot(d => { CX.descSyncEm = d.exists ? d.data().em : ''; }, () => {}); } }, 2000);
  // Link direto .../#caixa
  if (location.hash === '#caixa' && !/shared=1/.test(location.search)) S.view = 'caixa';
  render();
})();
