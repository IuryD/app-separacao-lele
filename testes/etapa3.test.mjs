// Etapa 3 — regras do Firestore fechadas por loja e função (testadas direto no emulador).
// Roda: cd testes && npm test
// Testa as regras de DOIS jeitos: depois da troca (trocaAberta = false) e durante a troca (true).
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {initializeTestEnvironment, assertFails, assertSucceeds} from '@firebase/rules-unit-testing';
import {doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc, collection, getDocs, query, where, serverTimestamp, Timestamp} from 'firebase/firestore';

const regras = fs.readFileSync(new URL('../dist/firestore.rules', import.meta.url), 'utf8');
const fechar = r => r.replace('function trocaAberta() { return true; }', 'function trocaAberta() { return false; }');
assert.ok(fechar(regras) !== regras, 'firestore.rules precisa ter a linha trocaAberta() { return true; }');

let fim, troca;
const LOJA = {loja: 'lele'};
const quem = {
  gerente: ['g1', {...LOJA, role: 'gerente', name: 'Gerente'}],
  sep: ['s1', {...LOJA, role: 'separador', name: 'Sep'}],
  rec: ['r1', {...LOJA, role: 'recebimento', name: 'Rec'}],
  inativo: ['x1', {...LOJA, role: 'separador', name: 'Saiu'}],
  outraLoja: ['o1', {loja: 'outra', role: 'gerente', name: 'Outro'}],
  semFuncao: ['n1', {email: 'qualquer@x.com', email_verified: true}],
  gerenteAntigo: ['ga', {email: 'iury707@gmail.com', email_verified: true}],
};
const db = (env, k) => env.authenticatedContext(...quem[k]).firestore();
const anon = env => env.authenticatedContext('a1', {firebase: {sign_in_provider: 'anonymous'}}).firestore();
const semLogin = env => env.unauthenticatedContext().firestore();

async function semear(env){
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async c => {
    const f = c.firestore();
    for (const [k, ativo] of [['g1', true], ['s1', true], ['r1', true], ['x1', false], ['o1', true]]) await setDoc(doc(f, 'equipe', k), {ativo, loja: 'lele'});
    await setDoc(doc(f, 'pedidos', 'P1'), {id: 'P1', loja: 'Cond A', status: 'separando', itens: [{k: 'a', qtd: 2, sep: 0}], criadoEm: new Date().toISOString()});
    await setDoc(doc(f, 'pedidos', 'P2'), {id: 'P2', loja: 'Cond B', status: 'aguardando', itens: [{k: 'a', qtd: 1, sep: 1}]});
    await setDoc(doc(f, 'liberacoes', 'P2'), {em: 'x'});
    await setDoc(doc(f, 'produtosLele', 'p0'), {txt: '209||TOMATE KG|KG|5.10'});
    await setDoc(doc(f, 'produtosBase', 'p0'), {txt: '209||TOMATE KG|KG'});
    await setDoc(doc(f, 'config', 'geral'), {precos: {x: 1}, nFardo: 2});
    await setDoc(doc(f, 'config', 'separacao'), {nFardo: 2});
    await setDoc(doc(f, 'config', 'custosHorti'), {custos: {209: 5.1}});
    await setDoc(doc(f, 'config', 'pinsHorti'), {lista: []});
    await setDoc(doc(f, 'config', 'rapidos'), {txt: '209|TOMATE KG|KG|H'});
    await setDoc(doc(f, 'config', 'rapidosCusto'), {custos: {209: 5.1}});
    await setDoc(doc(f, 'config', 'marcasExtra'), {marcas: {}});
    await setDoc(doc(f, 'financeiro', 't1'), {valor: 100});
    await setDoc(doc(f, 'baixas', 'b-sep'), {status: 'pendente', criadoPor: 's1', custo: 0, criadoTs: Timestamp.now()});
    await setDoc(doc(f, 'baixas', 'b-velha'), {status: 'pendente', criadoPor: 's1', custo: 0, criadoTs: Timestamp.fromMillis(Date.now() - 3600e3)});
    await setDoc(doc(f, 'baixas', 'b-ger'), {status: 'pendente', criadoPor: 'g1', custo: 9.9, criadoTs: Timestamp.now()});
    await setDoc(doc(f, 'validade', 'v1'), {status: 'ativo', qtd: 3, func: 'X', desc: 'LEITE', custo: 0});
  });
}

before(async () => {
  fim = await initializeTestEnvironment({projectId: 'demo-regras-fim', firestore: {rules: fechar(regras), host: '127.0.0.1', port: 8080}});
  troca = await initializeTestEnvironment({projectId: 'demo-regras-troca', firestore: {rules: regras, host: '127.0.0.1', port: 8080}});
  await semear(fim); await semear(troca);
});
after(async () => { await fim.cleanup(); await troca.cleanup(); });

const baixa = (por, extra = {}) => ({tipo: 'PERDA', motivo: 'VENCIDO', cod: '209', ean: '', desc: 'TOMATE KG', un: 'KG', qtd: 1.5, custo: 0, fora: false, func: 'Sep', criadoEm: new Date().toISOString(), status: 'pendente', criadoPor: por, criadoTs: serverTimestamp(), ...extra});

test('sem login, anônimo (depois da troca), conta sem função e outra loja: não leem nem gravam nada', async () => {
  for (const f of [semLogin(fim), anon(fim), db(fim, 'semFuncao'), db(fim, 'outraLoja'), db(fim, 'gerenteAntigo')]){
    await assertFails(getDoc(doc(f, 'pedidos', 'P1')));
    await assertFails(getDoc(doc(f, 'produtosBase', 'p0')));
    await assertFails(getDoc(doc(f, 'config', 'separacao')));
    await assertFails(getDocs(collection(f, 'validade')));
    await assertFails(getDocs(collection(f, 'financeiro')));
    await assertFails(setDoc(doc(f, 'pedidos', 'NOVO'), {id: 'NOVO'}));
    await assertFails(addDoc(collection(f, 'baixas'), baixa('a1')));
  }
});

test('separador: não vê custo, preço, financeiro nem PINs', async () => {
  const f = db(fim, 'sep');
  await assertSucceeds(getDoc(doc(f, 'produtosBase', 'p0')));
  await assertFails(getDoc(doc(f, 'produtosLele', 'p0')));
  await assertFails(getDoc(doc(f, 'config', 'geral')));
  await assertFails(getDoc(doc(f, 'config', 'custosHorti')));
  await assertFails(getDoc(doc(f, 'config', 'pinsHorti')));
  await assertSucceeds(getDoc(doc(f, 'config', 'separacao')));
  // botões rápidos e marcas: a equipe vê; o custo dos botões, não (Etapa 6)
  await assertSucceeds(getDoc(doc(f, 'config', 'rapidos')));
  await assertSucceeds(getDoc(doc(f, 'config', 'marcasExtra')));
  await assertFails(getDoc(doc(f, 'config', 'rapidosCusto')));
  await assertFails(setDoc(doc(f, 'config', 'rapidos'), {txt: 'x'}));
  await assertFails(getDoc(doc(f, 'financeiro', 't1')));
  await assertFails(getDocs(collection(f, 'historico')));
  // baixas: só as próprias (a do gerente tem custo)
  await assertFails(getDoc(doc(f, 'baixas', 'b-ger')));
  await assertSucceeds(getDoc(doc(f, 'baixas', 'b-sep')));
  await assertFails(getDocs(query(collection(f, 'baixas'), where('status', '==', 'pendente'))));
  await assertSucceeds(getDocs(query(collection(f, 'baixas'), where('status', '==', 'pendente'), where('criadoPor', '==', 's1'))));
  // recebimento não entra na separação
  await assertFails(getDoc(doc(db(fim, 'rec'), 'pedidos', 'P1')));
});

test('separador: não apaga (pedido, validade) e só apaga a própria baixa nos primeiros 30 min', async () => {
  const f = db(fim, 'sep');
  await assertFails(deleteDoc(doc(f, 'pedidos', 'P1')));
  await assertFails(deleteDoc(doc(f, 'validade', 'v1')));
  await assertFails(deleteDoc(doc(f, 'baixas', 'b-ger')));
  await assertFails(deleteDoc(doc(f, 'baixas', 'b-velha')));
  await assertSucceeds(deleteDoc(doc(f, 'baixas', 'b-sep')));
  await assertSucceeds(deleteDoc(doc(db(fim, 'gerente'), 'baixas', 'b-velha')));
});

test('perda: campos extras, custo, quantidade, tamanho e autor errado são recusados', async () => {
  const f = db(fim, 'sep');
  await assertSucceeds(addDoc(collection(f, 'baixas'), baixa('s1')));
  await assertFails(addDoc(collection(f, 'baixas'), baixa('s1', {lixo: 'x'})));
  await assertFails(addDoc(collection(f, 'baixas'), baixa('s1', {custo: 5})));               // custo só gerente
  await assertFails(addDoc(collection(f, 'baixas'), baixa('s1', {qtd: -1})));
  await assertFails(addDoc(collection(f, 'baixas'), baixa('s1', {qtd: '2'})));
  await assertFails(addDoc(collection(f, 'baixas'), baixa('s1', {desc: 'x'.repeat(121)})));
  await assertFails(addDoc(collection(f, 'baixas'), baixa('outro')));                          // no nome de outro
  await assertFails(addDoc(collection(f, 'baixas'), baixa('s1', {status: 'lancado'})));
  await assertFails(addDoc(collection(f, 'baixas'), baixa('s1', {tipo: 'ROUBO'})));
  await assertFails(addDoc(collection(f, 'baixas'), baixa('s1', {criadoTs: Timestamp.fromMillis(0)})));
  await assertSucceeds(addDoc(collection(db(fim, 'gerente'), 'baixas'), baixa('g1', {custo: 5})));
});

test('funcionário desativado perde o acesso para gravar na hora', async () => {
  const f = db(fim, 'inativo');
  await assertFails(addDoc(collection(f, 'baixas'), baixa('x1')));
  await assertFails(updateDoc(doc(f, 'pedidos', 'P1'), {status: 'aguardando'}));
});

test('separação: separador marca itens, não mexe em pedido liberado nem em outros campos', async () => {
  const f = db(fim, 'sep');
  await assertSucceeds(updateDoc(doc(f, 'pedidos', 'P1'), {itens: [{k: 'a', qtd: 2, sep: 2}], inicioEm: new Date().toISOString()}));
  await assertSucceeds(updateDoc(doc(f, 'pedidos', 'P1'), {status: 'aguardando', finalizadoEm: new Date().toISOString()}));
  await assertFails(updateDoc(doc(f, 'pedidos', 'P1'), {loja: 'Outra'}));
  await assertFails(updateDoc(doc(f, 'pedidos', 'P1'), {itens: [{k: 'a', qtd: 2, sep: 2}, {k: 'b', qtd: 9, sep: 0}]}));   // não acrescenta item
  await assertFails(updateDoc(doc(f, 'pedidos', 'P1'), {status: 'liberado'}));
  await assertFails(updateDoc(doc(f, 'pedidos', 'P2'), {status: 'separando'}));                // já liberado
  await assertFails(setDoc(doc(f, 'liberacoes', 'P1'), {em: 'x'}));
  // importar pedido novo
  const ped = {id: 'P9', picklist: 'PL9', loja: 'Cond C', aba: 'A', codPdv: '', criadoEm: 'x', importadoEm: 'y', status: 'separando', itens: [], criadoPor: 's1'};
  await assertSucceeds(setDoc(doc(f, 'pedidos', 'P9'), ped));
  await assertFails(setDoc(doc(f, 'pedidos', 'P8'), {...ped, id: 'P8', valor: 999}));
  await assertFails(setDoc(doc(f, 'pedidos', 'P7'), {...ped, id: 'X'}));
});

test('contagem e validade: só campos permitidos, no próprio nome', async () => {
  const f = db(fim, 'sep');
  const c = {r: 'R1', c: '209', q: 3, f: null, func: 'Sep', t: 'x', por: 's1'};
  await assertSucceeds(setDoc(doc(f, 'contagem', 'R1_209'), c));
  await assertFails(setDoc(doc(f, 'contagem', 'R1_210'), c));                    // id não bate
  await assertFails(setDoc(doc(f, 'contagem', 'R1_209'), {...c, s: 100}));      // campo extra
  await assertFails(setDoc(doc(f, 'contagem', 'R1_209'), {...c, por: 'outro'}));
  await assertFails(deleteDoc(doc(f, 'contagem', 'R1_209')));
  const v = {cod: '1', ean: '', desc: 'LEITE', un: 'UN', custo: 0, venc: '2027-01-10', qtd: 4, func: 'Sep', status: 'ativo', criadoEm: 'x', atualizadoEm: 'x', criadoPor: 's1'};
  await assertSucceeds(setDoc(doc(f, 'validade', 'v2'), v));
  await assertFails(setDoc(doc(f, 'validade', 'v3'), {...v, custo: 3}));
  await assertFails(setDoc(doc(f, 'validade', 'v3'), {...v, venc: 'amanhã'}));
  await assertSucceeds(updateDoc(doc(f, 'validade', 'v1'), {status: 'vendido', fimEm: 'x', fimPor: 'Sep'}));
  await assertFails(updateDoc(doc(f, 'validade', 'v2'), {desc: 'OUTRO'}));
});

test('gerente: lê e grava o que precisa; outra loja com função de gerente não', async () => {
  const g = db(fim, 'gerente');
  await assertSucceeds(getDoc(doc(g, 'produtosLele', 'p0')));
  await assertSucceeds(getDoc(doc(g, 'config', 'geral')));
  await assertSucceeds(getDoc(doc(g, 'financeiro', 't1')));
  await assertSucceeds(setDoc(doc(g, 'liberacoes', 'P1'), {em: 'x'}));
  await assertSucceeds(deleteDoc(doc(g, 'validade', 'v1')));
  await assertFails(getDoc(doc(g, 'config', 'pinsHorti')));
  const o = db(fim, 'outraLoja');
  await assertFails(getDoc(doc(o, 'financeiro', 't1')));
  await assertFails(deleteDoc(doc(o, 'pedidos', 'P1')));
});

test('durante a troca: anônimo trabalha como equipe (sem custo, sem apagar); gerente antigo ainda é gerente', async () => {
  const a = anon(troca);
  await assertSucceeds(getDoc(doc(a, 'pedidos', 'P1')));
  await assertSucceeds(getDoc(doc(a, 'produtosBase', 'p0')));
  await assertFails(getDoc(doc(a, 'produtosLele', 'p0')));
  await assertFails(getDoc(doc(a, 'config', 'geral')));
  await assertFails(getDoc(doc(a, 'financeiro', 't1')));
  await assertFails(deleteDoc(doc(a, 'pedidos', 'P1')));
  await assertSucceeds(addDoc(collection(a, 'baixas'), baixa('a1')));
  await assertFails(addDoc(collection(a, 'baixas'), baixa('a1', {custo: 3})));
  await assertSucceeds(getDoc(doc(db(troca, 'gerenteAntigo'), 'financeiro', 't1')));
  await assertFails(getDoc(doc(db(troca, 'semFuncao'), 'pedidos', 'P1')));
});

test('frente de caixa: equipe registra com sessão de PIN "caixa" e só justifica desconto; gerente sincroniza o Avanço', async () => {
  await fim.withSecurityRulesDisabled(async c => {
    const f = c.firestore();
    await setDoc(doc(f, 'sessoesPin', 's1'), {loja: 'lele', caixa: {nome: 'Fiscal', ate: Timestamp.fromMillis(Date.now() + 3600e3)}});
    await setDoc(doc(f, 'sessoesPin', 'r1'), {loja: 'lele', caixa: {nome: 'Velha', ate: Timestamp.fromMillis(Date.now() - 60e3)}});
  });
  const g = db(fim, 'gerente'), s = db(fim, 'sep'), r = db(fim, 'rec');
  const desc = {dia: '2026-12-18', pdv: '62', nnf: '88457', tipo: 'cancelado', bruta: 10.39, desconto: 0, liquida: 10.39, itens: [], pagamento: [], motivo: '', obs: '', justificadoPor: '', justificadoEm: ''};
  const just = nome => ({motivo: 'Cliente desistiu', obs: '', justificadoPor: nome, justificadoEm: new Date().toISOString()});
  // Gerente (rotina do Avanço): cria, atualiza e grava a marca da sincronização.
  await assertSucceeds(setDoc(doc(g, 'caixaDesc', 'D1'), desc));
  await assertSucceeds(setDoc(doc(g, 'caixaDesc', 'D1'), {liquida: 10.39, sincEm: 'x'}, {merge: true}));
  await assertSucceeds(setDoc(doc(g, 'caixaDesc', 'D2'), desc));
  await assertSucceeds(setDoc(doc(g, 'config', 'caixaDescSync'), {em: 'x', qtd: 1}));
  // Equipe: lê; justifica só com a sessão e no nome dela; não cria, não mexe em valores, não apaga, não grava a marca.
  await assertSucceeds(getDocs(query(collection(s, 'caixaDesc'), where('dia', '>=', '2026-12-11'))));
  await assertFails(updateDoc(doc(s, 'caixaDesc', 'D1'), just('Outra pessoa')));
  await assertFails(updateDoc(doc(r, 'caixaDesc', 'D1'), just('Velha')));   // sessão vencida
  await assertSucceeds(updateDoc(doc(s, 'caixaDesc', 'D1'), just('Fiscal')));
  await assertFails(updateDoc(doc(s, 'caixaDesc', 'D2'), {liquida: 0}));
  await assertFails(updateDoc(doc(s, 'caixaDesc', 'D2'), {...just('Fiscal'), motivo: ''}));
  await assertFails(setDoc(doc(s, 'caixaDesc', 'D3'), desc));
  await assertFails(deleteDoc(doc(s, 'caixaDesc', 'D1')));
  await assertFails(setDoc(doc(s, 'config', 'caixaDescSync'), {em: 'x'}));
  // Cancelamento, fechamento e foto: equipe cria (com sessão, no próprio nome) e lê; só o gerente corrige/apaga.
  const reg = {caixaCancel: n => ({dia: '2026-12-18', valor: 5, registradoPor: n}), caixaFech: n => ({dia: '2026-12-18', enviadoPor: n, conferido: false}), caixaFotos: () => ({dia: '2026-12-18', img: 'data:image/jpeg;base64,AA'})};
  for (const col of Object.keys(reg)){
    await assertFails(setDoc(doc(r, col, 'C0'), reg[col]('Velha')));
    if (col !== 'caixaFotos') await assertFails(setDoc(doc(s, col, 'C0'), reg[col]('Outra pessoa')));
    await assertSucceeds(setDoc(doc(s, col, 'C1'), reg[col]('Fiscal')));
    await assertSucceeds(getDoc(doc(s, col, 'C1')));
    await assertFails(updateDoc(doc(s, col, 'C1'), {dia: '2026-12-17'}));
    await assertFails(deleteDoc(doc(s, col, 'C1')));
    await assertSucceeds(updateDoc(doc(g, col, 'C1'), {dia: '2026-12-17'}));
    await assertSucceeds(deleteDoc(doc(g, col, 'C1')));
  }
  await assertFails(setDoc(doc(s, 'caixaFech', 'C2'), {dia: '2026-12-18', enviadoPor: 'Fiscal', conferido: true}));
  // Sem função / outra loja / sem login / desativado: nada.
  for (const f of [db(fim, 'semFuncao'), db(fim, 'outraLoja'), semLogin(fim)]){
    await assertFails(getDoc(doc(f, 'caixaDesc', 'D1')));
    await assertFails(setDoc(doc(f, 'caixaCancel', 'C3'), reg.caixaCancel('Fiscal')));
  }
  await assertFails(setDoc(doc(db(fim, 'inativo'), 'caixaCancel', 'C4'), reg.caixaCancel('Fiscal')));
});
