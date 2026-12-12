const express = require("express");
const { getSummary } = require("./src/routes/reports");

const app = express();
const port = Number(process.env.PORT || 4000);

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "demo-reports-api" });
});

app.get("/api/reports/summary", getSummary);

// Development error handler: returns the stack, which is exactly what the
// sandbox needs to capture. A real service would log it and return a generic 500.
app.use((error, _req, res, _next) => {
  res.status(500).json({ error: error.message, stack: error.stack });
});

if (require.main === module) {
  app.listen(port, () => {
    console.log(`demo-reports-api listening on ${port}`);
  });
}

module.exports = { app };
