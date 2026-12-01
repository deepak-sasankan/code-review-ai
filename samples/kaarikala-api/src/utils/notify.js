// Notification helpers (sample data).
async function sendWelcomeEmail(address) {
  return fetch(process.env.MAIL_API, { method: "POST", body: JSON.stringify({ to: address }) });
}
async function logAudit(event, subject) {
  return fetch(process.env.AUDIT_API, { method: "POST", body: JSON.stringify({ event, subject }) });
}
module.exports = { sendWelcomeEmail, logAudit };
