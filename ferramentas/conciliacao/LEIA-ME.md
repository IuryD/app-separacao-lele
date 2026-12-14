# Conciliação bancária semanal — script

Casa o **extrato do banco** (Santander e Tribanco) com as **contas pagas, recebidas e em aberto do Avanço** e monta a planilha numerada que o Iury aprova toda sexta.
O script **não lança nem dá baixa em nada**. Quem executa os itens aprovados continua sendo a rotina do Claude no Cowork, no Avanço.

## O que precisa toda sexta
1. **Extrato do Santander** em **OFX** ou planilha (CSV/Excel), da semana.
2. **Extrato do Tribanco** em OFX ou planilha.
3. **Avanço**: exportar em Excel ou CSV as **contas a pagar** e as **contas a receber** com as pagas/recebidas da semana **e** as em aberto.

## Como rodar
```
python conciliar.py --de 2026-12-07 --ate 2026-12-11 \
    --extrato santander.ofx --extrato tribanco.xlsx \
    --pagar avanco_pagar.xlsx --receber avanco_receber.xlsx \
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
| **vendas do caixa** | Entradas do Tribanco (PIX/TEF do caixa) somadas por dia, para conferir com o fechamento. |
| **identificar** | Entrou dinheiro só com CPF/CNPJ, sem nome: ver no app do banco quem pagou. |
| **imposto** | Guia paga (SEF MG, DARF/Simples): conferir se está lançada no Avanço. |
| **conta de consumo** | Telefone, luz, água: lançar a despesa se ainda não estiver. |
| **vendas no cartão** | Maquininha (Triângulo/Cielo) e operadoras de vale (Alelo, Ticket, VR, Sodexo) somadas por dia, para conferir com o relatório de cada uma. |
| **interno** | Aplicação e resgate automático da Contamax: dinheiro da própria loja, não se lança. |
| **ok** | Banco e Avanço batem. |

A coluna **Confiança** (alta, média ou baixa) diz o quanto o casamento é seguro.

## Ajustes sem mexer no código: `regras.json`
- **pistas**: nomes que o script reconhece (Be Honest, CEASA, Alisson, Supergasbras, bonificações, tarifas) e a sugestão de cada um.
- **janelas**: quantos dias de diferença aceitar entre o banco e a data do Avanço.
- **documentos**: raiz do CNPJ (8 primeiros números) de empresas que pagam só com o número no extrato, para o script mostrar o nome. Nunca colocar CPF de pessoa aqui, porque o repositório é público.
- **colunas**: os nomes das colunas das planilhas. Se o Avanço exportar uma coluna com outro nome, acrescente o nome aqui.

Toda vez que roda, o script mostra **quais colunas do Avanço ele usou**. Confira na primeira vez.

## Teste
`python teste.py` roda o script com os arquivos **inventados** da pasta `exemplo/` e confere se cada caso cai no status certo.

## Cuidado
O repositório é **público**. Extratos e planilhas de verdade nunca devem ser enviados para cá (o `.gitignore` já bloqueia os formatos comuns nesta pasta).
