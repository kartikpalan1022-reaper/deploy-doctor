const reportsService = require("../services/reports");

function getSummary(req, res) {
  const summary = reportsService.buildSummary(req.query.month);

  // BUG: `buildSummary` returns undefined for months with no data
  // (for example 2026-11). Reading `total` then throws a TypeError and the
  // endpoint answers 500 instead of an empty summary.
  res.json({
    month: summary.month,
    total: summary.total.toFixed(2),
    orders: summary.orders,
  });
}

module.exports = { getSummary };
