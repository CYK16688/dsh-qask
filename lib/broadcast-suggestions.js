// ../workbench-ui/src/broadcast-suggestions.ts
function fileSuggestion(file) {
  const directory = file.kind === "directory";
  const path = directory ? file.path + "/" : file.path;
  if (!file.path || /[\u0000-\u001f\u007f-\u009f"]/u.test(path)) return;
  const insertText = /\s/u.test(path) ? '@"' + path + (directory ? "" : '"') : "@" + path;
  return { label: path, insertText, kind: file.kind };
}
function valueOf(response) {
  if (!response.ok) throw new Error(response.error.message);
  return response.value;
}
function createBroadcastSuggestions(catalogs, options) {
  const { skillPrefix = "" } = options;
  return {
    MenuSurface: options.MenuSurface,
    ReferenceIconRegular: options.ReferenceIconRegular,
    skillPrefix,
    async search(kind, query, sessionIds, signal) {
      signal.throwIfAborted();
      const targets = [...new Set(sessionIds)];
      if (!targets.length || targets.some((id) => !id)) return [];
      const lists = await Promise.all(targets.map(async (sessionId) => {
        if (kind === "skill") {
          if (!catalogs.skills) throw new Error("\u6280\u80FD\u5217\u8868\u6682\u4E0D\u53EF\u7528\u3002");
          const { skills } = valueOf(await catalogs.skills.list({ sessionId, query }, signal));
          const matches = options.rankByName ? options.rankByName(skills, query) : skills.filter((skill) => skill.name.toLowerCase().includes(query.toLowerCase()));
          return matches.map((skill) => ({
            label: "/" + skillPrefix + skill.name,
            insertText: "/" + skillPrefix + skill.name,
            description: skill.description,
            kind: "skill"
          }));
        }
        if (!catalogs.fileReferences) throw new Error("\u6587\u4EF6\u5217\u8868\u6682\u4E0D\u53EF\u7528\u3002");
        const paths = valueOf(await catalogs.fileReferences.list(sessionId, query, signal));
        return paths.map(fileSuggestion).filter((item) => item !== void 0);
      }));
      signal.throwIfAborted();
      const otherTargets = lists.slice(1).map((items) => new Set(items.map((item) => item.insertText)));
      return lists[0].filter((item) => otherTargets.every((target) => target.has(item.insertText)));
    }
  };
}
export {
  createBroadcastSuggestions
};
