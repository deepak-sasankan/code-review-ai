// Thin database wrapper (sample data).
const pool = require("mysql2/promise").createPool({ uri: process.env.DATABASE_URL });
module.exports = { query: async (sql, params) => (await pool.query(sql, params))[0] };
