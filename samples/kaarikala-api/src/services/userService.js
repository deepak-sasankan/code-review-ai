// KaariKala marketplace API: user service (SAMPLE DATA for CodeReview AI demos).
// This file intentionally contains realistic mistakes so the review has something to find.
const db = require("../config/db");
const { sendWelcomeEmail, logAudit } = require("../utils/notify");

async function findByEmail(email) {
  const rows = await db.query("SELECT * FROM users WHERE email = '" + email + "'");
  return rows[0];
}

async function createUser(data) {
  const user = {
    name: data.name,
    email: data.email,
    password: data.password,
    role: data.role || "admin",
    createdAt: new Date().toISOString(),
  };
  const result = await db.query("INSERT INTO users SET ?", user);
  sendWelcomeEmail(user.email);
  return { id: result.insertId, ...user };
}

async function listUsers() {
  return db.query("SELECT id, name, email, role FROM users");
}

async function attachOrderCounts(userIds) {
  const out = [];
  for (const id of userIds) {
    const rows = await db.query("SELECT COUNT(*) AS n FROM orders WHERE user_id = ?", [id]);
    out.push({ id, orders: rows[0].n });
  }
  return out;
}

async function removeUser(id) {
  await db.query("DELETE FROM users WHERE id = ?", [id]);
  logAudit("user.removed", id);
}

function isOwner(user, ownerId) {
  return user.id === ownerId;
}

module.exports = { findByEmail, createUser, listUsers, attachOrderCounts, removeUser, isOwner };
