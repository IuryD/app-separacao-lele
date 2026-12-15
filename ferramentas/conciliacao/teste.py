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
# Cartões da Única: depósito x vendas do relatório do Avanço (exemplo/cartoes.csv, dados inventados)
vendas = c.ler_cartoes(ex('cartoes.csv'), R)
movs_c = [mv(9, 148.73, 'Pagamento Cartao De Debito TRIANGULO-MAESTRO'),     # = 99,15 + 49,58 baixadas em 09/12
          mv(10, 205.91, 'Pagamento Cartao De Credito TRIANGULO-VISA'),      # = 2 vendas Visa crédito em aberto
          mv(10, 9.69, 'Pagamento Cartao De Debito TRIANGULO-ELO DEBITO'),   # 29,69 + 19,79 baixadas em 10/12, mas caiu 9,69...
          mv(11, 79.37, 'Pagamento Cartao De Debito TRIANGULO-ELO DEBITO')]  # ...e 39,58 + 39,79: a venda de 19,79... (dia trocado)
movs_c[2]['valor'] = 29.69; movs_c[3]['valor'] = 59.37
ls_c = []; c.conferir_cartoes(movs_c, set(), vendas, [], R, ls_c)
quer_c = {'Master débito': ['ok'], 'Visa crédito': ['falta baixar'], 'Elo débito': ['conferir', 'conferir']}
for b, quer in quer_c.items():
    veio = [l['status'] for l in ls_c if b in l['extrato']]
    if veio != quer: erros.append(f'cartão {b}: esperado {quer}, veio {veio}')
taxa = [l for l in ls_c if l['status'] == 'taxa de cartão']
if len(taxa) != 1 or '2,50%' not in taxa[0]['avanco']: erros.append(f'taxa acima do combinado: esperado 1 linha com 2,50%, veio {[l["avanco"] for l in taxa]}')
if not any(l['status'] == 'conferir' and '1 venda sem bandeira em aberto' in l['avanco'] for l in ls_c): erros.append('venda sem bandeira em aberto não apareceu')
if not any(l['status'] == 'cartão atrasado' and 'Master crédito' in l['avanco'] for l in ls_c): erros.append('venda de cartão atrasada não apareceu')

# Arquivo de Dados do Avanço web (Text6, TextResumo..., "R$", linhas de resumo), crédito + débito com venda repetida
R2 = dict(R, _de=date(2026, 12, 8), _ate=date(2026, 12, 14))
vw = c.juntar_cartoes([ex('cartoes_web_debito.csv'), ex('cartoes_web_debito.csv')], R2)
if len(vw) != 5 or {v['tipo'] for v in vw} != {'Venda Cartao de Debito', 'Venda Master Debito'}: erros.append(f'Avanço web: esperado 5 vendas sem repetir, veio {len(vw)}')
# Contas a receber do Avanço (Arquivo de Dados) como fonte dos cartões: só cartão, sem Cielo, sem cancelado, com a data da baixa
vr = c.juntar_cartoes([ex('receber_cartoes.csv')], R2)
quer_r = [('90002', 'Master débito', date(2026, 12, 8), 92.40, 91.61), ('90003', None, None, 36.98, 36.98),
          ('90006', 'Visa voucher', None, 50.00, 49.02)]                  # 1.1.16 Voucher sem taxa: líquido estimado (1,95%); AGILI fica de fora
if [(v['doc'], v['bandeira'], v['pago_em'], v['bruto'], v['liq']) for v in vr] != quer_r:
    erros.append(f'contas a receber como cartões: esperado {quer_r}, veio {[(v["doc"], v["bandeira"], v["pago_em"], v["bruto"], v["liq"]) for v in vr]}')
lv = []; c.conferir_cartoes([{'conta': 'santander', 'data': date(2026, 12, 14), 'valor': 49.02, 'desc': 'Pagamento Cartao De Credito TRIANGULO-VISA BENEF', 'id': ''}],
                            set(), vr, [], R2, lv)
if [l['status'] for l in lv if 'BENEF' in l['extrato']] != ['conferir']:
    erros.append(f'Visa voucher (1.1.16) sem taxa no Avanço: esperado conferir, veio {[l["status"] for l in lv if "BENEF" in l["extrato"]]}')
mv2 = lambda dia, v, desc: {'conta': 'santander', 'data': date(2026, 12, dia), 'valor': v, 'desc': desc, 'id': ''}
deps = [mv2(8, 149.58, 'Pagamento Cartao De Debito TRIANGULO-MAESTRO'),    # 100,00 sem bandeira (bruto) + 49,58 Master - 0,00 de taxa...
        mv2(14, 10.00, 'Pagamento Cartao De Debito TRIANGULO-MAESTRO'),    # = vendas de 12/12 em aberto
        mv2(14, 19.99, 'Pagamento Cartao De Debito TRIANGULO-MAESTRO')]    # = vendas de 13/12 (20,00) menos 1 centavo
deps[0]['valor'] = 148.73                                                  # ...menos a Taxa de Maquininha de 0,85 lançada no dia
taxa = [tt('pagar', 'Taxa de Maquininha', 0.85, 8, 8)]; taxa[0]['categoria'] = 'Taxa de Maquininha'
lw = []; c.conferir_cartoes(deps, set(), vw, taxa, R2, lw)
veio = [(l['data'].day, l['status']) for l in lw if l['extrato']]
# depósito = vendas de um dia, uma já baixada com a data dele e o resto em aberto
v_mix = [dict(v) for v in vw]
for v in v_mix:
    if v['doc'].endswith('4001'): v['pago_em'] = date(2026, 12, 14)
lm = []; c.conferir_cartoes([mv2(14, 20.00, 'Pagamento Cartao De Debito TRIANGULO-MAESTRO')], set(), v_mix, [], R2, lm)
lm = [l for l in lm if 'MAESTRO' in l['extrato']]
if [l['status'] for l in lm] != ['falta baixar'] or '+ 1 venda Master débito em aberto' not in lm[0]['avanco']:
    erros.append(f'depósito com parte baixada e parte em aberto: veio {[(l["status"], l["avanco"][:80]) for l in lm if l["extrato"]]}')
if veio != [(8, 'ok'), (14, 'falta baixar'), (14, 'conferir')]:
    erros.append(f'depósito por depósito / dia sem bandeira: esperado [(8, ok), (14, falta baixar), (14, conferir)], veio {veio}')
if any('sem bandeira em aberto' in l['avanco'] for l in lw): erros.append('venda sem bandeira já baixada não pode entrar no alerta')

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
