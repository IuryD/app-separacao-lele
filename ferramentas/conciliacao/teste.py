"""Teste rápido com os arquivos inventados da pasta exemplo/. Rodar: python teste.py"""
import csv, os, subprocess, sys, tempfile
aqui = os.path.dirname(os.path.abspath(__file__))
ex = lambda n: os.path.join(aqui, 'exemplo', n)
saida = os.path.join(tempfile.mkdtemp(), 'conc.csv')
subprocess.run([sys.executable, os.path.join(aqui, 'conciliar.py'), '--de', '2026-12-07', '--ate', '11/12/2026',
                '--extrato', ex('santander.ofx'), '--extrato', ex('tribanco.csv'),
                '--pagar', ex('avanco_pagar.xlsx'), '--receber', ex('avanco_receber.xlsx'), '--saida', saida], check=True, stdout=subprocess.DEVNULL)
linhas = list(csv.DictReader(open(saida, encoding='utf-8-sig'), delimiter=';'))
st = lambda trecho: [l['Status'] for l in linhas if trecho in l['Descrição do extrato'] + l['Lançamento no Avanço']]
esperado = {
    'PAGAMENTO DE BOLETO DISTRIBUIDORA ALFA': ['ok'],           # boleto pago e lançado
    'LATICINIOS BETA': ['ok'],                                   # PIX pago e lançado
    'SUPERGASBRAS ENERGIA LTDA': ['falta baixar'],               # pago no banco, aberto no Avanço
    'PIX RECEBIDO FB MERCADOS': ['falta baixar'],                # 1 PIX = 3 NFs da Be Honest
    'NF 333': ['em aberto vencido'],                             # NF que o PIX não pagou
    'DISTRIBUIDORA GAMA': ['falta baixar'],                      # pago pelo Tribanco
    'ALISSON': ['falta lançar'], 'CEASA': ['falta lançar'], 'TARIFA': ['falta lançar'],
    'PAZOTTI': ['bonificação'], 'FORNECEDOR DELTA': ['em aberto vencido'], 'TRANSPORTES OMEGA': ['pago sem extrato'],
    'entradas do caixa': ['vendas do caixa'], 'entrada do caixa': ['vendas do caixa'],
}
erros = [f'{k}: esperado {v}, veio {st(k)}' for k, v in esperado.items() if st(k) != v]
dup = [l for l in linhas if l['Status'] == 'duplicado' and 'ALFA' in l['Lançamento no Avanço']]
if len(dup) != 1: erros.append(f'duplicado ALFA: esperado 1, veio {len(dup)}')
if len(linhas) != 15: erros.append(f'total de linhas: esperado 15, veio {len(linhas)}')

# Casamentos errados que não podem voltar (nomes e valores inventados)
sys.path.insert(0, aqui)
import json, conciliar as c
from datetime import date
R = json.load(open(os.path.join(aqui, 'regras.json'), encoding='utf-8')); R['_de'], R['_ate'] = date(2026, 12, 7), date(2026, 12, 11)
mv = lambda d, v, desc, conta='santander': {'conta': conta, 'data': date(2026, 12, d), 'valor': v, 'desc': desc, 'id': ''}
tt = lambda tipo, nome, v, venc=None, pago=None: {'tipo': tipo, 'nome': nome, 'valor': v, 'venc': venc and date(2026, 12, venc), 'emissao': None,
                                                  'pago_em': pago and date(2026, 12, pago), 'pago': bool(pago), 'doc': '', 'linha': 0, 'arquivo': ''}
casos = [
    ('PIX pago a outro nome, mesmo valor e dia', [mv(8, -100, 'PIX ENVIADO JOAO X')], [tt('pagar', 'EMPRESA Y', 100, 8, 8)], {'conferir'}),
    ('PIX a um nome x título aberto de outro', [mv(8, -100, 'PIX ENVIADO JOAO X')], [tt('pagar', 'EMPRESA Y', 100, 9)], {'falta lançar', 'em aberto vencido'}),
    ('venda do caixa x NF a receber de mesmo valor', [mv(8, 35.9, 'PIX RECEBIDO MARIA S', 'tribanco')], [tt('receber', 'FB MERCADOS LTDA', 35.9, 10)], {'vendas do caixa', 'em aberto vencido'}),
    ('"iof" dentro de outra palavra não é tarifa', [mv(8, -50, 'PIX ENVIADO BIOFARMA LTDA')], [], {'falta lançar'}),
    ('sigla com ponto: X Y Z = X.Y.Z', [mv(9, -111.11, 'Pagamento De Boleto Outros Bancos X Y Z INDUST COMERCIO LIM')],
     [tt('pagar', 'X.Y.Z INDUSTRIA E COMERCIO LTDA', 111.11, 20, 9)], {'ok'}),
    ('nome cortado no fim do extrato', [mv(9, -222.22, 'Pagamento De Boleto Outros Bancos INDUSTRIA E COMERCIO OME')],
     [tt('pagar', 'INDUSTRIA E COMERCIO OMEGALAC LTDA', 222.22, 24, 9)], {'ok'}),
    ('depósito de cartão não é pagamento', [mv(9, 333.33, 'Pagamento Cartao De Debito ADQUIRENTE-ELO DEBITO')], [], {'recebimento de cartão'}),
    ('TED só com CNPJ fica para identificar', [mv(9, 90.1, 'Ted Recebida 11222333000144'), mv(10, 80.2, 'Ted Recebida 11222333000144')], [], {'falta lançar'}),
]
for nome, m, t, quer in casos:
    ls = c.conciliar(m, t, R)
    veio = {l['status'] for l in ls}
    if veio != quer or any('Tarifa' in l['acao'] for l in ls if 'BIOFARMA' in l['extrato']):
        erros.append(f'{nome}: esperado {sorted(quer)}, veio {sorted(veio)}')

import json
# Semana com o "Arquivo de Dados" do Avanço (5 linhas por título) e os ajustes da semana real (dados inventados)
saida2 = os.path.join(os.path.dirname(saida), 'conc2.csv')
# boleto em nome de pessoa física: na loja essa lista fica no regras.local.json; aqui vai num regras de teste
r2 = json.load(open(os.path.join(aqui, 'regras.json'), encoding='utf-8'))
r2['cobradores'].append({'padrao': 'maria teste', 'conferir': True})
regras2 = os.path.join(os.path.dirname(saida), 'regras.json'); json.dump(r2, open(regras2, 'w', encoding='utf-8'))
subprocess.run([sys.executable, os.path.join(aqui, 'conciliar.py'), '--de', '2026-12-07', '--ate', '2026-12-11', '--regras', regras2,
                '--extrato', ex('santander_2.ofx'), '--pagar', ex('avanco_dados.csv'), '--saida', saida2], check=True, stdout=subprocess.DEVNULL)
l2 = list(csv.DictReader(open(saida2, encoding='utf-8-sig'), delimiter=';'))
st2 = lambda trecho: [l['Status'] for l in l2 if trecho in l['Descrição do extrato'] + l['Lançamento no Avanço']]
esperado2 = {
    'HORTIFRUTI KAPA': ['ok'],                                   # valor pago >= valor, mesmo "Em aberto"
    'ATACADO SIGMA': ['ok'],                                     # boleto = 2 notas quitadas no mesmo dia
    'Simples Nacional': ['ok'],                                  # DARF sem pessoa: categoria como nome
    'FACTORING ALFA': ['ok'],                                    # cobrador: vale valor e data
    'MARIA TESTE': ['conferir'],                                 # pessoa física: conferir com confiança média
    'Contamax': ['aplicação automática'],                        # resgate: movimento automático do banco
    'APLICACAO CONTAMAX': ['ok'],                                # aplicação lançada no Avanço sem pessoa: casa
    'Taxa de Maquininha': [],                                    # taxa descontada no repasse: não vira "pago sem extrato"
    'FORNECEDOR CANCELADO': [],                                  # cancelado no Avanço: fora da conciliação
    'Única': ['recebimento de cartão'], 'TRIBANCO': ['transferência entre contas'], 'entrada do caixa': ['vendas do caixa'],
    'PADARIA KAPPA': [],                                         # Conta tesouraria: não vira "pago sem extrato"
    'FORNECEDOR ANTIGO': [],                                     # em aberto emitido antes de 01/12
}
erros += [f'{k}: esperado {v}, veio {st2(k)}' for k, v in esperado2.items() if st2(k) != v]
if [l['Confiança'] for l in l2 if 'MARIA TESTE' in l['Descrição do extrato']] != ['média']:
    erros.append('MARIA TESTE: confiança deveria ser média')

# cliente que paga num PIX todas as NFs de uma semana de emissão (dados inventados)
def nf(dia_emissao, v):
    t = tt('receber', 'CLIENTE ATACADO OMEGA', v, 5)
    t['emissao'] = date(2026, 11, dia_emissao); return t
semana1 = [nf(9, 100.10), nf(9, 200.20), nf(10, 300.30), nf(11, 400.40), nf(12, 500.50), nf(13, 600.60), nf(13, 700.70)]
semana2 = [nf(16, 111.11), nf(17, 222.22), nf(18, 333.33)]
ls = c.conciliar([mv(9, round(sum(t['valor'] for t in semana1), 2), 'Pix Recebido 11222333000144 CLIENTE ATACADO OMEGA')], semana1 + semana2, R)
baixa = [l for l in ls if l['status'] == 'falta baixar']
if len(baixa) != 1 or '7 títulos' not in baixa[0]['avanco']:
    erros.append(f'semana inteira do cliente: esperado 1 "falta baixar" com 7 títulos, veio {[(l["status"], l["avanco"][:60]) for l in ls]}')
if [l['status'] for l in ls if 'OMEGA' in l['avanco'] and l['status'] == 'em aberto vencido'] != ['em aberto vencido']:
    erros.append('a semana seguinte, vencida, deveria vir numa linha só')

print('\n'.join(erros) if erros else f'OK: {len(linhas)} + {len(l2)} linhas e {len(casos)} casos de casamento errado, todos no lugar certo.')
sys.exit(1 if erros else 0)
