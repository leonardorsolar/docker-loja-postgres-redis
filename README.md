# 🛒 Loja — Paginação com Node.js + PostgreSQL + Redis

---

## ▶️ Como rodar

### 1. Subir os containers

```bash
# sobe os 3 containers
docker compose up --build
```

Aguarde as mensagens no terminal:

```
api-1      | ✅ PostgreSQL conectado
api-1      | ✅ 50 produtos inseridos no PostgreSQL
api-1      | 🚀 API rodando em http://localhost:3001
```

### 2. Abrir o frontend direto no navegador

Abra o arquivo `frontend/index.html` diretamente no navegador.

> Não precisa de servidor — é HTML puro.

```javascript
fetch(`${API}/produtos?page=${page}&limit=${LIMIT}`)
```

### 3. Testar a API manualmente (opcional)

```bash
# Página 1 com 10 produtos
curl http://localhost:3001/produtos?page=1&limit=10

# Limpar o cache do Redis
curl -X DELETE http://localhost:3001/cache
```

O que o aluno observa na aula:
Sinalizador:
🐘 Cache MISS — buscou no PostgreSQ
⚡ Cache HIT — veio do Redis

1. Primeira vez na página o usuário verá:
  → badge azul 🐘 Cache MISS — buscou no PostgreSQL
  → tempo ~80ms (foi ao PostgreSQL)
2. clique na próxima página e depois na anterior:
   Mesma página de novo 
   → badge verde ⚡ Cache HIT + tempo ~5ms (veio do Redis)
3. Clica "Limpar cache" → próxima requisição vira MISS de novo — demonstra o ciclo completo
4. docker compose down + docker compose up → os produtos continuam (volume persistente do PostgreSQL). Como volumes funciona?


O cache funciona em 3 momentos dentro da rota `GET /produtos`:Os nós do diagrama são clicáveis para aprofundar qualquer passo. Aqui está o que acontece em cada um:
---
**Passo 1 — Gera a chave**
```js
const cacheKey = `produtos:page:${page}:limit:${limit}`
// exemplo: "produtos:page:2:limit:10"
```
A chave é o "endereço" da resposta no Redis. Cada combinação de página + limite gera uma chave única.
---

**Passo 2 — Verifica no Redis**
```js
const cached = await cache.get(cacheKey)
if (cached) { return res.json({ ...JSON.parse(cached), cache: true }) }
```
Se a chave existe, devolve a resposta já pronta. Não toca no PostgreSQL. Isso é o **HIT** (~5ms).
Se a chave não existe, continua para o passo 3. Isso é o **MISS**.
---

**Passo 3 — Busca no PostgreSQL** *(só no MISS)*
```js
const [{ rows: produtos }, { rows: total }] = await Promise.all([
  db.query('SELECT * FROM produtos ORDER BY id LIMIT $1 OFFSET $2', [limit, offset]),
  db.query('SELECT COUNT(*) FROM produtos')
])
```
As duas queries rodam em paralelo com `Promise.all` para não esperar uma terminar para começar a outra.
---

**Passo 4 — Salva no Redis com TTL**
```js
await cache.set(cacheKey, JSON.stringify(resposta), 'EX', TTL)
//                                                    ^^   ^^
//                                               expira   30s
```
`'EX', 30` significa que o Redis apaga a chave automaticamente depois de 30 segundos. Sem isso, o cache ficaria desatualizado para sempre.
---

**Passo 5 — Responde ao frontend** *(só no MISS)*
Na próxima requisição para a mesma página, o passo 4 já salvou a resposta — então cai direto no **HIT** do passo 2.

### 4. Parar tudo

```bash
docker compose down
```

> Os dados do PostgreSQL **continuam salvos** no volume. Para apagar tudo:
> ```bash
> docker compose down -v
> ```

---

## 📁 Estrutura do projeto

```
loja/
├── docker-compose.yml   ← orquestra os 3 serviços
├── api/
│   ├── index.js         ← servidor Node.js
│   ├── package.json
│   └── Dockerfile
└── frontend/
    └── index.html       ← interface HTML puro (sem framework)
```

---

## 🐳 Serviços no docker-compose.yml

```yaml
services:
  postgres:   # banco principal — guarda os produtos
  redis:      # cache — guarda as páginas consultadas
  api:        # Node.js — recebe as requisições do frontend
```

| Serviço    | Imagem               | Porta  | Função                        |
|------------|----------------------|--------|-------------------------------|
| `postgres` | postgres:16-alpine   | 5432   | Armazena os produtos          |
| `redis`    | redis:7-alpine       | 6379   | Cache das páginas consultadas |
| `api`      | build local          | 3001   | API REST com paginação        |

---

## 🔄 Fluxo de uma requisição

```
[Frontend] GET /produtos?page=2
       |
       ▼
[API Node.js]
       |
       ├── Chave: "produtos:page:2:limit:10"
       │
       ├── Existe no Redis?
       │     ├── SIM → retorna na hora  ⚡ Cache HIT  (~5ms)
       │     └── NÃO → busca no PostgreSQL
       │                    |
       │                    └── salva no Redis por 30s
       │                    └── retorna para o frontend 🐘 Cache MISS (~80ms)
       ▼
[Frontend] exibe os produtos + badge HIT ou MISS
```

---

## 🗄️ Volume persistente

```yaml
volumes:
  dados_postgres:
```

O volume nomeado `dados_postgres` fica salvo no Docker mesmo após `docker compose down`. Os dados só somem se você rodar `docker compose down -v`.

**Como demonstrar em aula:**

```bash
# 1. Sobe e cadastra os produtos
docker compose up --build

# 2. Para tudo
docker compose down

# 3. Sobe de novo — produtos ainda estão lá
docker compose up

# 4. Para E apaga os dados
docker compose down -v

# 5. Sobe de novo — agora recria do zero
docker compose up
```

---

## ⚡ Por que usar Redis?

### O problema sem cache

Cada vez que o usuário muda de página, a API precisa:

1. Conectar no PostgreSQL
2. Executar `SELECT * FROM produtos LIMIT 10 OFFSET 20`
3. Executar `SELECT COUNT(*) FROM produtos`
4. Montar a resposta e devolver

Com poucos usuários isso é rápido. Com centenas de usuários acessando ao mesmo tempo, o banco começa a receber muitas consultas idênticas — mesma página, mesmo resultado — gastando tempo e memória desnecessariamente.

### A solução com Redis

O Redis guarda o resultado pronto na memória RAM. Na segunda consulta da mesma página, a API nem chega no PostgreSQL:

| Situação              | Onde busca    | Tempo típico |
|-----------------------|---------------|--------------|
| Primeira consulta     | PostgreSQL    | ~80ms        |
| Consultas seguintes   | Redis         | ~5ms         |

### Como funciona o TTL

```js
await cache.set(cacheKey, JSON.stringify(resposta), 'EX', 30)
//                                                   ^^   ^^
//                                              expira  segundos
```

A chave some automaticamente após 30 segundos. Isso garante que os dados não ficam desatualizados para sempre — se um produto novo for cadastrado, em até 30s o cache expira e a próxima consulta vai buscar os dados frescos no PostgreSQL.

### Quando o cache faz sentido

| Usar cache                              | Não usar cache                         |
|-----------------------------------------|----------------------------------------|
| Dados lidos com frequência              | Dados que mudam a todo momento         |
| Consultas pesadas no banco              | Dados únicos por usuário               |
| Mesma resposta para muitos usuários     | Ações de escrita (POST, PUT, DELETE)   |

### Redis vs PostgreSQL — papéis diferentes

|               | PostgreSQL           | Redis                  |
|---------------|----------------------|------------------------|
| Tipo          | Banco relacional     | Banco chave-valor      |
| Armazenamento | Disco (persistente)  | RAM (rápido)           |
| Uso aqui      | Fonte da verdade     | Cache temporário       |
| Dados somem?  | Não (com volume)     | Sim (TTL ou reinício)  |

> **Regra prática:** PostgreSQL guarda os dados. Redis guarda as respostas prontas para não precisar perguntar ao PostgreSQL toda hora.

---

## 📌 Conceitos ensinados

| Conceito                       | Onde aparece no código                          |
|--------------------------------|-------------------------------------------------|
| Volume persistente             | `dados_postgres:` no `docker-compose.yml`       |
| Cache com TTL                  | `cache.set(key, valor, 'EX', 30)` em `index.js` |
| Cache HIT e MISS               | Log no terminal + badge no frontend             |
| Dois bancos com papéis diferentes | PostgreSQL = fonte da verdade, Redis = cache |
| Retry de conexão               | Loop de tentativas em `iniciar()`               |
| Paginação SQL                  | `LIMIT $1 OFFSET $2` na query                   |

---

## 🚀 Próximos passos

- Aumentar o TTL e observar o impacto com muitos acessos simultâneos
- Invalidar o cache automaticamente quando um produto for atualizado
- Adicionar rota `POST /produtos` e ver o cache ficar desatualizado sem invalidação
- Usar `EXPLAIN ANALYZE` no PostgreSQL para comparar o custo das queries com e sem índice
