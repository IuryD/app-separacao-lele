# Conciliação bancária semanal — script

Casa o **extrato do banco** (Santander e Tribanco) com as **contas pagas, recebidas e em aberto do Avanço** e monta a planilha numerada que o Iury aprova toda sexta.
O script **não lança nem dá baixa em nada**. Quem executa os itens aprovados continua sendo a rotina do Claude no Cowork, no Avanço.

## O que precisa toda sexta
1. **Extrato do Santander** em **OFX** ou planilha (CSV/Excel), da semana.
2. **Extrato do Tribanco** em OFX ou planilha.
3. **Avanço**: exportar as **contas a pagar** e as **contas a receber** com as pagas/recebidas da semana **e** as em aberto.
   O jeito mais fácil: Gerenciador › Imprimir › relatório "Contas a Pagar" › Salvar › **"Arquivo de Dados"**. O script lê esse CSV direto (colunas Text4, Text3... com 5 linhas por título). O filtro de emissão do Avanço aceita no máximo 90 dias. Excel ou CSV com cabeçalho normal também funcionam.
4. **Cartões (opcional)**: o jeito mais simples é o **contas a receber** do Avanço salvo como **Arquivo de Dados** (o mesmo formato do contas a pagar), com emissão **começando 4 dias antes da segunda** (o depósito de segunda paga vendas de quinta a domingo). Ele já traz crédito e débito, o bruto, o líquido e a data da baixa de cada venda. Vai no `--cartoes`; o script usa só as categorias de cartão e deixa de fora as vendas da Cielo.
   Também serve o relatório **"Conciliação de Vendas em Cartões e Tickets"** (Avanço web › Op › Gerenciador Financeiro › impressora › Salvar › Arquivo de Dados › Csv), mas ele exporta **uma modalidade por vez** (crédito, débito): um `--cartoes` por arquivo, e as vendas repetidas contam uma vez só. Não misturar os dois tipos de arquivo (o script usa só o contas a receber se vierem os dois).
   Visa voucher (depósito "TRIANGULO-VISA BENEF"): as vendas ficam na categoria **1.1.16 Voucher** do contas a receber (as da AGILI ficam de fora). Se estiverem sem taxa no Avanço (líquido = bruto), o script estima o líquido com a taxa combinada e mostra o casamento como "conferir": baixar pelo valor que caiu e lançar a diferença como taxa.

## Como rodar
```
python conciliar.py --de 2026-12-07 --ate 2026-12-11 \
    --extrato santander.ofx --extrato tribanco.xlsx \
    --pagar avanco_pagar.xlsx --receber avanco_receber.xlsx \
    --cartoes avanco_receber_dados.csv \
    --saida conciliacao.csv
```
Precisa de Python 3. Para ler `.xlsx`, também do `openpyxl` (`pip install openpyxl`).
A planilha sai em CSV com ponto e vírgula. Ela abre no Google Sheets ou no Excel.

## O que cada status quer dizer
| Status | O que fazer |
|---|---|
| **falta lançar** | Saiu ou entrou no banco e não existe no Avanço. A coluna "Ação proposta" traz a pista: CEASA, Alisson, tarifa etc. |
| **falta baixar** | Existe no Avanço em aberto e já foi pago ou recebido no banco: dar baixa. Um PIX pode pagar várias NFs, e aí aparecem todas na mesma linha. |
| **duplicado** | O mesmo lançamento aparece duas vezes no Avanço (mesmo nome, dia e valor). Pode cancelar o repetido, como na regra da rotina. |
| **conferir** | Mesmo valor e data perto, mas o nome não bate. Confirmar antes. |
| **bonificação** | Fornecedor de bonificação com conta em aberto: nota de bonificação não tem pagamento. |
| **em aberto vencido** | Venceu e não achei no extrato: foi pago por outro meio ou está atrasado. |
| **pago sem extrato** | Está pago no Avanço nesta semana, mas não aparece no banco. |
| **vendas do caixa** | Entradas de PIX/TEF do caixa (Tribanco e Santander) somadas por dia, para conferir com o fechamento. |
| **recebimento de cartão** | Depósitos de cartão e vale somados por dia (sem `--cartoes`, ou de adquirente que não está em `cartoes`, como Cielo). |
| **diferença no cartão** | Com `--cartoes`: o depósito da bandeira no dia não bate com as vendas baixadas no Avanço com essa data. A ação diz o provável motivo (vendas de antes do relatório, baixado a mais, nada em aberto que feche). |
| **cartão atrasado** | Vendas no cartão vencidas há mais de 1 dia e ainda sem baixa. |
| **taxa de cartão** | Vendas com taxa diferente das combinadas em `cartoes` no regras.json, e quanto foi cobrado a mais. |
| **transferência entre contas** | Transferência entre Tribanco e Santander: não lançar. |
| **aplicação automática** | Aplicação ou resgate Contamax: não lançar. |
| **ok** | Banco e Avanço batem. |

A coluna **Confiança** (alta, média ou baixa) diz o quanto o casamento é seguro.

## Ajustes sem mexer no código: `regras.json`
- **pistas**: nomes que o script reconhece (Be Honest, CEASA, Alisson, Supergasbras, bonificações, tarifas) e a sugestão de cada um.
- **janelas**: quantos dias de diferença aceitar entre o banco e a data do Avanço.
- **cobradores**: quem cobra boleto de outros (factoring, fundo, Armazéns Martins, SEF MG). Casa pelo valor e pela data mesmo com nome diferente. Com `"conferir": true` (boleto em nome de pessoa física), sai como "conferir" com confiança média.
- **contas_avanco_sem_extrato**: contas do Avanço sem extrato (Conta tesouraria = dinheiro), fora de "pago sem extrato".
- **aberto_emitido_desde**: contas a pagar em aberto emitidas antes dessa data não aparecem em "em aberto vencido".
- **cartoes › tolerancia_centavos**: diferença de arredondamento da Única aceita entre um depósito e as vendas (padrão R$ 0,05). Dentro dela sai "conferir", nunca "falta baixar".
- **cartoes › taxa_categoria / taxa_pessoa**: de 01 a 08/12/2026 as vendas sem bandeira foram baixadas pelo bruto e a diferença lançada como Taxa de Maquininha (contas a pagar, data do depósito). Nos dias com venda sem bandeira baixada, o script confere o dia inteiro: depósitos da Única x (bruto sem bandeira + líquido com bandeira − Taxa de Maquininha do dia, lida do `--pagar`).
- **cartoes**: para cada bandeira da Única, como o depósito aparece no extrato, o Tipo gerencial no Avanço e as taxas combinadas. Com `--cartoes`, **cada depósito** é comparado com as vendas da bandeira agrupadas por dia de emissão (um dia ou dias seguidos): primeiro as baixadas com a data dele ("ok"), depois as em aberto ("falta baixar", com a lista). Se nenhum grupo fechar, compara a soma do dia. Diferença que se anula entre dois dias sai "conferir" (venda baixada com a data do outro depósito).
- **avanco_arquivo_dados**: posição de cada campo no Arquivo de Dados do Avanço.

### `regras.local.json` (fica só no computador, nunca vai para o GitHub)
O que é só da loja fica neste arquivo, ao lado do `regras.json`. Listas e blocos dele se somam aos do `regras.json`.
```json
{
  "documentos": {"11222333000144": "NOME DA EMPRESA"},
  "cobradores": [{"padrao": "nome da pessoa", "conferir": true}]
}
```
- **documentos**: o extrato do Santander traz muitas entradas só com o CNPJ/CPF ("Ted Recebida 11222333000144"). O nome é acrescentado à descrição antes do casamento, e aí valem as pistas e os nomes do Avanço.
- **cobradores** com `"conferir": true`: boletos em nome de pessoa física. Saem como "conferir" com confiança média.
- **colunas**: os nomes das colunas das planilhas. Se o Avanço exportar uma coluna com outro nome, acrescente o nome aqui.

Toda vez que roda, o script mostra **quais colunas do Avanço ele usou**. Confira na primeira vez.

## Teste
`python teste.py` roda o script com os arquivos **inventados** da pasta `exemplo/` e confere se cada caso cai no status certo.

## Cuidado
O repositório é **público**. Extratos e planilhas de verdade nunca devem ser enviados para cá (o `.gitignore` já bloqueia os formatos comuns nesta pasta).
