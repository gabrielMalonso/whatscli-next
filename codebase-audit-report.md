# Auditoria Técnica Completa — `whatscli-next` (2ª Passada, pós-PR #68)

**Escopo:** Auditoria estritamente somente leitura da codebase após o PR #68 (`06d0d55`).  
**Foco:** Simplificação arquitetural, eliminação de dívida técnica/bugs latentes, ganhos reais de performance (SQLite/runtime) e redução adicional no consumo de tokens por agentes LLM.

---

## 1. Visão Geral da Saúde do Projeto

O PR #68 já removeu o maior foco de overengineering anterior (~4.800 linhas eliminadas, principalmente o motor customizado de observabilidade, cache de statements SQLite, unificação de dispatch `daemon`/`probe` e primeira onda de `--output compact`).

A base atual é **sólida em invariantes de confiabilidade e segurança** (idempotência antes de invocar o SDK, separação de evidências locais vs observadas, proteção de caminhos privados, ausência de abstrações desnecessárias sobre o Baileys). No entanto, ainda carrega **quatro fontes claras de atrito e custo**:

1. **Concentração excessiva em dois God Files:** `src/store.ts` (3.363 LOC) e `src/runtime.ts` (2.042 LOC) concentram **46,6% de todo o código de produção** (`src/`).
2. **Gargalos reais de SQLite e I/O ainda presentes nos hot paths:** `Store.chats()` dispara até ~1.000 queries por página de 100 chats (N+1); `messages()`/`search()` consultam `message_deletions` duas vezes por linha + N+1 de reações; e `runtime.execute()` faz I/O síncrono de filesystem (`lstatSync` + `readFileSync` de `observability.json`) em **toda** chamada RPC mesmo com `fs.watch` ativo e observabilidade desligada.
3. **Resíduos pós-PR #68 em observabilidade:** `observability-context.ts` calcula 9 campos (incluindo HMACs) que `ALLOWED_FIELDS` em `observability.ts` descarta silenciosamente; `Observability.status()` retorna contadores fixos em `0`; `test/fixtures/responses.ts` ainda usa o shape antigo.
4. **Oportunidade expressiva de cortar ainda mais tokens para agentes:** `messages --jid` (sem `--after`) repete o `jid` em todas as linhas; `linkedPeer`, `quote`, `send`/`request` e `incoming` ainda emitem bastante boilerplate em modo `compact`; `--max-text` não trunca `quote.text` nem tem `WHATSCLI_MAX_TEXT`; e `chats --include last-message` não inclui snippet de texto, obrigando agentes a fazerem N chamadas extras de `messages`.

---

## 2. Mapa da Codebase (Fase 1)

| Camada | Arquivos | LOC | Principais arquivos |
| --- | ---: | ---: | --- |
| `src/` (produção) | 35 | 11.595 | `store.ts` (3.363), `runtime.ts` (2.042), `cli.ts` (1.025), `protocol.ts` (632), `observability.ts` (564), `response.ts` (401), `output.ts` (350), `daemon.ts` (321), `frame-census.ts` (249), `operations.ts` (225), `backup.ts` (223) |
| `test/` (suíte + fixtures) | 52 | 25.543 | `own-read-receipts.test.ts` (2.287), `recovery.test.ts` (1.729), `context.test.ts` (1.302), `mutation-incoming-guard.test.ts` (1.276), `quoted-text.test.ts` (1.231), `cli.test.ts` (871), `backup.test.ts` (870) |
| `scripts/` (build/bench/sdk) | 11 | 2.205 | `baileys.ts` (519), `benchmark-cli.ts` (488), `benchmark-store-worker.ts` (332), `benchmark-store.ts` (294), `benchmark-output.ts` (175) |
| **Stack** | — | — | Node.js 24 (`node:sqlite`, `node:test`, `node:util` `parseArgs`), TypeScript 5.9, `baileys` (pinado), `pino`, `qrcode`. Dependências enxutas — nenhuma dependência pesada desperdiçada. |

---

## 3. Achados Detalhados por Domínio (Fase 2)

### Domínio A: Observabilidade & Resíduos Pós-PR #68

#### A1. `observability-context.ts` calcula 9 campos descartados silenciosamente por `ALLOWED_FIELDS`
- **Categoria:** `QUALIDADE` / `CÓDIGO_MORTO`
- **Impacto / Esforço:** `ALTO` / `BAIXO`
- **Localização:** `src/observability.ts:95-137, 445-447` e `src/observability-context.ts:26-92`
- **Problema:** `commandFields()`, `resultFields()` e `wireFields()` populam `query`, `after`, `value`, `unread`, `archived`, `quoted`, `empty`, `attempt` e `parent` — chegando a computar HMAC-SHA256 para `query` e `parent`. Porém nenhum desses 9 campos está em `ALLOWED_FIELDS` (`src/observability.ts:95-137`), fazendo `sanitizeFields()` descartá-los silenciosamente. Em contrapartida, `'wire'` está em `ALLOWED_FIELDS` mas nunca é produzido, e `Observability.status()` (`src/observability.ts:445-447`) ainda retorna contadores mortos (`uncertain: 0`, `cleanupFailures: 0`, `hashingFailures: 0`) do motor removido no PR #68.
- **Sugestão:** Alinhar explicitamente `ALLOWED_FIELDS` com `observability-context.ts` (adicionar os campos desejados ou remover a geração dos campos que não devem ser logados, evitando HMACs inúteis) e remover `'wire'` + os 3 contadores sempre-zero (atualizando `compactObservability` em `src/response.ts:243-265`).

#### A2. `processObservation.reconcile()` faz I/O síncrono de filesystem em toda chamada RPC
- **Categoria:** `PERFORMANCE`
- **Impacto / Esforço:** `ALTO` / `BAIXO`
- **Localização:** `src/runtime.ts:1880`, `src/observability-runtime.ts:29-39`, `src/observability.ts:205-229, 322-325`
- **Problema:** Todo comando executado no daemon chama `processObservation.reconcile()`, que chama `observer.refresh()` → `readConfig()` → `checkAncestors()` (um `lstatSync` por diretório ancestral até `/`) + 2× `checkPrivatePath()` + `readFileSync('observability.json')` + `JSON.parse()`. Isso roda **em cada requisição RPC**, mesmo com `fs.watch` já monitorando `observability.json` e mesmo quando a observabilidade está desligada (caso padrão).
- **Sugestão:** Só chamar `reconcile()` em `execute()` quando `watchDegraded === true` ou quando o comando for `observability` (ou fazer debounce/throttling de fallback a cada N segundos quando o watcher falhar). Em operação normal, o `fs.watch` já reage à troca atômica de `observability.json`. Reduz ~6–10 syscalls síncronos por comando no daemon.

#### A3. `queryObservability()` lista segmentos 3 vezes e repete `statSync`
- **Categoria:** `PERFORMANCE`
- **Impacto / Esforço:** `BAIXO` / `BAIXO`
- **Localização:** `src/observability.ts:507, 555-562`
- **Problema:** `listSegments(dir)` é chamado 3 vezes na mesma execução (linhas 507, 555 e 556), e a linha 558 executa `statSync(s.path).size` sendo que cada item retornado por `listSegments()` já contém `s.size` obtido via `lstatSync`.
- **Sugestão:** Armazenar `const segments = listSegments(dir)` uma única vez e usar `segments.length` e `segments.reduce((sum, s) => sum + s.size, 0)`.

---

### Domínio B: Camada de Dados / SQLite (`src/store.ts` & `src/store-codec.ts`)

#### B1. N+1 severo em `Store.chats()` (~900–1.100 queries por página de 100 chats)
- **Categoria:** `PERFORMANCE`
- **Impacto / Esforço:** `ALTO` / `MÉDIO`
- **Localização:** `src/store.ts:567-607, 644-701, 792-823, 1819-1877`
- **Problema:** Embora a query principal de `chats()` já faça `LEFT JOIN` com `pending-chat`, o `.map()` sobre cada linha chama `buildChatView()`, que executa 4 queries individuais por chat (`sdk-chat-state`, `chat-read-observation`, `read-reconciliation`, `latestIncoming`). Com `--include contact,last-message` (o modo recomendado para agentes), cada linha executa ainda `contactSummary()` (2 queries em `identity_mappings` + 1–2 em `values_store`) e `lastMessage()` (1 scan em `messages` + `visibleMessage()`/`deletion()` + `messageView()`/`deletion()`). Além disso, `resolveMapping()` (`src/store.ts:567-607`) faz **duas** queries em `identity_mappings` onde a segunda já é um superconjunto exato da primeira (`direct.length === 0` equivale a `evidence.length === 0`).
- **Sugestão:**
  1. Em `resolveMapping()` (`src/store.ts:567-607`), remover a primeira query `direct` e checar `evidence.length === 0` — ganho imediato de 50% nas consultas de identidade.
  2. Em `chats()`, pré-carregar `sdk-chat-state`, `chat-read-observation` e `read-reconciliation` em batch com `getMany()` (ou `LEFT JOIN` na query principal) para os JIDs da página — elimina `3N` queries.
  3. Quando `include` contiver `'contact'`, pré-carregar `identity_mappings` e `values_store (category='contact')` em batch para os JIDs da página.

#### B2. Dupla consulta a `message_deletions` e N+1 de `reactionEnvelopes` em listagens de mensagens
- **Categoria:** `PERFORMANCE`
- **Impacto / Esforço:** `ALTO` / `MÉDIO`
- **Localização:** `src/store.ts:2189-2245, 2521-2544, 2625-2700, 2735-2740` e `src/runtime.ts:1376-1396`
- **Problema:** `Store.messages()`, `messagesAfter()` e `search()` chamam `this.visibleMessage()` para cada linha (1 query em `message_deletions` por mensagem). Logo em seguida, `runtime.ts` mapeia o array com `store.messageView(message)`, que chama `this.deletion(message.key)` **novamente** (mais N queries) e `this.reactionEnvelopes(message)` (mais N queries). Para 20–100 mensagens, são 60–300 queries individuais.
- **Sugestão:**
  1. Trazer `d.at, d.source` via `LEFT JOIN message_deletions` diretamente nas queries de `messages`, `messagesAfter` e `search`, passando o `deletion` já resolvido para `messageView()`.
  2. Adicionar um helper `messageViews(messages)` em `Store` que carrega todas as reações da página em **1 única query** (`WHERE jid=? AND REACTION_TARGET IN (...)`) em vez de N queries separadas.

#### B3. `decodeMessage()` reconstrói protobufs sem necessidade e normaliza conteúdo 2× no hot path
- **Categoria:** `PERFORMANCE`
- **Impacto / Esforço:** `MÉDIO` / `BAIXO`
- **Localização:** `src/store-codec.ts:11-41`
- **Problema:** `decodeMessage()` roda em todas as leituras de mensagens (`messages`, `messagesAfter`, `search`, `lastMessage`, `incomingByArrival`, `reactionEnvelopes`). Ele chama `proto.WebMessageInfo.fromObject({ messageStubType, status })` **sempre** — mesmo quando ambos são `null`/`undefined` ou já são números — e chama `normalizeMessageContent(message.message)` duas vezes (linhas 20 e 28).
- **Sugestão:** Só chamar `proto.WebMessageInfo.fromObject` quando `typeof message.messageStubType === 'string' || typeof message.status === 'string'`; guardar `const normalized = normalizeMessageContent(message.message)` uma única vez; e só chamar `fromObject` em `protocol.type`, `messageContextInfo` ou `secretEncryptedMessage` quando os campos realmente precisarem de restauração (ex: string/base64).

#### B4. Queries SQLite fora do cache `this.statement()` + `linkedPeer()` desperdiçando `chatView()`
- **Categoria:** `PERFORMANCE` / `SIMPLIFICAÇÃO`
- **Impacto / Esforço:** `MÉDIO` / `BAIXO`
- **Localização:** `src/store.ts:457, 721, 882-902, 2566`
- **Problema:**
  - `events()`, `contactSearch()` (CTE extensa) e `locateMessage()` ainda chamam `this.db.prepare()` diretamente em vez de `this.statement()`, recompilando o plano SQL a cada chamada.
  - `linkedPeer()` (`src/store.ts:882-902`) chama `this.chatView(peer)` completo (que consulta `sdk-chat-state`, `chat-read-observation`, `read-reconciliation` e `pending-chat`) apenas para extrair `activity`, `unread`, `archived` e `latestIncoming`, descartando o resto.
- **Sugestão:** Usar `this.statement()` nas 3 queries (com cache por template fixo) e fazer `linkedPeer()` ler apenas a linha de `chats` + `effectivePending` + `latestIncoming`.

---

### Domínio C: Consumo de Tokens para Agentes LLM (Prioridade do Usuário)

O PR #68 reduziu bastante o envelope e adicionou `--output compact` e `--max-text`. Ainda assim, analisando `src/response.ts` e o fluxo típico de um agente (triagem → leitura → resposta → marcar lido), restam **5 oportunidades de alto impacto** que podem cortar mais **30% a 60% dos tokens** nas tarefas diárias:

#### C1. `messages --jid` (sem `--after`) e `search --jid` ainda repetem `jid` em todas as mensagens
- **Categoria:** `PERFORMANCE` (Tokens de Agente)
- **Impacto / Esforço:** `ALTO` / `BAIXO`
- **Localização:** `src/response.ts:331-348` e `src/cli.ts:304-309`
- **Problema:** Em `messages --after` e `incoming`, `formatResponse` passa `omitJid: listing.jid` para `compactMessage()`, economizando ~12–15 tokens por mensagem. Porém em `messages --jid X --limit 20` (o comando mais comum de leitura) e `search --jid X`, `data` é um array simples e **todas as 20 mensagens repetem `"jid":"12025550101@s.whatsapp.net"`** (~240–300 tokens desperdiçados por leitura).
- **Sugestão:** Passar o `jid` filtrado do comando nas `FormatOptions` de `formatResponse()` e omitir `jid` de cada linha em modo `compact` quando o chamador já filtrou por `--jid` (ou colocar `jid` uma vez no envelope em modo `compact`).

#### C2. `linkedPeer`, `quote`, `incoming`, `media` e `reactions` ainda carregam boilerplate em modo `compact`
- **Categoria:** `PERFORMANCE` (Tokens de Agente)
- **Impacto / Esforço:** `ALTO` / `BAIXO`
- **Localização:** `src/response.ts:91-139, 189-240`
- **Problema:**
  - `linkedPeer` no envelope de `chat`/`messages`/`incoming` não é compactado: emite `,"linkedPeer":{"mapping":"unknown","jid":null}` (~13 tokens) em **toda** chamada mesmo quando não há peer, e quando `known` emite `activity: { timestamp, source }`, `archived: null`, `unread: null`, `latestIncoming.available: true`.
  - `quote` em `compactMessage` emite ~50–65 tokens de estrutura redundante (`reference.jid` igual ao chat, `reference.fromMe: null`, `reference.participant: null`, `source: "embedded"`, `state: "available"`, `contentType: "conversation"`). Pior: **`--max-text` não trunca `quote.text`**, então uma resposta curta citando uma mensagem longa explode o contexto do agente.
  - `incoming` repete `"fromMe":false,"available":true` em toda mensagem (ambos são invariantes/defaults óbvios em `incoming`).
  - `media` repete `"fileName":null`; `reactions` repete `"sender":null` e `"fromMe":false`.
- **Sugestão:** Em `compactEnvelope()` e `compactMessage()`:
  - Omitir `linkedPeer` quando `mapping === 'unknown'`; quando `known`, aplicar o mesmo enxugamento de `compactChat` (`activityAt`, omitir `null` e `available: true`).
  - Compactar `quote`: omitir `reference.jid` quando igual ao chat, `fromMe: null`, `participant: null`, `source: 'embedded'`, `state: 'available'`, `contentType: 'conversation' | 'extendedTextMessage'`; aplicar `truncateText` a `quote.text` quando `--max-text` estiver ativo.
  - Em `incoming`, omitir `fromMe: false` e `available: true`. Em `media`, omitir `fileName: null`. Em `reactions`, omitir `sender: null` e `fromMe: false`.

#### C3. `send` / `send-file` / `send-contact` / `request` não têm compactação e devolvem `operation.text` inteiro
- **Categoria:** `PERFORMANCE` (Tokens de Agente)
- **Impacto / Esforço:** `ALTO` / `BAIXO`
- **Localização:** `src/response.ts:320-399`
- **Problema:** `formatResponse` não tem `case` para `send`, `send-file`, `send-contact` nem `request`. Quando um agente envia uma mensagem de 300 palavras com `--output compact`, o retorno inclui o objeto `operation` completo com o `text` inteiro repetido (o agente paga **em dobro** pelos tokens do que acabou de escrever), além de `delivery: "unknown"`, `read: "unknown"`, `errorObserved: false` e `route` detalhado (`observedAt`, `limit`, `source`).
- **Sugestão:** Adicionar `compactRequest()` para `send*` e `request` em modo `compact`: omitir `delivery: 'unknown'`, `read: 'unknown'`, `errorObserved: false`; em `send`, omitir `operation.text` (ou respeitar `--max-text` / truncar), omitir `operation.vcard` em `send-contact`, e colapsar `route` para `{ status, jid }` quando `status === 'proven'`.

#### C4. `chats --include last-message` omite preview de texto e duplica `latestIncoming`
- **Categoria:** `PERFORMANCE` (Tokens de Agente)
- **Impacto / Esforço:** `ALTO` / `MÉDIO`
- **Localização:** `src/store.ts:678-701` e `src/response.ts:55-70`
- **Problema:** `Store.lastMessage()` retorna apenas `{ id, fromMe, timestamp, contentType }` — **sem `text`**. Na prática, um agente fazendo triagem de 15 chats não lidos ainda precisa disparar 15 comandos `messages --jid` extras só para descobrir se a última mensagem foi um "obrigado!" ou uma pergunta real (cada tool call custa ~150–300 tokens extras de framing do LLM + startup do processo Node). Além disso, quando a última mensagem é do interlocutor, `latestIncoming` e `lastMessage` repetem o mesmo `id` e `timestamp` no mesmo objeto.
- **Sugestão:**
  1. Incluir `text` (ou preview truncado via `--max-text`, com suporte a `WHATSCLI_MAX_TEXT` como variável de ambiente) em `lastMessage` — preservando a invariante de não expor campos brutos do SDK.
  2. Adicionar `WHATSCLI_MAX_TEXT` em `src/cli.ts:289-301` (alinhado com `WHATSCLI_OUTPUT`, `WHATSCLI_ACCOUNT`, `WHATSCLI_EXPECT_ACCOUNT`), evitando que agentes precisem repetir `--max-text` em cada chamada.
  3. Em modo `compact`, quando `lastMessage.fromMe === false` e `lastMessage.id === latestIncoming.id`, evitar duplicar `timestamp` (ou referenciar implicitamente).

---

### Domínio D: Arquitetura, Simplificação & Manutenibilidade

#### D1. God Files remanescentes: `src/store.ts` (3.363 LOC) e `src/runtime.ts` (2.042 LOC)
- **Categoria:** `SIMPLIFICAÇÃO`
- **Impacto / Esforço:** `ALTO` / `ALTO`
- **Localização:** `src/store.ts:1-3363` e `src/runtime.ts:114-2001`
- **Problema:**
  - `src/store.ts` ainda mistura 5 subsistemas distintos numa única classe: (1) schema/migrations (~300 LOC), (2) máquina de estados de `own-read-receipts` e `unread-range` (~650 LOC), (3) identidade/contatos/mapeamentos (~350 LOC), (4) edições/deleções/citações (~550 LOC) e (5) CRUD de chats/mensagens/requests.
  - `src/runtime.ts` é uma única função closure `createRuntime` de 1.887 linhas com ~30 `let` mutáveis no escopo compartilhado, acoplando gestão de socket/recovery/watchdog, sinais de protocolo, captura de eventos do Baileys e o `switch` de execução dos 25 comandos (~500 LOC).
- **Sugestão:** Sem introduzir frameworks nem abstrações artificiais, fatiar por coesão usando módulos simples com funções que recebem `Store` (ou o handle `db` + helpers):
  - De `store.ts`: extrair `store-migrations.ts`, `store-read-state.ts` (a máquina de estados de `captureReadAction`/`trackUnreadRange`/`observeOwnReadReceipt`/`captureMessageRange`), `store-identity.ts` e `store-edits-deletions.ts`. `store.ts` cai de 3.363 para ~1.200 LOC.
  - De `runtime.ts`: extrair `runtime-commands.ts` (o `switch` de execução dos comandos, ~500 LOC) e consolidar o listener duplicado de `messages.update` (`src/runtime.ts:1163-1183`).

#### D2. `send-file` em `runtime.ts` duplica lógica de idempotência e lock de `operations.ts`
- **Categoria:** `SIMPLIFICAÇÃO`
- **Impacto / Esforço:** `MÉDIO` / `BAIXO`
- **Localização:** `src/runtime.ts:1546-1600` e `src/operations.ts:49-176`
- **Problema:** `send-file` reimplementa manualmente a busca por `store.request(key)`, comparação campo-a-campo com `KEY_CONFLICT` e espera por `sendPreparation.pending.get(command.key)` + recursão `execute(command, state)`, apenas porque `prepareFile(command.path)` é assíncrono e produz `bytes`/`sha256` antes de salvar a `Operation`. Qualquer ajuste futuro na lógica de idempotência exige alteração em dois lugares.
- **Sugestão:** Permitir que `perform()` em `src/operations.ts` receba `operation: Operation | (() => Promise<Operation>)` (ou um passo `prepare` executado sob o lock `pending`), eliminando ~25 linhas duplicadas e a recursão em `runtime.ts`.

#### D3. Validação duplicada entre `src/cli.ts` e `src/protocol.ts` + proliferação de comandos wire artificiais
- **Categoria:** `SIMPLIFICAÇÃO`
- **Impacto / Esforço:** `MÉDIO` / `MÉDIO`
- **Localização:** `src/cli.ts:563-866, 893-999` e `src/protocol.ts:149-250, 263-548`
- **Problema:** As mesmas regras de validação (`limit`, `offset`, `unread`, `archived`, `kinds`, `include`, `wait-ack-ms`, `tail`, `after`, `kind`) existem em duplicata em `cli.ts` e `protocol.ts`. Além disso, para detectar daemons antigos, cada nova flag ganhou um alias wire separado (`filtered-chats`, `messages-after`, `guarded-archive`, `guarded-mark-read`, `expect-account`) + validações defensivas pós-resposta no cliente (`cli.ts:893-999`). Esse padrão cresce linearmente a cada novo parâmetro.
- **Sugestão:** Extrair helpers de parsing compartilhados entre `cli.ts` e `protocol.ts` para opções comuns (listas, booleanos/tri-state, inteiros bounded). Para futuras evoluções do protocolo, preferir um campo `minProtocolVersion` no request (rejeitado por daemons antigos ou validado no daemon) em vez de criar um novo nome de comando wire por flag.

---

### Domínio E: Higiene de Testes & Exports

#### E1. Baixa adoção de `test/helpers.ts` (1/45 arquivos) e fixtures de observabilidade obsoletos
- **Categoria:** `TESTES`
- **Impacto / Esforço:** `MÉDIO` / `MÉDIO`
- **Localização:** `test/helpers.ts`, `test/fixtures/responses.ts:80-132`, `test/*.test.ts`
- **Problema:** O PR #68 criou `test/helpers.ts` (`tempDir`, `runCli`), mas apenas 1 arquivo de teste o importa; ainda existem **95 chamadas diretas a `mkdtempSync`** e **32 implementações locais de `EventEmitter`/fakeSocket** espalhadas pelos 25.543 LOC de testes. Além disso, `test/fixtures/responses.ts:80-132` ainda inclui campos removidos do `Observability.status()` (`components`, `buffer`, `evicted`, `expired`, `retentionActive`), testando compactação contra um shape que o runtime não produz mais.
- **Sugestão:**
  1. Atualizar `test/fixtures/responses.ts` para refletir o shape real atual de `Observability.status()`.
  2. Adicionar um `createFakeSocket()` mínimo em `test/helpers.ts` e migrar gradualmente os arquivos de teste mais pesados (`own-read-receipts.test.ts`, `recovery.test.ts`, `context.test.ts`, `mutation-incoming-guard.test.ts`) para reduzir ~1.000–1.500 LOC de boilerplate de teste.
  3. Internalizar 7 exports sem nenhum consumidor externo (`DispatchOutcome`, `FRAME_CENSUS_LIMIT`, `OutputMode`, `FormatOptions`, `IncomingGuard`, `PendingSuperseded`, `PendingIntent`).

---

## 4. Quick Wins (Alto Impacto + Baixo Esforço)

1. **Corrigir `ALLOWED_FIELDS` em `src/observability.ts` e remover contadores mortos** (A1) — elimina bug silencioso e HMACs desperdiçados.
2. **Remover `reconcile()` síncrono em todo comando RPC quando `fs.watch` está saudável** (A2) — corta 6–10 syscalls síncronos por chamada no daemon.
3. **Eliminar a query duplicada em `Store.resolveMapping()` e otimizar `decodeMessage()`** (B1 parcial + B3) — corta 50% das queries de identidade e acelera toda leitura de mensagens.
4. **Compactação completa para agentes em `src/response.ts` + `WHATSCLI_MAX_TEXT`** (C1 + C2 + C3) — omitir `jid` repetido em `messages --jid`, compactar `linkedPeer`/`quote`/`incoming`/`send`/`request`, e aplicar `--max-text` em `quote.text`.

---

## 5. Maiores Oportunidades de Simplificação

| Área | Situação Atual | Simplificação Proposta | Redução Estimada |
| --- | --- | --- | --- |
| `src/store.ts` | 3.363 LOC (5 subsistemas) | Extrair `store-read-state.ts`, `store-identity.ts`, `store-edits-deletions.ts`, `store-migrations.ts` | `-2.100 LOC` do arquivo principal (sem perda de clareza) |
| `src/runtime.ts` | 2.042 LOC (1 closure gigante) | Extrair `runtime-commands.ts`, unificar `send-file` em `operations.ts`, fundir listeners `messages.update` | `-550 LOC` do arquivo principal |
| `test/` | 25.543 LOC (95× `mkdtempSync`, 32× fake sockets) | Adotar `test/helpers.ts` + `createFakeSocket()` + limpar fixtures pré-PR #68 | `-1.000 a -1.500 LOC` de boilerplate |
| `src/cli.ts` + `src/protocol.ts` | Validações duplicadas | Compartilhar helpers de parsing de opções | `-120 a -180 LOC` |

---

## 6. Gargalos de Performance (ordenados por impacto real)

1. **N+1 em `Store.chats()`** (`src/store.ts:792-823, 1819-1877`) — até ~1.000 queries SQLite por página de 100 chats com `--include contact,last-message`.
2. **I/O síncrono de `observability.json` em toda chamada RPC** (`src/runtime.ts:1880` → `src/observability.ts:205-229`) — bloqueia o event loop do daemon com `lstatSync` + `readFileSync` em 100% dos comandos.
3. **3N queries em listagens de mensagens** (`messages`, `messagesAfter`, `search`) — `deletion()` consultado 2× por mensagem + `reactionEnvelopes()` 1× por mensagem.
4. **`decodeMessage()` + statements não cacheados** (`src/store-codec.ts:11-41`, `src/store.ts:457, 721, 2566`) — custo CPU/alocação desnecessário em cada mensagem lida e recompilação de CTE em `contactSearch()`.

---

## 7. Roadmap Sugerido em PRs Pequenos e Seguros

### PR 1 — Observabilidade & Hot-Path I/O (Quick Win)
- Alinhar `ALLOWED_FIELDS` em `src/observability.ts` com `src/observability-context.ts` e remover contadores sempre-zero (`uncertain`, `cleanupFailures`, `hashingFailures`).
- Evitar `processObservation.reconcile()` em `runtime.execute()` quando o `fs.watch` está ativo.
- Corrigir `queryObservability()` para chamar `listSegments()` apenas uma vez e atualizar `test/fixtures/responses.ts`.

### PR 2 — Economia Agressiva de Tokens para Agentes
- Em `src/response.ts`: omitir `jid` repetido em `messages --jid` e `search --jid`; compactar `linkedPeer` (omitir quando `unknown`), `quote` (aplicando `--max-text` em `quote.text`), `incoming` (`fromMe: false`, `available: true`), `media` (`fileName: null`), `reactions` (`sender: null`, `fromMe: false`), e `send*`/`request` (sem ecoar `operation.text` completo e sem defaults `unknown`/`false`).
- Em `src/cli.ts`: adicionar suporte a `WHATSCLI_MAX_TEXT`.
- Em `src/store.ts`: incluir preview de `text` em `lastMessage()` para `chats --include last-message` (reduzindo round-trips de CLI na triagem) e medir antes/depois com `pnpm benchmark:output`.

### PR 3 — Eliminação de N+1 e Otimização SQLite
- Remover a query duplicada em `Store.resolveMapping()`.
- Fazer batch/JOIN de `sdk-chat-state`, `chat-read-observation`, `read-reconciliation` e `contact` em `Store.chats()`, e enxugar `linkedPeer()`.
- Fazer `LEFT JOIN message_deletions` nas listagens de mensagens + carregamento em batch de `reactionEnvelopes()`.
- Otimizar `decodeMessage()` e usar `this.statement()` em `events()`, `contactSearch()` e `locateMessage()`. Validar com `pnpm benchmark:store` e `pnpm benchmark:contacts`.

### PR 4 — Fatiamento Modular de `store.ts` / `runtime.ts` e Higiene de Testes
- Extrair `store-read-state.ts`, `store-identity.ts`, `store-edits-deletions.ts`, `store-migrations.ts` de `src/store.ts` e `runtime-commands.ts` de `src/runtime.ts`.
- Unificar `send-file` dentro de `perform()` em `src/operations.ts` e consolidar listeners duplicados de `messages.update`.
- Internalizar os 7 exports sem uso externo e migrar os maiores testes para `test/helpers.ts`.
