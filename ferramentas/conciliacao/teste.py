"""Teste rápido com os arquivos inventados da pasta exemplo/. Rodar: python teste.py"""
import csv, os, subprocess, sys, tempfile
aqui = os.path.dirname(os.path.abspath(__file__))
ex = lambda n: os.path.join(aqui, 'exemplo', n)
saida = os.path.join(tempfile.mkdtemp(), 'conc.csv')
subprocess.run([sys.executable, os.path.join(aqui, 'conciliar.py'), '--de', '2026-12-07', '--ate', '11/12/2026',
                '--extrato', ex('santander.ofx'), '--extrato', ex('tribanco.csv'),
                '--pagar', ex('avanco_pagar.xlsx'), '--receber', ex('avanco_receber.xlsx'), '--receber', ex('avanco_receber_relatorio.csv'), '--saida', saida], check=True, stdout=subprocess.DEVNULL)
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
    'entradas do caixa': ['vendas do caixa'], 'PIX RECEBIDO ANA': ['vendas do caixa'],
    'TEF CIELO': ['vendas no cartão'],                           # maquininha no Tribanco
    'Aplicacao Contamax': ['interno'],                           # aplicação automática: não lançar
    '2 entradas de cartão (maquininha)': ['vendas no cartão'],   # 2 cartões no mesmo dia viram 1 linha
    'ALELO': ['vendas no cartão'],                               # TED só com CNPJ, reconhecido pela raiz
    'SIMPLES NACIONAL': ['imposto'],
    'Pix Recebido 12345678909': ['identificar'],                 # só CPF, sem nome
    'CLIENTE ATACADO TESTE, vendas de 02/11/2026 a 04/11/2026': ['falta baixar'],  # relatório do Avanço (Text…): 1 PIX = 4 vendas seguidas
    'doc 1005': ['em aberto vencido'], 'doc 1001': ['em aberto vencido'],                          # venda seguinte, ainda não paga
}
erros = [f'{k}: esperado {v}, veio {st(k)}' for k, v in esperado.items() if st(k) != v]
dup = [l for l in linhas if l['Status'] == 'duplicado' and 'ALFA' in l['Lançamento no Avanço']]
if len(dup) != 1: erros.append(f'duplicado ALFA: esperado 1, veio {len(dup)}')
if len(linhas) != 24: erros.append(f'total de linhas: esperado 24, veio {len(linhas)}')
print('\n'.join(erros) if erros else f'OK: {len(linhas)} linhas, todos os casos no lugar certo.')
sys.exit(1 if erros else 0)
