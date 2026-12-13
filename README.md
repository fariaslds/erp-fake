# ERP Fake de Boletos

ERP simulado para testar a integração do Sindelo (ou de qualquer gestor de condomínio) com um sistema de cobrança.
Gera boletos com **código de barras e linha digitável no padrão FEBRABAN** (DVs válidos, fator de vencimento com a regra nova de 2025), Pix copia-e-cola em formato EMV válido, e envia **webhooks assinados** quando um boleto é criado, pago, cancelado ou vence.

> Os boletos usam o código de banco **999**, que não pertence a nenhum banco. Passam nas validações de formato, mas nenhum banco os aceita. A página do boleto traz a faixa "DOCUMENTO DE TESTE — SEM VALOR".

## Como rodar

Precisa só do **Node.js 18+**. Não há dependências para instalar.

```bash
cd erp-fake
node server.js
```

- Painel: http://localhost:4010
- API: http://localhost:4010/api/v1
- Chave padrão: `erp-teste-123`

Na primeira execução é criado o **Condomínio Residencial Teste**, com 6 unidades e responsáveis fictícios (CPF/CNPJ com DV válido). Os dados ficam em `data/db.json`. Apague esse arquivo, ou use o botão no painel, para recomeçar.

### Configuração (opcional)

Copie `.env.example` para `.env`:

| Variável | Padrão | Para quê |
|---|---|---|
| `PORT` | `4010` | Porta do servidor |
| `ERP_API_KEY` | `erp-teste-123` | Chave exigida pela API |
| `LATENCIA_MS` | `0` | Atraso fixo em toda chamada da API |
| `TAXA_ERRO` | `0` | Fração das chamadas que devolvem 500 (ex.: `0.1` = 10%) |
| `URL_PUBLICA` | — | Base usada em `url_boleto` (ex.: URL do ngrok) |
| `BANCO_CODIGO` | `999` | Código do banco no boleto |
| `DATABASE_URL` | — | Postgres do Neon: guarda os dados fora do servidor (sobrevivem a reinício e deploy) |

### Deploy no Render (sem túnel)

1. Suba esta pasta para um repositório no GitHub (`.env` e `data/db.json` ficam de fora pelo `.gitignore`).
2. No Render: **New → Blueprint** e escolha o repositório. O `render.yaml` cria o serviço e gera `ERP_API_KEY` e `PAINEL_SENHA` aleatórias (veja em *Environment*).
3. O painel pede usuário `admin` e a `PAINEL_SENHA`. A página do boleto e `/api/v1/health` seguem públicas.

`url_boleto` sai com `https://` sozinho. No plano free o serviço dorme após 15 min sem acesso (a 1ª chamada demora ~1 min) e o disco é apagado a cada reinício: defina `DATABASE_URL` com um Postgres grátis do Neon para os dados não se perderem. `GET /api/v1/health` mostra `armazenamento: "postgres"` quando está ativo. Se o banco estiver fora do ar, o ERP não sobe (em vez de recriar o exemplo por cima dos seus dados).

## Autenticação

Todas as rotas `/api/v1/*` (menos `/health`) exigem:

```
Authorization: Bearer erp-teste-123
```

Também aceita `X-API-Key: erp-teste-123`.

## Endpoints

### Condomínios e unidades
| Método | Rota | Descrição |
|---|---|---|
| GET | `/condominios` | Lista (paginada) |
| POST | `/condominios` | `{ nome, cnpj?, cidade?, uf?, external_id? }` |
| GET | `/condominios/:id` | Detalhe. `:id` aceita o `id` do ERP **ou** o seu `external_id` |
| GET | `/condominios/:id/unidades` | Unidades do condomínio |
| POST | `/condominios/:id/unidades` | `{ numero, bloco?, fracao_ideal?, external_id?, responsavel: { nome, cpf?, email?, telefone? } }` |
| GET | `/unidades/:id` | Detalhe da unidade |

O `external_id` serve para guardar o ID do registro no Sindelo e fazer o vínculo sem tabela de-para.

### Boletos
| Método | Rota | Descrição |
|---|---|---|
| GET | `/boletos` | Filtros: `status` (aceita lista: `aberto,vencido`), `condominio_id`, `unidade_id`, `competencia` (AAAA-MM), `vencimento_de`, `vencimento_ate`, `atualizado_desde` (ISO, para sincronização incremental), `page`, `per_page` (até 200) |
| POST | `/boletos` | Boleto avulso: `{ unidade_id, valor, vencimento, descricao?, competencia?, multa_percentual?, juros_mes_percentual?, external_id?, metadata? }` |
| POST | `/boletos/lote` | Gera para todas as unidades: `{ condominio_id, vencimento, competencia?, descricao?, valor_por_unidade }` **ou** `{ ..., valor_total, rateio: "igual" \| "fracao_ideal" }`. Devolve 409 se a competência já foi gerada (envie `permitir_duplicado: true` para forçar) |
| GET | `/boletos/:id` | Detalhe |
| PATCH | `/boletos/:id` | Altera `valor`, `vencimento`, `descricao`, `metadata`, `external_id`. Recalcula linha digitável e código de barras |
| POST | `/boletos/:id/cancelar` | `{ motivo? }` |
| POST | `/boletos/:id/simular-pagamento` | `{ valor_pago?, data_pagamento?, data_credito?, meio?: "boleto" \| "pix" }`. Sem `valor_pago`, calcula multa e juros quando a data passa do vencimento |
| POST | `/utils/validar-linha-digitavel` | `{ linha_digitavel }`: confere os DVs e devolve o código de barras |

**Status:** `aberto` → `pago` | `cancelado` | `vencido` (um job roda a cada minuto e marca os vencidos. No painel há o botão "Rodar vencimentos"). Boleto vencido ainda pode ser pago.

Exemplo de boleto devolvido:

```json
{
  "id": "bol_646d006de5c4",
  "external_id": null,
  "condominio_id": "cond_...",
  "unidade_id": "uni_...",
  "competencia": "2027-01",
  "descricao": "Taxa condominial",
  "valor": 545.45,
  "vencimento": "2027-01-10",
  "status": "pago",
  "nosso_numero": "00000001002",
  "linha_digitavel": "99991700050000100200501332439601416870000054545",
  "linha_digitavel_formatada": "99991.70005 00001.002005 01332.439601 4 16870000054545",
  "codigo_barras": "99994168700000545451700000001002000133243960",
  "pix_copia_cola": "000201265...6304B9FA",
  "pagador": { "nome": "Bruno Lima", "cpf": "73672377562", "unidade": "Bloco A - Unidade 201" },
  "pagamento": { "data_pagamento": "2027-01-25", "valor_pago": 559.09, "multa": 10.91, "juros": 2.73, "meio": "boleto", "diferenca": 0 },
  "url_boleto": "http://localhost:4010/boletos/bol_646d006de5c4"
}
```

`url_boleto` abre a página do boleto pronta para imprimir ou salvar em PDF (Ctrl+P), sem autenticação.

### Idempotência

`POST /boletos` e `POST /boletos/lote` aceitam o cabeçalho `Idempotency-Key`. Repetir a mesma chave devolve a resposta original, com o cabeçalho `Idempotent-Replayed: true`, sem criar outro boleto. Assim dá para testar retentativas do seu lado.

### Webhooks
| Método | Rota | Descrição |
|---|---|---|
| GET | `/webhooks` | Lista os webhooks e os eventos disponíveis |
| POST | `/webhooks` | `{ url, eventos?: [...], segredo? }`. Sem `eventos`, recebe todos |
| DELETE | `/webhooks/:id` | Remove |
| POST | `/webhooks/:id/testar` | Envia um evento `webhook.teste` |
| GET | `/webhooks/entregas` | Log das últimas 300 entregas (status HTTP, erro, tempo) |

Eventos: `boleto.criado`, `boleto.atualizado`, `boleto.pago`, `boleto.cancelado`, `boleto.vencido`.

Corpo enviado (POST JSON):

```json
{ "id": "evt_...", "evento": "boleto.pago", "criado_em": "2026-12-09T03:10:00.000Z", "dados": { ...boleto completo... } }
```

Cabeçalhos: `X-ERP-Evento`, `X-ERP-Evento-Id`, `X-ERP-Tentativa`, `X-ERP-Assinatura: sha256=<hex>`.
Se a resposta não for 2xx ou demorar mais de 10s, o ERP tenta de novo após **5s, 30s e 2min** (4 tentativas no total). Use o `X-ERP-Evento-Id` para descartar duplicados.

Validando a assinatura no Node:

```js
const crypto = require('crypto');
// use o corpo CRU (string/Buffer), antes do JSON.parse
const esperado = 'sha256=' + crypto.createHmac('sha256', process.env.ERP_WEBHOOK_SECRET).update(corpoCru).digest('hex');
const ok = crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(req.headers['x-erp-assinatura'] || ''));
```

> Se o Sindelo estiver no Render e o ERP Fake na sua máquina, o webhook não chega a `localhost`. Teste com os dois locais, ou exponha o receptor com um túnel (ngrok, cloudflared).

### Simular falhas

Envie o cabeçalho `X-Simular` em qualquer chamada autenticada:

| Valor | Efeito |
|---|---|
| `erro-500` | Responde 500 |
| `erro-503` | Responde 503 com `Retry-After: 30` |
| `erro-429` | Responde 429 com `Retry-After: 10` |
| `lento` | Atrasa 8 segundos |
| `timeout` | Não responde por 2 minutos |

Para falhas aleatórias em todas as chamadas, use `TAXA_ERRO` no `.env`.

### Administração
- `POST /admin/reset`: apaga tudo e recria os dados de exemplo
- `POST /admin/rodar-vencimentos`: marca os vencidos na hora

## Formato de erro

```json
{ "erro": { "codigo": "validacao", "mensagem": "Dados inválidos", "detalhes": ["valor deve ser maior que zero"] } }
```

Códigos HTTP: 400 JSON inválido · 401 chave · 404 não encontrado · 409 conflito (estado inválido, competência duplicada) · 422 validação · 429/500/503 simulados.

## Roteiro sugerido de testes no Sindelo

1. Cadastrar o condomínio e as unidades no ERP com o `external_id` do Sindelo.
2. Gerar o lote do mês e conferir se o Sindelo importa os boletos (via webhook `boleto.criado` ou `GET /boletos?atualizado_desde=`).
3. Mostrar a linha digitável e o link do boleto para o morador.
4. Simular pagamento com atraso e conferir a baixa, com multa e juros.
5. Simular pagamento com valor menor (`valor_pago`) e ver como o Sindelo trata a `diferenca`.
6. Cancelar e alterar vencimento, e conferir a sincronização.
7. Derrubar o receptor de webhook e conferir as retentativas no log de entregas.
8. Testar `X-Simular: erro-503` e `Idempotency-Key` para validar as retentativas do cliente.
