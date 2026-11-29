// ../workbench-core/src/data-home.ts
import { AsyncLocalStorage } from "node:async_hooks";
import { homedir } from "node:os";
import { join } from "node:path";
var home = new AsyncLocalStorage();
function workbenchDataHome() {
  return home.getStore() || process.env.DSH_HOME || join(homedir(), ".dsh");
}
function withWorkbenchDataHome(directory, action) {
  return home.run(directory, action);
}

export {
  workbenchDataHome,
  withWorkbenchDataHome
};
