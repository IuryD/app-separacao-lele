/* =====================================================================
   Lelê Supermercados — Financeiro (contas a receber da Be Honest)
   Módulo extra do app, SÓ PARA O GERENTE. Carregado depois de validade.js:
   <script src="financeiro.js"></script>

   - Cada pedido LIBERADO vira um título a receber (loja, data, valor já com
     desconto) com vencimento = data da liberação + prazo (padrão 30 dias).
   - O gerente pode corrigir o valor (ex.: valor da NF-e), o nº da NF e o vencimento,
     e lançar títulos à mão (venda que não passou pelo app).
   - "Registrar pagamento": valor e data do PIX e quais títulos ele paga.
     O app mostra na hora se o PIX bate com os títulos (conferência): sobra,
     falta ou certinho. Pago a menos fica como "parcial" com o que falta.
   - Lista por vencimento: vencido, vence hoje, vence em até 5 dias.
     Aviso uma vez por dia na tela inicial quando há título vencido.
   - Botão de cobrança pelo WhatsApp com os títulos em aberto.
   - Link direto: .../#financeiro
   - Dados: coleção "financeiro" (tipo "titulo" e tipo "pagamento").
     Regra no Firebase: só o gerente lê e grava (cópia em firestore.rules).
   ===================================================================== */
(function(){
  if (typeof S === 'undefined' || typeof render !== 'function') return;

  const FIN = { docs: new Map(), sub: null, ok: false, filtro: 'aberto', aviso: '', loja: '' };
  window.FIN = FIN;
  const COL = 'financeiro';

  const r2 = v => Math.round((Number(v) || 0) * 100) / 100;
  const real = v => (Number(v) || 0).toLocaleString('pt-BR', {style: 'currency', currency: 'BRL'});
  const num = v => { let s = String(v ?? '').trim().replace(/[R$\s]/g, ''); if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.'); const n = parseFloat(s); return isFinite(n) ? n : NaN; };
  const isoLocal = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const hojeISO = () => isoLocal(new Date());
  const diaDe = iso => iso ? (iso.length > 10 ? isoLocal(new Date(iso)) : iso) : '';
  const somaDias = (iso, n) => { const [a, m, d] = iso.split('-').map(Number); return isoLocal(new Date(a, m - 1, d + n)); };
  const diasAte = iso => { const [a, m, d] = iso.split('-').map(Number); const h = new Date(); return Math.round((new Date(a, m - 1, d) - new Date(h.getFullYear(), h.getMonth(), h.getDate())) / 864e5); };
  const dataBR = iso => iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(2, 4) : '';
  const prazo = () => { const n = parseInt(S.cfg && S.cfg.prazoFin); return n > 0 ? n : 30; };   // prazo da Be Honest: 30 dias (confirmado em 14/12/2026; antes eram 20)
  const quem = () => (S.auth && S.auth.currentUser && S.auth.currentUser.email) || 'gerente';

  /* ---------- Dados ---------- */
  function assinar(){
    if (FIN.sub || !S.db || !S.admin) return;
    // duas consultas: o documento vale se estiver em qualquer uma (fica a versão mais nova)
    const src = [null, null], srv = [false, false];
    const aplicar = q => snap => {
      src[q] = new Map(snap.docs.map(d => [d.id, {id: d.id, ...d.data()}]));
      if (!snap.metadata.fromCache) srv[q] = true;
      if (!src[0] || !src[1]) return;
      const m = new Map(src[0]);
      for (const [id, d] of src[1]){ const a = m.get(id); if (!a || (d.em || '') >= (a.em || '')) m.set(id, d); }
      FIN.docs = m; FIN.ok = true; FIN.aviso = '';
      // só cria títulos sozinho depois que as duas listas vieram do servidor (o cache do aparelho pode estar incompleto
      // e aí o app achava que o título não existia e gravava por cima — perdeu nº/valor da NF em 10/12/2026)
      FIN.srv = srv[0] && srv[1];
      if (FIN.srv){ semearPagas(); sincronizar(); }
      redesenhar();
    };
    const erro = e => { FIN.sub = null; FIN.aviso = 'Não consegui ler o financeiro (' + (e.code || e.message) + '). Se aparecer "permission-denied", falta publicar a regra "financeiro" no Firebase (Firestore > Regras).'; redesenhar(); };
    const desde = new Date(Date.now() - 180 * 864e5).toISOString();
    // em aberto: todos, de qualquer data · o resto (pagos e pagamentos): mexidos nos últimos 180 dias
    FIN.sub = [S.db.collection(COL).where('quitado', '==', false).onSnapshot({includeMetadataChanges: true}, aplicar(0), erro),
               S.db.collection(COL).where('em', '>=', desde).onSnapshot({includeMetadataChanges: true}, aplicar(1), erro)];
  }
  const titulos = () => [...FIN.docs.values()].filter(d => d.tipo === 'titulo');
  const pagamentos = () => [...FIN.docs.values()].filter(d => d.tipo === 'pagamento').sort((a, b) => (b.data || '').localeCompare(a.data || '') || (b.criadoEm || '').localeCompare(a.criadoEm || ''));
  const saldo = t => r2((t.valor || 0) - (t.pago || 0));
  const abertos = () => titulos().filter(t => saldo(t) > 0.009).sort((a, b) => (a.venc || '').localeCompare(b.venc || '') || (a.loja || '').localeCompare(b.loja || ''));
  function situacao(t){
    const s = saldo(t);
    if (s <= 0.009) return t.pago - t.valor > 0.01 ? {k: 'mais', cor: 'var(--blue)', bg: 'var(--blue-bg)', t: 'Pago a mais ' + real(t.pago - t.valor)} : {k: 'pago', cor: 'var(--green)', bg: 'var(--green-bg)', t: 'Pago'};
    const d = diasAte(t.venc), parc = t.pago > 0.009 ? ' · pago ' + real(t.pago) + ', faltam ' + real(s) : '';
    if (d < 0)  return {k: 'venc', cor: 'var(--red)', bg: 'var(--red-bg)', t: 'VENCIDO há ' + (-d) + ' dia' + (d === -1 ? '' : 's') + parc};
    if (d === 0) return {k: 'hoje', cor: 'var(--red)', bg: 'var(--red-bg)', t: 'Vence HOJE' + parc};
    if (d <= 5) return {k: 'breve', cor: 'var(--amber)', bg: 'var(--amber-bg)', t: 'Vence em ' + d + ' dia' + (d === 1 ? '' : 's') + parc};
    return {k: 'ok', cor: 'var(--mut)', bg: 'var(--bg)', t: 'Em dia · vence em ' + d + ' dias' + parc};
  }
  function resumo(){
    const r = {aberto: 0, nAberto: 0, venc: 0, nVenc: 0, sem7: 0, nSem7: 0, mes: 0};
    for (const t of abertos()){ const s = saldo(t), d = diasAte(t.venc); r.aberto += s; r.nAberto++; if (d < 0){ r.venc += s; r.nVenc++; } else if (d <= 7){ r.sem7 += s; r.nSem7++; } }
    const ini = hojeISO().slice(0, 8) + '01';
    for (const p of pagamentos()) if ((p.data || '') >= ini) r.mes += p.valor || 0;
    return r;
  }

  // o pedido já tem título? (o do próprio pedido P_<id> ou uma NF ligada a ele)
  // grava um título novo só se ele ainda não existir no servidor (nunca sobrescreve)
  const criarTitulo = (id, t) => S.db.runTransaction(async tx => {
    const ref = S.db.collection(COL).doc(id), s = await tx.get(ref);
    if (s.exists){ FIN.docs.set(id, {id, ...s.data()}); return false; }
    tx.set(ref, t); return true;
  });
  const temTitulo = pid => FIN.docs.has('P_' + pid) || [...FIN.docs.values()].some(d => d.tipo === 'titulo' && d.pedidoId === pid);

  /* ---------- Pedido liberado vira título ---------- */
  function tituloDoPedido(p, lib, valorLiq){
    const dia = diaDe((lib && lib.em) || new Date().toISOString());
    const agora = new Date().toISOString();
    return {tipo: 'titulo', origem: 'pedido', pedidoId: p.id, picklist: p.picklist || '', loja: p.loja || '', codPdv: p.codPdv || '',
      dataVenda: dia, venc: somaDias(dia, prazo()), valor: r2(valorLiq), valorApp: r2(valorLiq), pago: 0, quitado: r2(valorLiq) <= 0.009,
      nf: '', obs: '', editado: false, criadoEm: agora, em: agora, por: quem()};
  }
  // chamado pelo index.html logo depois de "Liberar pedido"
  FIN.aoLiberar = function(p){
    if (!S.db || !S.admin || !p) return;
    let v = 0; try{ v = valorPedido(p).liq; }catch(e){ return; }
    const id = 'P_' + p.id, ja = FIN.docs.get(id);
    if (!ja && temTitulo(p.id)) return;   // já entrou pela NF
    if (ja){
      // liberado de novo (depois de "Desfazer liberação"): atualiza o valor se ainda não foi pago nem corrigido à mão
      if (!ja.editado && !(ja.pago > 0) && Math.abs((ja.valor || 0) - v) > 0.009){
        const up = {valor: r2(v), valorApp: r2(v), quitado: r2(v) <= 0.009, em: new Date().toISOString()};
        S.db.collection(COL).doc(id).update(up).catch(() => {}); FIN.docs.set(id, {...ja, ...up});
      }
      return;
    }
    if (!(v > 0)) return;
    const lb = S.lib.get(p.id); if (diaDe((lb && lb.em) || new Date().toISOString()) <= NF_ATE) return;   // até 04/12 a venda já entrou pela NF
    const t = tituloDoPedido(p, lb, v);
    FIN.docs.set(id, {id, ...t});
    criarTitulo(id, t).catch(e => toast('Financeiro: não gravei o título de ' + p.loja + ' (' + (e.code || e.message) + ').', 'warn'));
  };
  // pedidos liberados que ainda não têm título (ex.: liberado antes desta versão ou em outro aparelho)
  function sincronizar(){
    if (!FIN.ok || !FIN.srv || !S.admin || !S.db) return;
    // só olha os últimos 150 dias: título pago há mais tempo não é baixado e não pode ser recriado
    const lim = new Date(Date.now() - 150 * 864e5).toISOString();
    for (const p of S.pedidos.values()){ const lb = S.lib.get(p.id); if (lb && (lb.em || '') >= lim && !temTitulo(p.id)) FIN.aoLiberar(p); }
    for (const [id, h] of (S.hist || new Map())){
      if (!h || !h.liberadoEm || h.liberadoEm < lim || diaDe(h.liberadoEm) <= NF_ATE || !h.valor || !(h.valor.liq > 0) || temTitulo(id) || S.pedidos.has(id)) continue;
      const t = tituloDoPedido({id, picklist: h.picklist, loja: h.loja}, {em: h.liberadoEm}, h.valor.liq);
      FIN.docs.set('P_' + id, {id: 'P_' + id, ...t});
      criarTitulo('P_' + id, t).catch(() => {});
    }
  }
  // vendas do histórico de antes do financeiro (sem data de liberação gravada)
  function semTitulo(){
    const lim = new Date(Date.now() - 150 * 864e5).toISOString();
    return [...(S.hist || new Map()).entries()].filter(([id, h]) => h && !('liberadoEm' in h) && h.finalizadoEm && h.finalizadoEm >= lim && (h.data || '') > NF_ATE && h.valor && h.valor.liq > 0 && !temTitulo(id) && !S.pedidos.has(id))
      .map(([id, h]) => ({id, ...h})).sort((a, b) => (a.data || '').localeCompare(b.data || ''));
  }
  async function gerarAntigos(){
    const L = semTitulo(); if (!L.length) return;
    const b = S.db.batch();
    for (const h of L){
      const t = tituloDoPedido({id: h.id, picklist: h.picklist, loja: h.loja}, {em: h.finalizadoEm}, h.valor.liq);
      t.origem = 'historico'; b.set(S.db.collection(COL).doc('P_' + h.id), t); FIN.docs.set('P_' + h.id, {id: 'P_' + h.id, ...t});
    }
    try{ await b.commit(); toast(L.length + ' título(s) criados das vendas anteriores. Confira os vencimentos.', 'ok'); }
    catch(e){ toast('Não gravei: ' + (e.code || e.message), 'err'); }
    desenhar();
  }

  /* ---------- NFs já pagas (histórico de antes do app) ---------- */
  // Última lista paga pela Be Honest (enviada em 04/12/2026): NF 246 a 273, vendas de 26/10 a 06/11, vencimento 20 dias.
  // Tudo vendido até 06/11 está pago; depois disso, em aberto.
  const PAGO_ATE = '2026-11-06';
  const NFS_PAGAS = [
    [246,'2026-10-26',2123.49],[247,'2026-10-26',1643.14],[248,'2026-10-26',976.76],[249,'2026-10-26',934.92],
    [250,'2026-10-27',328.20],[251,'2026-10-27',883.12],[252,'2026-10-27',579.33],[253,'2026-10-27',1058.57],
    [254,'2026-10-29',576.62],[255,'2026-10-29',463.02],[256,'2026-10-29',372.35],[257,'2026-10-29',763.85],
    [258,'2026-10-30',359.83],[259,'2026-10-30',283.43],
    [260,'2026-11-02',970.02],[261,'2026-11-02',1254.74],[262,'2026-11-02',738.46],[263,'2026-11-02',1871.26],
    [264,'2026-11-03',907.28],[265,'2026-11-03',301.98],[266,'2026-11-03',806.31],[267,'2026-11-03',748.99],
    [268,'2026-11-05',541.30],[269,'2026-11-05',785.34],[270,'2026-11-05',758.83],[271,'2026-11-05',1067.66],
    [272,'2026-11-06',459.31],[273,'2026-11-06',292.47]];
  // NFs emitidas para a Be Honest depois da 273 (tiradas do Avanço em 04/12/2026, série 2, todas autorizadas). A 282 não existe para a Be Honest.
  // Ficam EM ABERTO. Até 04/12 a fonte é a NF; pedidos liberados até essa data não geram título (senão contaria duas vezes).
  const NF_ATE = '2026-12-04';
  const NFS_ABERTAS = [
    [274,'2026-11-10',1190.95],[275,'2026-11-10',1950.67],[276,'2026-11-10',1167.17],[277,'2026-11-10',1565.75],
    [278,'2026-11-11',1028.84],[279,'2026-11-11',635.79],[280,'2026-11-11',853.68],[281,'2026-11-11',585.22],
    [283,'2026-11-12',427.01],[284,'2026-11-12',493.24],[285,'2026-11-12',496.06],[286,'2026-11-12',1028.93],
    [287,'2026-11-13',496.52],[288,'2026-11-13',421.53],[289,'2026-11-16',1283.83],[290,'2026-11-16',1390.65],
    [291,'2026-11-16',939.76],[292,'2026-11-16',1769.29],[293,'2026-11-17',432.07],[294,'2026-11-17',876.71],
    [295,'2026-11-17',770.35],[296,'2026-11-17',1083.94],[297,'2026-11-19',594.6],[298,'2026-11-19',212.46],
    [299,'2026-11-19',1032.48],[300,'2026-11-19',620.08],[301,'2026-11-19',734.02],[302,'2026-11-23',1127.55],
    [303,'2026-11-23',2108.78],[304,'2026-11-23',1025.89],[305,'2026-11-23',867.89],[306,'2026-11-24',987.3],
    [307,'2026-11-24',1017.27],[308,'2026-11-24',785.24],[309,'2026-11-24',287.71],[310,'2026-11-26',524.41],
    [311,'2026-11-26',671.9],[312,'2026-11-26',717.86],[313,'2026-11-26',1336.55],[314,'2026-11-27',519.22],
    [315,'2026-11-27',674.94],[316,'2026-11-30',1253.82],[317,'2026-11-30',792.01],[318,'2026-11-30',1859.89],
    [319,'2026-11-30',735.49],[320,'2026-12-01',306.36],[321,'2026-12-01',586.35],[322,'2026-12-01',708.19],
    [323,'2026-12-01',1299.76],[324,'2026-12-03',429.72],[325,'2026-12-03',1072.11],[326,'2026-12-03',737.43],
    [327,'2026-12-03',444.65],[328,'2026-12-04',395.14],[329,'2026-12-04',355]];
  let semeando = false;
  async function semearPagas(){
    if (semeando || !FIN.ok || !FIN.srv || !S.admin || !S.db || (S.cfg && S.cfg.finSeedNf329)) return;
    semeando = true;
    const agora = new Date().toISOString(), b = S.db.batch(); let n = 0;
    // loja: acha no histórico/pedidos do app a venda do mesmo dia (±1) com o mesmo valor
    const vendas = [...[...(S.hist || new Map()).values()].filter(h => h && h.valor).map(h => ({d: h.data || '', v: h.valor.liq, l: h.loja})),
                    ...[...S.pedidos.values()].map(p => { let v = 0; try{ v = valorPedido(p).liq; }catch(e){} return {d: diaDe(p.criadoEm), v, l: p.loja}; })];
    const usadas = new Set();
    const lojaDe = (dia, v) => { const i = vendas.findIndex((x, k) => !usadas.has(k) && Math.abs((x.v || 0) - v) < 0.05 && Math.abs(diasAte(x.d || dia) - diasAte(dia)) <= 1); if (i < 0) return 'Be Honest'; usadas.add(i); return vendas[i].l || 'Be Honest'; };
    for (const [nf, dia, v] of NFS_ABERTAS){
      const id = 'NF_' + nf; if (FIN.docs.has(id)) continue;
      const t = {tipo: 'titulo', origem: 'nf', pedidoId: '', picklist: '', loja: lojaDe(dia, v), codPdv: '', dataVenda: dia, venc: somaDias(dia, 20),
        valor: v, valorApp: null, pago: 0, quitado: false, nf: String(nf), obs: '', editado: false, criadoEm: agora, em: agora, por: quem()};
      b.set(S.db.collection(COL).doc(id), t); n++;
    }
    for (const [nf, dia, v] of NFS_PAGAS){
      const id = 'NF_' + nf; if (FIN.docs.has(id)) continue;
      const t = {tipo: 'titulo', origem: 'nf-paga', pedidoId: '', picklist: '', loja: 'Be Honest', codPdv: '', dataVenda: dia, venc: somaDias(dia, 20),
        valor: v, valorApp: null, pago: v, quitado: true, nf: String(nf), obs: 'pago (lista de 04/12/2026)', editado: false, criadoEm: agora, em: agora, por: quem()};
      b.set(S.db.collection(COL).doc(id), t); n++;
    }
    try{ if (n) await b.commit(); if (typeof salvarCfg === 'function') await salvarCfg({finSeedNf273: true, finSeedNf329: true}); if (n) toast('Financeiro: NFs do Avanço registradas (246 a 273 pagas, 274 a 329 em aberto).', 'ok'); }
    catch(e){ semeando = false; }
  }

  /* ---------- Título: ver / corrigir / lançar à mão ---------- */
  const campo = (id, rot, val, tipo, extra) => `<label class="mut" style="display:block;margin-top:8px">${rot}</label><input id="${id}" ${tipo ? 'type="' + tipo + '"' : ''} value="${esc(val ?? '')}" ${extra || ''} style="width:100%;padding:11px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink);font-size:16px">`;
  const lojas = () => [...new Set([...titulos().map(t => t.loja), ...[...S.pedidos.values()].map(p => p.loja), ...[...(S.hist || new Map()).values()].map(h => h && h.loja)].filter(Boolean))].sort();

  function abrirTitulo(id){
    const t = FIN.docs.get(id); if (!t) return;
    const pg = pagamentos().filter(p => (p.alocado || []).some(a => a.id === id));
    const st = situacao(t);
    modal(`<b style="font-size:17px">${esc(t.loja)}</b><div class="mut">${t.picklist ? 'Pick list #' + esc(t.picklist) + ' · ' : ''}venda ${dataBR(t.dataVenda)}${t.origem === 'manual' ? ' · lançado à mão' : ''}</div>
      <div style="margin-top:8px;padding:8px 10px;border-radius:10px;background:${st.bg};color:${st.cor};font-weight:600">${esc(st.t)}</div>
      ${campo('ftValor', 'Valor a receber (R$)' + (t.valorApp != null && Math.abs(t.valorApp - t.valor) > 0.009 ? ' · no app: ' + real(t.valorApp) : ''), String(t.valor).replace('.', ','), '', 'inputmode="decimal"')}
      ${campo('ftNf', 'Nº da NF-e', t.nf, '', 'inputmode="numeric"')}
      ${campo('ftVenc', 'Vencimento', t.venc, 'date')}
      ${campo('ftObs', 'Observação', t.obs)}
      <div class="mut" style="margin-top:10px"><b>Pagamentos deste título:</b> ${pg.length ? pg.map(p => dataBR(p.data) + ' · ' + real((p.alocado.find(a => a.id === id) || {}).v)).join(' · ') : 'nenhum'}</div>
      <div class="row" style="margin-top:14px">${!(t.pago > 0) ? '<button class="ghost" id="ftDel" style="color:var(--red)">Excluir</button>' : ''}<span style="flex:1"></span><button onclick="closeModal()">Fechar</button><button class="pri" id="ftOk">Salvar</button></div>`);
    $('#ftOk').onclick = () => {
      const v = num($('#ftValor').value), venc = $('#ftVenc').value;
      if (isNaN(v) || v < 0){ toast('Valor inválido.', 'err'); return; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(venc)){ toast('Escolha o vencimento.', 'err'); return; }
      const up = {valor: r2(v), nf: $('#ftNf').value.trim(), venc, obs: $('#ftObs').value.trim(), em: new Date().toISOString()};
      if (Math.abs(up.valor - (t.valor || 0)) > 0.009) up.editado = true;
      up.quitado = r2(up.valor - (t.pago || 0)) <= 0.009;
      S.db.collection(COL).doc(id).update(up).catch(e => toast('Não salvou: ' + (e.code || e.message), 'err'));
      FIN.docs.set(id, {...t, ...up}); closeModal(); toast('Título salvo.', 'ok'); desenhar();
    };
    const del = $('#ftDel');
    if (del) del.onclick = () => confirmar('Excluir o título de ' + t.loja + ' (' + real(t.valor) + ')? Use só se foi lançado errado.' + (t.origem === 'pedido' ? ' Se o pedido ainda estiver liberado na tela, o título volta sozinho.' : ''), 'Excluir', () => {
      S.db.collection(COL).doc(id).delete().catch(e => toast('Não apagou: ' + (e.code || e.message), 'err')); FIN.docs.delete(id); desenhar();
    });
  }
  function novoTitulo(){
    const L = lojas();
    modal(`<b>Lançar título à mão</b><p class="mut" style="margin:4px 0 0">Para venda que não passou pelo app (ou anterior a ele).</p>
      ${campo('fnLoja', 'Loja / condomínio', FIN.loja || '', '', 'list="fnLojas" autocomplete="off"')}<datalist id="fnLojas">${L.map(l => `<option value="${esc(l)}">`).join('')}</datalist>
      ${campo('fnValor', 'Valor a receber (R$)', '', '', 'inputmode="decimal"')}
      ${campo('fnData', 'Data da venda', hojeISO(), 'date')}
      ${campo('fnNf', 'Nº da NF-e (opcional)', '', '', 'inputmode="numeric"')}
      <p class="mut" style="margin:8px 0 0">Vencimento: data da venda + ${prazo()} dias (dá para mudar depois).</p>
      <div class="row" style="margin-top:12px;justify-content:flex-end"><button onclick="closeModal()">Cancelar</button><button class="pri" id="fnOk">Lançar</button></div>`);
    $('#fnOk').onclick = () => {
      const loja = $('#fnLoja').value.trim(), v = num($('#fnValor').value), dia = $('#fnData').value;
      if (!loja){ toast('Informe a loja.', 'err'); return; }
      if (isNaN(v) || v <= 0){ toast('Valor inválido.', 'err'); return; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)){ toast('Escolha a data da venda.', 'err'); return; }
      const agora = new Date().toISOString();
      const t = {tipo: 'titulo', origem: 'manual', pedidoId: '', picklist: '', loja, codPdv: '', dataVenda: dia, venc: somaDias(dia, prazo()), valor: r2(v), valorApp: null, pago: 0, quitado: false, nf: $('#fnNf').value.trim(), obs: '', editado: false, criadoEm: agora, em: agora, por: quem()};
      const ref = S.db.collection(COL).doc();
      ref.set(t).catch(e => toast('Não salvou: ' + (e.code || e.message), 'err'));
      FIN.docs.set(ref.id, {id: ref.id, ...t}); closeModal(); toast('Título lançado: ' + loja + ' · ' + real(v), 'ok'); desenhar();
    };
  }

  /* ---------- Pagamento (PIX) e conferência ---------- */
  function registrarPagamento(){
    const L = abertos(); if (!L.length){ toast('Não há título em aberto.', 'warn'); return; }
    const LJ = [...new Set(L.map(t => t.loja))].sort();
    modal(`<b>Registrar pagamento</b>
      ${campo('fpValor', 'Valor recebido (R$)', '', '', 'inputmode="decimal" placeholder="0,00"')}
      ${campo('fpData', 'Data do pagamento', hojeISO(), 'date')}
      <label class="mut" style="display:block;margin-top:8px">Filtrar loja</label>
      <select id="fpLoja" style="width:100%;padding:11px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink);font-size:16px"><option value="">Todas</option>${LJ.map(l => `<option ${l === FIN.loja ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      <div class="mut" style="margin-top:10px">Quais títulos esse pagamento paga?</div>
      <div id="fpLista" style="max-height:38vh;overflow:auto;margin-top:4px"></div>
      <div id="fpConf" style="margin-top:8px;padding:10px;border-radius:10px;font-weight:600"></div>
      ${campo('fpObs', 'Observação (opcional)', '', '', 'placeholder="ex.: PIX FB Mercados"')}
      <div class="row" style="margin-top:12px;justify-content:flex-end"><button onclick="closeModal()">Cancelar</button><button class="pri" id="fpOk">Registrar</button></div>`);
    const sel = new Set();
    const vis = () => { const lj = $('#fpLoja').value; return L.filter(t => !lj || t.loja === lj); };
    const total = () => r2(L.filter(t => sel.has(t.id)).reduce((s, t) => s + saldo(t), 0));
    function lista(){
      $('#fpLista').innerHTML = vis().map(t => { const st = situacao(t); return `<label style="display:flex;gap:10px;align-items:center;padding:8px 4px;border-bottom:1px solid var(--line)"><input type="checkbox" data-id="${t.id}" ${sel.has(t.id) ? 'checked' : ''} style="width:22px;height:22px">
        <span style="flex:1"><b>${esc(t.loja)}</b><div class="mut" style="font-size:12px">venda ${dataBR(t.dataVenda)} · vence ${dataBR(t.venc)}${t.nf ? ' · NF ' + esc(t.nf) : ''}</div><div style="font-size:12px;color:${st.cor}">${esc(st.t)}</div></span><b>${real(saldo(t))}</b></label>`; }).join('') || '<p class="mut">Nenhum título em aberto dessa loja.</p>';
      conf();
    }
    function conf(){
      const v = num($('#fpValor').value), s = total(), el = $('#fpConf');
      if (!sel.size || isNaN(v)){ el.style.background = 'var(--bg)'; el.style.color = 'var(--mut)'; el.textContent = sel.size ? 'Selecionado: ' + real(s) + '. Digite o valor recebido.' : 'Marque os títulos (ou digite o valor que o app sugere).'; return; }
      const d = r2(v - s);
      if (Math.abs(d) <= 0.009){ el.style.background = 'var(--green-bg)'; el.style.color = 'var(--green)'; el.textContent = '✓ Bate certinho: ' + real(v) + ' = ' + sel.size + ' título(s).'; }
      else if (d < 0){ el.style.background = 'var(--red-bg)'; el.style.color = 'var(--red)'; el.textContent = '⚠ Pagou A MENOS: faltam ' + real(-d) + ' (títulos ' + real(s) + ', recebido ' + real(v) + '). O último título fica parcial.'; }
      else { el.style.background = 'var(--amber-bg)'; el.style.color = 'var(--amber)'; el.textContent = '⚠ Pagou A MAIS: sobram ' + real(d) + ' (títulos ' + real(s) + ', recebido ' + real(v) + '). A sobra fica anotada no pagamento.'; }
    }
    // sugere os títulos pelo valor digitado: um título com o valor exato; senão, os mais antigos até cobrir
    function sugerir(){
      const v = num($('#fpValor').value); if (isNaN(v) || v <= 0) return conf();
      const V = vis(); sel.clear();
      const ex = V.find(t => Math.abs(saldo(t) - v) <= 0.009);
      if (ex) sel.add(ex.id);
      else {
        const lj = [...new Set(V.map(t => t.loja))].find(l => Math.abs(V.filter(t => t.loja === l).reduce((s, t) => s + saldo(t), 0) - v) <= 0.009);
        if (lj) V.filter(t => t.loja === lj).forEach(t => sel.add(t.id));
        else { let s = 0; for (const t of V){ if (s >= v - 0.009) break; sel.add(t.id); s += saldo(t); } }
      }
      lista();
    }
    $('#fpLista').onchange = e => { const c = e.target.closest('input[data-id]'); if (!c) return; c.checked ? sel.add(c.dataset.id) : sel.delete(c.dataset.id); conf(); };
    $('#fpLoja').onchange = () => { FIN.loja = $('#fpLoja').value; sel.clear(); sugerir(); lista(); };
    $('#fpValor').oninput = sugerir;
    lista(); setTimeout(() => $('#fpValor')?.focus(), 60);
    $('#fpOk').onclick = async () => {
      const v = num($('#fpValor').value), dia = $('#fpData').value;
      if (isNaN(v) || v <= 0){ toast('Digite o valor recebido.', 'err'); return; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)){ toast('Escolha a data do pagamento.', 'err'); return; }
      if (!sel.size){ toast('Marque pelo menos um título.', 'err'); return; }
      // distribui do vencimento mais antigo para o mais novo
      let resta = r2(v); const aloc = [];
      for (const t of L.filter(x => sel.has(x.id))){ if (resta <= 0.009) break; const a = r2(Math.min(saldo(t), resta)); aloc.push({id: t.id, v: a, loja: t.loja}); resta = r2(resta - a); }
      const agora = new Date().toISOString();
      const pg = {tipo: 'pagamento', data: dia, valor: r2(v), alocado: aloc, sobra: resta > 0.009 ? resta : 0, falta: r2(Math.max(0, total() - v)), obs: $('#fpObs').value.trim(), quitado: true, criadoEm: agora, em: agora, por: quem()};
      const b = S.db.batch(), ref = S.db.collection(COL).doc();
      b.set(ref, pg);
      for (const a of aloc){ const t = FIN.docs.get(a.id); const pago = r2((t.pago || 0) + a.v); const up = {pago, quitado: r2(t.valor - pago) <= 0.009, em: agora}; b.update(S.db.collection(COL).doc(a.id), up); FIN.docs.set(a.id, {...t, ...up}); }
      FIN.docs.set(ref.id, {id: ref.id, ...pg});
      closeModal(); desenhar();
      try{ await b.commit(); toast('Pagamento de ' + real(v) + ' registrado' + (pg.falta ? ' · faltam ' + real(pg.falta) : pg.sobra ? ' · sobra ' + real(pg.sobra) : ' · bateu certinho') + '.', pg.falta || pg.sobra ? 'warn' : 'ok'); }
      catch(e){ toast('Não salvou o pagamento: ' + (e.code || e.message), 'err'); }
    };
  }
  function desfazerPagamento(id){
    const p = FIN.docs.get(id); if (!p) return;
    confirmar('Apagar o pagamento de ' + real(p.valor) + ' de ' + dataBR(p.data) + '? Os títulos voltam a ficar em aberto.', 'Apagar', async () => {
      const agora = new Date().toISOString(), b = S.db.batch();
      b.delete(S.db.collection(COL).doc(id));
      for (const a of (p.alocado || [])){ const t = FIN.docs.get(a.id); if (!t) continue; const pago = r2(Math.max(0, (t.pago || 0) - a.v)); const up = {pago, quitado: r2(t.valor - pago) <= 0.009, em: agora}; b.update(S.db.collection(COL).doc(a.id), up); FIN.docs.set(a.id, {...t, ...up}); }
      FIN.docs.delete(id); desenhar();
      try{ await b.commit(); toast('Pagamento apagado.', 'ok'); }catch(e){ toast('Não apagou: ' + (e.code || e.message), 'err'); }
    });
  }

  /* ---------- Cobrança pelo WhatsApp ---------- */
  function cobrar(){
    let L = abertos(); if (FIN.loja) L = L.filter(t => t.loja === FIN.loja);
    const venc = L.filter(t => diasAte(t.venc) <= 3);
    const usa = venc.length ? venc : L;
    if (!usa.length){ toast('Nada em aberto para cobrar.', 'ok'); return; }
    const por = {}; usa.forEach(t => (por[t.loja] ||= []).push(t));
    let tx = 'Olá! Segue a posição dos pedidos do Lelê Supermercados ' + (venc.length ? 'vencidos ou vencendo:' : 'em aberto:') + '\n';
    for (const [l, ts] of Object.entries(por).sort()){ tx += '\n*' + l + '*\n'; ts.forEach(t => { tx += '• Pedido de ' + dataBR(t.dataVenda) + (t.nf ? ' (NF ' + t.nf + ')' : '') + ' — ' + real(saldo(t)) + ' — venc. ' + dataBR(t.venc) + (diasAte(t.venc) < 0 ? ' ⚠ vencido' : '') + '\n'; }); }
    tx += '\n*Total: ' + real(usa.reduce((s, t) => s + saldo(t), 0)) + '*\nObrigado!';
    window.open('https://wa.me/?text=' + encodeURIComponent(tx), '_blank');
  }

  /* ---------- Telas ---------- */
  const ESTILO = `
    .fin-top{background:linear-gradient(135deg,#1f5f3f,#123b27);color:#fff;border-radius:16px;padding:14px 16px;margin-bottom:10px}
    .fin-top b.t{font-size:18px}.fin-top .big{font-family:var(--cond,inherit);font-size:30px;font-weight:700;margin-top:2px}
    .fin-k{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:10px}
    .fin-k div{background:rgba(255,255,255,.14);border-radius:10px;padding:6px 8px;font-size:12px}.fin-k b{display:block;font-size:16px}
    .fin-ac{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px}.fin-ac button{min-height:46px;font-weight:600}
    .fin-it{display:grid;grid-template-columns:1fr auto;gap:4px 10px;align-items:center;border-left:6px solid var(--line);cursor:pointer;padding:12px}
    .fin-it .d{font-weight:700;font-size:16px}.fin-it .m{font-size:13px;color:var(--mut)}
    .fin-it .v{font-size:18px;font-weight:800;text-align:right;white-space:nowrap}
    .fin-it .s{grid-column:1/-1;font-size:13px;font-weight:600;border-radius:8px;padding:5px 8px}`;
  if (!document.getElementById('finCss')){ const st = document.createElement('style'); st.id = 'finCss'; st.textContent = ESTILO; document.head.appendChild(st); }

  function renderFin(app){
    $('#title').textContent = 'Financeiro';
    if (!S.admin){ app.innerHTML = `<div class="card"><b>Só o gerente</b><p class="mut">O financeiro mostra valores e pagamentos das lojas. Entre como gerente para ver.</p><button class="pri" onclick="document.getElementById('modeBadge').click()">Entrar como gerente</button></div>`; return; }
    if (!S.db){ app.innerHTML = `<div class="card"><p class="mut">O financeiro precisa da conexão com o Firebase.</p></div>`; return; }
    assinar(); if (S.ligarSep) S.ligarSep();
    app.innerHTML = `<div id="finRoot"><div id="finTop"></div>
      <div class="fin-ac"><button class="pri" onclick="FIN.pagar()">＋ Registrar pagamento</button><button onclick="FIN.cobrar()">Cobrar no WhatsApp</button></div>
      <div class="tabs" id="finFil">${[['aberto', 'A receber'], ['loja', 'Por loja'], ['pag', 'Pagamentos'], ['pago', 'Pagos']].map(([k, l]) => `<button data-f="${k}" class="${FIN.filtro === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div id="finLista"></div>
      <p class="mut" style="margin-top:14px">Cada pedido liberado vira um título com vencimento em <b>${prazo()} dias</b> · <a href="#" onclick="FIN.prazo();return false" style="color:var(--blue)">mudar prazo</a> · <a href="#" onclick="FIN.novo();return false" style="color:var(--blue)">lançar título à mão</a>. Toque no título para corrigir o valor da NF-e ou o vencimento.</p></div>`;
    $('#finFil').onclick = e => { const f = e.target.closest('button')?.dataset.f; if (!f) return; FIN.filtro = f; $('#finFil').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.f === f)); desenharLista(); };
    $('#finLista').onclick = e => {
      const lj = e.target.closest('[data-loja]'); if (lj){ FIN.loja = FIN.loja === lj.dataset.loja ? '' : lj.dataset.loja; FIN.filtro = 'aberto'; renderFin($('#app')); return; }
      const dp = e.target.closest('button[data-pag]'); if (dp){ desfazerPagamento(dp.dataset.pag); return; }
      if (e.target.closest('#finAnt')){ gerarAntigos(); return; }
      if (e.target.closest('#finLimpa')){ FIN.loja = ''; desenharLista(); desenharTopo(); return; }
      const it = e.target.closest('[data-tit]'); if (it) abrirTitulo(it.dataset.tit);
    };
    desenhar();
  }
  function desenhar(){ desenharTopo(); desenharLista(); }
  function desenharTopo(){
    const el = $('#finTop'); if (!el) return;
    const r = resumo();
    el.innerHTML = `<div class="fin-top"><b class="t">💰 Contas a receber · Be Honest</b>
      <div class="big">${real(r.aberto)}</div><div style="font-size:13px;opacity:.9">${r.nAberto} título(s) em aberto</div>
      <div class="fin-k"><div><b style="${r.nVenc ? 'color:#ffb4ae' : ''}">${real(r.venc)}</b>${r.nVenc} vencido(s)</div><div><b>${real(r.sem7)}</b>${r.nSem7} vence(m) em 7 dias</div><div><b>${real(r.mes)}</b>recebido no mês</div></div></div>
      ${FIN.aviso ? `<div class="msg warn" style="display:block;margin-bottom:10px">${esc(FIN.aviso)}</div>` : ''}
      ${!FIN.ok && !FIN.aviso ? '<p class="mut">Carregando…</p>' : ''}`;
  }
  function cartao(t){
    const st = situacao(t), s = saldo(t);
    return `<div class="card fin-it" data-tit="${t.id}" style="border-left-color:${st.cor}">
      <div><div class="d">${esc(t.loja)}</div><div class="m">Venda ${dataBR(t.dataVenda)} · vence <b>${dataBR(t.venc)}</b>${t.nf ? ' · NF ' + esc(t.nf) : ''}${t.obs ? ' · ' + esc(t.obs) : ''}</div></div>
      <div class="v">${real(s > 0.009 ? s : t.valor)}${t.pago > 0.009 && s > 0.009 ? `<div class="mut" style="font-size:11px;font-weight:500">de ${real(t.valor)}</div>` : ''}</div>
      <div class="s" style="background:${st.bg};color:${st.cor}">${esc(st.t)}${t.valorApp != null && Math.abs(t.valorApp - t.valor) > 0.009 ? ' · <span style="font-weight:500">app ' + real(t.valorApp) + ' ≠ NF ' + real(t.valor) + '</span>' : ''}</div></div>`;
  }
  function desenharLista(){
    const el = $('#finLista'); if (!el) return;
    if (!FIN.ok){ el.innerHTML = ''; return; }
    const filtroLoja = FIN.loja ? `<div class="msg ok" style="display:flex;align-items:center;margin:0 0 10px">Loja: ${esc(FIN.loja)}<span style="flex:1"></span><a href="#" id="finLimpa" onclick="return false" style="color:inherit">ver todas ✕</a></div>` : '';
    const ant = semTitulo();
    const avisoAnt = ant.length ? `<div class="card" style="border:2px dashed var(--amber)"><b>${ant.length} venda(s) de antes do financeiro sem título</b><div class="mut">${real(ant.reduce((s, h) => s + h.valor.liq, 0))} · de ${dataBR(ant[0].data)} a ${dataBR(ant[ant.length - 1].data)}. Vencimento = dia em que terminou a separação + ${prazo()} dias.</div><button id="finAnt" style="margin-top:8px">Criar os títulos</button></div>` : '';
    if (FIN.filtro === 'aberto'){
      let L = abertos(); if (FIN.loja) L = L.filter(t => t.loja === FIN.loja);
      el.innerHTML = filtroLoja + avisoAnt + (L.length ? L.map(cartao).join('') : '<p class="mut">Nada em aberto. 👍</p>');
    } else if (FIN.filtro === 'pago'){
      let L = titulos().filter(t => saldo(t) <= 0.009).sort((a, b) => (b.dataVenda || '').localeCompare(a.dataVenda || '')); if (FIN.loja) L = L.filter(t => t.loja === FIN.loja);
      el.innerHTML = filtroLoja + (L.length ? L.slice(0, 500).map(cartao).join('') : '<p class="mut">Nenhum título pago nos últimos 180 dias.</p>');
    } else if (FIN.filtro === 'pag'){
      const L = pagamentos();
      el.innerHTML = L.length ? L.map(p => { const errado = p.falta > 0.009 || p.sobra > 0.009;
        return `<div class="card" style="border-left:6px solid ${errado ? 'var(--amber)' : 'var(--green)'}"><div class="row"><b style="flex:1;font-size:17px">${real(p.valor)}</b><span class="mut">${dataBR(p.data)}</span></div>
          <div class="mut" style="margin-top:4px">${(p.alocado || []).map(a => { const t = FIN.docs.get(a.id); return esc(a.loja || (t && t.loja) || '?') + (t ? ' (venda ' + dataBR(t.dataVenda) + ')' : '') + ': ' + real(a.v); }).join('<br>')}</div>
          <div style="margin-top:6px;font-weight:600;color:${errado ? 'var(--amber)' : 'var(--green)'}">${p.falta > 0.009 ? '⚠ Pagou a menos: faltaram ' + real(p.falta) : p.sobra > 0.009 ? '⚠ Pagou a mais: sobra de ' + real(p.sobra) : '✓ Bateu com os títulos'}</div>
          ${p.obs ? `<div class="mut">${esc(p.obs)}</div>` : ''}<div style="text-align:right"><button class="ghost mut" data-pag="${p.id}" style="min-height:34px;font-size:13px">Apagar</button></div></div>`; }).join('') : '<p class="mut">Nenhum pagamento registrado ainda.</p>';
    } else {
      const por = {}, ini = hojeISO().slice(0, 8) + '01';
      for (const t of abertos()){ const m = por[t.loja] ||= {ab: 0, ve: 0, n: 0, mes: 0, ult: ''}; const s = saldo(t); m.ab += s; m.n++; if (diasAte(t.venc) < 0) m.ve += s; }
      for (const p of pagamentos()) for (const a of (p.alocado || [])){ const l = a.loja || (FIN.docs.get(a.id) || {}).loja; if (!l) continue; const m = por[l] ||= {ab: 0, ve: 0, n: 0, mes: 0, ult: ''}; if ((p.data || '') >= ini) m.mes += a.v; if ((p.data || '') > m.ult) m.ult = p.data; }
      const L = Object.entries(por).sort((a, b) => b[1].ve - a[1].ve || b[1].ab - a[1].ab);
      el.innerHTML = L.length ? `<div class="card" style="padding:6px 10px"><table><tr><th>Loja</th><th class="num">Em aberto</th><th class="num">Vencido</th><th class="num">Pago no mês</th></tr>${L.map(([l, m]) => `<tr data-loja="${esc(l)}" style="cursor:pointer"><td><b>${esc(l)}</b><div class="mut" style="font-size:11px">${m.n} título(s)${m.ult ? ' · último pgto ' + dataBR(m.ult) : ''}</div></td><td class="num">${real(m.ab)}</td><td class="num" style="${m.ve ? 'color:var(--red);font-weight:700' : ''}">${real(m.ve)}</td><td class="num">${real(m.mes)}</td></tr>`).join('')}</table></div><p class="mut">Toque na loja para ver só os títulos dela.</p>` : '<p class="mut">Nada ainda.</p>';
    }
  }

  /* ---------- NF-e emitida: entra como título em aberto ---------- */
  // Chamado pela rotina de emissão da NF-e (Claude, logo após "Autorizado o uso"), com o app aberto e o gerente logado:
  //   await FIN.registrarNF({nf: 330, valor: 812.40, dia: '2026-12-05', loja: 'ROYAL PARK RESIDENCE', pedidoId: 'ABC123'})
  // Se o pedido já virou título na liberação, só grava o nº da NF e o valor da nota nele (não duplica).
  FIN.registrarNF = async function({nf, valor, dia, loja, pedidoId} = {}){
    if (!S.db || !S.admin) throw new Error('entre como gerente no app');
    nf = String(nf || '').replace(/\D/g, ''); valor = r2(typeof valor === 'string' ? num(valor) : valor);
    if (!nf || !(valor > 0)) throw new Error('informe nf e valor');
    dia = dia || hojeISO();
    assinar(); for (let i = 0; i < 40 && !FIN.ok; i++) await new Promise(r => setTimeout(r, 250));
    if (!FIN.ok) throw new Error(FIN.aviso || 'financeiro não carregou');
    const agora = new Date().toISOString();
    const ja = [...FIN.docs.values()].find(d => d.tipo === 'titulo' && (d.nf === nf || d.id === 'NF_' + nf));
    const doPed = pedidoId ? (FIN.docs.get('P_' + pedidoId) || [...FIN.docs.values()].find(d => d.tipo === 'titulo' && d.pedidoId === pedidoId)) : null;
    const alvo = ja || doPed;
    if (alvo){
      const up = {nf, valor, editado: alvo.valorApp != null && Math.abs(alvo.valorApp - valor) > 0.009, quitado: r2(valor - (alvo.pago || 0)) <= 0.009, em: agora};
      if (loja && (!alvo.loja || alvo.loja === 'Be Honest')) up.loja = loja;
      if (pedidoId && !alvo.pedidoId) up.pedidoId = pedidoId;
      await S.db.collection(COL).doc(alvo.id).update(up); FIN.docs.set(alvo.id, {...alvo, ...up}); redesenhar();
      return {id: alvo.id, acao: 'atualizado', venc: alvo.venc, valor};
    }
    let pick = '';
    if (pedidoId){ const p = S.pedidos.get(pedidoId); pick = (p && p.picklist) || ''; if (!loja && p) loja = p.loja; }
    const t = {tipo: 'titulo', origem: 'nf', pedidoId: pedidoId || '', picklist: pick, loja: loja || 'Be Honest', codPdv: '', dataVenda: dia, venc: somaDias(dia, prazo()),
      valor, valorApp: null, pago: 0, quitado: false, nf, obs: '', editado: false, criadoEm: agora, em: agora, por: quem()};
    await S.db.collection(COL).doc('NF_' + nf).set(t); FIN.docs.set('NF_' + nf, {id: 'NF_' + nf, ...t}); redesenhar();
    return {id: 'NF_' + nf, acao: 'criado', venc: t.venc, valor};
  };

  FIN.pagar = registrarPagamento;
  FIN.cobrar = cobrar;
  FIN.novo = novoTitulo;
  FIN.prazo = () => {
    const n = parseInt(prompt('Prazo de pagamento em dias (vale para os próximos títulos):', prazo()));
    if (n > 0 && n <= 120 && typeof salvarCfg === 'function') salvarCfg({prazoFin: n}, 'Prazo: ' + n + ' dias para os próximos títulos.');
  };

  /* ---------- Atalho na tela inicial (só gerente) ---------- */
  function cartaoMenu(){
    const app = $('#app'); if (!app || !S.admin || !S.db || app.querySelector('#finAtalho')) return;
    const ats = app.querySelectorAll('.atalho'); if (!ats.length) return;
    assinar();
    const r = resumo();
    const d = document.createElement('div');
    d.className = 'card pedido atalho'; d.id = 'finAtalho'; d.onclick = () => go('financeiro');
    d.innerHTML = `<div class="ic" style="background:#E3F1E8"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#1E7A46" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h4"/></svg></div>
      <div style="flex:1"><h3>Financeiro</h3><div class="mut">${!FIN.ok ? 'Pagamentos das lojas da Be Honest.' : r.nAberto ? `${real(r.aberto)} a receber · ${r.nVenc ? `<b style="color:var(--red)">${r.nVenc} vencido(s) ${real(r.venc)}</b>` : 'nada vencido'}` : 'Nada em aberto.'}</div></div><b style="font-size:22px;color:var(--mut)">›</b>`;
    const sep = [...ats].find(a => /go\('inicio'\)/.test(a.getAttribute('onclick') || ''));
    (sep || ats[0]).after(d);
    // lembrete: uma vez por dia, se tiver título vencido
    if (FIN.ok && r.nVenc && localStorage.getItem('fin.aviso') !== hojeISO()){ localStorage.setItem('fin.aviso', hojeISO()); toast('Financeiro: ' + r.nVenc + ' título(s) vencido(s), ' + real(r.venc) + '. Confira os pagamentos.', 'warn'); }
  }

  function redesenhar(){
    if (S.view === 'menu'){ $('#finAtalho')?.remove(); cartaoMenu(); return; }
    if (S.view === 'financeiro' && $('#finRoot')) desenhar();
  }

  /* ---------- Encaixe no app ---------- */
  const renderAnt = render, backAnt = $('#back').onclick;
  render = function(){
    if (S.view === 'financeiro'){
      $('#back').classList.remove('hide');
      if ($('#finRoot') && FIN.feito === S.admin){ sincronizar(); return desenhar(); }   // outro módulo atualizou: não fecha o que está aberto
      FIN.feito = S.admin;
      return renderFin($('#app'));
    }
    FIN.feito = null;
    const r = renderAnt.apply(this, arguments);
    if (S.view === 'menu'){ cartaoMenu(); sincronizar(); }
    return r;
  };
  $('#back').onclick = () => S.view === 'financeiro' ? go('menu') : backAnt && backAnt();

  // Link direto .../#financeiro
  if (location.hash === '#financeiro' && !/shared=1/.test(location.search)) S.view = 'financeiro';
  render();
})();
