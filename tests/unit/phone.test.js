import test from "node:test";
import assert from "node:assert/strict";
import { COUNTRY_CODES,splitPhone,joinPhone,normalizePhone,isValidInternationalPhone } from "../../src/lib/phone.js";

test("splits international numbers into a selectable calling code and local number",()=>{
  assert.deepEqual(splitPhone("+44 7700 900123"),{code:"+44",number:"7700900123"});
  assert.deepEqual(splitPhone("+234 801 234 5678"),{code:"+234",number:"8012345678"});
});

test("joins selected calling codes into E.164 phone values",()=>{
  assert.equal(joinPhone("+44","07700 900123"),"+447700900123");
  assert.equal(joinPhone("+1","202 555 0123"),"+12025550123");
  assert.equal(normalizePhone("08012345678"),"+2348012345678");
});

test("offers country calling codes and validates international phone lengths",()=>{
  assert.ok(COUNTRY_CODES.length>=50);
  assert.equal(isValidInternationalPhone("+447700900123"),true);
  assert.equal(isValidInternationalPhone("+12025550123"),true);
  assert.equal(isValidInternationalPhone("12345"),false);
});
