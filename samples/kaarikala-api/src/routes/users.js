// Express routes (sample data). Clean file: should produce no findings.
const express = require("express");
const { findByEmail } = require("../services/userService");

const router = express.Router();

router.get("/by-email", async (req, res) => {
  const email = String(req.query.email || "").trim().toLowerCase();
  if (!email.includes("@")) return res.status(400).json({ error: "valid email required" });
  const user = await findByEmail(email);
  if (!user) return res.status(404).json({ error: "not found" });
  return res.json({ id: user.id, name: user.name });
});

module.exports = router;
