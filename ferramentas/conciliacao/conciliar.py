#!/usr/bin/env python3
"""
Conciliação bancária semanal do Lelê — casa o extrato do banco com o financeiro do Avanço.

Uso (a rotina de sexta do Claude no Cowork roda assim):

  python conciliar.py --de 2026-12-07 --ate 2026-12-11 \
      --extrato santander.ofx --extrato tribanco.xlsx \
      --pagar avanco_pagar.xlsx --receber avanco_receber.xlsx \
      --saida conciliacao.csv

  --extrato   extrato do banco: .ofx, .csv ou .xlsx (pode repetir, um por conta).
              O nome da conta sai do OFX ou do nome do arquivo (santander / tribanco).
  --pagar     contas a pagar do Avanço (pagas e em aberto), .xlsx ou .csv
  --receber   contas a receber do Avanço (recebidas e em aberto), .xlsx ou .csv
  --de/--ate  semana conciliada (datas do extrato)
  --regras    arquivo de regras (padrão: regras.json ao lado deste script)
  --saida     planilha de saída (.csv separado por ponto e vírgula; abre no Sheets/Excel)

Não lança nem dá baixa em nada: só monta a lista numerada para o Iury aprovar.
Só usa a biblioteca padrão do Python (e openpyxl, se precisar ler .xlsx).
"""
import argparse, csv, itertools, json, os, re, sys, unicodedata
from datetime import date, datetime, timedelta

AQUI = os.path.dirname(os.path.abspath(__file__))

# ------------------------------------------------------------------ utilidades

def sem_acento(s):
    return ''.join(c for c in unicodedata.normalize('NFD', str(s or '')) if unicodedata.category(c) != 'Mn')

def chave(s):
    return re.sub(r'[^a-z0-9]+', ' ', sem_acento(s).lower()).strip()

def num(v):
    """'R$ 1.234,56' / '-1234.56' / '1.234,56 D' / 1234.56 -> float (None se vazio)."""
    if v is None or v == '':
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().upper().replace('R$', '').replace(' ', '')
    neg = s.startswith('-') or s.endswith('-') or (s.startswith('(') and s.endswith(')')) or s.endswith('D')
    s = re.sub(r'[^0-9,.]', '', s)
    if not s:
        return None
    if ',' in s and '.' in s:
        s = s.replace('.', '').replace(',', '.') if s.rfind(',') > s.rfind('.') else s.replace(',', '')
    elif ',' in s:
        s = s.replace(',', '.')
    elif s.count('.') > 1 or re.search(r'\.\d{3}$', s):
        s = s.replace('.', '')
    try:
        n = float(s)
    except ValueError:
        return None
    return -n if neg else n

def data(v):
    if v is None or v == '':
        return None
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, date):
        return v
    s = str(v).strip()
    m = re.match(r'(\d{4})(\d{2})(\d{2})', s)                       # OFX 20261207120000[-3:BRT]
    if m and len(re.sub(r'\D', '', s[:8])) == 8 and '-' not in s[:8] and '/' not in s[:8]:
        return date(int(m[1]), int(m[2]), int(m[3]))
    m = re.match(r'(\d{4})-(\d{2})-(\d{2})', s)
    if m:
        return date(int(m[1]), int(m[2]), int(m[3]))
    m = re.match(r'(\d{1,2})/(\d{1,2})/(\d{2,4})', s)
    if m:
        a = int(m[3]); a = a + 2000 if a < 100 else a
        return date(a, int(m[2]), int(m[1]))
    return None

def brl(v):
    return ('-' if v < 0 else '') + f'{abs(v):,.2f}'.replace(',', 'X').replace('.', ',').replace('X', '.')

def dbr(d):
    return d.strftime('%d/%m/%Y') if d else ''

# Palavras que não ajudam a reconhecer o nome do fornecedor/cliente
VAZIAS = set('''ltda me epp eireli sa s a cia comercio comercial distribuidora distribuicao industria ind de da do das dos e
 pix ted doc tef transf transferencia enviado enviada recebido recebida pagamento pgto pag boleto titulo cobranca liquidacao
 deb debito cred credito conta corrente cc tarifa banco santander tribanco supermercado supermercados
 nf nfe nota fiscal sao paulo mg br'''.split())

def tokens(s):
    """Palavras do nome, juntando siglas soltas: "X.Y.Z" e "X Y Z" viram "xyz"."""
    out = []
    for p in chave(s).split():
        if len(p) == 1 and p.isalpha() and out and out[-1][1]:
            out[-1] = (out[-1][0] + p, True)
        else:
            out.append((p, len(p) == 1 and p.isalpha()))
    return [p for p, _ in out]

def palavras(s):
    return {p for p in tokens(s) if len(p) >= 2 and p not in VAZIAS and not p.isdigit()}

def parecido(a, b):
    """Quanto os nomes batem (0 a 1). O extrato corta o nome (~25 letras): a última palavra dele pode ser só o começo."""
    A, B = palavras(a), palavras(b)
    if not A or not B:
        return 0.0
    ult = next((p for p in reversed(tokens(a)) if p in A), None)
    def bate(x, y):
        if x == y:
            return True
        curto, longo = (x, y) if len(x) <= len(y) else (y, x)
        minimo = 3 if x == ult and len(x) < len(y) else 5
        return len(curto) >= minimo and longo.startswith(curto)
    comum = sum(1 for x in A if any(bate(x, y) for y in B))
    return comum / min(len(A), len(B))

# ------------------------------------------------------------------ leitura de planilhas

def ler_tabela(caminho):
    """Devolve as linhas (listas) de um .csv ou .xlsx (primeira aba com dados)."""
    ext = os.path.splitext(caminho)[1].lower()
    if ext in ('.xlsx', '.xlsm'):
        try:
            import openpyxl
        except ImportError:
            sys.exit('Para ler .xlsx instale o openpyxl (pip install openpyxl) ou exporte em CSV.')
        wb = openpyxl.load_workbook(caminho, data_only=True, read_only=True)
        for ws in wb.worksheets:
            linhas = [list(r) for r in ws.iter_rows(values_only=True)]
            if any(any(c not in (None, '') for c in r) for r in linhas):
                return linhas
        return []
    if ext == '.xls':
        sys.exit(f'{caminho}: formato .xls antigo. Abra e salve como .xlsx ou exporte em CSV.')
    for enc in ('utf-8-sig', 'cp1252', 'latin-1'):
        try:
            texto = open(caminho, encoding=enc).read()
            break
        except UnicodeDecodeError:
            continue
    try:
        dialeto = csv.Sniffer().sniff(texto[:5000], delimiters=';,\t|')
    except csv.Error:
        class dialeto(csv.excel):
            delimiter = ';'
    return [r for r in csv.reader(texto.splitlines(), dialeto)]

def achar_colunas(linhas, campos, obrigatorios, arquivo):
    """Acha a linha de cabeçalho e o índice de cada campo pelo nome da coluna.
    campos: {campo: [regex, ...]} — o primeiro regex que casar ganha (na ordem)."""
    for i, lin in enumerate(linhas[:40]):
        nomes = [chave(c) for c in lin]
        idx = {}
        for campo, padroes in campos.items():
            for p in padroes:
                j = next((k for k, n in enumerate(nomes) if n and re.search(p, n) and k not in idx.values()), None)
                if j is not None:
                    idx[campo] = j
                    break
        if all(c in idx for c in obrigatorios):
            return i, idx, [str(c) for c in lin]
    sys.exit(f'{arquivo}: não achei as colunas {obrigatorios}. Confira o arquivo ou ajuste "colunas" no regras.json.')

# ------------------------------------------------------------------ extrato

def conta_do_nome(caminho, regras):
    n = chave(os.path.basename(caminho))
    for conta, cfg in regras.get('contas', {}).items():
        if any(chave(a) in n for a in cfg.get('apelidos', [conta])):
            return conta
    return os.path.splitext(os.path.basename(caminho))[0]

def ler_ofx(caminho, regras):
    raw = open(caminho, 'rb').read()
    txt = raw.decode('utf-8', errors='ignore') if b'UTF-8' in raw[:400].upper() else raw.decode('cp1252', errors='ignore')
    banco = (re.search(r'<BANKID>\s*([^<\r\n]+)', txt) or [None, ''])[1].strip()
    conta = None
    for nome, cfg in regras.get('contas', {}).items():
        if banco and banco.lstrip('0') in [b.lstrip('0') for b in cfg.get('codigos_banco', [])]:
            conta = nome
    conta = conta or conta_do_nome(caminho, regras)
    movs = []
    for bloco in re.findall(r'<STMTTRN>(.*?)(?:</STMTTRN>|(?=<STMTTRN>)|</BANKTRANLIST>)', txt, re.S | re.I):
        tag = lambda t: (re.search(rf'<{t}>\s*([^<\r\n]*)', bloco, re.I) or [None, ''])[1].strip()
        valor = num(tag('TRNAMT').replace('.', ',') if re.fullmatch(r'-?\d+\.\d{1,2}', tag('TRNAMT')) else tag('TRNAMT'))
        if valor is None:
            continue
        desc = ' '.join(x for x in (tag('NAME'), tag('MEMO')) if x)
        movs.append({'conta': conta, 'data': data(tag('DTPOSTED')), 'valor': round(valor, 2), 'desc': desc, 'id': tag('FITID')})
    return movs

def ler_extrato_tabela(caminho, regras):
    linhas = ler_tabela(caminho)
    cols = regras.get('colunas', {}).get('extrato', {})
    i, idx, cab = achar_colunas(linhas, cols, ['data'], caminho)
    if 'valor' not in idx and not ('credito' in idx or 'debito' in idx):
        sys.exit(f'{caminho}: não achei a coluna de valor (nem crédito/débito).')
    conta = conta_do_nome(caminho, regras)
    movs = []
    for lin in linhas[i + 1:]:
        g = lambda c: lin[idx[c]] if c in idx and idx[c] < len(lin) else None
        d = data(g('data'))
        if not d:
            continue
        if 'valor' in idx:
            v = num(g('valor'))
            dc = chave(g('tipo') or '')
            if v is not None and v > 0 and (dc.startswith('d') or 'debito' in dc or 'saida' in dc):
                v = -v
        else:
            c, db = num(g('credito')) or 0, num(g('debito')) or 0
            v = abs(c) - abs(db)
        if not v:
            continue
        desc = ' '.join(str(g(c) or '') for c in ('desc', 'desc2') if g(c))
        if re.search(r'saldo', chave(desc)) and not re.search(r'pix|ted|boleto', chave(desc)):
            continue
        movs.append({'conta': conta, 'data': d, 'valor': round(v, 2), 'desc': desc.strip(), 'id': ''})
    return movs

# ------------------------------------------------------------------ Avanço

def cancelado(sit):
    return bool(re.search(r'cancel|estorn|exclu', chave(sit or '')))

def titulo(tipo, nome, valor, valor_pago, venc, emissao, pago_em, sit, doc, conta, n, caminho):
    """Monta o título. Pago = tem data de pagamento, ou Valor Pago >= Valor (mesmo com situação "Em aberto"),
    ou a situação diz pago/quitado."""
    valor, valor_pago = abs(valor or 0), abs(valor_pago or 0)
    sit = chave(sit or '')
    pago = (bool(pago_em) or (valor > 0 and valor_pago >= valor - 0.009)
            or bool(re.search(r'pag|quit|liquid|baix|receb', sit)) and not re.search(r'aberto|pendente|a pagar|a receber|\bnao\b|parcial', sit))
    v = valor_pago if pago and valor_pago else valor or valor_pago
    return {'tipo': tipo, 'nome': nome, 'valor': round(v, 2), 'venc': venc, 'emissao': emissao, 'pago_em': pago_em, 'pago': pago,
            'doc': str(doc or '').strip(), 'conta_avanco': str(conta or '').strip(), 'linha': n, 'arquivo': os.path.basename(caminho)}

def eh_arquivo_de_dados(linhas):
    """O "Arquivo de Dados" do relatório do Avanço vem com cabeçalho Text4, Text3, Text51..."""
    return any(sum(1 for c in lin if re.fullmatch(r'text\d+', chave(c))) >= 3 for lin in linhas[:5])

def ler_avanco_dados(linhas, tipo, regras, caminho):
    """Relatório "Contas a Pagar" salvo como Arquivo de Dados: 5 linhas por título.
    linha 1: documento, pessoa, situação, conta, categoria (código e nome), emissão, vencimento ... valor (última coluna, Text46)
    linha 2: competência e data de pagamento; linha 3: valor pago (Text46). As posições ficam em regras.json."""
    cfg = regras.get('avanco_arquivo_dados', {})
    p1, p2, p3 = cfg.get('linha1', {}), cfg.get('linha2', {}), cfg.get('linha3', {})
    h = next(i for i, lin in enumerate(linhas[:5]) if sum(1 for c in lin if re.fullmatch(r'text\d+', chave(c))) >= 3)
    cab = [chave(c) for c in linhas[h]]
    col_valor = chave(cfg.get('coluna_valor', 'text46'))
    iv = cab.index(col_valor) if col_valor in cab else None
    corpo = linhas[h + 1:]
    def cel(lin, pos):
        if pos == 'valor':
            if iv is not None and iv < len(lin):
                return lin[iv]
            cheias = [c for c in lin if c not in (None, '')]
            return cheias[-1] if cheias else None
        return lin[pos] if pos is not None and -len(lin) <= pos < len(lin) else None
    # linha 1 de um título: tem pessoa e as datas de emissão e vencimento no lugar certo
    def eh_l1(lin, desloc):
        g = lambda k: cel(lin, p1[k] + desloc) if k in p1 else None
        return bool(data(g('emissao')) and data(g('vencimento')) and (str(g('nome') or '').strip() or str(g('categoria') or '').strip())
                    and num(cel(lin, 'valor')) is not None)
    desloc = max((0, -1, 1), key=lambda d: sum(eh_l1(l, d) for l in corpo))   # se o Avanço mudar a coluna em 1, ainda acha
    tits, i = [], 0
    while i < len(corpo):
        lin = corpo[i]
        if not eh_l1(lin, desloc):
            i += 1; continue
        g1 = lambda k: cel(lin, p1[k] + desloc) if k in p1 else None
        l2 = corpo[i + 1] if i + 1 < len(corpo) else []
        l3 = corpo[i + 2] if i + 2 < len(corpo) else []
        pag = data(cel(l2, p2['pagamento'] + desloc)) if 'pagamento' in p2 and not eh_l1(l2, desloc) else None
        vpago = num(cel(l3, 'valor')) if l3 and not eh_l1(l3, desloc) and p3.get('valor_pago') == 'valor' else None
        nome = str(g1('nome') or '').strip()
        if not re.match(r'total', chave(nome)) and not cancelado(g1('situacao')):
            t = titulo(tipo, nome, num(cel(lin, 'valor')), vpago, data(g1('vencimento')), data(g1('emissao')), pag,
                       g1('situacao'), g1('documento'), g1('conta'), h + i + 2, caminho)
            sem_pessoa(t, g1('categoria'))
            tits.append(t)
        i += 1
    usadas = {k: f'coluna {v + desloc + 1} da linha 1' for k, v in p1.items() if isinstance(v, int)}
    usadas.update(valor=f'"{col_valor}" (linha 1)', pagamento=f'coluna {p2.get("pagamento", 0) + desloc + 1} da linha 2', valor_pago=f'"{col_valor}" (linha 3)')
    if not tits:
        sys.exit(f'{caminho}: parece o Arquivo de Dados do Avanço, mas não achei nenhum título. Confira "avanco_arquivo_dados" no regras.json.')
    return tits, usadas

def ler_avanco(caminho, tipo, regras):
    linhas = ler_tabela(caminho)
    if eh_arquivo_de_dados(linhas):
        return ler_avanco_dados(linhas, tipo, regras, caminho)
    cols = regras.get('colunas', {}).get('avanco', {})
    i, idx, cab = achar_colunas(linhas, cols, ['valor', 'nome'], caminho)
    tits = []
    for n, lin in enumerate(linhas[i + 1:], start=i + 2):
        g = lambda c: lin[idx[c]] if c in idx and idx[c] < len(lin) else None
        nome = str(g('nome') or '').strip()
        if not (nome or g('categoria')) or not (num(g('valor')) or num(g('valor_pago'))) or re.match(r'total', chave(nome)) or cancelado(g('situacao')):
            continue
        t = titulo(tipo, nome, num(g('valor')), num(g('valor_pago')), data(g('vencimento')), data(g('emissao')), data(g('pagamento')),
                   g('situacao'), g('documento'), g('conta'), n, caminho)
        sem_pessoa(t, g('categoria'))
        tits.append(t)
    return tits, {c: cab[j] for c, j in idx.items()}

def sem_pessoa(t, categoria):
    """Título sem pessoa (ex.: DARF do Simples Nacional): usa a categoria como nome e casa só por valor e data."""
    t['categoria'] = str(categoria or '').strip()
    if not t['nome'] or not palavras(t['nome']) and not re.search(r'[a-z]', chave(t['nome'])):
        t['nome'] = t['categoria'] if re.search(r'[a-z]', chave(t['categoria'])) else 'sem pessoa nem categoria'
        t['sem_pessoa'] = True

def fora_do_banco(t, regras):
    """Título que não passa pelo extrato: pago por uma conta sem extrato (Conta tesouraria = dinheiro)
    ou de uma categoria descontada direto no repasse (Taxa de Maquininha)."""
    contas = regras.get('contas_avanco_sem_extrato', [])
    cats = regras.get('categorias_avanco_sem_extrato', [])
    return (bool(t.get('conta_avanco')) and any(re.search(p, chave(t['conta_avanco'])) for p in contas)
            or bool(t.get('categoria')) and any(re.search(p, chave(t['categoria'])) for p in cats))

# ------------------------------------------------------------------ casamento

def regra_do_nome(texto, regras):
    t = chave(texto)
    for r in regras.get('pistas', []):
        if re.search(r['padrao'], t):
            return r
    return {}

def cobrador(desc, regras):
    """Quem cobra o boleto é outra empresa (factoring, fundo, Martins, SEF MG...): vale o valor e a data.
    Devolve a regra da lista "cobradores" do regras.json, ou {}."""
    t = chave(desc)
    return next((c for c in regras.get('cobradores', []) if re.search(c['padrao'], t)), {})

def janela(t, regras):
    r = regra_do_nome(t['nome'], regras)
    return r.get('janela_dias', regras.get('janela_aberto_dias', 20))

def candidatos(mov, tits, regras):
    """Pares possíveis mov x título (mesmo valor), com nota de 0 a 100."""
    saida = mov['valor'] < 0
    rm = regra_do_nome(mov['desc'], regras)
    if rm.get('sem_titulo'):
        if rm.get('casa_sem_pessoa'):           # ex.: aplicação Contamax que alguém lançou no Avanço sem pessoa
            tits = [t for t in tits if t.get('sem_pessoa')]
        else:
            return                              # vendas, cartão, transferências: não casa com título
    cob = cobrador(mov['desc'], regras)
    for t in tits:
        if (t['tipo'] == 'pagar') != saida or abs(abs(mov['valor']) - t['valor']) > 0.009:
            continue
        if t['pago'] and fora_do_banco(t, regras):
            continue
        sim = parecido(mov['desc'], t['nome'])
        # O extrato traz um nome (PIX ENVIADO FULANO) e ele não bate com o do Avanço: não é casamento seguro,
        # a não ser que quem cobra seja um cobrador conhecido ou o título não tenha pessoa (DARF).
        nome_diferente = sim == 0 and bool(palavras(mov['desc'])) and not cob and not t.get('sem_pessoa')
        if t['pago'] and t['pago_em']:
            dd = abs((mov['data'] - t['pago_em']).days)
            if dd > regras.get('janela_pago_dias', 5):
                continue
            nota = 70 - dd * 5 + sim * 30
            if nome_diferente:
                nota = min(nota, 40)           # vira "conferir", nunca "ok"
        else:
            if nome_diferente:
                continue                       # não propõe baixa de título de outro fornecedor/cliente
            ref = t['venc'] or t['emissao']
            if not ref:
                continue
            dd = (mov['data'] - ref).days
            if abs(dd) > janela(t, regras):
                continue
            nota = 55 - abs(dd) * 1.5 + sim * 40
        yield max(0, min(100, round(nota))), t, sim

def semana(d):
    a, s, _ = d.isocalendar()
    return a, s

def semana_inteira(m, abertos):
    """Cliente que paga por semana de emissão (a Be Honest paga num PIX todas as NFs de uma semana):
    procura 1 semana inteira, ou 2 ou 3 semanas seguidas, de um mesmo cliente, que somem o valor exato."""
    por_cliente = {}
    for t in abertos:
        por_cliente.setdefault(chave(t['nome']), {}).setdefault(semana(t['emissao']), []).append(t)
    alvo = round(abs(m['valor']) * 100)
    for semanas in por_cliente.values():
        ks = sorted(semanas)
        for i in range(len(ks)):
            junto = []
            for j in range(i, min(i + 3, len(ks))):
                if j > i and (date.fromisocalendar(*ks[j], 1) - date.fromisocalendar(*ks[j - 1], 1)).days != 7:
                    break                                   # só semanas seguidas
                junto += semanas[ks[j]]
                total = sum(round(t['valor'] * 100) for t in junto)
                if total == alvo and len(junto) > 1:
                    return tuple(junto)
                if total > alvo:
                    break
    return None

def conciliar(movs, tits, regras):
    linhas, usados_m, usados_t = [], set(), set()

    # 1) um movimento = um título (melhores notas primeiro, sem repetir)
    pares = sorted(((n, i, t, s) for i, m in enumerate(movs) for n, t, s in candidatos(m, tits, regras)), key=lambda x: -x[0])
    for nota, i, t, sim in pares:
        if i in usados_m or id(t) in usados_t:
            continue
        usados_m.add(i); usados_t.add(id(t))
        linhas.append(par(movs[i], [t], nota, sim, regras))

    # 2) um movimento = soma de vários títulos do mesmo fornecedor/cliente (ex.: PIX da Be Honest pagando várias NFs)
    max_itens = regras.get('soma_max_titulos', 6)
    for i, m in enumerate(movs):
        if i in usados_m:
            continue
        saida = m['valor'] < 0
        if regra_do_nome(m['desc'], regras).get('sem_titulo'):
            continue
        base = [t for t in tits if id(t) not in usados_t and (t['tipo'] == 'pagar') == saida
                and (parecido(m['desc'], t['nome']) >= 0.5 or cobrador(m['desc'], regras)) and t['valor'] < abs(m['valor']) + 0.01]
        # a) títulos em aberto (um PIX pagando várias NFs)
        abertos = sorted((t for t in base if not t['pago']), key=lambda t: abs((m['data'] - (t['venc'] or t['emissao'] or m['data'])).days))[:14]
        # b) títulos já quitados do mesmo fornecedor no mesmo dia (um boleto do Martins = duas notas)
        quitados = {}
        for t in base:
            if t['pago'] and t['pago_em'] and not fora_do_banco(t, regras) and abs((m['data'] - t['pago_em']).days) <= regras.get('janela_pago_dias', 5):
                quitados.setdefault((chave(t['nome']), t['pago_em']), []).append(t)
        grupos = [abertos] + sorted(quitados.values(), key=lambda g: abs((m['data'] - g[0]['pago_em']).days))
        achou = semana_inteira(m, [t for t in base if not t['pago'] and t['emissao']])
        for livres in ([] if achou else grupos):
            for k in range(2, min(max_itens, len(livres)) + 1):
                for comb in itertools.combinations(livres[:14], k):
                    if abs(sum(t['valor'] for t in comb) - abs(m['valor'])) <= 0.009:
                        achou = comb; break
                if achou:
                    break
            if achou:
                break
        if achou:
            usados_m.add(i); usados_t.update(id(t) for t in achou)
            linhas.append(par(m, list(achou), 60, 1.0, regras))

    # 3) duplicados no Avanço: título pago sem movimento, igual a outro já casado (mesmo nome, dia e valor)
    casados = [t for t in tits if id(t) in usados_t]
    for t in tits:
        if id(t) in usados_t or not t['pago']:
            continue
        gemeo = next((c for c in casados if c['pago'] and c['valor'] == t['valor'] and c['pago_em'] == t['pago_em'] and chave(c['nome']) == chave(t['nome'])), None)
        if gemeo:
            usados_t.add(id(t))
            linhas.append(linha(t['pago_em'], '', -t['valor'] if t['tipo'] == 'pagar' else t['valor'], '', desc_tit([t]), 'duplicado',
                                'Cancelar o lançamento repetido no Avanço (mesmo nome, mesmo dia e mesmo valor de outro já conciliado).', 'alta'))

    # 4) movimentos do banco sem par no Avanço
    agrupar, agrupar_doc = {}, {}
    for i, m in enumerate(movs):
        if i in usados_m:
            continue
        r = regra_do_nome(m['desc'], regras)
        cfg = regras.get('contas', {}).get(m['conta'], {})
        caixa = (m['valor'] > 0 and cfg.get('entradas_sem_par') == 'agrupar_por_dia' and not r
                 and re.search(cfg.get('entradas_padrao', ''), chave(m['desc'])) and m['valor'] <= cfg.get('entradas_valor_max', 1e12))
        doc = re.fullmatch(r'(pix|ted|doc) receb\w* (\d{11,14})', chave(m['desc']))
        if m['valor'] > 0 and not r and not caixa and doc:
            # entrada só com CNPJ/CPF, sem nome: junta a semana por origem para identificar de uma vez
            agrupar_doc.setdefault((m['conta'], doc[2]), []).append(m)
            continue
        if r.get('agrupar_por_dia') or caixa:
            agrupar.setdefault((m['conta'], m['data'], r.get('status', 'vendas do caixa'), r.get('rotulo', 'entrada do caixa (PIX/TEF)'),
                                r.get('sugestao', 'Conferir com o fechamento de caixa do dia; não vira conta a receber.')), []).append(m)
            continue
        acao = r.get('sugestao') or ('Lançar a conta paga no Avanço (achar a nota/boleto).' if m['valor'] < 0 else 'Lançar o recebimento no Avanço (achar de quem é).')
        linhas.append(linha(m['data'], m['conta'], m['valor'], m['desc'], '', r.get('status', 'falta lançar'), acao, 'média' if r else 'baixa'))
    for (conta, d, status, rotulo, acao), ms in sorted(agrupar.items()):
        if len(ms) > 1:
            for um, varios in (('entrada', 'entradas'), ('depósito', 'depósitos'), ('aplicação/resgate', 'aplicações/resgates')):
                rotulo = rotulo.replace(um, varios, 1)
        linhas.append(linha(d, conta, round(sum(x['valor'] for x in ms), 2), f'{len(ms)} {rotulo} no dia', '', status, acao, 'média'))

    for (conta, doc), ms in sorted(agrupar_doc.items()):
        dias = sorted({x['data'] for x in ms})
        linhas.append(linha(dias[0], conta, round(sum(x['valor'] for x in ms), 2),
                            f'{len(ms)} entrada' + ('s' if len(ms) > 1 else '') + f' de {doc} na semana ({", ".join(d.strftime("%d/%m") for d in dias)})', '',
                            'falta lançar', f'Identificar de quem é o CNPJ/CPF {doc} e pôr o nome em regras.local.json > "documentos" '
                            '(adquirente/vale = recebimento de cartão; cliente = conta a receber).', 'baixa'))

    # 5) títulos do Avanço sem movimento no banco
    de, ate = regras['_de'], regras['_ate']
    desde = data(regras.get('aberto_emitido_desde'))
    vencidos_receber = {}
    for t in tits:
        if id(t) in usados_t:
            continue
        r = regra_do_nome(t['nome'], regras)
        emitido = t['emissao'] or t['venc']             # sem emissão, o vencimento (sempre depois dela) serve
        if not t['pago'] and t['tipo'] == 'pagar' and desde and emitido and emitido < desde:
            continue                                # em aberto antigo: fora da conferência desta semana
        if r.get('bonificacao') and not t['pago']:
            linhas.append(linha(t['venc'], '', sinal(t), '', desc_tit([t]), 'bonificação', 'Nota de bonificação não tem pagamento: tirar do contas a pagar.', 'média'))
        elif t['pago'] and fora_do_banco(t, regras):
            continue                                # pago em dinheiro (Conta tesouraria): não aparece no extrato mesmo
        elif t['pago'] and t['pago_em'] and de <= t['pago_em'] <= ate:
            linhas.append(linha(t['pago_em'], '', sinal(t), '', desc_tit([t]), 'pago sem extrato',
                                'Está pago no Avanço nesta semana, mas não aparece no extrato: conferir a conta (outro banco? dinheiro?) ou a data.', 'baixa'))
        elif not t['pago'] and t['venc'] and t['venc'] <= ate and t['tipo'] == 'receber' and t['emissao']:
            vencidos_receber.setdefault((chave(t['nome']), semana(t['emissao'])), []).append(t)
        elif not t['pago'] and t['venc'] and t['venc'] <= ate:
            linhas.append(linha(t['venc'], '', sinal(t), '', desc_tit([t]), 'em aberto vencido',
                                'Venceu e não achei pagamento no extrato: conferir se foi pago (e dar baixa) ou se está atrasado.', 'baixa'))
    # contas a receber vencidas: uma linha por cliente e semana de emissão (é como a Be Honest paga)
    for (_, _), ts in sorted(vencidos_receber.items(), key=lambda x: (x[0][1], x[0][0])):
        ts.sort(key=lambda t: (t['emissao'], t['doc']))
        linhas.append(linha(max(t['venc'] for t in ts), '', round(sum(sinal(t) for t in ts), 2), '', desc_tit(ts), 'em aberto vencido',
                            ('Semana inteira a receber' if len(ts) > 1 else 'A receber') + ' e não achei o recebimento no extrato: cobrar ou dar baixa se já recebeu.', 'baixa'))
    return linhas

def sinal(t):
    return -t['valor'] if t['tipo'] == 'pagar' else t['valor']

def desc_tit(ts):
    def um(t):
        partes = [t['nome']]
        if t['doc']: partes.append('doc ' + t['doc'])
        if t['venc']: partes.append('venc ' + dbr(t['venc']))
        if t['pago_em']: partes.append(('pago ' if t['tipo'] == 'pagar' else 'recebido ') + dbr(t['pago_em']))
        partes.append('R$ ' + brl(t['valor']))
        return ' · '.join(partes)
    if len(ts) > 4 and len({chave(t['nome']) for t in ts}) == 1:
        em = sorted(t['emissao'] for t in ts if t['emissao'])
        docs = ', '.join(t['doc'] for t in ts if t['doc'])
        return (f"{ts[0]['nome']} · {len(ts)} títulos" + (f" emitidos de {dbr(em[0])} a {dbr(em[-1])}" if em else '')
                + (f" · docs {docs}" if docs else '') + f" · R$ {brl(sum(t['valor'] for t in ts))}")
    return ' + '.join(um(t) for t in ts)

def linha(d, conta, valor, desc_extrato, desc_avanco, status, acao, confianca):
    return {'data': d, 'conta': conta, 'valor': valor, 'extrato': desc_extrato, 'avanco': desc_avanco, 'status': status, 'acao': acao, 'confianca': confianca}

def par(m, ts, nota, sim, regras):
    todos_pagos = all(t['pago'] for t in ts)
    conf = 'alta' if nota >= 70 or (len(ts) > 1) else 'média' if nota >= 45 else 'baixa'
    cob = cobrador(m['desc'], regras)
    if cob.get('conferir') and sim == 0:
        conf = 'média'
        if todos_pagos:
            return linha(m['data'], m['conta'], m['valor'], m['desc'], desc_tit(ts), 'conferir',
                         cob.get('sugestao') or 'Boleto em nome de outra pessoa, mesmo valor e data: confirmar se é esse lançamento.', conf)
    if todos_pagos:
        status, acao = 'ok', ''
        if conf == 'baixa':
            status, acao = 'conferir', 'Mesmo valor e data perto, mas o nome não bate: confirmar se é esse lançamento.'
    else:
        status = 'falta baixar'
        acao = ('Dar baixa no Avanço em ' + ('todos os títulos acima' if len(ts) > 1 else 'esse título') + ' com data ' + dbr(m['data']) + '.')
        extra = regra_do_nome(ts[0]['nome'], regras).get('depois_da_baixa')
        if extra:
            acao += ' ' + extra
        if conf == 'baixa':
            acao += ' Atenção: o nome não bate, confirmar antes.'
    return linha(m['data'], m['conta'], m['valor'], m['desc'], desc_tit(ts), status, acao, conf)

# ------------------------------------------------------------------ saída

ORDEM = ['falta lançar', 'falta baixar', 'duplicado', 'conferir', 'bonificação', 'em aberto vencido', 'pago sem extrato',
         'vendas do caixa', 'recebimento de cartão', 'transferência entre contas', 'aplicação automática', 'ok']

def gravar(linhas, caminho):
    linhas.sort(key=lambda l: (ORDEM.index(l['status']) if l['status'] in ORDEM else 0, l['data'] or date.min, l['conta'], l['valor']))
    with open(caminho, 'w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f, delimiter=';')
        w.writerow(['Nº', 'Data', 'Conta', 'Valor', 'Descrição do extrato', 'Lançamento no Avanço', 'Status', 'Ação proposta', 'Confiança'])
        for n, l in enumerate(linhas, 1):
            l['n'] = n
            w.writerow([n, dbr(l['data']), l['conta'], brl(l['valor']), l['extrato'], l['avanco'], l['status'], l['acao'], l['confianca']])
    return linhas

def main():
    ap = argparse.ArgumentParser(description='Conciliação bancária semanal do Lelê (extrato x Avanço).')
    ap.add_argument('--extrato', action='append', required=True)
    ap.add_argument('--pagar', action='append', default=[])
    ap.add_argument('--receber', action='append', default=[])
    ap.add_argument('--de', required=True)
    ap.add_argument('--ate', required=True)
    ap.add_argument('--regras', default=os.path.join(AQUI, 'regras.json'))
    ap.add_argument('--saida', default='conciliacao.csv')
    a = ap.parse_args()

    regras = json.load(open(a.regras, encoding='utf-8'))
    # regras.local.json (fora do GitHub): nomes dos CNPJs/CPFs que aparecem no extrato e outros ajustes só da loja
    local = os.path.join(os.path.dirname(os.path.abspath(a.regras)), 'regras.local.json')
    if os.path.exists(local):
        extra = json.load(open(local, encoding='utf-8'))
        for k, v in extra.items():
            if isinstance(v, list) and isinstance(regras.get(k), list):
                regras[k] = v + regras[k]
            elif isinstance(v, dict) and isinstance(regras.get(k), dict):
                regras[k] = {**regras[k], **v}
            else:
                regras[k] = v
    de, ate = data(a.de), data(a.ate)
    if not de or not ate:
        sys.exit('Datas --de/--ate inválidas (use 2026-12-07 ou 07/12/2026).')
    regras['_de'], regras['_ate'] = de, ate

    docs = {re.sub(r'\D', '', k): v for k, v in regras.get('documentos', {}).items() if not k.startswith('_')}
    movs, vistos, repetidos = [], set(), 0
    for arq in a.extrato:
        lidos = ler_ofx(arq, regras) if arq.lower().endswith('.ofx') else ler_extrato_tabela(arq, regras)
        for m in lidos:
            # mesmo FITID só é repetido se data, valor e descrição também batem (há banco que repete FITID)
            k = (m['conta'], m['id'], m['data'], m['valor'], m['desc']) if m['id'] else None
            if k and k in vistos:
                repetidos += 1; continue
            if k: vistos.add(k)
            for d in re.findall(r'\d{11,14}', m['desc']):          # "Pix Recebido 11222333000144" -> acrescenta o nome
                if d in docs:
                    m['desc'] += ' ' + docs[d]
            if m['data'] and de <= m['data'] <= ate:
                movs.append(m)
    tits, colunas = [], {}
    for tipo, arqs in (('pagar', a.pagar), ('receber', a.receber)):
        for arq in arqs:
            t, c = ler_avanco(arq, tipo, regras)
            tits += t; colunas[os.path.basename(arq)] = c

    linhas = gravar(conciliar(movs, tits, regras), a.saida)

    cont = {}
    for l in linhas:
        cont[l['status']] = cont.get(l['status'], 0) + 1
    print(f'Conciliação {dbr(de)} a {dbr(ate)}: {len(movs)} movimentos do banco, {len(tits)} títulos do Avanço.')
    if repetidos:
        print(f'({repetidos} movimento(s) repetido(s) entre os arquivos de extrato foram ignorados.)')
    for s in ORDEM:
        if s in cont:
            print(f'  {s}: {cont[s]}')
    print('Colunas do Avanço usadas (conferir se estão certas):')
    for arq, c in colunas.items():
        print(f'  {arq}: ' + ', '.join(f'{k} = "{v}"' for k, v in c.items()))
    print(f'Planilha: {a.saida}')

if __name__ == '__main__':
    main()
