// ../workbench-core/src/test-evidence.ts
var TEST_CHECKOUT_RECORD = "plugin:dsh-multipane/test-checkout";
function verifiedTestStatus(test) {
  if (test.status !== "passed" && test.status !== "failed") return test.status;
  const code = test.provenance?.exitCode;
  return test.provenance?.standalone && typeof code === "number" && Number.isSafeInteger(code) && (test.status === "passed" ? code === 0 : code > 0 && code <= 255) ? test.status : "reported";
}

export {
  TEST_CHECKOUT_RECORD,
  verifiedTestStatus
};
