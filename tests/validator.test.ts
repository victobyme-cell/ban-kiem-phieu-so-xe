// @ts-nocheck
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

function loadCoreFromIndexHtml() {
  const htmlPath = path.resolve(process.cwd(), "index.html");
  const html = fs.readFileSync(htmlPath, "utf8");
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, "index.html must contain inline <script>");
  const sandbox = { globalThis: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(match[1], sandbox);
  const core = sandbox.__BAN_KIEM_PHIEU_CORE__;
  assert.ok(core, "__BAN_KIEM_PHIEU_CORE__ must be exposed");
  return core;
}

const core = loadCoreFromIndexHtml();
const FIXED_TODAY = new Date(2026, 11, 7); // 07/12/2026

test("index.html is self-contained with zero external scripts or links", () => {
  const html = fs.readFileSync(path.resolve(process.cwd(), "index.html"), "utf8");
  assert.equal(/<script[^>]+src=/i.test(html), false, "No external <script src>");
  assert.equal(/<link[^>]+href=/i.test(html), false, "No external <link href>");
  assert.equal(/https?:\/\//i.test(html), false, "No external http(s) URLs");
});

test("Vietnamese money formatting and numeric parsing", () => {
  assert.equal(core.formatVND(0), "0đ");
  assert.equal(core.formatVND(1850000), "1.850.000đ");
  assert.equal(core.formatVND(-50000), "-50.000đ");

  assert.equal(core.parseNumericInput("1.850.000", false).value, 1850000);
  assert.equal(core.parseNumericInput("1,850,000 đ", false).value, 1850000);
  assert.equal(core.parseNumericInput("1,5", true).value, 1.5);
  assert.equal(core.parseNumericInput("abc", false).valid, false);
});

test("Vietnamese license plate normalization and validation", () => {
  const p1 = core.normalizePlateVN("29a 71955");
  assert.equal(p1.valid, true);
  assert.equal(p1.normalized, "29A-71955");
  assert.equal(p1.key, "29A71955");

  const p2 = core.normalizePlateVN("30f-123.45");
  assert.equal(p2.valid, true);
  assert.equal(p2.normalized, "30F-123.45");
  assert.equal(p2.key, "30F12345");

  const p3 = core.normalizePlateVN("30F12345");
  assert.equal(p3.valid, true);
  assert.equal(p3.key, p2.key, "Dotted and undotted 5-digit plates share canonical vehicle key");

  assert.equal(core.normalizePlateVN("29X-999999").valid, false);
  assert.equal(core.normalizePlateVN("00A-12345").valid, false);
  assert.equal(core.normalizePlateVN("ABC-1234").valid, false);
});

test("Date validation rejects invalid calendar dates and future dates", () => {
  assert.equal(core.parseDateVN("29/02/2026").valid, false);
  assert.equal(core.parseDateVN("31/04/2026").valid, false);
  assert.equal(core.parseDateVN("2026-12-05").valid, false);
  assert.equal(core.parseDateVN("05/12/2026").valid, true);
});

test("All 6 built-in samples produce expected ĐẠT / CHƯA ĐẠT verdicts and reasons", () => {
  const seed = core.createSeedData(FIXED_TODAY);
  const samples = core.createSamples(FIXED_TODAY);
  assert.equal(samples.length, 6);

  const ctx = {
    today: FIXED_TODAY,
    tolerance: 0,
    usedCodes: seed.usedCodes,
    lastOdoByPlate: seed.lastOdoByPlate,
  };

  // Sample 1: Valid -> ĐẠT
  const r1 = core.validateVoucher(samples[0].voucher, ctx);
  assert.equal(r1.passed, true);
  assert.match(r1.copyLine, /^PHIẾU · 000045 · .* · 29A-71955 · Gara Minh Đức · Hoá đơn · 1\.850\.000đ · ĐẠT · /);

  // Sample 2: Duplicate code 000032 -> CHƯA ĐẠT with TRÙNG MÃ
  const r2 = core.validateVoucher(samples[1].voucher, ctx);
  assert.equal(r2.passed, false);
  assert.ok(r2.reasons.some((r) => r.includes("TRÙNG MÃ") && r.includes("000032")));

  // Sample 3: Wrong line math & wrong sum -> CHƯA ĐẠT
  const r3 = core.validateVoucher(samples[2].voucher, ctx);
  assert.equal(r3.passed, false);
  assert.ok(r3.reasons.some((r) => r.includes("Dòng 2")));
  assert.ok(r3.reasons.some((r) => r.includes("lệch tổng ghi trên phiếu")));

  // Sample 4: Bad plate -> CHƯA ĐẠT
  const r4 = core.validateVoucher(samples[3].voucher, ctx);
  assert.equal(r4.passed, false);
  assert.ok(r4.reasons.some((r) => r.includes("Biển số")));

  // Sample 5: Future date -> CHƯA ĐẠT
  const r5 = core.validateVoucher(samples[4].voucher, ctx);
  assert.equal(r5.passed, false);
  assert.ok(r5.reasons.some((r) => r.includes("tương lai")));

  // Sample 6: Unconfirmed quote + odometer rollback -> CHƯA ĐẠT; fixing both -> ĐẠT
  const r6 = core.validateVoucher(samples[5].voucher, ctx);
  assert.equal(r6.passed, false);
  assert.ok(r6.reasons.some((r) => r.includes("Báo giá")));
  assert.ok(r6.reasons.some((r) => r.includes("thấp hơn lần trước")));

  const fixed6 = { ...samples[5].voucher, quoteConfirmed: true, odo: "53.000" };
  const r6Fixed = core.validateVoucher(fixed6, ctx);
  assert.equal(r6Fixed.passed, true);
  assert.match(r6Fixed.copyLine, /Báo giá \(đã xác nhận\)/);
});

test("Tolerance allows small sum discrepancy when configured", () => {
  const seed = core.createSeedData(FIXED_TODAY);
  const sample1 = core.createSamples(FIXED_TODAY)[0].voucher;
  const slightlyOff = { ...sample1, totalPaid: "1.853.000" };

  const strictRes = core.validateVoucher(slightlyOff, {
    today: FIXED_TODAY,
    tolerance: 0,
    usedCodes: seed.usedCodes,
    lastOdoByPlate: seed.lastOdoByPlate,
  });
  assert.equal(strictRes.passed, false);

  const tolerantRes = core.validateVoucher(slightlyOff, {
    today: FIXED_TODAY,
    tolerance: 5000,
    usedCodes: seed.usedCodes,
    lastOdoByPlate: seed.lastOdoByPlate,
  });
  assert.equal(tolerantRes.passed, true);
});

test("CSV parser imports used codes and odometer records", () => {
  const csv = [
    "ma_phieu,ngay,bien_so,km,tong_tien",
    "000099,06/12/2026,29a 71955,56000,1200000",
    "000100",
  ].join("\n");
  const parsed = core.parseUsedCodesCSV(csv);
  assert.equal(parsed.codes.length, 2);
  assert.equal(parsed.codes[0].code, "000099");
  assert.equal(parsed.codes[0].plate, "29A-71955");
  assert.equal(parsed.codes[1].code, "000100");
  assert.equal(parsed.odos.length, 1);
  assert.equal(parsed.odos[0].key, "29A71955");
  assert.equal(parsed.odos[0].km, 56000);
});
