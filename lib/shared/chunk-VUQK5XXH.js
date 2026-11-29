// ../workbench-core/src/platform.ts
var configured;
function setPlatformName(name) {
  configured = typeof name === "string" && name.trim() ? name.trim() : void 0;
}
function platformName() {
  return configured ?? "\u5BBF\u4E3B";
}

export {
  setPlatformName,
  platformName
};
