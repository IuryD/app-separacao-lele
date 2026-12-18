// ============================================================
//  CONFIGURAÇÃO DO APP DE SEPARAÇÃO
// ============================================================

window.APP_CONFIG = {

  // Nome que aparece no topo do app
  nomeLoja: "Lelê Supermercados",

  // Código da loja: vai junto com a função de cada funcionário (custom claims) e nas regras do Firebase.
  // Tem que ser igual ao cliente.json (o ferramentas/montar.mjs confere).
  loja: "lele",

  // Textos que aparecem nas telas
  textos: {
    loja: "Lelê",          // nome curto ("sem cadastro no Lelê", "código Lelê")
    cliente: "Be Honest",  // quem compra pela separação de pedidos
    erp: "Avanço"          // sistema da loja ("lançar no Avanço")
  },

  // Partes do app ligadas para este cliente (false = some do menu)
  modulos: { separacao: true, financeiro: true, baixas: true, horti: true, notas: true, contagem: true, validade: true, caixa: true },

  // Financeiro: até esta data as vendas entraram pelas NFs (carga única); pedido liberado até ela não gera título.
  financeiro: { desde: "2026-12-04" },

  // TROCA PARA LOGIN POR FUNCIONÁRIO (Etapa 1 da segurança):
  // anonimo: true  = quem não entrou continua usando o app como antes (período de troca).
  // anonimo: false = todo mundo precisa entrar com usuário e senha (depois que todos tiverem conta).
  transicao: { anonimo: true },

  // E-mail(s) de quem pode LIBERAR pedidos (gerente).
  // Tem que ser o mesmo e-mail criado no Firebase > Authentication > Usuários
  // e o mesmo que está nas regras do Firestore.
  gerentes: ["iury707@gmail.com", "alessandro.segismundo1990@gmail.com"],

  // App Check (Firebase > App Check): chave do SITE do reCAPTCHA (pública, pode ficar aqui).
  // tipo: "enterprise" (reCAPTCHA Enterprise, criado no Google Cloud) ou "v3" (google.com/recaptcha/admin).
  // A chave SECRETA do v3 nunca vem para cá: ela fica só no Firebase.
  appCheck: { chave: "6Ld7rkcuAAAAAEY72ALvH_pZzINALhxM2oylw_4u", tipo: "enterprise" },

  // Projeto Firebase "separacao-lele" (essas chaves podem ficar no site, são públicas
  // por natureza; quem protege os dados são as regras de segurança do Firestore).
  firebase: {
    apiKey: "AIzaSyBoTTQ6PQBosL94SP96HpeFXn9XRR6cm6Y",
    authDomain: "separacao-lele.firebaseapp.com",
    projectId: "separacao-lele",
    storageBucket: "separacao-lele.firebasestorage.app",
    messagingSenderId: "326400344276",
    appId: "1:326400344276:web:e5119724ba7016733bbb41"
  }
};
