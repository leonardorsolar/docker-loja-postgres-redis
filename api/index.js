const express = require('express')
const cors    = require('cors')
const { Pool } = require('pg')
const Redis   = require('ioredis')

const app = express()
app.use(cors())

const db    = new Pool({ connectionString: process.env.DATABASE_URL })
const cache = new Redis(process.env.REDIS_URL)

const TTL = 30 // segundos que o cache dura

// ── Cria tabela e insere 50 produtos de exemplo ──────────────────────────────
async function setup() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS produtos (
      id    SERIAL PRIMARY KEY,
      nome  TEXT NOT NULL,
      preco NUMERIC(10,2) NOT NULL
    )
  `)

  const { rows } = await db.query('SELECT COUNT(*) FROM produtos')
  if (rows[0].count === '0') {
    for (let i = 1; i <= 50; i++) {
      await db.query(
        'INSERT INTO produtos (nome, preco) VALUES ($1, $2)',
        [`Produto ${i}`, (Math.random() * 200 + 10).toFixed(2)]
      )
    }
    console.log('✅ 50 produtos inseridos no PostgreSQL')
  }
}

// ── Rota de paginação ─────────────────────────────────────────────────────────
// GET /produtos?page=1&limit=10
app.get('/produtos', async (req, res) => {
  const page  = parseInt(req.query.page)  || 1
  const limit = parseInt(req.query.limit) || 10
  const offset = (page - 1) * limit

  const cacheKey = `produtos:page:${page}:limit:${limit}`

  // 1. Tenta buscar do cache
  const cached = await cache.get(cacheKey)
  if (cached) {
    console.log(`⚡ Cache HIT  → ${cacheKey}`)
    return res.json({ ...JSON.parse(cached), cache: true })
  }

  // 2. Cache miss → busca no PostgreSQL
  console.log(`🐘 Cache MISS → ${cacheKey} — buscando no PostgreSQL`)

  const [{ rows: produtos }, { rows: total }] = await Promise.all([
    db.query('SELECT * FROM produtos ORDER BY id LIMIT $1 OFFSET $2', [limit, offset]),
    db.query('SELECT COUNT(*) FROM produtos')
  ])

  const resposta = {
    produtos,
    total: parseInt(total[0].count),
    page,
    totalPages: Math.ceil(total[0].count / limit)
  }

  // 3. Salva no cache por TTL segundos
  await cache.set(cacheKey, JSON.stringify(resposta), 'EX', TTL)

  res.json({ ...resposta, cache: false })
})

// ── Rota para limpar o cache (útil para demonstrar em aula) ───────────────────
app.delete('/cache', async (req, res) => {
  const keys = await cache.keys('produtos:*')
  if (keys.length) await cache.del(...keys)
  console.log(`🗑️  Cache limpo (${keys.length} chaves removidas)`)
  res.json({ ok: true, removidas: keys.length })
})

// ── Inicializa ────────────────────────────────────────────────────────────────
async function iniciar() {
  let tentativas = 0
  while (tentativas < 10) {
    try {
      await db.query('SELECT 1')
      console.log('✅ PostgreSQL conectado')
      break
    } catch {
      tentativas++
      console.log(`⏳ Aguardando PostgreSQL... tentativa ${tentativas}`)
      await new Promise(r => setTimeout(r, 3000))
    }
  }

  await setup()
  app.listen(3001, () => console.log('🚀 API rodando em http://localhost:3001'))
}

iniciar()
