/* =====================================================================
   Lelê Supermercados — PINs (recebimento do hortifruti e notas que chegaram)
   Carregado depois do script principal e antes de baixas.js:
   <script src="pins.js"></script>

   Antes (até a v53) os PINs ficavam em config/pinsHorti e config/pinsNotas,
   que qualquer aparelho com o app consegue LER: com a lista em mãos dava
   para descobrir todos os PINs em segundos (são só 10 mil combinações).

   Agora cada PIN é um documento da coleção "pins" (id = tipo_hash).
   A regra do Firebase deixa qualquer aparelho conferir UM PIN (get), mas só
   o gerente LISTA, cria ou apaga. Para descobrir um PIN, alguém de fora teria
   de testar um por um no servidor, em vez de ler a lista inteira.

   Transição: enquanto a regra "pins" não estiver publicada no Firebase, o app
   continua usando a lista antiga em config. Quando o gerente abre a tela com a
   regra já publicada, os PINs antigos passam sozinhos para a coleção nova e a
   lista antiga é esvaziada.
   ===================================================================== */
(function(){
  if (typeof S === 'undefined') return;

  const COL = 'pins';
  const DOC_ANTIGO = {horti: 'pinsHorti', notas: 'pinsNotas', caixa: 'pinsCaixa'};
  const PINS = {};
  window.PINS = PINS;

  PINS.hash = async pin => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('lele-horti:' + pin)))].map(b => b.toString(16).padStart(2, '0')).join('');
  const idDe = (tipo, hash) => tipo + '_' + hash;

  // Confere o PIN digitado. Devolve o nome de quem é, ou null.
  // listaAntiga: o que ainda estiver em config/pinsHorti ou config/pinsNotas.
  PINS.conferir = async (tipo, pin, listaAntiga) => {
    const hash = await PINS.hash(pin);
    try{
      const d = await S.db.collection(COL).doc(idDe(tipo, hash)).get();
      if (d.exists) return d.data().nome || '';
    }catch(e){}   // regra "pins" ainda não publicada: usa a lista antiga
    const p = (listaAntiga || []).find(x => x.hash === hash);
    return p ? p.nome : null;
  };

  // Gerente: acompanha os PINs de um tipo (novos + os que ainda estão na lista antiga).
  // cb recebe [{nome, hash, novo}]. Devolve a função que para de acompanhar.
  PINS.assinarGerente = (tipo, listaAntiga, cb) => {
    let novos = [], aberto = true;
    const juntar = () => {
      const l = novos.map(p => ({...p, novo: true}));
      for (const p of listaAntiga()) if (!l.some(x => x.hash === p.hash)) l.push({...p, novo: false});
      cb(l.sort((a, b) => a.nome.localeCompare(b.nome)));
      if (PINS.regraOk) migrar(tipo, listaAntiga());
    };
    const off = S.db.collection(COL).where('tipo', '==', tipo).onSnapshot(snap => {
      novos = snap.docs.map(d => ({nome: d.data().nome || '', hash: d.id.slice(tipo.length + 1)}));
      PINS.regraOk = true; juntar();
    }, () => { PINS.regraOk = false; juntar(); });
    return {parar: () => { if (aberto){ aberto = false; off(); } }, juntar};
  };

  PINS.adicionar = async (tipo, nome, hash, listaAntiga) => {
    try{ await S.db.collection(COL).doc(idDe(tipo, hash)).set({tipo, nome, em: new Date().toISOString()}); return; }
    catch(e){ if (PINS.regraOk) throw e; }
    // regra "pins" ainda não publicada: grava na lista antiga, como antes
    await S.db.collection('config').doc(DOC_ANTIGO[tipo]).set({lista: [...listaAntiga, {nome, hash}]});
  };

  PINS.remover = async (tipo, p, listaAntiga) => {
    if (p.novo) await S.db.collection(COL).doc(idDe(tipo, p.hash)).delete();
    if (listaAntiga.some(x => x.hash === p.hash)) await S.db.collection('config').doc(DOC_ANTIGO[tipo]).set({lista: listaAntiga.filter(x => x.hash !== p.hash)});
  };

  // Passa os PINs da lista antiga para a coleção nova e esvazia a lista antiga.
  const migrando = {};
  async function migrar(tipo, lista){
    if (!S.admin || !lista.length || migrando[tipo]) return;
    migrando[tipo] = true;
    try{
      const b = S.db.batch();
      for (const p of lista) b.set(S.db.collection(COL).doc(idDe(tipo, p.hash)), {tipo, nome: p.nome, em: new Date().toISOString()});
      b.set(S.db.collection('config').doc(DOC_ANTIGO[tipo]), {lista: []});
      await b.commit();
      toast('PINs passados para o lugar protegido (' + lista.length + ').', 'ok');
    }catch(e){}
    migrando[tipo] = false;
  }
})();
