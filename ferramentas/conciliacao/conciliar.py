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
 nf nfe nota fiscal sao paulo mg br outros outro bancos em canais internet com serv servicos distr dist'''.split())

def palavras(s):
    return {p for p in chave(s).split() if len(p) >= 2 and p not in VAZIAS and not p.isdigit()}

def parecido(a, b):
    A, B = palavras(a), palavras(b)
    if not A or not B:
        return 0.0
    comum = sum(1 for x in A if any(x == y or (len(x) >= 5 and len(y) >= 5 and (x.startswith(y) or y.startswith(x))) for y in B))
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
        dialeto = csv.excel; dialeto.delimiter = ';'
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

def ler_avanco_relatorio(linhas, caminho, tipo, regras):
    """Relatório do Avanço exportado em CSV com colunas Text4, Text3... e 5 linhas por título:
    a 1ª tem os dados, a de baixo traz a data da quitação e a seguinte o valor pago."""
    m = regras.get('relatorio_avanco', {})
    cab = [c.strip() for c in linhas[0]]
    col = {k: cab.index(v) for k, v in m.items() if isinstance(v, str) and v in cab}
    if 'nome' not in col or 'valor' not in col:
        sys.exit(f'{caminho}: relatório do Avanço com colunas Text..., mas não achei nome/valor. Ajuste "relatorio_avanco" no regras.json.')
    pg, vp = m.get('pagamento_linha_abaixo', {}), m.get('valor_pago_linha_abaixo', {})
    cel = lambda lin, c: lin[c].strip() if 0 <= c < len(lin) else ''
    tits = []
    for i, lin in enumerate(linhas[1:], start=1):
        g = lambda k: cel(lin, col[k]) if k in col else ''
        nome = g('nome')
        if not nome:
            continue
        valor = num(g('valor'))
        if not valor:
            continue
        abaixo = lambda d: linhas[i + d['linhas']] if d and i + d['linhas'] < len(linhas) else []
        pago_em = data(cel(abaixo(pg), cab.index(pg['coluna']))) if pg and pg.get('coluna') in cab else None
        sit = chave(g('situacao'))
        if re.search(r'cancel|estorn|exclu', sit):
            continue
        pago = bool(re.search(r'quit|pag|baix|receb|liquid', sit)) and not re.search(r'aberto|pendente|parcial', sit)
        tits.append({'tipo': tipo, 'nome': nome, 'valor': round(abs(valor), 2), 'venc': data(g('vencimento')), 'emissao': data(g('emissao')),
                     'pago_em': pago_em if pago else None, 'pago': pago, 'doc': g('documento'), 'forma': g('forma'), 'conta': g('conta'),
                     'linha': i + 1, 'arquivo': os.path.basename(caminho)})
    return tits, {k: cab[c] for k, c in col.items()}

def ler_avanco(caminho, tipo, regras):
    linhas = ler_tabela(caminho)
    if linhas and linhas[0] and all(re.fullmatch(r'Text\d+', str(c).strip()) for c in linhas[0] if str(c).strip()):
        return ler_avanco_relatorio(linhas, caminho, tipo, regras)
    cols = regras.get('colunas', {}).get('avanco', {})
    i, idx, cab = achar_colunas(linhas, cols, ['valor', 'nome'], caminho)
    tits = []
    for n, lin in enumerate(linhas[i + 1:], start=i + 2):
        g = lambda c: lin[idx[c]] if c in idx and idx[c] < len(lin) else None
        nome = str(g('nome') or '').strip()
        valor = num(g('valor_pago')) or num(g('valor'))
        if not nome or not valor or re.match(r'total', chave(nome)):
            continue
        pago_em = data(g('pagamento'))
        sit = chave(g('situacao') or '')
        pago = bool(pago_em) or bool(re.search(r'pag|quit|liquid|baix|receb', sit)) and not re.search(r'aberto|pendente|a pagar|a receber', sit)
        tits.append({'tipo': tipo, 'nome': nome, 'valor': round(abs(valor), 2), 'venc': data(g('vencimento')), 'emissao': data(g('emissao')),
                     'pago_em': pago_em, 'pago': pago, 'doc': str(g('documento') or '').strip(), 'linha': n, 'arquivo': os.path.basename(caminho)})
    return tits, {c: cab[j] for c, j in idx.items()}

# ------------------------------------------------------------------ casamento

def regra_do_nome(texto, regras):
    t = chave(texto)
    for r in regras.get('pistas', []):
        if re.search(r['padrao'], t):
            return r
    return {}

def janela(t, regras):
    r = regra_do_nome(t['nome'], regras)
    return r.get('janela_dias', regras.get('janela_aberto_dias', 20))

def candidatos(mov, tits, regras):
    """Pares possíveis mov x título (mesmo valor), com nota de 0 a 100."""
    saida = mov['valor'] < 0
    for t in tits:
        if (t['tipo'] == 'pagar') != saida or abs(abs(mov['valor']) - t['valor']) > 0.009:
            continue
        sim = parecido(mov['desc'], t['nome'])
        if t['pago'] and t['pago_em']:
            dd = abs((mov['data'] - t['pago_em']).days)
            if dd > regras.get('janela_pago_dias', 5):
                continue
            nota = 70 - dd * 5 + sim * 30
        else:
            ref = t['venc'] or t['emissao']
            if not ref:
                continue
            dd = (mov['data'] - ref).days
            if abs(dd) > janela(t, regras):
                continue
            nota = 55 - abs(dd) * 1.5 + sim * 40
        yield max(0, min(100, round(nota))), t, sim

def nomear_documentos(movs, regras):
    """'Ted Recebida 04740876000125' -> acrescenta o nome da empresa (raiz do CNPJ em regras.json > documentos)."""
    docs = regras.get('documentos', {})
    for m in movs:
        for d in re.findall(r'\d{14}', m['desc']):
            nome = docs.get(d[:8])
            if nome and nome.lower() not in m['desc'].lower():
                m['desc'] += ' ' + nome

def conciliar(movs, tits, regras):
    linhas, usados_m, usados_t = [], set(), set()

    # 1) um movimento = um título (melhores notas primeiro, sem repetir)
    pares = sorted(((n, i, t, s) for i, m in enumerate(movs) for n, t, s in candidatos(m, tits, regras)), key=lambda x: -x[0])
    for nota, i, t, sim in pares:
        if i in usados_m or id(t) in usados_t:
            continue
        usados_m.add(i); usados_t.add(id(t))
        linhas.append(par(movs[i], [t], nota, sim, regras))

    # 2a) um movimento = vendas SEGUIDAS do mesmo cliente/fornecedor (por data de emissão).
    #     É como a Be Honest paga: um PIX para todas as vendas de alguns dias.
    for i, m in enumerate(movs):
        if i in usados_m:
            continue
        saida = m['valor'] < 0
        doc = [t for t in tits if id(t) not in usados_t and (t['tipo'] == 'pagar') == saida and pode_somar(t, m, regras) and parecido(m['desc'], t['nome']) >= 0.5]
        doc.sort(key=lambda t: (t['emissao'] or t['venc'] or date.min, t['doc']))
        alvo, runs = round(abs(m['valor']) * 100), []
        cent = [round(t['valor'] * 100) for t in doc]
        for a in range(len(doc)):
            soma = 0
            for b in range(a, len(doc)):
                soma += cent[b]
                if soma == alvo and b > a:
                    runs.append((a, b))
                if soma >= alvo:
                    break
        if runs:
            a, b = runs[0]
            achou = doc[a:b + 1]
            usados_m.add(i); usados_t.update(id(t) for t in achou)
            lin = par(m, achou, 70, 1.0, regras)
            ini, fim = achou[0]['emissao'] or achou[0]['venc'], achou[-1]['emissao'] or achou[-1]['venc']
            lin['avanco'] = f'{len(achou)} títulos de {achou[0]["nome"]}, {"vendas" if achou[0]["tipo"] == "receber" else "notas"} de {dbr(ini)} a {dbr(fim)} (docs ' + ', '.join(t['doc'] for t in achou) + ')'
            if len(runs) > 1:
                lin['acao'] += f' Atenção: há {len(runs)} grupos de vendas seguidas com essa soma; confirmar qual.'
                lin['confianca'] = 'média'
            linhas.append(lin)

    # 2b) um movimento = soma de alguns títulos (não seguidos) do mesmo fornecedor/cliente
    max_itens = regras.get('soma_max_titulos', 6)
    for i, m in enumerate(movs):
        if i in usados_m:
            continue
        saida = m['valor'] < 0
        livres = [t for t in tits if id(t) not in usados_t and (t['tipo'] == 'pagar') == saida and pode_somar(t, m, regras)
                  and parecido(m['desc'], t['nome']) >= 0.5 and t['valor'] < abs(m['valor']) + 0.01]
        livres = sorted(livres, key=lambda t: abs((m['data'] - (t['venc'] or t['emissao'] or m['data'])).days))[:14]
        achou = None
        for k in range(2, min(max_itens, len(livres)) + 1):
            for comb in itertools.combinations(livres, k):
                if abs(sum(t['valor'] for t in comb) - abs(m['valor'])) <= 0.009:
                    achou = comb; break
            if achou:
                break
        if achou:
            usados_m.add(i); usados_t.update(id(t) for t in achou)
            linhas.append(par(m, list(achou), 60, 1.0, regras))

    # 2c) mesmo fornecedor/cliente, data perto e valor QUASE igual: juros/multa/tarifa do boleto ou desconto
    tol_pct, tol_min = regras.get('diferenca_max_pct', 5) / 100, regras.get('diferenca_max_reais', 10)
    pares = []
    for i, m in enumerate(movs):
        if i in usados_m:
            continue
        saida = m['valor'] < 0
        for t in tits:
            if id(t) in usados_t or (t['tipo'] == 'pagar') != saida:
                continue
            dif = round(abs(m['valor']) - t['valor'], 2)
            if abs(dif) < 0.01 or abs(dif) > max(tol_min, t['valor'] * tol_pct):
                continue
            sim = parecido(m['desc'], t['nome'])
            ref = t['pago_em'] if t['pago'] else (t['venc'] or t['emissao'])
            if sim < 0.5 or not ref or abs((m['data'] - ref).days) > (regras.get('janela_pago_dias', 5) if t['pago'] else janela(t, regras)):
                continue
            pares.append((abs(dif), -sim, i, t, dif))
    for _, _, i, t, dif in sorted(pares, key=lambda x: (x[0], x[1])):
        if i in usados_m or id(t) in usados_t:
            continue
        usados_m.add(i); usados_t.add(id(t))
        m = movs[i]
        if dif > 0:
            oque = ('juros/multa ou tarifa do boleto' if t['tipo'] == 'pagar' else 'juros recebidos ou valor a mais') + f' de R$ {brl(dif)}'
        else:
            oque = ('desconto obtido' if t['tipo'] == 'pagar' else 'desconto concedido ou valor a menos') + f' de R$ {brl(-dif)}'
        acao = (f'O banco mostra R$ {brl(abs(m["valor"]))} e o Avanço R$ {brl(t["valor"])}: lançar {oque}'
                + ('.' if t['pago'] else f' e dar baixa com data {dbr(m["data"])}.'))
        linhas.append(linha(m['data'], m['conta'], m['valor'], m['desc'], desc_tit([t]), 'diferença de valor', acao, 'média'))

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
    agrupar = {}
    for i, m in enumerate(movs):
        if i in usados_m:
            continue
        r = regra_do_nome(m['desc'], regras)
        cfg = regras.get('contas', {}).get(m['conta'], {})
        if r.get('agrupar'):
            agrupar.setdefault((m['conta'], m['data'], r.get('nome', ''), r.get('status', 'agrupado'), r.get('sugestao', '')), []).append(m)
            continue
        if m['valor'] > 0 and cfg.get('entradas_sem_par') == 'agrupar_por_dia' and (not r or r.get('generica')):
            agrupar.setdefault((m['conta'], m['data'], 'do caixa (PIX/TEF)', 'vendas do caixa',
                                'Conferir com o fechamento de caixa do dia; não vira conta a receber.'), []).append(m)
            continue
        acao = r.get('sugestao') or ('Lançar a conta paga no Avanço (achar a nota/boleto).' if m['valor'] < 0 else 'Lançar o recebimento no Avanço (achar de quem é).')
        linhas.append(linha(m['data'], m['conta'], m['valor'], m['desc'], '', r.get('status', 'falta lançar'), acao, 'média' if r else 'baixa'))
    for (conta, d, nome, status, acao), ms in sorted(agrupar.items(), key=lambda x: (x[0][1], x[0][0], x[0][2])):
        if len(ms) == 1:
            desc = ms[0]['desc']
        else:
            tipo = 'entradas' if all(x['valor'] > 0 for x in ms) else 'saídas' if all(x['valor'] < 0 for x in ms) else 'movimentos'
            desc = f'{len(ms)} {tipo} {nome} no dia'.replace('  ', ' ')
        linhas.append(linha(d, conta, round(sum(x['valor'] for x in ms), 2), desc, '', status, acao, 'média'))

    # 5) títulos do Avanço sem movimento no banco
    de, ate = regras['_de'], regras['_ate']
    vencidos = {}
    for t in tits:
        if id(t) in usados_t:
            continue
        r = regra_do_nome(t['nome'], regras)
        if r.get('bonificacao') and not t['pago']:
            linhas.append(linha(t['venc'], '', sinal(t), '', desc_tit([t]), 'bonificação', 'Nota de bonificação não tem pagamento: tirar do contas a pagar.', 'média'))
        elif t['pago'] and t['pago_em'] and de <= t['pago_em'] <= ate and conta_com_extrato(t, regras):
            linhas.append(linha(t['pago_em'], '', sinal(t), '', desc_tit([t]), 'pago sem extrato',
                                'Está pago no Avanço nesta semana, mas não aparece no extrato: conferir a conta (outro banco? dinheiro?) ou a data.', 'baixa'))
        elif not t['pago'] and t['venc'] and t['venc'] <= ate:
            vencidos.setdefault((t['tipo'], chave(t['nome']), t['venc'].strftime('%Y-%m')), []).append(t)
    juntar = regras.get('juntar_vencidos_a_partir_de', 4)
    for (tipo, _, mes), ts in sorted(vencidos.items(), key=lambda x: x[0][2]):
        ts.sort(key=lambda t: (t['venc'], t['doc']))
        acao = 'Venceu e não achei pagamento no extrato: conferir se foi pago (e dar baixa) ou se está atrasado.'
        if len(ts) < juntar:
            for t in ts:
                linhas.append(linha(t['venc'], '', sinal(t), '', desc_tit([t]), 'em aberto vencido', acao, 'baixa'))
        else:
            total = round(sum(sinal(t) for t in ts), 2)
            desc = (f'{len(ts)} títulos de {ts[0]["nome"]} vencidos de {dbr(ts[0]["venc"])} a {dbr(ts[-1]["venc"])} (docs '
                    + ', '.join(t['doc'] for t in ts) + ')')
            linhas.append(linha(ts[0]['venc'], '', total, '', desc, 'em aberto vencido', acao + ' Se já foram pagos em semanas anteriores, dar baixa em todos.', 'baixa'))
    return linhas

def conta_com_extrato(t, regras):
    """O título foi pago/recebido por uma conta cujo extrato veio? (Conta tesouraria = dinheiro: não aparece no banco.)"""
    c = chave(t.get('conta') or '')
    if not c:
        return True
    for nome in regras.get('_contas_extrato', []):
        cfg = regras.get('contas', {}).get(nome, {})
        if any(chave(a) in c for a in cfg.get('apelidos', [nome])):
            return True
    return False

def pode_somar(t, m, regras):
    """Título que pode entrar numa soma: em aberto, ou já pago perto da data do movimento."""
    if not t['pago']:
        return True
    return bool(t['pago_em']) and abs((m['data'] - t['pago_em']).days) <= regras.get('janela_pago_dias', 5)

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
    return ' + '.join(um(t) for t in ts)

def linha(d, conta, valor, desc_extrato, desc_avanco, status, acao, confianca):
    return {'data': d, 'conta': conta, 'valor': valor, 'extrato': desc_extrato, 'avanco': desc_avanco, 'status': status, 'acao': acao, 'confianca': confianca}

def par(m, ts, nota, sim, regras):
    todos_pagos = all(t['pago'] for t in ts)   # (soma de títulos já pagos no Avanço também é ok)
    conf = 'alta' if nota >= 70 or (len(ts) > 1) else 'média' if nota >= 45 else 'baixa'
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

ORDEM = ['falta lançar', 'identificar', 'falta baixar', 'diferença de valor', 'duplicado', 'conferir', 'bonificação', 'em aberto vencido', 'pago sem extrato',
         'imposto', 'conta de consumo', 'vendas no cartão', 'vendas do caixa', 'interno', 'ok']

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
    local = os.path.join(os.path.dirname(os.path.abspath(a.regras)), 'regras.local.json')
    if os.path.exists(local):   # ajustes só desta máquina (não vão para o GitHub): somam aos do regras.json
        extra = json.load(open(local, encoding='utf-8'))
        regras.setdefault('documentos', {}).update({re.sub(r'\D', '', k)[:8]: v for k, v in extra.get('documentos', {}).items()})
        regras['pistas'] = extra.get('pistas', []) + regras.get('pistas', [])
        for k, v in extra.items():
            if k not in ('documentos', 'pistas'):
                regras[k] = v
    de, ate = data(a.de), data(a.ate)
    if not de or not ate:
        sys.exit('Datas --de/--ate inválidas (use 2026-12-07 ou 07/12/2026).')
    regras['_de'], regras['_ate'] = de, ate

    movs, vistos, repetidos = [], set(), 0
    for arq in a.extrato:
        lidos = ler_ofx(arq, regras) if arq.lower().endswith('.ofx') else ler_extrato_tabela(arq, regras)
        for m in lidos:
            k = (m['conta'], m['id']) if m['id'] else None
            if k and k in vistos:
                repetidos += 1; continue
            if k: vistos.add(k)
            if m['data'] and de <= m['data'] <= ate:
                movs.append(m)
    regras['_contas_extrato'] = sorted({m['conta'] for m in movs})
    tits, colunas = [], {}
    for tipo, arqs in (('pagar', a.pagar), ('receber', a.receber)):
        for arq in arqs:
            t, c = ler_avanco(arq, tipo, regras)
            tits += t; colunas[os.path.basename(arq)] = c

    nomear_documentos(movs, regras)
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
