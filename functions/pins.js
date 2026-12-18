/* =====================================================================
   Etapa 2 da segurança: PIN conferido NO SERVIDOR

   Antes: o celular baixava o "hash" do PIN e conferia sozinho. Um PIN de 4 números
   tem só 10 mil combinações: com o hash antigo (sem sal) dá para descobrir qualquer
   PIN em menos de 1 segundo, e nada limitava as tentativas.

   Agora:
   - Cada PIN fica em "pinsSeguros" com sal próprio + scrypt (lento de propósito).
     Nenhum celular lê essa coleção: só estas funções.
   - pinConferir(tipo, pin): 5 erros seguidos bloqueiam por 15 minutos (por conta
     e por aparelho; por rede, 20 erros). Fica registrado quem entrou (pinLog).
   - Acertou: grava sessoesPin/{uid}.{tipo} = {nome, ate (12 h)}. As regras do banco
     só deixam gravar pesagem do hortifruti / recebimento de nota com essa sessão válida.
   - Gerente: pinListar, pinCadastrar, pinRemover, pinCopiar, pinMigrar
     (pinMigrar passa os PINs antigos para o formato novo e apaga os antigos).
   ===================================================================== */
const {onCall, HttpsError} = require('firebase-functions/v2/https');
const {getFirestore, FieldValue, Timestamp} = require('firebase-admin/firestore');
const crypto = require('node:crypto');

module.exports = ({LOJA, opts, exigirGerente, texto}) => {
  const db = () => getFirestore();
  const TIPOS = ['horti', 'notas', 'caixa'];
  const SESSAO_MS = 12 * 3600e3;
  const BLOQUEIO_MS = 15 * 60e3;
  const MAX_ERROS = 5, MAX_ERROS_REDE = 20;

  const tipoValido = t => { if (!TIPOS.includes(t)) throw new HttpsError('invalid-argument', 'Tipo de PIN inválido.'); return t; };
  const pinValido = p => { if (typeof p !== 'string' || !/^\d{4}$/.test(p)) throw new HttpsError('invalid-argument', 'O PIN tem 4 números.'); return p; };
  const sha = s => crypto.createHash('sha256').update(s).digest('hex');
  const scrypt = (pin, sal) => new Promise((ok, err) => crypto.scrypt(pin, Buffer.from(sal, 'hex'), 32, {N: 16384, r: 8, p: 1}, (e, k) => e ? err(e) : ok(k.toString('hex'))));
  async function novoHash(pin){ const sal = crypto.randomBytes(16).toString('hex'); return {sal, hash: await scrypt(pin, sal)}; }
  async function confere(doc, pin){
    const h = await scrypt(pin, doc.sal);
    return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(doc.hash, 'hex'));
  }
  const pinsDo = (loja, tipo) => db().collection('pinsSeguros').where('loja', '==', loja).where('tipo', '==', tipo).get();
  async function quemTem(loja, tipo, pin){
    const snap = await pinsDo(loja, tipo);
    for (const d of snap.docs) if (await confere(d.data(), pin)) return d;
    return null;
  }

  // ---------- Limite de tentativas ----------
  const chaves = (req, aparelho) => {
    const l = [{id: 'u_' + sha('u:' + req.auth.uid), max: MAX_ERROS}];
    if (aparelho) l.push({id: 'a_' + sha('a:' + aparelho), max: MAX_ERROS});
    const ip = req.rawRequest && (req.rawRequest.ip || (req.rawRequest.headers && req.rawRequest.headers['x-forwarded-for']));
    if (ip) l.push({id: 'r_' + sha('r:' + String(ip).split(',')[0].trim()), max: MAX_ERROS_REDE});
    return l;
  };
  async function bloqueadoAte(ks){
    const refs = ks.map(k => db().collection('pinTentativas').doc(k.id));
    const docs = await db().getAll(...refs);
    const agora = Date.now();
    let ate = 0;
    for (const d of docs) if (d.exists){ const b = d.data().bloqueadoAte; if (b && b.toMillis() > agora) ate = Math.max(ate, b.toMillis()); }
    return ate;
  }
  async function registrarErro(ks){
    const agora = Date.now();
    await Promise.all(ks.map(k => db().runTransaction(async tx => {
      const ref = db().collection('pinTentativas').doc(k.id);
      const d = await tx.get(ref);
      const x = d.exists ? d.data() : {erros: 0};
      // erros antigos (mais de 15 min) não contam
      const erros = (x.ultimo && x.ultimo.toMillis() > agora - BLOQUEIO_MS ? x.erros || 0 : 0) + 1;
      const up = {erros, ultimo: Timestamp.fromMillis(agora)};
      if (erros >= k.max){ up.bloqueadoAte = Timestamp.fromMillis(agora + BLOQUEIO_MS); up.erros = 0; }
      tx.set(ref, up, {merge: true});
    })));
  }
  async function zerar(ks){ await Promise.all(ks.filter(k => !k.id.startsWith('r_')).map(k => db().collection('pinTentativas').doc(k.id).delete())); }
  const horaBR = ms => new Date(ms).toLocaleTimeString('pt-BR', {hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo'});

  // ---------- Conferir PIN (qualquer aparelho conectado) ----------
  const pinConferir = onCall(opts(), async req => {
    if (!req.auth) throw new HttpsError('unauthenticated', 'Entre no app primeiro.');
    const loja = LOJA.value();
    const d = req.data || {};
    const tipo = tipoValido(d.tipo);
    const aparelho = typeof d.aparelho === 'string' ? d.aparelho.slice(0, 64) : '';
    const ks = chaves(req, aparelho);
    const ate = await bloqueadoAte(ks);
    if (ate) throw new HttpsError('resource-exhausted', 'Muitas tentativas erradas. Tente de novo às ' + horaBR(ate) + '.');
    if (typeof d.pin !== 'string' || !/^\d{4}$/.test(d.pin)){ await registrarErro(ks); throw new HttpsError('permission-denied', 'PIN incorreto.'); }

    const achou = await quemTem(loja, tipo, d.pin);
    await db().collection('pinLog').add({loja, tipo, uid: req.auth.uid, aparelho, ok: !!achou, nome: achou ? achou.data().nome : '', em: FieldValue.serverTimestamp()});
    if (!achou){ await registrarErro(ks); throw new HttpsError('permission-denied', 'PIN incorreto.'); }
    await zerar(ks);
    const nome = achou.data().nome;
    const fim = Date.now() + SESSAO_MS;
    await db().collection('sessoesPin').doc(req.auth.uid).set({loja, [tipo]: {nome, ate: Timestamp.fromMillis(fim)}}, {merge: true});
    return {nome, ate: fim};
  });

  // ---------- Sair (encerra a sessão do PIN neste aparelho) ----------
  const pinSair = onCall(opts(), async req => {
    if (!req.auth) throw new HttpsError('unauthenticated', 'Entre no app primeiro.');
    const tipo = tipoValido((req.data || {}).tipo);
    await db().collection('sessoesPin').doc(req.auth.uid).set({[tipo]: FieldValue.delete()}, {merge: true});
    return {ok: true};
  });

  // ---------- Gerente ----------
  const pinListar = onCall(opts(), async req => {
    exigirGerente(req);
    const tipo = tipoValido((req.data || {}).tipo);
    const snap = await pinsDo(LOJA.value(), tipo);
    return {lista: snap.docs.map(d => ({id: d.id, nome: d.data().nome})).sort((a, b) => a.nome.localeCompare(b.nome))};
  });

  const pinCadastrar = onCall(opts(), async req => {
    const g = exigirGerente(req);
    const loja = LOJA.value();
    const d = req.data || {};
    const tipo = tipoValido(d.tipo), nome = texto(d.nome, 'nome', 2, 40), pin = pinValido(d.pin);
    if (await quemTem(loja, tipo, pin)) throw new HttpsError('already-exists', 'Esse PIN já é de outra pessoa. Escolha outro.');
    const ref = await db().collection('pinsSeguros').add({loja, tipo, nome, ...(await novoHash(pin)), em: FieldValue.serverTimestamp(), por: g.uid});
    return {id: ref.id};
  });

  const pinRemover = onCall(opts(), async req => {
    exigirGerente(req);
    const loja = LOJA.value();
    const id = texto((req.data || {}).id, 'id', 1, 128);
    const ref = db().collection('pinsSeguros').doc(id);
    const s = await ref.get();
    if (!s.exists || s.data().loja !== loja) throw new HttpsError('not-found', 'PIN não encontrado.');
    await ref.delete();
    return {ok: true};
  });

  // Copia os PINs de um tipo para o outro (ex.: quem recebe hortifruti também recebe nota)
  const pinCopiar = onCall(opts(), async req => {
    const g = exigirGerente(req);
    const loja = LOJA.value();
    const d = req.data || {};
    const de = tipoValido(d.de), para = tipoValido(d.para);
    if (de === para) throw new HttpsError('invalid-argument', 'Escolha tipos diferentes.');
    const [origem, destino] = await Promise.all([pinsDo(loja, de), pinsDo(loja, para)]);
    const nomes = new Set(destino.docs.map(x => x.data().nome.toLowerCase()));
    let n = 0;
    for (const x of origem.docs){
      const p = x.data();
      if (nomes.has(p.nome.toLowerCase())) continue;
      await db().collection('pinsSeguros').add({loja, tipo: para, nome: p.nome, sal: p.sal, hash: p.hash, em: FieldValue.serverTimestamp(), por: g.uid});
      n++;
    }
    return {copiados: n};
  });

  // Passa os PINs antigos (coleção "pins" e listas config/pinsHorti, config/pinsNotas, config/pinsCaixa) para o formato novo.
  // O hash antigo não tinha sal: com 10 mil combinações o servidor acha o PIN original e grava do jeito seguro.
  const pinMigrar = onCall(opts(), async req => {
    const g = exigirGerente(req);
    const loja = LOJA.value();
    const tabela = new Map();
    for (let i = 0; i < 10000; i++){ const p = String(i).padStart(4, '0'); tabela.set(sha('lele-horti:' + p), p); }
    const antigos = [];   // {tipo, nome, hash, apagar: ref}
    const col = await db().collection('pins').get();
    for (const d of col.docs){ const x = d.data(); const tipo = x.tipo || d.id.split('_')[0]; antigos.push({tipo, nome: x.nome || '', hash: d.id.slice(tipo.length + 1), ref: d.ref}); }
    for (const [tipo, doc] of [['horti', 'pinsHorti'], ['notas', 'pinsNotas'], ['caixa', 'pinsCaixa']]){
      const s = await db().collection('config').doc(doc).get();
      ((s.exists && s.data().lista) || []).forEach(p => antigos.push({tipo, nome: p.nome || '', hash: p.hash}));
    }
    let migrados = 0, ignorados = 0;
    for (const a of antigos){
      const pin = tabela.get(a.hash);
      if (!TIPOS.includes(a.tipo) || !pin || !a.nome){ ignorados++; continue; }
      if (await quemTem(loja, a.tipo, pin)){ ignorados++; continue; }   // já migrado
      await db().collection('pinsSeguros').add({loja, tipo: a.tipo, nome: String(a.nome).slice(0, 40), ...(await novoHash(pin)), em: FieldValue.serverTimestamp(), por: g.uid, migrado: true});
      migrados++;
    }
    // apaga os antigos (não servem mais e entregam o PIN para quem conseguir ler)
    const b = db().batch();
    col.docs.forEach(d => b.delete(d.ref));
    b.set(db().collection('config').doc('pinsHorti'), {lista: []});
    b.set(db().collection('config').doc('pinsNotas'), {lista: []});
    b.set(db().collection('config').doc('pinsCaixa'), {lista: []});
    await b.commit();
    return {migrados, ignorados};
  });

  return {pinConferir, pinSair, pinListar, pinCadastrar, pinRemover, pinCopiar, pinMigrar};
};
