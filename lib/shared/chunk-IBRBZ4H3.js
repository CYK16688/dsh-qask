// ../workbench-ui/src/adapters.ts
function browserLink(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  try {
    const url = new globalThis.URL(value);
    if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password) return url.href;
  } catch {
  }
  return null;
}

export {
  browserLink
};
