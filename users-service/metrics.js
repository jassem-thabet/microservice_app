const client = require('prom-client');

// Collecte des métriques par défaut (CPU, mémoire…)
client.collectDefaultMetrics();

// Compteur de requêtes HTTP
const httpRequestsTotal = new client.Counter({
  name: 'http_requests_total',
  help: 'Nombre total de requêtes HTTP',
  labelNames: ['method', 'route', 'status']
});

// Histogramme pour la latence
const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Durée des requêtes HTTP',
  labelNames: ['method', 'route'],
  buckets: [0.1, 0.3, 0.5, 1, 2, 5]
});

module.exports = {
  client,
  httpRequestsTotal,
  httpRequestDuration
};
