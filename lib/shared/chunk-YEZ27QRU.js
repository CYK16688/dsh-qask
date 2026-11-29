// ../workbench-core/src/session-deletion-port.ts
var NativeSessionDeleteError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "NativeSessionDeleteError";
  }
};

export {
  NativeSessionDeleteError
};
