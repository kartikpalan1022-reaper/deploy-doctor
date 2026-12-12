/**
 * In-memory monthly revenue, standing in for a database query.
 * Note: some months are missing on purpose. That gap is the bug the agent fixes.
 */
const monthlyReports = [
  { month: "2026-09", total: 12450.5, orders: 87 },
  { month: "2026-10", total: 15980.25, orders: 104 },
  { month: "2026-12", total: 9120.75, orders: 61 },
];

function currentMonth() {
  return new Date().toISOString().slice(0, 7);
}

function buildSummary(month) {
  const selected = month || currentMonth();
  return monthlyReports.find((report) => report.month === selected);
}

module.exports = { buildSummary, currentMonth, monthlyReports };
