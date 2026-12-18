// Etapa 1 — login por funcionário: Cloud Functions + regras da coleção "equipe".
// Roda no emulador (nada toca no Firebase de verdade): cd testes && npm test
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {initializeApp as adminApp} from 'firebase-admin/app';
import {getAuth as adminAuth} from 'firebase-admin/auth';
import {getFirestore as adminDb} from 'firebase-admin/firestore';
import {initializeApp, deleteApp} from 'firebase/app';
import {getAuth, connectAuthEmulator, signInWithEmailAndPassword, signInAnonymously, signOut} from 'firebase/auth';
import {getFunctions, connectFunctionsEmulator, httpsCallable} from 'firebase/functions';
import {getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, deleteDoc, collection, getDocs, query, where} from 'firebase/firestore';

const PROJ = 'demo-separacao';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
adminApp({projectId: PROJ});
const email = u => `${u}@lele.equipe.invalid`;

let n = 0;
function cliente(){
  const app = initializeApp({apiKey: 'demo', projectId: PROJ, authDomain: PROJ + '.firebaseapp.com'}, 'c' + (++n));
  const auth = getAuth(app); connectAuthEmulator(auth, 'http://127.0.0.1:9099', {disableWarnings: true});
  const fns = getFunctions(app, 'southamerica-east1'); connectFunctionsEmulator(fns, '127.0.0.1', 5001);
  const db = getFirestore(app); connectFirestoreEmulator(db, '127.0.0.1', 8080);
  return {app, auth, db, fn: nome => d => httpsCallable(fns, nome)(d).then(r => r.data)};
}
const apps = [];
async function entrar(usuarioOuEmail, senha){
  const c = cliente(); apps.push(c.app);
  await signInWithEmailAndPassword(c.auth, usuarioOuEmail.includes('@') ? usuarioOuEmail : email(usuarioOuEmail), senha);
  return c;
}
const falha = async (p, codigo) => { await assert.rejects(p, e => { assert.match(String(e.code), new RegExp(codigo)); return true; }); };

before(async () => {
  await fetch(`http://127.0.0.1:9099/emulator/v1/projects/${PROJ}/accounts`, {method: 'DELETE'});
  await fetch(`http://127.0.0.1:8080/emulator/v1/projects/${PROJ}/databases/(default)/documents`, {method: 'DELETE'});
  // gerente antigo: e-mail da lista GERENTES_INICIAIS, confirmado
  await adminAuth().createUser({email: 'chefe@teste.com', password: 'senhaChefe1', emailVerified: true, displayName: 'Chefe'});
  // e-mail fora da lista
  await adminAuth().createUser({email: 'intruso@teste.com', password: 'senhaIntruso1', emailVerified: true});
});
after(async () => { for (const a of apps) await deleteApp(a).catch(() => {}); });

test('gerenteInicial: e-mail fora da lista é recusado', async () => {
  const c = await entrar('intruso@teste.com', 'senhaIntruso1');
  await falha(c.fn('gerenteInicial')(), 'permission-denied');
});

test('gerenteInicial: e-mail da lista vira gerente (claim role=gerente, loja=lele)', async () => {
  const c = await entrar('chefe@teste.com', 'senhaChefe1');
  await c.fn('gerenteInicial')();
  const tk = await c.auth.currentUser.getIdTokenResult(true);
  assert.equal(tk.claims.role, 'gerente');
  assert.equal(tk.claims.loja, 'lele');
});

test('equipeCriar: anônimo e separador não conseguem criar ninguém', async () => {
  const a = cliente(); apps.push(a.app); await signInAnonymously(a.auth);
  await falha(a.fn('equipeCriar')({nome: 'X', usuario: 'xxx', senha: 'abcdefgh1', role: 'gerente'}), 'permission-denied');
});

test('fluxo completo: gerente cria, funcionário entra, troca função, desativa, reativa', async () => {
  const g = await entrar('chefe@teste.com', 'senhaChefe1');
  await g.auth.currentUser.getIdToken(true);
  const criar = g.fn('equipeCriar');

  // validações
  await falha(criar({nome: 'Ana', usuario: 'ana', senha: '123', role: 'separador'}), 'invalid-argument');
  await falha(criar({nome: 'Ana', usuario: 'ana', senha: '12345678', role: 'separador'}), 'invalid-argument');
  await falha(criar({nome: 'Ana', usuario: 'Ána!', senha: 'boa-senha-9', role: 'separador'}), 'invalid-argument');
  await falha(criar({nome: 'Ana', usuario: 'ana', senha: 'boa-senha-9', role: 'dono'}), 'invalid-argument');

  const {uid} = await criar({nome: 'Ana Souza', usuario: 'ana', senha: 'boa-senha-9', role: 'separador'});
  await falha(criar({nome: 'Outra Ana', usuario: 'ana', senha: 'boa-senha-9', role: 'separador'}), 'already-exists');

  // funcionário entra e tem a função certa
  const f = await entrar('ana', 'boa-senha-9');
  const tk = await f.auth.currentUser.getIdTokenResult();
  assert.equal(tk.claims.role, 'separador');
  assert.equal(f.auth.currentUser.displayName, 'Ana Souza');

  // separador não cria ninguém
  await falha(f.fn('equipeCriar')({nome: 'Zé', usuario: 'ze', senha: 'boa-senha-9', role: 'gerente'}), 'permission-denied');

  // regras: vê o próprio cadastro, não vê o dos outros, não grava
  assert.equal((await getDoc(doc(f.db, 'equipe', uid))).data().ativo, true);
  await falha(getDoc(doc(f.db, 'equipe', g.auth.currentUser.uid)), 'permission-denied');
  await falha(setDoc(doc(f.db, 'equipe', uid), {role: 'gerente', loja: 'lele', ativo: true}), 'permission-denied');
  await falha(getDocs(collection(f.db, 'equipeLog')), 'permission-denied');
  // gerente lista a equipe
  const lista = await getDocs(query(collection(g.db, 'equipe'), where('loja', '==', 'lele')));
  assert.ok(lista.docs.some(d => d.id === uid));

  // troca de função
  await g.fn('equipeAtualizar')({uid, role: 'recebimento'});
  assert.equal((await adminAuth().getUser(uid)).customClaims.role, 'recebimento');

  // desativar: conta bloqueada, não entra mais
  await g.fn('equipeAtualizar')({uid, ativo: false});
  assert.equal((await adminAuth().getUser(uid)).disabled, true);
  assert.equal((await adminDb().collection('equipe').doc(uid).get()).data().ativo, false);
  await falha(entrar('ana', 'boa-senha-9'), 'user-disabled');

  // reativar e nova senha
  await g.fn('equipeAtualizar')({uid, ativo: true, senha: 'outra-senha-7'});
  await falha(entrar('ana', 'boa-senha-9'), 'invalid-credential|wrong-password');
  await entrar('ana', 'outra-senha-7');

  // gerente não tira o próprio acesso
  await falha(g.fn('equipeAtualizar')({uid: g.auth.currentUser.uid, ativo: false}), 'failed-precondition');
});

test('regras: gerente pela função (claim) apaga pedido; separador não', async () => {
  await adminDb().collection('pedidos').doc('p1').set({criadoEm: new Date().toISOString()});
  const f = await entrar('ana', 'outra-senha-7');
  await falha(deleteDoc(doc(f.db, 'pedidos', 'p1')), 'permission-denied');
  const g = await entrar('chefe@teste.com', 'senhaChefe1');
  await deleteDoc(doc(g.db, 'pedidos', 'p1'));
  await signOut(g.auth);
});
