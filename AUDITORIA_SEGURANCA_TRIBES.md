# Auditoria de Segurança Tribes — rodada de correções

**Atualização:** 30/11/2026  
**Escopo:** correções de aplicação nesta rodada e revalidação das correções anteriores.  
**Produção:** nenhum acesso, teste ou alteração foi realizado em tribeyourself.com.br,
Render, Neon, Resend, R2 ou Geoapify.

## Resumo executivo

Foram corrigidos os redirecionamentos pós-login, respostas que permitiam enumeração,
política de senha, exposição de tokens em links novos, validação de imagens e
tratamento de uploads. A API de parceiros agora consome e valida corpos limitados
antes de abrir a transação de autorização; o limite `maxAttendees` é obrigatório para
inscrições do parceiro e é protegido por lock do evento. A descoberta de tribos
privadas mantém uma ficha mínima, sem descrição, localidade ou contagem de membros
para não membros. Foram adicionados CSP em modo Report-Only, correção do advisory de
`minimatch`, limites/timeouts HTTP e sanitização de logs relevantes.

**Não há base para declarar o sistema completamente seguro ou certificado.** Os
limitadores são locais ao processo e a origem confiável do IP do usuário no Render
precisa ser validada. A CSP permanece Report-Only; a validação encontrou HTML
pré-renderizado sem nonce, portanto a evolução para política efetiva exige trabalho
adicional de renderização dinâmica/hashes e observação real de violações. Configurações
de provedores e decisões de quotas/MFA continuam pendentes.

## Classificação dos achados

| Item | Estado | Evidência / observação |
|---|---|---|
| TRB-SEC-01 — URL HTTP inválida encerra processo | **Corrigido e validado** | Regressão TCP envia alvo inválido, recebe 400 e o mesmo Node continua atendendo `/health`. Passou em Node 22 no Compose isolado. |
| TRB-SEC-02 — corrida login/redefinição | **Corrigido e validado** | Teste PostgreSQL concorrente reproduz a sessão obsoleta e comprova serialização/ausência de sessão após mudança da senha. O teste original preexistente foi preservado. |
| TRB-SEC-03 — open redirect | **Corrigido e validado** | `safeInternalDestination` valida URL/origem, normaliza caminhos e rejeita origem externa, barras invertidas, protocolos, controles e codificações maliciosas. Testes unitários de destinos internos e ataques passaram. |
| TRB-SEC-04 — enumeração de contas | **Corrigido e validado** | Cadastro e reset devolvem mensagem/status neutros, enfileiram sem consultar a existência da conta na requisição pública, e o worker decide internamente se envia. Respostas para conta existente e inexistente foram comparadas na integração; estados sent/paused/failed têm mensagem pública idêntica. O tempo não é artificialmente equalizado por atraso fixo; a consulta pública de conta foi removida. |
| TRB-SEC-05 — rate limiting | **Corrigido, mas com validação pendente** | Limitador limitado em memória aplica janelas por IP/operação e identificador com hash, além de credential spraying e fluxos de cadastro/reset. Uploads têm limites separados. Limites não são compartilhados entre réplicas. O IP usa `socket.remoteAddress`; X-Forwarded-For não é confiado. A origem real do cliente atrás do proxy do Render ainda precisa ser validada/configurada. |
| TRB-SEC-06 — tokens em URLs | **Corrigido e validado** | Novos e-mails usam fragmento `#token=...`; a página captura o segredo, limpa URL/histórico antes do POST e envia token somente no corpo. Testes sintéticos e ciclo integrado de cadastro/reset passaram. O frontend aceita query string somente para links já emitidos durante suas janelas de validade (24h/30min); emissão nova nunca usa query. |
| TRB-SEC-07 — senha fraca | **Corrigido e validado** | Novas senhas exigem 12–128 caracteres, permitem passphrases e não impõem classe de caractere. Lista local bloqueia um conjunto pequeno de senhas comuns sem chamada externa. Cadastro/reset aplicam a regra; hashes antigos continuam autenticando normalmente. Não há reset em massa. |
| API B2B — transações durante upload lento | **Corrigido e validado** | Corpos de escrita de até 16 KiB são lidos e validados antes de `withAuthorization`; timeout de requisição 30s e timeout de inatividade 15s. Teste simula upload lento, interrupção e payload acima do limite e confirma que não inicia autorização antes de terminar o corpo. Locks/revalidação dentro da transação foram preservados. |
| API B2B — `maxAttendees` | **Corrigido e validado** | O contrato passa a ser capacidade obrigatória quando definida. Contam inscrições ativas; retry da mesma identidade continua idempotente; novas excedentes recebem 409 `event_full`. Lock `FOR UPDATE` no evento serializa concorrentes. Testes PostgreSQL cobrem capacidade e corrida concorrente. OpenAPI foi atualizado. |
| Isolamento entre parceiros / BOLA | **Corrigido e validado** | Suites de integração existentes verificam parceiros e aplicações distintos, chaves/escopos, revogação/desativação, grants, membros removidos e recursos de outro tenant. Foram executadas em PostgreSQL isolado; não se alterou autorização sem evidência de falha. |
| R2 — repetição de uploads | **Corrigido, mas com validação pendente** | Mantido máximo de 5 MiB por arquivo, dimensões até 4096×4096/16.777.216 pixels; decodificação com concorrência limitada e limite de bursts por conta/origem. Os contadores são locais por instância. Ainda não existe quota persistente agregada por usuário. |
| R2 — órfãos e referências | **Corrigido, mas com validação pendente** | Exclusão best-effort verifica referência no PostgreSQL antes de remover; objetos que continuam referenciados são preservados. Falha de exclusão gera órfão e não há varredura periódica no bucket. Não foi feita limpeza em massa. |
| TRB-SEC-10 — imagem truncada/sintética | **Corrigido e validado** | `sharp` faz decode integral, aplica limites antes do processamento e reencoda JPEG/PNG/WebP. Fixtures PNG foram atualizadas para distinguir arquivos válidos de truncados. São removidos metadados de novos uploads. Teste contém EXIF/GPS sintético e confirma ausência de EXIF na saída. Arquivos existentes não foram alterados. |
| TRB-SEC-11 — CSP | **Corrigido, mas com validação pendente** | Next envia `Content-Security-Policy-Report-Only`, `frame-ancestors 'none'`, nonce na política, sem `unsafe-eval`/`unsafe-inline` em `script-src`, e allowlists Geoapify/R2. `style-src 'unsafe-inline'` é mantido por estilos inline da aplicação/Leaflet. Teste local confirmou o header, mas páginas estáticas pré-renderizadas não receberam atributos nonce no HTML. CSP não deve ser promovida a enforcement até definir dinâmica/hashes e revisar violações reais. Não foi observado o proxy de produção. |
| TRB-SEC-12 — `minimatch` / GHSA-g3hv-75wg-m249 | **Corrigido e validado** | Atualização dirigida da cadeia `shadcn` → `ts-morph` → `@ts-morph/common`; árvore usa `minimatch@11.0.9`, fora do intervalo vulnerável. `npm audit` frontend/backend e auditoria de produção do frontend sem advisories. No container standalone, `minimatch`, `ts-morph`, `@ts-morph/common` e `shadcn` não estão incluídos no runtime. Os source maps existentes são bundles do servidor; `/_next/server/app/page.js.map` respondeu 404 e nenhum mapa browser foi publicado. |
| Proteção administrativa | **Corrigido e validado** quanto à autorização; **não corrigido** quanto a MFA | Métricas e administração de parceiros validam sessão no backend e allowlist exata no backend; operações têm auditoria e revogação de sessão é verificada pelo banco. Não dependem só da interface. Não há MFA/step-up e não foi introduzido fluxo incompleto. |
| TRB-SEC-08 — credencial de migrations no runtime | **Risco aceito temporariamente** | Mecanismo de bootstrap/migrations preservado integralmente por decisão. Nenhum executor novo, bootstrap, SQL, checksum ou ledger foi alterado nesta rodada. |
| TRB-SEC-09 — arquivo HTTP local | **Risco aceito temporariamente / investigação encerrada** | Responsável confirmou ausência de vazamento. Não foi tratado como incidente, chave não foi usada nem revogada. `backend/test/tribes-partner.http` permaneceu local, sem alteração ou inclusão em Git. |
| Infraestrutura externa | **Dependente de configuração externa** | Não foram consultados consoles DNS/provedores nem valores de Render, Neon, Resend, R2 ou Geoapify. Ver checklist abaixo. |
| Descoberta privada / tribos de parceiro | **Dependente de decisão de negócio** para os campos mínimos públicos | Não membros autenticados ainda podem descobrir nome/categoria/formato/estado privado para preservar descoberta; não recebem descrição, cidade, bairro nem número de membros. Mensagens, participantes, conteúdo e dados pessoais exigem autorização/membership. A regra específica para descoberta de tribos de evento de parceiro deve ser confirmada pelo produto. |

## Implementação e evidências

### Autenticação e proteção contra ataques

- `next` é validado no cliente antes de `router.replace`/`router.push`. O validador exige caminho interno, aplica a resolução de `URL` e rejeita `//`, backslash literal/percent-encoded, caracteres de controle, URLs com credenciais e protocolos externos.
- Cadastro sempre responde 202 com mensagem neutra e recuperação mantém mensagem neutra. O worker envia confirmação apenas se elegível e reset apenas quando existe conta. Estados de fila, pausa por quota e falha não são expostos pela resposta pública.
- `createScopedRateLimiter` limita armazenamento a 20.000 entradas, descarta expiradas e usa chaves de identificador com SHA-256. Limites de autenticação combinam operação/IP e operação/identificador; existe limite agregado contra password spraying. Uploads limitam a 10 por identificador e 20 por IP/socket em dez minutos.
- A implementação é **por processo**: duas réplicas do Render têm contadores independentes. Não foi introduzido Redis nem schema/serviço novo. O envio de e-mail já é serializado pelo lock PostgreSQL global e respeita pausa de quota diária/mensal informada pelo Resend.
- O backend usa o peer TCP e ignora `X-Forwarded-For`, evitando spoofing direto. Atrás de proxy, isso pode agrupar clientes no endereço do proxy. A configuração segura de confiança depende de conhecer e restringir o caminho de entrada no Render; não se deve habilitar confiança genérica no header.
- Os novos links de e-mail carregam segredo no fragmento. `url-secret.mjs` limpa a URL via `history.replaceState`, e somente os endpoints POST recebem o token. Compatibilidade query existe apenas no cliente durante a expiração dos links antigos.
- A política afeta somente criação/redefinição/alteração de senha. `verifyPassword`/login não aplicam o mínimo novo a hashes antigos.

### API B2B2C, capacidade e isolamento

- Rotas de escrita fazem parsing/validação do JSON no limite de 16 KiB antes de chamar `withAuthorization`. Rotas GET e verbos incorretos não mantêm transação esperando corpo. O armazenamento de autorização permanece transacional: chaves/aplicações são revalidadas e revogação continua serializando com a escrita.
- Node limita request body completo a 30 segundos, headers a 10 segundos, inatividade a 15 segundos e keep-alive a 5 segundos. Falhas de leitura não adquirem conexão PostgreSQL; o wrapper transacional existente libera o client em `finally`.
- Inscrições B2B contam apenas status ativo. A busca de inscrição idempotente é feita antes do teste de capacidade; um retry não vira `event_full`. Depois, o lock do evento serializa contagem/inserção. Atualizar `maxAttendees` para abaixo do número já inscrito não apaga inscrições existentes; novas inscrições ficam recusadas até haver capacidade.
- `backend/partner-openapi.json` documenta 409 `event_full`. `backend/Dockerfile.prod` agora inclui o arquivo: build real da imagem confirmou `/app/partner-openapi.json` presente e fixture HTTP local ausente.
- As suites existentes de recursos/grants/sessões foram executadas em PostgreSQL 17 efêmero no projeto Compose `tribes-test`; não foi enfraquecido isolamento para desempenho.

### Imagens, quotas e privacidade

- `sharp@0.35.6` limita pixels, dimensões, decodes simultâneos (2) e fila de espera (4), rejeita arquivo truncado/corrompido/animação e reencoda para o formato detectado. EXIF/GPS, comentários e metadados não necessários não são preservados nos novos uploads. Qualidade de JPEG/WebP é configurada para 90; PNG é recompactado sem perda.
- A quota atual permanece 5 MiB/arquivo. O controle de repetição é burst (10 por usuário e 20 por IP/socket a cada 10 min, dentro do processo). Nenhuma quota de lifetime foi aplicada, pois não há baseline de uso do produto nem decisão para grandfathering.
- **Recomendação para decisão**, antes de implementar quota persistente: medir bytes/quantidade referenciados por usuário por 30 dias; considerar inicialmente 100 MiB ou 50 imagens ativas por usuário, o que ocorrer primeiro, com grandfathering e aviso antes de bloquear. A relação com imagens de publicações legítimas e retenção precisa de aprovação do produto. O limite não está ativo.
- Imagens permanecem privadas pelo modelo de URLs assinadas de 5 minutos após autorização. Substituição/exclusão de conteúdo tenta remover o objeto apenas após commit e verifica se a key ainda tem referência. Órfãos de falha podem persistir; não executar exclusão em massa sem inventário seguro.
- Pesquisa de tribos privadas não usa descrição/localização para filtrar resultados de não membros. A ficha mantém nome/categoria/formato para preservar descoberta e retorna descrição/localidade vazias e `memberCount=0`. Os endpoints de posts, mensagens, participantes e membros seguem protegidos pelas verificações atuais de sessão/membership. A política de descoberta de tribos vinculadas a eventos pagos continua sujeita à regra comercial de compra/autorização.

### CSP, dependências, logs e artefatos

- `frontend/src/proxy.ts` fornece nonce por resposta e CSP Report-Only. A allowlist considera scripts Next, folhas/tiles Geoapify, API Geoapify, Leaflet, imagens R2 e restrições `object-src`, `base-uri`, `form-action`, `frame-ancestors`. Não há fonte Geoapify/R2 no código que exija `unsafe-eval`. `style-src 'unsafe-inline'` é restrito a estilos; não existe `unsafe-inline` em `script-src`.
- Verificação em servidor Next local recebeu o header Report-Only. O HTML estático retornou sem atributo nonce; o output parcial/pré-renderizado não prova compatibilidade para enforcement. **A CSP não é enforcement nesta rodada.** Política Report-Only não bloqueia funcionalidades, mas ainda exige revisão com navegadores/integrações e definição de coleta de violações.
- Atualização dirigida do frontend elevou `shadcn` a 4.23.1, `ts-morph` a 28.0.0, `@ts-morph/common` a 0.29.1 e `minimatch` a 11.0.9. `npm audit` completo e `--omit=dev` retornaram zero vulnerabilidades. Backend usa `sharp@0.35.6`; auditoria também sem vulnerabilidades.
- Logs de falhas de API social, análise, métricas, fila de email e inicialização foram alterados para códigos/status sem objeto de erro bruto. O fluxo de envio não grava token em log. Diagnóstico preserva identificador/código da operação sem corpo, senha, token, e-mail ou mensagem de provedor.
- Build real `Dockerfile.prod` backend confirmou OpenAPI e ausência do fixture local `tribes-partner.http`. Build frontend Next 16/Node 22 gerou mapas em `.next/server/app/*.js.map` dentro da parte de servidor do output standalone; eles não pertencem a `.next/static`. Requisição HTTP no container de produção para `/_next/server/app/page.js.map` retornou 404. Nenhum mapa de browser foi publicado.

## Itens externos que o responsável precisa verificar

Não há valores de ambiente ou acesso operacional nesta auditoria; estes pontos **não foram validados**:

1. **Render / proxy:** restringir o backend ao tráfego previsto do frontend/proxy; confirmar `X-Forwarded-For` e endereços peer observados no backend; definir cadeia de proxies confiáveis sem aceitar header arbitrário; comparar timeout/tamanho de body do proxy com os limites sociais de upload e B2B; confirmar HTTPS, headers e redirects no domínio.
2. **Neon/PostgreSQL:** verificar TLS obrigatório e validação de CA na connection string; roles runtime/migrator, `CREATEDB`, `CREATEROLE`, `BYPASSRLS`, ownership e grants; pool/conexões totais por réplica, idle/query/statement timeout. O pool atual usa defaults `pg`; a capacidade do plano Neon e número de réplicas precisam orientar um limite. Não testar contra produção nesta rodada.
3. **Cloudflare R2:** confirmar bucket privado, `r2.dev`/public access desabilitados, domínio público não ligado inadvertidamente, URLs assinadas apontando ao host esperado e token restrito ao bucket/ações necessárias. A configuração de produção não foi consultada.
4. **Geoapify:** chave frontend é pública por desenho; restringir domínios e APIs (autocomplete/tiles apenas), limites de custo e alertas.
5. **Resend/domínio:** confirmar SPF, DKIM, DMARC, domínio/remetente e menor escopo da API key. O worker serializa envios e respeita quota reportada, mas valores de orçamento do plano não foram verificados.
6. **Logs/observabilidade:** confirmar acesso, retenção, exportação e redação também nos logs do Render/proxy/Neon/Resend. Mudanças no código não alteram retenção ou permissões do provedor.
7. **CSP/R2:** identificar o host efetivo de URL assinada (inclusive eventual domínio customizado) e adicioná-lo à política antes de enforcement; coletar e classificar violações Report-Only em staging.

## Administração e decisão sobre MFA

A API confere sessão persistente e allowlist do backend, e operações administrativas de parceiros ficam no serviço/store e audit log. Sessões revogadas deixam de ser aceitas ao consultar novamente o banco. O controle continua concentrado em email autorizado + sessão; não há papel administrativo separado no modelo social nem MFA/step-up. Proposta separada: autenticação WebAuthn ou TOTP com recuperação auditada e confirmação de ação de uso único, escopada a emissão/revogação/alteração de status, ligada à sessão e expirada em poucos minutos. Não foi implementada porque enrollment, recuperação e revogação formam uma mudança de segurança maior.

## Testes e validações

| Verificação | Resultado |
|---|---|
| Frontend: testes unitários de redirect seguro e captura/scrub de segredo | 4 passaram, 0 falharam, 0 ignorados. |
| Backend em PostgreSQL 17/serviços Compose isolados, Node.js 22 Alpine | 83 testes: 82 passaram, 0 falharam, 1 ignorado por exigir branch Neon explicitamente aprovada para membership de roles Neon. |
| Regressão TRB-SEC-02 | PostgreSQL temporário/schema isolado: passou; reprodução e correção concorrente. |
| Corpo B2B lento/interrompido/oversized | Teste Node real via streams: passou; autorização não inicia enquanto corpo lento não termina; falha/413 sem transação. |
| Capacidade B2B | PostgreSQL isolado: idempotência no limite, 409 `event_full` e concorrência resultando em somente uma inscrição para capacidade 1. |
| Imagens | Passou: decode, truncamento, dimensions, limite 5 MiB e EXIF/GPS sintético removidos. |
| Frontend lint/build | `npm run lint` e `npm run build` passaram no host; build do `Dockerfile.prod` passou com Node 22. |
| CSP/header Next | Header `Content-Security-Policy-Report-Only` observado localmente. HTML pré-renderizado não continha nonce; enforcement permanece pendente. Proxy de produção não foi validado. |
| Auditoria npm | Frontend/backend sem vulnerabilidades conhecidas; `minimatch` vulnerável não aparece na árvore resolvida. |
| Imagens Docker de produção | Backend: OpenAPI presente, arquivo HTTP local ausente. Frontend: build standalone concluído. Source maps encontrados somente em `.next/server`, não em assets browser; confirmação HTTP dos caminhos públicos é pendência de release. |
| Sintaxe JS backend, Compose, `git diff --check` | Verificados sem erros (repetir após alterações finais). |
| Neon/Render/R2/Resend/Geoapify | Não acessados. |
| Produção | Não acessada ou modificada. Nenhuma migration executada em produção. |

## Migrations e arquivos locais

Nenhuma migration nova foi criada. O mecanismo de migrations/bootstrap, SQL, checksums,
ledger, Dockerfiles por motivo de separação de migration ou histórico foram preservados.
TRB-SEC-08 permanece risco conhecido temporariamente aceito.

O arquivo local `backend/test/tribes-partner.http` foi preservado sem alteração. Não foi
adicionado ao Git e nenhum request foi feito usando a chave nele configurada.

## Arquivos desta rodada

- **Frontend:** `frontend/src/lib/safe-next.mjs`, declarações/tests; `frontend/src/lib/url-secret.mjs`, declarações/tests; páginas e formulários de autenticação; `frontend/src/lib/password-policy.ts`; `frontend/src/proxy.ts`; `frontend/package-lock.json`.
- **Backend:** `security.mjs`, `rate-limiter.mjs`, `social-api.mjs`, `social-store.mjs`, `registration-message.mjs`, emissores e worker de email, `http-utils.mjs`, `server.mjs`, `partner-api.mjs`, `partner-store.mjs`, `images.mjs`, `package.json`/lock, `partner-openapi.json`, `seed-demo.mjs`, Dockerfile de produção para incluir OpenAPI.
- **Testes:** regressões de redirect, URL secret, rate limiter, auth emails, imagem/EXIF, request lento/interrompido, capacidade de parceiro, privacidade privada e fixtures legíveis com Sharp. Testes preexistentes TRB-SEC-01/02 continuam presentes.
- `README.md` e este relatório foram atualizados. Alterações locais anteriores em `SECURITY.md`, `compose.test.yaml`, `server.mjs`, `social-api.mjs` e `social-store.mjs` foram preservadas e estendidas sem substituir TRB-SEC-01/02.

## Procedimento seguro de implantação

1. Confirmar backups/rollback operacional do serviço, dependências do Render e hosts de proxy; preparar staging com a mesma topologia de proxy/R2/Geoapify.
2. Implantar **frontend primeiro**: ele captura fragmentos e continua aceitando links antigos com query durante suas expirações. Verificar cadastro e redefinição com e-mails sintéticos em staging.
3. Implantar backend Node 22 com `sharp` corrigido e OpenAPI no artefato. Não executar migrations de produção como parte desta rodada; nenhuma migration foi preparada.
4. Verificar integração B2B em staging com capacidade, idempotência, scopes, revogação, corpo lento/desconexão, limites e headers observados pelo proxy. Verificar que o backend não é diretamente acessível fora do caminho esperado.
5. Deixar CSP em Report-Only; não promover para enforcement até endereçar nonce/hash de HTML pré-renderizado e revisar tráfego real Geoapify/R2 em staging.
6. Confirmar alertas/logs e limites de Resend/R2 após deploy. Monitorar 429 antes de ajustar thresholds, em especial clientes atrás de NAT/proxy compartilhado.
7. Reverter aplicações de forma coordenada se a captura de fragmento, assinatura/leitura R2 ou operações de partner API falharem. Não alterar DNS, chaves ou roles de produção durante este deploy sem plano operacional e aprovação correspondente.

## Decisões pendentes e riscos residuais

- Validar proxy/IP do Render e decidir solução compartilhada de rate limit se houver escala horizontal acima de uma réplica (preferir mecanismo já disponível no Neon ou avaliar serviço somente com dados de necessidade/custo).
- Manter CSP em Report-Only até estratégia de nonce para páginas estáticas ou hashes versionados ser comprovada no host público.
- Definir privacidade das fichas de tribo privada e condições de descoberta de tribos de eventos pagos/parceiros.
- Definir quotas persistentes agregadas de R2 após medir utilização e aprovar grandfathering; atualmente há limite de arquivo e throttling, não quota de armazenamento acumulado.
- Decidir MFA/step-up para operações administrativas sensíveis; proposta técnica acima.
- Conferir TLS/roles/conexões Neon, controles Render, privacidade bucket/credenciais R2, restrições Geoapify, SPF/DKIM/DMARC/escopo Resend e retenção/acesso aos logs.
- TRB-SEC-08 continua **risco aceito temporariamente**, não mitigado.
