// Etapa 2 — PIN conferido no servidor: migração, limite de tentativas, sessão exigida pelas regras.
// Roda no emulador (nada toca no Firebase de verdade): cd testes && npm test
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {initializeApp as adminApp} from 'firebase-admin/app';
import {getAuth as adminAuth} from 'firebase-admin/auth';
import {getFirestore as adminDb} from 'firebase-admin/firestore';
import {initializeApp, deleteApp} from 'firebase/app';
import {getAuth, connectAuthEmulator, signInWithEmailAndPassword, signInAnonymously} from 'firebase/auth';
import {getFunctions, connectFunctionsEmulator, httpsCallable} from 'firebase/functions';
import {getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc, collection, getDocs, serverTimestamp} from 'firebase/firestore';

const PROJ = 'demo-separacao';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
adminApp({projectId: PROJ});
const shaAntigo = pin => crypto.createHash('sha256').update('lele-horti:' + pin).digest('hex');

let n = 0;
const apps = [];
function cliente(){
  const app = initializeApp({apiKey: 'demo', projectId: PROJ, authDomain: PROJ + '.firebaseapp.com'}, 'e2_' + (++n)); apps.push(app);
  const auth = getAuth(app); connectAuthEmulator(auth, 'http://127.0.0.1:9099', {disableWarnings: true});
  const fns = getFunctions(app, 'southamerica-east1'); connectFunctionsEmulator(fns, '127.0.0.1', 5001);
  const db = getFirestore(app); connectFirestoreEmulator(db, '127.0.0.1', 8080);
  return {auth, db, fn: nome => d => httpsCallable(fns, nome)(d).then(r => r.data)};
}
async function anonimo(){ const c = cliente(); await signInAnonymously(c.auth); return c; }
async function gerente(){ const c = cliente(); await signInWithEmailAndPassword(c.auth, 'g2@teste.com', 'senhaGerente2'); return c; }
const falha = async (p, codigo) => { await assert.rejects(p, e => { assert.match(String(e.code), new RegExp(codigo)); return true; }); };

before(async () => {
  await fetch(`http://127.0.0.1:9099/emulator/v1/projects/${PROJ}/accounts`, {method: 'DELETE'});
  await fetch(`http://127.0.0.1:8080/emulator/v1/projects/${PROJ}/databases/(default)/documents`, {method: 'DELETE'});
  const g = await adminAuth().createUser({email: 'g2@teste.com', password: 'senhaGerente2', emailVerified: true});
  await adminAuth().setCustomUserClaims(g.uid, {role: 'gerente', loja: 'lele'});
  // PINs no formato antigo: coleção "pins" e lista em config/pinsNotas
  await adminDb().collection('pins').doc('horti_' + shaAntigo('1234')).set({tipo: 'horti', nome: 'Zé'});
  await adminDb().collection('config').doc('pinsNotas').set({lista: [{nome: 'Bia', hash: shaAntigo('5678')}]});
  await adminDb().collection('notasEntrada').doc('NF1').set({status: 'aguardando', numero: '1', fornecedor: 'X', recebidoPor: '', recebidoEm: '', conf: '', obs: '', semBoleto: false, boletoEm: '', boletoPor: ''});
});
after(async () => { for (const a of apps) await deleteApp(a).catch(() => {}); });

test('gerente: PINs antigos passam para o formato seguro e os antigos são apagados', async () => {
  const g = await gerente();
  const r = await g.fn('pinMigrar')();
  assert.equal(r.migrados, 2);
  assert.equal((await adminDb().collection('pins').get()).size, 0);
  assert.deepEqual((await adminDb().collection('config').doc('pinsNotas').get()).data().lista, []);
  const seg = (await adminDb().collection('pinsSeguros').get()).docs.map(d => d.data());
  assert.ok(seg.every(p => p.sal && p.hash && p.hash !== shaAntigo('1234') && p.hash !== shaAntigo('5678')));
  assert.deepEqual((await g.fn('pinListar')({tipo: 'horti'})).lista.map(p => p.nome), ['Zé']);
  assert.equal((await g.fn('pinMigrar')()).migrados, 0);   // rodar de novo não duplica
});

test('ninguém lê PIN pelo app (nem o gerente)', async () => {
  const a = await anonimo(), g = await gerente();
  for (const c of [a, g]){
    await falha(getDocs(collection(c.db, 'pinsSeguros')), 'permission-denied');
    await falha(getDocs(collection(c.db, 'pins')), 'permission-denied');
    await falha(getDoc(doc(c.db, 'pins', 'horti_' + shaAntigo('1234'))), 'permission-denied');
    await falha(getDocs(collection(c.db, 'pinTentativas')), 'permission-denied');
  }
  await falha(getDoc(doc(a.db, 'config', 'pinsHorti')), 'permission-denied');
  await falha(getDoc(doc(a.db, 'config', 'pinsNotas')), 'permission-denied');
});

test('cadastro: só gerente; PIN repetido recusado', async () => {
  const a = await anonimo(), g = await gerente();
  await falha(a.fn('pinCadastrar')({tipo: 'horti', nome: 'Hacker', pin: '0000'}), 'permission-denied');
  await falha(a.fn('pinListar')({tipo: 'horti'}), 'permission-denied');
  await falha(g.fn('pinCadastrar')({tipo: 'horti', nome: 'Outro', pin: '1234'}), 'already-exists');
  await falha(g.fn('pinCadastrar')({tipo: 'horti', nome: 'Outro', pin: '12a4'}), 'invalid-argument');
  await g.fn('pinCadastrar')({tipo: 'horti', nome: 'Lia', pin: '4321'});
  const r = await g.fn('pinCopiar')({de: 'horti', para: 'notas'});
  assert.equal(r.copiados, 2);   // Zé e Lia (Bia já tinha)
});

test('hortifruti: sem sessão não grava; com PIN grava só com o próprio nome', async () => {
  const a = await anonimo();
  const reg = func => ({cod: '209', ean: '', desc: 'TOMATE', qtd: 10, un: 'KG', custo: 0, func, criadoPor: a.auth.currentUser.uid, criadoEm: new Date().toISOString(), criadoTs: serverTimestamp()});
  await falha(addDoc(collection(a.db, 'hortiEntradas'), reg('Zé')), 'permission-denied');
  const s = await a.fn('pinConferir')({tipo: 'horti', pin: '1234', aparelho: 'ap-1'});
  assert.equal(s.nome, 'Zé');
  assert.equal((await getDoc(doc(a.db, 'sessoesPin', a.auth.currentUser.uid))).data().horti.nome, 'Zé');
  await falha(addDoc(collection(a.db, 'hortiEntradas'), reg('Lia')), 'permission-denied');           // nome de outro
  await falha(addDoc(collection(a.db, 'hortiEntradas'), {...reg('Zé'), criadoPor: 'outro-uid'}), 'permission-denied');
  const ref = await addDoc(collection(a.db, 'hortiEntradas'), reg('Zé'));
  await falha(setDoc(doc(a.db, 'sessoesPin', a.auth.currentUser.uid), {horti: {nome: 'Zé', ate: new Date(2100, 0)}}), 'permission-denied');
  // outro aparelho sem sessão não apaga
  const b = await anonimo();
  await falha(deleteDoc(doc(b.db, 'hortiEntradas', ref.id)), 'permission-denied');
  // sessão de horti não vale para notas
  await falha(updateDoc(doc(a.db, 'notasEntrada', 'NF1'), {status: 'chegou', recebidoPor: 'Zé', recebidoUid: a.auth.currentUser.uid, recebidoEm: 'x', conf: 'ok', obs: ''}), 'permission-denied');
  // sair encerra a sessão
  await a.fn('pinSair')({tipo: 'horti'});
  await falha(addDoc(collection(a.db, 'hortiEntradas'), reg('Zé')), 'permission-denied');
  // gerente apaga
  await deleteDoc(doc((await gerente()).db, 'hortiEntradas', ref.id));
});

test('limite: 5 erros bloqueiam por 15 minutos (até com o PIN certo)', async () => {
  const a = await anonimo();
  const conf = pin => a.fn('pinConferir')({tipo: 'horti', pin, aparelho: 'ap-2'});
  for (let i = 0; i < 5; i++) await falha(conf('9' + String(i).padStart(3, '0')), 'permission-denied');
  await falha(conf('1234'), 'resource-exhausted');
  // o mesmo aparelho com outra conta também fica bloqueado
  const b = await anonimo();
  await falha(b.fn('pinConferir')({tipo: 'horti', pin: '1234', aparelho: 'ap-2'}), 'resource-exhausted');
  // registro de quem tentou
  const log = await adminDb().collection('pinLog').where('uid', '==', a.auth.currentUser.uid).get();
  assert.equal(log.size, 5);
  assert.ok(log.docs.every(d => d.data().ok === false));
});

test('notas: confirma com o próprio nome; só quem recebeu desfaz', async () => {
  const bia = await anonimo(), ze = await anonimo();
  await bia.fn('pinConferir')({tipo: 'notas', pin: '5678', aparelho: 'ap-3'});
  await ze.fn('pinConferir')({tipo: 'notas', pin: '1234', aparelho: 'ap-4'});
  const nf = c => doc(c.db, 'notasEntrada', 'NF1');
  const chegou = (c, nome) => ({status: 'chegou', recebidoPor: nome, recebidoUid: c.auth.currentUser.uid, recebidoEm: new Date().toISOString(), conf: 'ok', obs: '', semBoleto: true, boletoEm: '', boletoPor: ''});
  await falha(updateDoc(nf(bia), chegou(bia, 'Zé')), 'permission-denied');                    // nome de outro
  await falha(updateDoc(nf(bia), {...chegou(bia, 'Bia'), obs: 'x'.repeat(301)}), 'permission-denied');
  await falha(updateDoc(nf(bia), {...chegou(bia, 'Bia'), valor: 1}), 'permission-denied');   // campo que não pode
  await updateDoc(nf(bia), chegou(bia, 'Bia'));
  const desfazer = {status: 'aguardando', recebidoPor: '', recebidoUid: '', recebidoEm: '', conf: '', obs: '', semBoleto: false, boletoEm: '', boletoPor: ''};
  await falha(updateDoc(nf(ze), desfazer), 'permission-denied');                               // não foi ele
  await updateDoc(nf(ze), {semBoleto: false, boletoEm: new Date().toISOString(), boletoPor: 'Zé'});   // boleto: qualquer um com PIN
  await updateDoc(nf(bia), desfazer);
});
