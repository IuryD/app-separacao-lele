// Monta o app de UM cliente para publicar no Firebase Hosting.
//   node ferramentas/montar.mjs lele
// Resultado:
//   dist/site/            o site (código do app + arquivos de clientes/lele/)
//   dist/firestore.rules  regras já preenchidas para o cliente (é o que o deploy publica; também dá para colar no console)
//   functions/.env.<projeto>  LOJA e GERENTES_INICIAIS para as Cloud Functions desse projeto (não vai para o Git)
// Depois, para publicar (só com aprovação do dono):
//   firebase deploy --project <projeto> --only hosting
//   firebase deploy --project <projeto> --only firestore:rules
//   firebase deploy --project <projeto> --only functions
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nome = process.argv[2];
const sair = msg => { console.error('ERRO: ' + msg); process.exit(1); };
if (!nome || !/^[a-z0-9-]+$/.test(nome)) sair('diga o cliente: node ferramentas/montar.mjs <cliente>  (pasta em clientes/)');
const pasta = path.join(RAIZ, 'clientes', nome);
if (!fs.existsSync(pasta)) sair('não existe a pasta clientes/' + nome);
const cli = JSON.parse(fs.readFileSync(path.join(pasta, 'cliente.json'), 'utf8'));
for (const c of ['nome', 'projeto', 'loja']) if (!cli[c] || typeof cli[c] !== 'string') sair('cliente.json sem "' + c + '"');
if (!/^[a-z0-9]{2,20}$/.test(cli.loja)) sair('cliente.json > loja: só letras minúsculas e números (2 a 20)');
const emails = l => (Array.isArray(l) ? l : []).map(e => String(e).trim().toLowerCase()).filter(e => /^[^\s@'"\\]+@[^\s@'"\\]+$/.test(e));

// Código do app (igual para todos os clientes)
const APP = ['index.html', 'app.js', 'pins.js', 'baixas.js', 'contagem.js', 'validade.js', 'financeiro.js', 'notas.js', 'equipe.js', 'caixa.js', 'sw.js'];
// Arquivos que todo cliente precisa ter na sua pasta
const DO_CLIENTE = ['config.js', 'manifest.json', 'logo.png', 'logo-branca.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'];
for (const f of DO_CLIENTE) if (!fs.existsSync(path.join(pasta, f))) sair('falta clientes/' + nome + '/' + f);

// config.js precisa bater com o cliente.json (loja e troca)
const cfgTxt = fs.readFileSync(path.join(pasta, 'config.js'), 'utf8');
const cfgLoja = (cfgTxt.match(/\bloja:\s*"([^"]*)"/) || [])[1];
if (cfgLoja !== cli.loja) sair('config.js > loja ("' + cfgLoja + '") diferente de cliente.json > loja ("' + cli.loja + '")');
const cfgAnon = /transicao:\s*\{\s*anonimo:\s*true/.test(cfgTxt);
if (cfgAnon !== !!cli.troca) sair('config.js > transicao.anonimo (' + cfgAnon + ') diferente de cliente.json > troca (' + !!cli.troca + ')');
const cfgProj = (cfgTxt.match(/projectId:\s*"([^"]*)"/) || [])[1];
if (cfgProj !== cli.projeto) sair('config.js > projectId ("' + cfgProj + '") diferente de cliente.json > projeto ("' + cli.projeto + '")');

// 1) site
const DIST = path.join(RAIZ, 'dist'), SITE = path.join(DIST, 'site');
fs.rmSync(DIST, {recursive: true, force: true});
fs.mkdirSync(SITE, {recursive: true});
for (const f of APP) fs.copyFileSync(path.join(RAIZ, f), path.join(SITE, f));
const extras = [];
for (const f of fs.readdirSync(pasta)){
  if (f === 'cliente.json' || /\.(md|txt)$/i.test(f) || fs.statSync(path.join(pasta, f)).isDirectory()) continue;
  fs.copyFileSync(path.join(pasta, f), path.join(SITE, f));
  if (f.endsWith('.js') && f !== 'config.js') extras.push(f);
}
// scripts próprios do cliente (ex.: migracao.js) entram logo depois do config.js e na lista do modo sem internet
let html = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
if (!html.includes('<!--CLIENTE-SCRIPTS-->')) sair('index.html sem <!--CLIENTE-SCRIPTS-->');
html = html.replace('<!--CLIENTE-SCRIPTS-->', extras.map(f => `<script src="${f}"></script>`).join('\n'));
html = html.replace(/<title>[^<]*<\/title>/, '<title>' + cli.nome.replace(/[<>&]/g, '') + '</title>');
fs.writeFileSync(path.join(SITE, 'index.html'), html);
let sw = fs.readFileSync(path.join(SITE, 'sw.js'), 'utf8');
if (!sw.includes('/*CLIENTE-ARQUIVOS*/')) sair('sw.js sem /*CLIENTE-ARQUIVOS*/');
sw = sw.replace('/*CLIENTE-ARQUIVOS*/', extras.map(f => `'./${f}', `).join(''));
fs.writeFileSync(path.join(SITE, 'sw.js'), sw);

// 2) regras do banco
let regras = fs.readFileSync(path.join(RAIZ, 'firestore.rules'), 'utf8');
for (const t of ['__LOJA__', '__GERENTES_ANTIGOS__', '__TROCA__']) if (!regras.includes(t)) sair('firestore.rules sem ' + t);
regras = regras.replaceAll('__LOJA__', cli.loja)
  .replaceAll('__GERENTES_ANTIGOS__', JSON.stringify(emails(cli.gerentesAntigos)).replace(/"/g, "'"))
  .replaceAll('__TROCA__', cli.troca ? 'true' : 'false');
fs.writeFileSync(path.join(DIST, 'firestore.rules'), regras);

// 3) parâmetros das Cloud Functions deste projeto
const env = `# Gerado por ferramentas/montar.mjs (${nome}). Não editar à mão.\nLOJA=${cli.loja}\nGERENTES_INICIAIS=${emails(cli.gerentesIniciais).join(',')}\n`;
fs.writeFileSync(path.join(RAIZ, 'functions', '.env.' + cli.projeto), env);

console.log(`Montado: ${cli.nome} (projeto ${cli.projeto}, loja ${cli.loja}${cli.troca ? ', em troca' : ''})`);
console.log('  site:   dist/site  (' + fs.readdirSync(SITE).length + ' arquivos' + (extras.length ? '; extras: ' + extras.join(', ') : '') + ')');
console.log('  regras: dist/firestore.rules');
console.log('  functions: functions/.env.' + cli.projeto);
console.log('Para publicar (só com aprovação):');
console.log('  firebase deploy --project ' + cli.projeto + ' --only hosting');
console.log('  firebase deploy --project ' + cli.projeto + ' --only firestore:rules');
console.log('  firebase deploy --project ' + cli.projeto + ' --only functions');
