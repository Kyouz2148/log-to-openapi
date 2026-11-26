<div align="center">

# log-to-openapi

**Ferramenta CLI que intercepta requisições HTTP reais durante testes manuais de QA (ou lê arquivos `.ndjson` / `.har`) e gera automaticamente especificação OpenAPI 3.1, coleção Postman, arquivo `.http` e smoke tests automatizados.**

</div>

---

## Recursos Principais

- **Proxy HTTP Reverso ao vivo (`record`):** fica entre o seu navegador/app/Insomnia e a API local/staging, grava cada requisição e resposta sem alterar o fluxo do QA e gera a documentação ao encerrar (`Ctrl+C`).
- **Ingestão de logs existentes (`generate`):** lê capturas `.ndjson` ou exportações **HAR 1.2** (salvas direto da aba *Network* do Chrome/Edge DevTools ou Insomnia).
- **Normalização inteligente de rotas:** agrupa `/users/42` e `/users/99` como `/users/{userId}` e `/orders/<uuid>/items/5` como `/orders/{orderId}/items/{itemId}` sem colapsar rotas estáticas como `/api/v1/health` ou `/users/me`.
- **Inferência & fusão de JSON Schemas:** detecta `integer`, `number`, `boolean`, `array`, `object`, formatos (`uuid`, `email`, `date-time`, `date`, `uri`), campos nullable (`["string", "null"]`) e calcula `required` comparando múltiplas chamadas ao mesmo endpoint.
- **Redação automática de dados sensíveis:** mascara `Authorization`, `Cookie`, `X-API-Key`, `password`, `token`, `secret` etc. antes de salvar exemplos no repositório, enquanto registra `securitySchemes` (`bearerAuth`, `basicAuth`, `apiKeyAuth`, `cookieAuth`) no OpenAPI.
- **5 artefatos prontos em uma passada:**
  - `openapi.json` (OpenAPI 3.1.0)
  - `openapi.yaml` (YAML pronto para Swagger UI / Redoc / Scalar)
  - `collection.postman.json` (Postman Collection v2.1 com asserções de status)
  - `requests.http` (compatível com VS Code REST Client e JetBrains HTTP Client)
  - `api.smoke.test.mjs` (suíte executável via `node --test`)
- **Zero dependências externas:** roda nativamente em Node.js `>= 20`.

---

## Fluxo de Funcionamento

```mermaid
flowchart LR
    A["QA Manual (Browser / App / Curl)"] -->|HTTP| B["log-to-openapi Proxy (porta 4000)"]
    B -->|Forward| C["Sua API Alvo (porta 3000)"]
    B -->|Grava| D["qa-session.ndjson"]
    E["Exportação Chrome DevTools (.har)"] --> F["Motor de Inferência & Redação"]
    D --> F
    F --> G["openapi.json & openapi.yaml"]
    F --> H["collection.postman.json"]
    F --> I["requests.http"]
    F --> J["api.smoke.test.mjs"]
```

---

## Instalação

```bash
git clone https://github.com/Kyouz2148/log-to-openapi.git
cd log-to-openapi
npm link
```

Ou rode direto sem instalar globalmente:

```bash
node /caminho/para/log-to-openapi/bin/cli.js --help
```

---

## Como Usar

### 1. Gravar tráfego ao vivo durante testes manuais de QA

```bash
log-to-openapi record --target http://localhost:3000 --port 4000 --ignore /health,/metrics
```

Aponte seu frontend, Postman ou `curl` para `http://127.0.0.1:4000`. Ao pressionar `Ctrl+C`, os arquivos são gerados automaticamente em `./docs-generated/`:

- `openapi.json` e `openapi.yaml`
- `collection.postman.json`
- `requests.http`
- `api.smoke.test.mjs`

### 2. Gerar a partir de um `.har` do Chrome DevTools ou `.ndjson` salvo

```bash
log-to-openapi generate --input ./chrome-network.har --out ./api-docs --title "Minha API"
```

Para gerar apenas OpenAPI YAML e Postman:

```bash
log-to-openapi generate --input ./captures/qa-session.ndjson --format yaml,postman
```

### 3. Inspecionar endpoints e latência capturados

```bash
log-to-openapi inspect --input ./captures/qa-session.ndjson
```

### 4. Rodar os testes de fumaça gerados automaticamente

```bash
API_BASE_URL=http://localhost:3000 API_TOKEN="seu-token" node --test ./docs-generated/api.smoke.test.mjs
```

---

## Subcomandos e Principais Opções

| Comando / Flag | Padrão | Descrição |
| --- | --- | --- |
| `record -t <url>` | — | Inicia proxy gravador apontando para a API alvo |
| `-p, --port <porta>` | `4000` | Porta local onde o proxy escuta |
| `-c, --capture <arq>` | `./captures/qa-session.ndjson` | Arquivo de captura em NDJSON |
| `--ignore <prefixos>` | — | Prefixos ignorados na captura (ex.: `/health,/favicon.ico`) |
| `generate -i <arq>` | — | Lê `.ndjson`, `.har` ou `.json` e gera os artefatos |
| `-o, --out <pasta>` | `./docs-generated` | Pasta de destino dos arquivos gerados |
| `-f, --format <lista>` | `all` | `all` ou combinação de `openapi,yaml,postman,http,tests` |
| `inspect -i <arq>` | — | Lista rotas descobertas, hits, status HTTP e latência média |

---

## Desenvolvimento e Testes

```bash
npm run check
npm test
```

## Licença

MIT — veja [LICENSE](./LICENSE).
