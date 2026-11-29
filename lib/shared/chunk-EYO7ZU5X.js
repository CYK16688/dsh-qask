// ../workbench-ui/src/browser-storage.ts
var override;
function setBrowserStorage(storage) {
  override = storage;
}
function browserStorage() {
  return override ?? globalThis.localStorage;
}

export {
  setBrowserStorage,
  browserStorage
};
