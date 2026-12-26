'use strict';
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('./db');

const JWT_SECRET = process.env.JWT_SECRET || 'dev-only-insecure-secret-change-me';
if (!process.env.JWT_SECRET && process.env.NODE_ENV === 'production') {
  throw new Error('JWT_SECRET must be set in production');
}
if (!process.env.JWT_SECRET) {
  console.warn('[krikbuzz] JWT_SECRET is not set - using an insecure development default.');
}

function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

const getUserStmt = db.prepare('SELECT id, email, name, role, password_hash FROM users WHERE email = ?');
const insertUserStmt = db.prepare('INSERT INTO users (email, name, password_hash, role) VALUES (?, ?, ?, ?)');

function signToken(user) {
  return jwt.sign({ sub: user.id, role: user.role, name: user.name }, JWT_SECRET, { expiresIn: '12h' });
}

function publicUser(u) { return { id: u.id, email: u.email, name: u.name, role: u.role }; }

function signup({ email, password, name }) {
  email = String(email || '').trim().toLowerCase();
  name = String(name || '').trim();
  if (!/^\S+@\S+\.\S+$/.test(email)) throw httpError(400, 'a valid email is required');
  if (String(password || '').length < 8) throw httpError(400, 'password must be at least 8 characters');
  if (!name) throw httpError(400, 'name is required');
  if (getUserStmt.get(email)) throw httpError(409, 'email already registered');
  // Role is ALWAYS 'fan' here. Client-supplied roles are never trusted;
  // admins are created only via the ADMIN_EMAIL/ADMIN_PASSWORD env bootstrap.
  const hash = bcrypt.hashSync(String(password), 10);
  const info = insertUserStmt.run(email, name, hash, 'fan');
  return publicUser({ id: info.lastInsertRowid, email, name, role: 'fan' });
}

function login({ email, password }) {
  const row = getUserStmt.get(String(email || '').trim().toLowerCase());
  if (!row || !bcrypt.compareSync(String(password || ''), row.password_hash)) {
    throw httpError(401, 'invalid credentials');
  }
  return publicUser(row);
}

function authRequired(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'authentication required' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = { id: payload.sub, role: payload.role, name: payload.name };
    next();
  } catch {
    res.status(401).json({ error: 'invalid or expired token' });
  }
}

function adminRequired(req, res, next) {
  if (!req.user || req.user.role !== 'admin') return res.status(403).json({ error: 'admin only' });
  next();
}

// Documented, safe way to get an admin for the demo: set env vars, restart.
async function ensureAdminUser() {
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) return;
  const normalized = email.trim().toLowerCase();
  const existing = getUserStmt.get(normalized);
  if (existing) {
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(existing.id);
    return;
  }
  insertUserStmt.run(normalized, 'Match Admin', bcrypt.hashSync(String(password), 10), 'admin');
  console.log(`[krikbuzz] admin account provisioned: ${normalized}`);
}

module.exports = { signup, login, signToken, authRequired, adminRequired, ensureAdminUser, httpError };
