'use strict';

const fs = require('fs');
const http = require('http');
const { safeTokenEqual } = require('./identity');

function parseProperties(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const values = {};
  for (const [index, rawLine] of raw.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const splitAt = line.indexOf('=');
    if (splitAt < 1) throw new Error(`Invalid api.properties line ${index + 1}: expected key=value`);
    const key = line.slice(0, splitAt).trim();
    const value = line.slice(splitAt + 1).trim();
    if (Object.hasOwn(values, key)) throw new Error(`Duplicate api.properties property: ${key}`);
    values[key] = value;
  }
  const allowed = new Set(['api-port','allow-list','api-name','custom-consents','database-host','database-port','database-name','database-user','database-pool-size']);
  for (const key of Object.keys(values)) if (!allowed.has(key)) throw new Error(`Unsupported api.properties property: ${key}`);
  const int = (key, fallback, min, max) => {
    const value = values[key] === undefined || values[key] === '' ? fallback : Number(values[key]);
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`Invalid ${key}; expected integer ${min}-${max}`);
    return value;
  };
  const bool = (key, fallback) => {
    const value = values[key] === undefined ? fallback : values[key].toLowerCase();
    if (value !== 'true' && value !== 'false') throw new Error(`Invalid ${key}; expected true or false`);
    return value === 'true';
  };
  const string = (key, fallback, max) => {
    const value = values[key] === undefined ? fallback : values[key];
    if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`Invalid ${key}; expected a non-empty string up to ${max} characters`);
    return value.trim();
  };
  return {
    port: int('api-port', 3000, 1, 65535),
    allowList: bool('allow-list', false),
    apiName: string('api-name', 'FutureBridge', 120),
    customConsents: bool('custom-consents', true),
    databaseHost: string('database-host', 'futurebridge-mariadb', 255),
    databasePort: int('database-port', 3306, 1, 65535),
    databaseName: string('database-name', 'futurebridge', 64),
    databaseUser: string('database-user', 'futurebridge', 128),
    databasePoolSize: int('database-pool-size', 10, 1, 100)
  };
}

function sendJson(res, status, body, extraHeaders = null) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [key, value] of Object.entries(extraHeaders)) {
      if (value !== undefined && value !== null) headers[key] = String(value);
    }
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

function readJson(req, options = {}) {
  const maxBytes = Number.isInteger(options?.maxBytes) && options.maxBytes > 0 ? options.maxBytes : 1024 * 1024;
  return new Promise((resolve, reject) => {
    const contentLength = Number(req.headers?.['content-length']);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      const err = new Error('Request body too large');
      err.code = 'PAYLOAD_TOO_LARGE';
      err.statusCode = 413;
      reject(err);
      if (typeof req.resume === 'function') req.resume();
      return;
    }
    let body = '';
    let size = 0;
    let settled = false;
    req.on('data', chunk => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        settled = true;
        const err = new Error('Request body too large');
        err.code = 'PAYLOAD_TOO_LARGE';
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      body += chunk;
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try { resolve(JSON.parse(body)); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', err => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function bearerToken(req) {
  const raw = String(req.headers.authorization || '');
  if (raw.length < 8 || raw.slice(0, 6).toLowerCase() !== 'bearer') return '';
  const ch = raw.charCodeAt(6);
  if (ch !== 32 && ch !== 9) return '';
  return raw.slice(7).trim();
}

function authorized(req, token) {
  return !!token && safeTokenEqual(bearerToken(req), token);
}

function createWebDashboardProxy(webDashboardUrl, stripPrefix = '') {
  return function proxyToWebDashboard(req, res) {
    if (!webDashboardUrl) return false;
    const target = new URL(req.url, webDashboardUrl);
    let forwardPath = target.pathname;
    if (stripPrefix && (forwardPath === stripPrefix || forwardPath.startsWith(stripPrefix + '/'))) {
      forwardPath = forwardPath.slice(stripPrefix.length) || '/';
    }
    const proxyReq = http.request({
      hostname: target.hostname,
      port: target.port || 80,
      path: forwardPath + target.search,
      method: req.method,
      headers: {
        ...req.headers,
        host: target.host,
        'x-forwarded-host': req.headers.host || '',
        'x-forwarded-proto': req.headers['x-forwarded-proto'] || (req.socket?.encrypted ? 'https' : 'http'),
        ...(stripPrefix ? { 'x-forwarded-prefix': stripPrefix } : {})
      }
    }, proxyRes => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    });
    proxyReq.on('error', () => {
      if (!res.headersSent) {
        sendJson(res, 502, { error: 'web_dashboard_unavailable', message: 'FutureBridge web dashboard is starting or unavailable.' });
      }
    });
    req.pipe(proxyReq);
    return true;
  };
}

module.exports = {
  parseProperties,
  sendJson,
  readJson,
  bearerToken,
  authorized,
  createWebDashboardProxy
};
