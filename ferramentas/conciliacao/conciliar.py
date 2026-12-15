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

# ------------------------------------------------------------------ cartões (Única)

def ler_cartoes(caminho, regras):
    """Relatório do Avanço "Conciliação de Vendas em Cartões e Tickets", venda a venda.
    Lê os dois jeitos de salvar:
    - Avanço web (Gerenciador Financeiro › impressora › Salvar › Arquivo de Dados › Csv): cabeçalho Text6, TextResumoDescricao,
      Text7..., valores com "R$" e linhas de resumo por tipo no começo. As posições ficam em regras.json > cartoes > arquivo_dados.
    - CSV com cabeçalho normal: Documento; Tipo gerencial; Data emissao; Data pagamento (baixa); Data vencimento; Valor bruto; ...
    O Avanço exporta uma modalidade por vez (crédito, débito...): passe um --cartoes por arquivo (as repetidas contam uma vez)."""
    linhas = ler_tabela(caminho)
    cfg = regras.get('cartoes', {})
    cab = next((i for i, lin in enumerate(linhas[:30]) if sum(1 for c in lin if re.fullmatch(r'text\d+', chave(c))) >= 3), None)
    if cab is not None and {'text20', 'text46'} <= {chave(c) for c in linhas[cab]}:
        return ler_cartoes_do_receber(linhas, cab, regras, caminho)
    if cab is not None:
        pos = cfg.get('arquivo_dados', {})
        brutos = [{k: lin[j] if isinstance(j, int) and j < len(lin) else None for k, j in pos.items()} for lin in linhas[cab + 1:]]
    else:
        cols = {'documento': r'^documento', 'tipo': r'tipo gerencial|^tipo', 'emissao': r'emissao', 'pagamento': r'pagamento|baixa',
                'vencimento': r'vencimento', 'bruto': r'bruto', 'liquido': r'liquido', 'pct': r'^% ?taxa|percentual', 'taxa': r'^valor taxa'}
        i, idx, _ = achar_colunas(linhas, cols, ['tipo', 'liquido', 'vencimento'], caminho)
        brutos = [{c: lin[j] if j < len(lin) else None for c, j in idx.items()} for lin in linhas[i + 1:]]
    vendas = []
    for g in brutos:
        tipo, doc = str(g.get('tipo') or '').strip(), str(g.get('documento') or '').strip()
        liq, emissao, venc = num(g.get('liquido')), data(g.get('emissao')), data(g.get('vencimento'))
        if not tipo or not doc or liq is None or not (emissao or venc):
            continue                                    # linhas de resumo e de total
        b = next((x for x in cfg.get('bandeiras', []) if re.search(x['avanco'], chave(tipo))), None)
        bruto = num(g.get('bruto')) or liq
        vendas.append({'doc': doc, 'tipo': tipo, 'bandeira': b['nome'] if b else None,
                       'sem_bandeira': not b and bool(re.search(cfg.get('sem_bandeira', r'$^'), chave(tipo))),
                       'emissao': emissao, 'pago_em': data(g.get('pagamento')), 'venc': venc,
                       'bruto': round(bruto, 2), 'liq': round(liq, 2), 'pct': num(g.get('pct')) or 0.0,
                       'taxa': round(num(g.get('taxa')) if num(g.get('taxa')) is not None else bruto - liq, 2)})
    if not vendas:
        sys.exit(f'{caminho}: não achei nenhuma venda no relatório de cartões.')
    return vendas

def ler_cartoes_do_receber(linhas, cab, regras, caminho):
    """Contas a receber do Avanço salvo como Arquivo de Dados (Text4, Text3, Text51..., 5 linhas por título): cada venda no
    cartão é um título. Linha 1: documento, pessoa, situação, conta, categoria, emissão, vencimento, bruto (Text20), líquido (Text46);
    linha 2: data da baixa. Só entram as categorias de cartão (bandeiras e "sem bandeira" de regras.json > cartoes)."""
    cfg = regras.get('cartoes', {})
    p1 = regras.get('avanco_arquivo_dados', {}).get('linha1', {})
    p2 = regras.get('avanco_arquivo_dados', {}).get('linha2', {})
    h = [chave(c) for c in linhas[cab]]
    ib, il = h.index('text20'), h.index('text46')
    cel = lambda lin, j: lin[j] if j is not None and j < len(lin) else None
    corpo, vendas = linhas[cab + 1:], []
    for i, lin in enumerate(corpo):
        doc = str(cel(lin, p1.get('documento', 0)) or '').strip()
        emissao, venc = data(cel(lin, p1.get('emissao', 6))), data(cel(lin, p1.get('vencimento', 7)))
        if not doc or not emissao or not venc or cancelado(cel(lin, p1.get('situacao', 2))):
            continue
        tipo = str(cel(lin, p1.get('categoria', 5)) or '').strip()
        b = next((x for x in cfg.get('bandeiras', []) if re.search(x['avanco'], chave(tipo))), None)
        sem = not b and bool(re.search(cfg.get('sem_bandeira', r'$^'), chave(tipo)))
        if not b and not sem:
            continue                                    # dinheiro, PIX, crediário...
        if re.search(cfg.get('pessoa_fora', r'$^'), chave(cel(lin, p1.get('nome', 1)) or '')):
            continue                                    # outra adquirente (Cielo): não entra nos depósitos da Única
        bruto, liq = num(cel(lin, ib)), num(cel(lin, il))
        if liq is None:
            continue
        bruto = bruto or liq
        l2 = corpo[i + 1] if i + 1 < len(corpo) else []
        pago = data(cel(l2, p2.get('pagamento', 7))) if l2 and not str(cel(l2, 0) or '').strip() else None
        vendas.append({'doc': doc, 'tipo': tipo, 'bandeira': b['nome'] if b else None, 'sem_bandeira': sem,
                       'emissao': emissao, 'pago_em': pago, 'venc': venc, 'bruto': round(bruto, 2), 'liq': round(liq, 2),
                       'pct': round((bruto - liq) / bruto * 100, 2) if bruto else 0.0, 'taxa': round(bruto - liq, 2), 'do_receber': True})
    if not vendas:
        sys.exit(f'{caminho}: parece o contas a receber do Avanço, mas não achei vendas no cartão.')
    return vendas

def juntar_cartoes(arquivos, regras):
    """Lê todos os --cartoes (crédito, débito, voucher...) e tira as vendas repetidas entre eles."""
    vistas, vendas = set(), []
    lidos = [(arq, ler_cartoes(arq, regras)) for arq in arquivos]
    if any(vs and vs[0].get('do_receber') for _, vs in lidos) and not all(vs and vs[0].get('do_receber') for _, vs in lidos):
        # o contas a receber já tem todas as vendas no cartão: usar os relatórios de cartões junto contaria tudo duas vezes
        print('Aviso: veio o contas a receber e o relatório de cartões; usei só o contas a receber nos cartões.')
        lidos = [(arq, vs) for arq, vs in lidos if vs and vs[0].get('do_receber')]
    cfg = regras.get('cartoes', {})
    taxa_min = {b['nome']: min(b['taxas']) for b in cfg.get('bandeiras', []) if b.get('taxas')}
    for arq, lista in lidos:
        for v in lista:
            if cfg.get('estimar_taxa_sem_desconto') and v['bandeira'] in taxa_min and v['taxa'] == 0 and v['bruto'] > 0:
                # gravada sem taxa (ex.: venda passada à mão para Voucher): estima o líquido com a taxa combinada
                v['taxa'] = round(v['bruto'] * taxa_min[v['bandeira']] / 100 + 1e-9, 2)
                v['liq'] = round(v['bruto'] - v['taxa'], 2)
                v['pct'] = taxa_min[v['bandeira']]
                v['estimada'] = True
            k = (v['doc'], chave(v['tipo']), v['emissao'], v['bruto'], v['liq'])
            if k not in vistas:
                vistas.add(k); vendas.append(v)
    return vendas

def qtd(n, palavra):
    return f'{n} {palavra}' + ('s' if n != 1 else '')

def periodo(a, b):
    return f' em {dbr(a)}' if a == b else f' de {dbr(a)} a {dbr(b)}'

def soma_liq(vs):
    return round(sum(v['liq'] for v in vs), 2)

def grupos_por_emissao(pool, max_dias=7):
    """Grupos de vendas por dia de emissão: cada dia sozinho e dias seguidos (a Única paga um depósito por dia de venda,
    e na segunda junta sexta a domingo). Por último, tudo junto."""
    dias = sorted({v['emissao'] for v in pool if v['emissao']})
    por = {d: [v for v in pool if v['emissao'] == d] for d in dias}
    for i in range(len(dias)):
        junto = []
        for j in range(i, min(i + max_dias, len(dias))):
            if j > i and (dias[j] - dias[j - 1]).days > 1:
                break
            junto = junto + por[dias[j]]
            yield junto
    if pool:
        yield list(pool)

def achar_grupo(valor, pool, tol):
    """O grupo de vendas (por dia de emissão) cujo líquido fica mais perto do valor, se a diferença for até tol."""
    melhor = None
    for g in grupos_por_emissao(pool):
        dif = abs(round(valor - soma_liq(g), 2))
        if dif <= tol + 1e-9 and (melhor is None or dif < melhor[0]):
            melhor = (dif, g)
    return melhor[1] if melhor else None

def desc_vendas(vs, nome, baixadas=None):
    em = sorted({v['emissao'] for v in vs if v['emissao']})
    txt = qtd(len(vs), 'venda') + f' {nome}'
    if baixadas:
        txt += f' baixada' + ('s' if len(vs) > 1 else '') + f' em {dbr(baixadas)}'
    else:
        txt += ' em aberto'
    if em:
        txt += f' (vendas' + periodo(em[0], em[-1]) + ')'
    return txt + f' · bruto R$ {brl(sum(v["bruto"] for v in vs))} · taxa R$ {brl(sum(v["taxa"] for v in vs))} · líquido R$ {brl(soma_liq(vs))}'

def conferir_cartoes(movs, usados_m, vendas, tits, regras, linhas):
    """Depósitos da Única no banco x vendas no cartão do Avanço.
    A) Dias em que há venda sem bandeira baixada (até 08/12/2026): o Avanço baixou essas vendas pelo bruto e a diferença foi
       lançada como Taxa de Maquininha. Confere o dia inteiro: depósitos de todas as bandeiras x (bruto sem bandeira +
       líquido com bandeira - Taxa de Maquininha do dia).
    B) Depois, por bandeira, depósito por depósito: vendas baixadas com a data do depósito e, se não fechar, vendas em aberto,
       agrupadas por dia de emissão (um dia ou dias seguidos). Primeiro exato; depois com a tolerância de centavos do
       arredondamento da Única (só "conferir", nunca "falta baixar").
    C) O que sobrar: soma do dia, como antes (dia trocado, vendas de antes do relatório, baixado a mais...)."""
    cfg = regras.get('cartoes', {})
    bands = cfg.get('bandeiras', [])
    de, ate = regras['_de'], regras['_ate']
    tol_taxa = cfg.get('tolerancia_taxa_pct', 0.01)
    tol = cfg.get('tolerancia_centavos', 0.05)
    inicio = min((v['emissao'] for v in vendas if v['emissao']), default=de)
    r2 = lambda x: round(x + 0, 2)
    usadas = set()
    livre = lambda v: id(v) not in usadas

    deps = []                                           # (movimento, bandeira)
    for i, m in enumerate(movs):
        if i in usados_m or m['valor'] <= 0:
            continue
        b = next((b for b in bands if re.search(b['extrato'], chave(m['desc']))), None)
        if b:
            deps.append((m, b)); usados_m.add(i)

    # A) dias com venda sem bandeira baixada
    taxa_cat, taxa_pes = cfg.get('taxa_categoria', 'taxa de maquininha'), cfg.get('taxa_pessoa', '')
    dias_sem = sorted({v['pago_em'] for v in vendas if v['sem_bandeira'] and v['pago_em'] and de <= v['pago_em'] <= ate})
    for d in dias_sem:
        ds = [m for m, _ in deps if m['data'] == d]
        sem = [v for v in vendas if v['sem_bandeira'] and v['pago_em'] == d]
        com = [v for v in vendas if v['bandeira'] and v['pago_em'] == d]
        tx = [t for t in tits if t['tipo'] == 'pagar' and (t['pago_em'] or t['venc']) == d
              and re.search(taxa_cat, chave(t.get('categoria', '') + ' ' + t['nome']))
              and (not taxa_pes or re.search(taxa_pes, chave(t['nome'])))]
        usadas.update(id(v) for v in sem + com)
        D = r2(sum(m['valor'] for m in ds))
        Bs, Bc, T = r2(sum(v['bruto'] for v in sem)), soma_liq(com), r2(sum(t['valor'] for t in tx))
        esperado = r2(Bs + Bc - T)
        dif = r2(D - esperado)
        av = (qtd(len(sem), 'venda') + f' sem bandeira pelo bruto R$ {brl(Bs)}' + (f' + {qtd(len(com), "venda")} com bandeira pelo líquido R$ {brl(Bc)}' if com else '')
              + f' − Taxa de Maquininha R$ {brl(T)}' + (f' ({qtd(len(tx), "título")})' if tx else ' (nenhuma lançada)') + f' = R$ {brl(esperado)}')
        ext = (qtd(len(ds), 'depósito') + ' da Única no dia (todas as bandeiras)') if ds else ''
        if abs(dif) < 0.01:
            st, acao, conf = 'ok', '', 'alta'
        elif abs(dif) <= tol:
            st, acao, conf = 'conferir', f'Diferença de R$ {brl(dif)}: arredondamento da Única. Nada a baixar.', 'média'
        elif not tx and dif < 0:
            st, acao, conf = 'diferença no cartão', (f'O Avanço espera R$ {brl(-dif)} a mais do que caiu e não há Taxa de Maquininha lançada para o dia: '
                                                     f'provavelmente falta lançar a taxa das vendas sem bandeira (ou alguma venda foi baixada com a data errada).'), 'média'
        else:
            st, conf = 'diferença no cartão', 'média'
            acao = (f'O banco mostra R$ {brl(D)} e o Avanço espera R$ {brl(esperado)} (diferença R$ {brl(dif)}): conferir as vendas baixadas '
                    f'com data {dbr(d)} e a Taxa de Maquininha lançada para o dia.')
        linhas.append(linha(d, ds[0]['conta'] if ds else '', D, ext, av, st, acao, conf))
    deps = [(m, b) for m, b in deps if m['data'] not in dias_sem]

    for b in bands:
        vb = [v for v in vendas if v['bandeira'] == b['nome']]
        nome = b['nome']
        fila = sorted((m for m, bb in deps if bb is b), key=lambda m: (m['data'], -m['valor']))
        ext = lambda m: f'depósito {nome} ({m["desc"]})'

        # B) depósito por depósito: exato, depois com tolerância
        for passo in ('exato', 'tolerancia'):
            t = 0.009 if passo == 'exato' else tol
            sobra = []
            for m in fila:
                d = m['data']
                baix = [v for v in vb if livre(v) and v['pago_em'] == d]
                g = achar_grupo(m['valor'], baix, t)
                aberta = False
                abertas = [v for v in vb if livre(v) and not v['pago_em'] and v['venc'] and v['venc'] <= d]
                if g is None:
                    g = achar_grupo(m['valor'], abertas, t); aberta = True
                if g is None and baix and abertas:
                    # parte das vendas do dia já foi baixada com a data do depósito e o resto ficou em aberto
                    g = achar_grupo(m['valor'], baix + abertas, t)
                if g is None:
                    sobra.append(m); continue
                usadas.update(id(v) for v in g)
                dif = r2(m['valor'] - soma_liq(g))
                ja = [v for v in g if v['pago_em']]
                if aberta and ja:
                    g = [v for v in g if not v['pago_em']]
                av = (desc_vendas(ja, nome, d) + ' + ' if aberta and ja else '') + desc_vendas(g, nome, None if aberta else d)
                est = [v for v in g + ja if v.get('estimada')]
                if est:
                    av += f' · {qtd(len(est), "venda")} sem taxa no Avanço (taxa estimada em {est[0]["pct"]:.2f}%)'.replace('.', ',', 1)
                    linhas.append(linha(d, m['conta'], m['valor'], ext(m), av, 'conferir',
                                        ('Fecha com essas vendas usando a taxa combinada, mas no Avanço elas estão sem taxa: dar baixa ' if aberta else
                                         'Bate usando a taxa combinada, mas no Avanço essas vendas estão sem taxa: conferir a baixa ')
                                        + f'com data {dbr(d)} pelo valor que caiu (R$ {brl(m["valor"])}) e lançar a diferença como taxa.', 'média'))
                    continue
                if passo == 'exato' and not aberta:
                    linhas.append(linha(d, m['conta'], m['valor'], ext(m), av, 'ok', '', 'alta'))
                elif passo == 'exato':
                    linhas.append(linha(d, m['conta'], m['valor'], ext(m), av, 'falta baixar',
                                        f'Dar baixa nessa' + ('s ' if len(g) > 1 else ' ') + qtd(len(g), 'venda') + f' {nome} com data {dbr(d)}, conta {m["conta"]}, pelo valor líquido.', 'alta'))
                elif not aberta:
                    linhas.append(linha(d, m['conta'], m['valor'], ext(m), av, 'conferir',
                                        f'Bate com as vendas baixadas, com diferença de R$ {brl(dif)}: arredondamento da Única. Nada a fazer.', 'média'))
                else:
                    linhas.append(linha(d, m['conta'], m['valor'], ext(m), av, 'conferir',
                                        f'Fecha com essas vendas em aberto com diferença de R$ {brl(dif)} (arredondamento da Única): conferir antes de dar baixa '
                                        f'com data {dbr(d)}; a diferença fica como taxa/arredondamento.', 'média'))
            fila = sobra

        # C) o que sobrou: soma do dia
        por_dia = {}
        for m in fila:
            por_dia.setdefault(m['data'], []).append(m)
        baix_dia = {}
        for v in vb:
            if livre(v) and v['pago_em'] and de <= v['pago_em'] <= ate and v['pago_em'] not in dias_sem:
                baix_dia.setdefault(v['pago_em'], []).append(v)
        difs = {}
        for d in sorted(set(por_dia) | set(baix_dia)):
            ms, bs = por_dia.get(d, []), baix_dia.get(d, [])
            D, B = r2(sum(m['valor'] for m in ms)), soma_liq(bs)
            e = ((qtd(len(ms), 'depósito') + f' {nome} ({ms[0]["desc"]})') if ms else '')
            av = desc_vendas(bs, nome, d) if bs else ''
            usadas.update(id(v) for v in bs)
            if abs(D - B) < 0.01:
                linhas.append(linha(d, ms[0]['conta'] if ms else '', D, e, av, 'ok', '', 'alta'))
            elif abs(D - B) <= tol and ms and bs:
                linhas.append(linha(d, ms[0]['conta'], D, e, av, 'conferir', f'Soma do dia com diferença de R$ {brl(D - B)}: arredondamento da Única. Nada a fazer.', 'média'))
            else:
                difs[d] = (D, B, ms[0]['conta'] if ms else '', e, av)
        fecha = abs(sum(x[0] - x[1] for x in difs.values())) < 0.01 and len(difs) > 1
        trocado = set()
        for d1 in difs:
            for d2 in difs:
                if d1 < d2 and not {d1, d2} & trocado and abs((difs[d1][0] - difs[d1][1]) + (difs[d2][0] - difs[d2][1])) < 0.01:
                    trocado |= {d1, d2}
        for d, (D, B, conta, e, av) in sorted(difs.items()):
            dif = r2(D - B)
            if fecha or d in trocado:
                linhas.append(linha(d, conta, D, e, av, 'conferir',
                                    f'O banco e o Avanço diferem R$ {brl(abs(dif))} neste dia, e outro dia da {nome} tem a diferença contrária: uma venda foi baixada com a data do outro depósito. Corrigir a data da baixa.', 'média'))
                continue
            if not D:
                acao = f'Baixado no Avanço com data {dbr(d)}, mas não caiu depósito {nome} nesse dia: conferir a data da baixa ou o portal da Única.'
            elif dif > 0 and d <= inicio + timedelta(days=cfg.get('dias_antes_do_relatorio', 3)):
                acao = (f'O banco mostra R$ {brl(D)} e o Avanço tem R$ {brl(B)} baixado. O depósito pode pagar vendas de antes de {dbr(inicio)}, '
                        f'que não estão no relatório: exportar o relatório de cartões começando uns dias antes.')
            elif dif < 0:
                acao = (f'O Avanço tem R$ {brl(B)} baixado com data {dbr(d)}, mas o banco mostra só R$ {brl(D)} (R$ {brl(-dif)} a mais no Avanço): '
                        'alguma venda foi baixada neste depósito sem ter sido paga nele. Conferir no portal da Única.')
            else:
                acao = f'O banco mostra R$ {brl(D)} e o Avanço tem R$ {brl(B)} baixado (diferença R$ {brl(dif)}) e nenhuma venda em aberto fecha a conta: conferir no portal da Única (Extrato de Pagamento).'
            linhas.append(linha(d, conta, D, e, av, 'diferença no cartão', acao, 'média'))

        # vendas que já deviam ter caído e seguem em aberto
        limite = ate - timedelta(days=cfg.get('atraso_dias', 1) + 1)
        atras = [v for v in vb if livre(v) and not v['pago_em'] and v['venc'] and v['venc'] <= limite]
        if atras:
            vs = [v['venc'] for v in atras]
            linhas.append(linha(max(vs), '', soma_liq(atras), '', qtd(len(atras), 'venda') + f' {nome} vencida' + ('s' if len(atras) > 1 else '')
                                + periodo(min(vs), max(vs)) + f' sem baixa · líquido R$ {brl(soma_liq(atras))}',
                                'cartão atrasado', 'Já deviam ter caído no banco: conferir no portal da Única se foram pagas (e dar baixa) ou se o pagamento ficou retido.', 'média'))

        # taxa acima do combinado
        taxas = sorted(b.get('taxas', []))
        if taxas:
            # a Única arredonda a taxa de cada venda para o centavo: só é "cara" se passar de 1 centavo de todas as combinadas
            esperada = lambda v, x: round(v['bruto'] * x / 100 + 1e-9, 2)
            caras = [v for v in vb if not v.get('estimada') and v['taxa'] > esperada(v, taxas[0]) + 0.01 and not any(abs(v['taxa'] - esperada(v, x)) <= 0.01 for x in taxas)]
            if caras:
                a_mais = r2(sum(v['taxa'] - max([esperada(v, x) for x in taxas if esperada(v, x) <= v['taxa']] or [esperada(v, taxas[0])]) for v in caras))
                pcts = sorted({v['pct'] for v in caras})
                linhas.append(linha(max(v['emissao'] or ate for v in caras), '', -a_mais, '',
                                    qtd(len(caras), 'venda') + f' {nome} com taxa de ' + ', '.join(f'{p:.2f}%'.replace('.', ',') for p in pcts),
                                    'taxa de cartão', 'A taxa combinada é ' + ' / '.join(f'{x:.2f}%'.replace('.', ',') for x in taxas)
                                    + f': cobraram R$ {brl(a_mais)} a mais. Conferir com a Única (ou atualizar "cartoes" no regras.json se a taxa mudou).', 'média'))

    # vendas sem bandeira ainda em aberto (taxa 0): o Avanço espera receber o bruto
    sem = [v for v in vendas if v['sem_bandeira'] and not v['pago_em']]
    if sem:
        em = sorted(v['emissao'] for v in sem if v['emissao'])
        linhas.append(linha(em[-1] if em else ate, '', round(sum(v['bruto'] for v in sem), 2), '',
                            qtd(len(sem), 'venda') + f' sem bandeira em aberto ("{sem[0]["tipo"]}", taxa 0%)' + (periodo(em[0], em[-1]) if em else '')
                            + f' · bruto R$ {brl(sum(v["bruto"] for v in sem))}', 'conferir',
                            'Venda no cartão sem bandeira: o Avanço não desconta a taxa. Na baixa, usar o bruto e lançar a diferença do depósito '
                            'como Taxa de Maquininha (como em 01 a 08/12).', 'média'))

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

    # 3b) depósitos da Única x relatório de vendas no cartão do Avanço (se veio --cartoes)
    if regras.get('_vendas_cartao'):
        conferir_cartoes(movs, usados_m, regras['_vendas_cartao'], tits, regras, linhas)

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

ORDEM = ['falta lançar', 'falta baixar', 'diferença no cartão', 'duplicado', 'conferir', 'bonificação', 'em aberto vencido',
         'cartão atrasado', 'taxa de cartão', 'pago sem extrato',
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
    ap.add_argument('--cartoes', action='append', default=[], help='relatório "Conciliação de Vendas em Cartões e Tickets" do Avanço (um por modalidade: crédito, débito, voucher)')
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

    regras['_vendas_cartao'] = juntar_cartoes(a.cartoes, regras)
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
