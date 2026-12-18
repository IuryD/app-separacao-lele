/* =====================================================================
   Lelê Supermercados — PINs (recebimento do hortifruti e notas que chegaram)
   Carregado depois do script principal e antes de baixas.js:
   <script src="pins.js"></script>

   Etapa 2 da segurança (v60): o PIN é conferido NO SERVIDOR (functions/pins.js).
   - O celular não lê mais nenhuma lista de PINs (nem um PIN só).
   - 5 erros seguidos bloqueiam por 15 minutos (conta e aparelho).
   - Acertou: o servidor abre uma sessão de 12 h (sessoesPin) e as regras do banco
     só aceitam pesagem / recebimento de nota com essa sessão válida.
   - Gerente cadastra, remove e copia PINs pelas funções; ao abrir a tela, os PINs
     antigos passam sozinhos para o formato novo (pinMigrar) e os antigos são apagados.
   ===================================================================== */
(function(){
  if (typeof S === 'undefined') return;

  const PINS = {};
  window.PINS = PINS;

  // Identificador deste aparelho (só para o limite de tentativas)
  let aparelho = '';
  try{ aparelho = localStorage.getItem('pin.aparelho') || ''; if (!aparelho){ const a = new Uint8Array(16); crypto.getRandomValues(a); aparelho = [...a].map(b => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('pin.aparelho', aparelho); } }catch(e){}

  let fnsP = null;
  function fns(){
    if (!fnsP) fnsP = loadScript(FB + 'firebase-functions-compat.js').then(() => {
      const f = firebase.app().functions('southamerica-east1');
      if (S.emu) f.useEmulator('127.0.0.1', 5001);
      return f;
    });
    return fnsP;
  }
  PINS.chamar = async (nome, dados) => {
    if (!S.db) throw new Error('Sem conexão com o servidor.');
    try{ return (await (await fns()).httpsCallable(nome)(dados || {})).data; }
    catch(e){ const er = new Error((e && e.message) || 'erro'); er.code = e && e.code; throw er; }
  };

  // Confere o PIN no servidor. Devolve {nome, ate} ou lança erro com a mensagem para mostrar.
  PINS.conferir = (tipo, pin) => PINS.chamar('pinConferir', {tipo, pin, aparelho});
  PINS.sair = tipo => PINS.chamar('pinSair', {tipo}).catch(() => {});

  // Gerente: lista de quem tem PIN de um tipo. cb recebe [{id, nome}].
  // Devolve {parar, juntar} (juntar = buscar de novo), como antes.
  const migrou = {};
  PINS.assinarGerente = (tipo, cb) => {
    let aberto = true;
    const buscar = async () => {
      try{
        if (!migrou.feito){ migrou.feito = true; const r = await PINS.chamar('pinMigrar'); if (r.migrados) toast('PINs passados para o formato seguro (' + r.migrados + ').', 'ok'); }
      }catch(e){ migrou.feito = false; console.warn('pinMigrar', e); }
      try{ const r = await PINS.chamar('pinListar', {tipo}); if (aberto) cb(r.lista || []); }
      catch(e){ if (aberto) cb([]); console.warn('pinListar', e); }
    };
    buscar();
    return {parar: () => { aberto = false; }, juntar: buscar};
  };

  PINS.adicionar = (tipo, nome, pin) => PINS.chamar('pinCadastrar', {tipo, nome, pin});
  PINS.remover = (tipo, p) => PINS.chamar('pinRemover', {id: p.id});
  PINS.copiar = (de, para) => PINS.chamar('pinCopiar', {de, para});

  // Sessão do PIN guardada no aparelho (só para a tela; quem vale é a sessão do servidor)
  PINS.lerSessao = chave => { try{ const s = JSON.parse(localStorage.getItem(chave) || 'null'); return s && s.ate > Date.now() ? s : null; }catch(e){ return null; } };
  PINS.guardarSessao = (chave, s) => { try{ localStorage.setItem(chave, JSON.stringify(s)); }catch(e){} };
})();
