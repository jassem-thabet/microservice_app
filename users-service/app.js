const express = require('express');
const bodyParser = require('body-parser');
const { Pool } = require('pg');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cors = require('cors');
const client = require('prom-client');
const redis = require('redis');
const Joi = require('joi');
require('dotenv').config();

const {
  client: prometheusClient,
  httpRequestsTotal,
  httpRequestDuration
} = require('./metrics');

const app = express();

// --- Configuration Redis (Module 5) ---
const redisClient = redis.createClient({
  url: `redis://${process.env.REDIS_HOST || 'localhost'}:6379`
});
redisClient.on('error', (err) => console.error('Redis Client Error', err));
(async () => {
  try {
    await redisClient.connect();
    console.log('✅ Connected to Redis');
  } catch (err) {
    console.log('⚠️ Redis connection failed, continuing without cache');
  }
})();

// --- Middleware Security Logger (Module 6) ---
const securityLogger = (req, res, next) => {
  console.log(`[SEC] ${req.ip} -> ${req.method} ${req.path}`);
  next();
};
app.use(securityLogger);

app.use((req, res, next) => {
  const end = httpRequestDuration.startTimer();

  res.on('finish', () => {
    httpRequestsTotal.inc({
      method: req.method,
      route: req.route ? req.route.path : req.path,
      status: res.statusCode
    });

    end({ method: req.method, route: req.path });
  });

  next();
});

app.use(helmet());
app.use(cors({ origin: 'http://localhost:8080' }));
app.use(bodyParser.json());

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100
});
app.use(limiter);

// Configuration Prometheus - Already handled in metrics.js
// const collectDefaultMetrics = client.collectDefaultMetrics;
// collectDefaultMetrics({ timeout: 5000 });

const httpRequestDurationMicroseconds = new client.Histogram({
  name: 'http_request_duration_ms',
  help: 'Duration of HTTP requests in ms',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [50, 100, 200, 300, 500, 1000, 2000]
});

app.use((req, res, next) => {
  const end = httpRequestDurationMicroseconds.startTimer();
  res.on('finish', () => {
    end({
      method: req.method,
      route: req.route ? req.route.path : req.path,
      status_code: res.statusCode
    });
  });
  next();
});

// Configuration PostgreSQL
const pool = new Pool({
  host: process.env.POSTGRES_HOST || 'localhost',
  user: process.env.POSTGRES_USER || 'myuser',
  password: process.env.POSTGRES_PASSWORD || 'mypassword',
  database: process.env.POSTGRES_DB || 'usersdb',
  port: process.env.POSTGRES_PORT ? parseInt(process.env.POSTGRES_PORT) : 5432,
});

// Fonction pour attendre la DB
async function waitForDb(retries = 10, delay = 2000) {
  for (let i = 0; i < retries; i++) {
    try {
      await pool.query('SELECT 1');
      console.log('Connected to Postgres');
      return;
    } catch (err) {
      console.log(`DB not ready, retrying (${i + 1}/${retries})...`);
      await new Promise(r => setTimeout(r, delay));
    }
  }
  throw new Error('Unable to connect to Postgres');
}

// ============= ROUTES =============

// Route racine - Info du service
app.get('/', (req, res) => {
  res.json({
    service: 'Users Service',
    version: '1.0.0',
    status: 'running',
    endpoints: {
      'GET /': 'Service info',
      'GET /users': 'List all users',
      'GET /users/:id': 'Get user by id',
      'POST /users': 'Create new user',
      'PUT /users/:id': 'Update user',
      'DELETE /users/:id': 'Delete user',
      'GET /health': 'Health check',
      'GET /metrics': 'Prometheus metrics'
    }
  });
});

// Health check
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    service: 'users-service',
    timestamp: new Date().toISOString(),
    database: 'connected'
  });
});

// 1. GET /users - Liste tous les utilisateurs (avec Cache Redis & Enrichment)
app.get('/users', async (req, res) => {
  try {
    // Check Redis Cache
    try {
      if (redisClient.isOpen) {
        const cachedData = await redisClient.get('all_users');
        if (cachedData) {
          console.log('⚡ Serving from Redis Cache');
          return res.json({
            success: true,
            source: 'cache',
            count: JSON.parse(cachedData).length,
            data: JSON.parse(cachedData)
          });
        }
      }
    } catch (cacheErr) {
      console.error('Redis error:', cacheErr);
    }

    // Database Query (Enriched with Role)
    const result = await pool.query(`
      SELECT u.id, u.name, u.email, u.created_at, r.name as role 
      FROM users u 
      LEFT JOIN roles r ON u.role_id = r.id 
      ORDER BY u.id
    `);

    // Set Redis Cache (60 seconds)
    try {
      if (redisClient.isOpen) {
        await redisClient.set('all_users', JSON.stringify(result.rows), { EX: 60 });
      }
    } catch (cacheErr) {
      console.error('Redis set error:', cacheErr);
    }

    res.json({
      success: true,
      source: 'db',
      count: result.rows.length,
      data: result.rows
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      success: false,
      error: 'Database error'
    });
  }
});

// Validation Schema for Users
const userSchema = Joi.object({
  name: Joi.string().min(3).required(),
  email: Joi.string().email().required(),
  role_id: Joi.number().integer().optional()
});

// 2. POST /users - Créer un utilisateur
app.post('/users', async (req, res) => {
  // Security Validation (Module 6)
  const { error, value } = userSchema.validate(req.body);
  if (error) {
    return res.status(400).json({
      success: false,
      error: error.details[0].message
    });
  }

  const { name, email, role_id } = value;

  try {
    const result = await pool.query(
      'INSERT INTO users (name, email, role_id) VALUES ($1, $2, $3) RETURNING id, name, email, created_at',
      [name, email, role_id || null] // Default to null if no role
    );

    // Invalidate Cache
    if (redisClient.isOpen) await redisClient.del('all_users');

    res.status(201).json({
      success: true,
      data: result.rows[0]
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      success: false,
      error: 'Database error'
    });
  }
});

// 3. GET /users/:id - Obtenir un utilisateur par ID
app.get('/users/:id', async (req, res) => {
  const id = parseInt(req.params.id);
  try {
    const result = await pool.query(
      `SELECT u.id, u.name, u.email, u.created_at, r.name as role 
       FROM users u 
       LEFT JOIN roles r ON u.role_id = r.id 
       WHERE u.id = $1`,
      [id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }
    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      success: false,
      error: 'Database error'
    });
  }
});

// 4. PUT /users/:id - Mettre à jour un utilisateur
app.put('/users/:id', async (req, res) => {
  const id = parseInt(req.params.id);
  const { name, email } = req.body;
  try {
    const result = await pool.query(
      'UPDATE users SET name = COALESCE($1, name), email = COALESCE($2, email) WHERE id = $3 RETURNING id, name, email, created_at',
      [name, email, id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }
    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      success: false,
      error: 'Database error'
    });
  }
});

// 5. DELETE /users/:id - Supprimer un utilisateur
app.delete('/users/:id', async (req, res) => {
  const id = parseInt(req.params.id);
  try {
    const result = await pool.query(
      'DELETE FROM users WHERE id = $1 RETURNING id',
      [id]
    );
    if (result.rowCount === 0) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }
    res.json({
      success: true,
      message: 'User deleted successfully'
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({
      success: false,
      error: 'Database error'
    });
  }
});

// Endpoint metrics Prometheus
app.get('/metrics', async (req, res) => {
  try {
    res.set('Content-Type', client.register.contentType);
    res.end(await client.register.metrics());
  } catch (err) {
    res.status(500).end(err);
  }
});

// Démarrage du serveur
const PORT = process.env.PORT || 3000;

(async () => {
  try {
    await waitForDb();
    app.listen(PORT, () => {
      console.log(`✅ Users service listening on port ${PORT}`);
      console.log(`📊 Metrics available at http://localhost:${PORT}/metrics`);
      console.log(`❤️  Health check at http://localhost:${PORT}/health`);
    });
  } catch (err) {
    console.error('Failed to start app:', err);
    process.exit(1);
  }
})();