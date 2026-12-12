const assert = require("node:assert/strict");
const test = require("node:test");
const { getSummary } = require("../src/routes/reports");

function fakeRes() {
  return {
    statusCode: 200,
    payload: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
}

test("returns the total for a month that has data", () => {
  const res = fakeRes();
  getSummary({ query: { month: "2026-10" } }, res);

  assert.equal(res.payload.total, "15980.25");
  assert.equal(res.payload.orders, 104);
});

test("does not throw for a month with no data", () => {
  const res = fakeRes();

  assert.doesNotThrow(() => getSummary({ query: { month: "2026-11" } }, res));
});
