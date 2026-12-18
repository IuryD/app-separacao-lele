/* =====================================================================
   Cloud Functions do app de separação (Etapa 1 da segurança: login por funcionário)

   O que fica aqui, no servidor, e não no navegador:
   - criar a conta de cada funcionário (Firebase Auth) e dar a função dele
     (custom claims: role + loja). Só o GERENTE consegue chamar.
   - desativar / reativar, trocar função e trocar senha.
     Desativar = conta bloqueada + tokens revogados: o celular dele perde o acesso.
   - "gerenteInicial": transforma os e-mails da lista GERENTES_INICIAIS em gerente
     (só serve para o primeiro acesso; depois o gerente cria os outros pela tela Equipe).

   Login do funcionário: usuário + senha. Por baixo, o usuário vira um e-mail interno
   (joao@lele.equipe.invalid) que ninguém recebe: só serve de "nome de login" no Firebase.
   ===================================================================== */
const {onCall, HttpsError} = require('firebase-functions/v2/https');
const {setGlobalOptions} = require('firebase-functions/v2');
const {defineString} = require('firebase-functions/params');
const {initializeApp} = require('firebase-admin/app');
const {getAuth} = require('firebase-admin/auth');
const {getFirestore, FieldValue} = require('firebase-admin/firestore');

initializeApp();
setGlobalOptions({region: 'southamerica-east1', maxInstances: 5});

// Configurados no deploy (o Firebase pergunta na primeira vez e guarda em functions/.env.separacao-lele)
const LOJA = defineString('LOJA', {default: 'lele', description: 'Código da loja (vai no login e nas regras)'});
const GERENTES_INICIAIS = defineString('GERENTES_INICIAIS', {default: '', description: 'E-mails dos gerentes iniciais, separados por vírgula'});
// App Check: fica false na transição; vira true na Etapa 5 (junto com o "Aplicar" no console).
const APP_CHECK_OBRIGATORIO = false;

const ROLES = ['gerente', 'separador', 'recebimento', 'caixa'];
const opts = () => ({enforceAppCheck: APP_CHECK_OBRIGATORIO});

const db = () => getFirestore();
const emailDe = (usuario, loja) => `${usuario}@${loja}.equipe.invalid`;

function exigirGerente(req){
  const t = req.auth && req.auth.token;
  if (!t) throw new HttpsError('unauthenticated', 'Entre no app primeiro.');
  if (t.role !== 'gerente' || t.loja !== LOJA.value()) throw new HttpsError('permission-denied', 'Só o gerente pode fazer isso.');
  return t;
}
function texto(v, nome, min, max){
  if (typeof v !== 'string') throw new HttpsError('invalid-argument', `Falta ${nome}.`);
  const s = v.trim();
  if (s.length < min || s.length > max) throw new HttpsError('invalid-argument', `${nome} precisa ter de ${min} a ${max} caracteres.`);
  return s;
}
function usuarioValido(v){
  const u = texto(v, 'usuário', 3, 20).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(u)) throw new HttpsError('invalid-argument', 'Usuário: só letras sem acento, números, ponto, hífen ou _ (ex.: joao.silva).');
  return u;
}
function senhaValida(v){
  if (typeof v !== 'string' || v.length < 8 || v.length > 64) throw new HttpsError('invalid-argument', 'A senha precisa ter pelo menos 8 caracteres.');
  if (/^(\d)\1+$/.test(v) || ['12345678', '87654321', '123456789', '01234567'].includes(v)) throw new HttpsError('invalid-argument', 'Senha fácil demais. Use outra.');
  return v;
}
function roleValido(v){
  if (!ROLES.includes(v)) throw new HttpsError('invalid-argument', 'Função inválida.');
  return v;
}

// ---------- Criar funcionário ----------
exports.equipeCriar = onCall(opts(), async req => {
  const g = exigirGerente(req);
  const loja = LOJA.value();
  const d = req.data || {};
  const nome = texto(d.nome, 'nome', 2, 40);
  const usuario = usuarioValido(d.usuario);
  const senha = senhaValida(d.senha);
  const role = roleValido(d.role);

  const ref = db().collection('equipe');
  const jaTem = await ref.where('loja', '==', loja).where('usuario', '==', usuario).limit(1).get();
  if (!jaTem.empty) throw new HttpsError('already-exists', 'Já existe alguém com esse usuário.');

  let u;
  try{
    u = await getAuth().createUser({email: emailDe(usuario, loja), password: senha, displayName: nome, emailVerified: false});
  }catch(e){
    if (e.code === 'auth/email-already-exists') throw new HttpsError('already-exists', 'Já existe alguém com esse usuário.');
    throw new HttpsError('internal', 'Não consegui criar a conta: ' + e.message);
  }
  await getAuth().setCustomUserClaims(u.uid, {role, loja});
  await ref.doc(u.uid).set({nome, usuario, role, loja, ativo: true, tipo: 'usuario', criadoEm: FieldValue.serverTimestamp(), criadoPor: g.uid});
  await log(loja, g.uid, 'criar', u.uid, {role});
  return {uid: u.uid};
});

// ---------- Mudar funcionário (função, nome, ativo, senha) ----------
exports.equipeAtualizar = onCall(opts(), async req => {
  const g = exigirGerente(req);
  const loja = LOJA.value();
  const d = req.data || {};
  const uid = texto(d.uid, 'uid', 1, 128);
  const ref = db().collection('equipe').doc(uid);
  const snap = await ref.get();
  if (!snap.exists || snap.data().loja !== loja) throw new HttpsError('not-found', 'Funcionário não encontrado.');
  if (uid === g.uid && (d.ativo === false || (d.role && d.role !== 'gerente'))) throw new HttpsError('failed-precondition', 'Você não pode tirar o seu próprio acesso de gerente.');

  const up = {}, auth = {};
  let revogar = false;
  if (d.nome !== undefined){ up.nome = texto(d.nome, 'nome', 2, 40); auth.displayName = up.nome; }
  if (d.senha !== undefined){ auth.password = senhaValida(d.senha); revogar = true; }
  if (d.ativo !== undefined){
    if (typeof d.ativo !== 'boolean') throw new HttpsError('invalid-argument', 'ativo inválido.');
    up.ativo = d.ativo; auth.disabled = !d.ativo; if (!d.ativo) revogar = true;
  }
  if (d.role !== undefined){
    up.role = roleValido(d.role);
    await getAuth().setCustomUserClaims(uid, {role: up.role, loja});
    revogar = true;   // força o celular a pegar a função nova
  }
  if (Object.keys(auth).length) await getAuth().updateUser(uid, auth);
  if (revogar) await getAuth().revokeRefreshTokens(uid);
  if (Object.keys(up).length) await ref.update({...up, mudadoEm: FieldValue.serverTimestamp(), mudadoPor: g.uid});
  await log(loja, g.uid, 'atualizar', uid, {campos: Object.keys({...up, ...(auth.password ? {senha: 1} : {})})});
  return {ok: true};
});

// ---------- Primeiro gerente (e-mail confirmado + estar na lista GERENTES_INICIAIS) ----------
exports.gerenteInicial = onCall(opts(), async req => {
  const t = req.auth && req.auth.token;
  if (!t) throw new HttpsError('unauthenticated', 'Entre com o e-mail de gerente primeiro.');
  const lista = GERENTES_INICIAIS.value().split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const email = String(t.email || '').toLowerCase();
  if (!t.email_verified || !lista.includes(email)) throw new HttpsError('permission-denied', 'Este e-mail não está na lista de gerentes (ou não foi confirmado).');
  const loja = LOJA.value();
  const u = await getAuth().getUser(req.auth.uid);
  await getAuth().setCustomUserClaims(req.auth.uid, {role: 'gerente', loja});
  await db().collection('equipe').doc(req.auth.uid).set({
    nome: u.displayName || email.split('@')[0], usuario: email, role: 'gerente', loja, ativo: true, tipo: 'email',
    criadoEm: FieldValue.serverTimestamp(), criadoPor: req.auth.uid
  }, {merge: true});
  await log(loja, req.auth.uid, 'gerenteInicial', req.auth.uid, {});
  return {ok: true};
});

// ---------- Etapa 2: PIN no servidor (functions/pins.js) ----------
Object.assign(exports, require('./pins')({LOJA, opts, exigirGerente, texto}));

async function log(loja, por, acao, alvo, extra){
  try{ await db().collection('equipeLog').add({loja, por, acao, alvo, ...extra, em: FieldValue.serverTimestamp()}); }catch(e){ console.warn('log', e); }
}
