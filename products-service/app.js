const express = require('express');
const bodyParser = require('body-parser');
const { Pool } = require('pg');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const cors = require('cors');
const client = require('prom-client');
const Joi = require('joi');
require('dotenv').config();

const app = express();
app.use(helmet());
app.use(cors({ origin: 'http://localhost:8080' }));
app.use(bodyParser.json());

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100
});
app.use(limiter);

// Configuration Prometheus
const collectDefaultMetrics = client.collectDefaultMetrics;
collectDefaultMetrics({ timeout: 5000 });

const httpRequestDurationMicroseconds = new client.Histogram({
  name: 'http_request_duration_ms',
  help: 'Duration of HTTP requests in ms',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [50, 100, 200, 300, 500, 1000, 2000]
});

// --- Middleware Security Logger (Module 6) ---
const securityLogger = (req, res, next) => {
  console.log(`[SEC] ${req.ip} -> ${req.method} ${req.path}`);
  next();
};
app.use(securityLogger);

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
    service: 'Products Service',
    version: '1.0.0',
    status: 'running',
    endpoints: {
      'GET /': 'Service info',
      'GET /products': 'List all products',
      'GET /products/:id': 'Get product by id',
      'POST /products': 'Create new product',
      'PUT /products/:id': 'Update product',
      'DELETE /products/:id': 'Delete product',
      'GET /health': 'Health check',
      'GET /metrics': 'Prometheus metrics'
    }
  });
});

// Health check
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    service: 'products-service',
    timestamp: new Date().toISOString(),
    database: 'connected'
  });
});

// 1. GET /products - Liste tous les produits
// 1. GET /products - Liste tous les produits
app.get('/products', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT p.id, p.name, p.price, p.description, p.created_at, c.name as category 
      FROM products p 
      LEFT JOIN categories c ON p.category_id = c.id 
      ORDER BY p.id
    `);
    res.json({
      success: true,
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

// 2. POST /products - Créer un produit
// Validation Schema
const productSchema = Joi.object({
  name: Joi.string().min(3).required(),
  price: Joi.number().positive().required(),
  description: Joi.string().optional(),
  category_id: Joi.number().integer().optional()
});

// 2. POST /products - Créer un produit
app.post('/products', async (req, res) => {
  const { error, value } = productSchema.validate(req.body);
  if (error) {
    return res.status(400).json({
      success: false,
      error: error.details[0].message
    });
  }

  const { name, price, description, category_id } = value;

  try {
    const result = await pool.query(
      'INSERT INTO products (name, price, description, category_id) VALUES ($1, $2, $3, $4) RETURNING *',
      [name, price, description, category_id]
    );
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

// 3. GET /products/:id - Obtenir un produit par ID
app.get('/products/:id', async (req, res) => {
  const id = parseInt(req.params.id);
  try {
    const result = await pool.query('SELECT * FROM products WHERE id = $1', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Product not found'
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

// 4. PUT /products/:id - Mettre à jour un produit
app.put('/products/:id', async (req, res) => {
  const id = parseInt(req.params.id);
  const { name, price, description, category } = req.body;
  try {
    const result = await pool.query(
      'UPDATE products SET name = COALESCE($1, name), price = COALESCE($2, price), description = COALESCE($3, description), category = COALESCE($4, category) WHERE id = $5 RETURNING *',
      [name, price, description, category, id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Product not found'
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

// 5. DELETE /products/:id - Supprimer un produit
app.delete('/products/:id', async (req, res) => {
  const id = parseInt(req.params.id);
  try {
    const result = await pool.query('DELETE FROM products WHERE id = $1 RETURNING id', [id]);
    if (result.rowCount === 0) {
      return res.status(404).json({
        success: false,
        error: 'Product not found'
      });
    }
    res.json({
      success: true,
      message: 'Product deleted successfully'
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
const PORT = process.env.PORT || 4000;

(async () => {
  try {
    await waitForDb();
    app.listen(PORT, () => {
      console.log(`✅ Products service listening on port ${PORT}`);
      console.log(`📊 Metrics available at http://localhost:${PORT}/metrics`);
      console.log(`❤️  Health check at http://localhost:${PORT}/health`);
    });
  } catch (err) {
    console.error('Failed to start app:', err);
    process.exit(1);
  }
})();