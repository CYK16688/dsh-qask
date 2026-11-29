// src/native-worktree-input.ts
var SKILL_QUERY_TIMEOUT_MS = 1e4;
var NATIVE_SKILL_WAIT_MS = 500;
function waitFor(work, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
function nativeSkillNames(menu, signal) {
  signal.throwIfAborted();
  const groupOf = () => menu.getSnapshot().groups.find((item) => item.source === "skill");
  const names = (items) => new Set(items?.map((item) => item.name) ?? []);
  const initial = groupOf();
  if (initial?.status !== "pending") return Promise.resolve(names(initial?.items));
  return new Promise((resolve, reject) => {
    let unsubscribe;
    let settled = false;
    function finish(items) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe?.();
      signal.removeEventListener("abort", abort);
      if (signal.aborted) reject(signal.reason);
      else resolve(names(items));
    }
    function read() {
      const group = groupOf();
      if (group?.status !== "pending") finish(group?.items);
    }
    const abort = () => finish();
    const timer = setTimeout(() => finish(groupOf()?.items), NATIVE_SKILL_WAIT_MS);
    signal.addEventListener("abort", abort, { once: true });
    unsubscribe = menu.subscribe(read);
    if (settled) unsubscribe();
    else read();
  });
}
function installNativeWorktreeSkills(inputTriggers, bindingOf, prepare, catalogs, rankByName) {
  const inFlight = /* @__PURE__ */ new WeakMap();
  const restored = /* @__PURE__ */ new WeakSet();
  const lifetime = new AbortController();
  const unregister = inputTriggers.registerSource({
    trigger: "/",
    name: "qask-worktree-skill",
    order: 3,
    showGroupTitle: false,
    async candidates({ sessionId }, { query, signal }) {
      signal.throwIfAborted();
      const binding = bindingOf(sessionId);
      const skills = catalogs.skills;
      if (!binding || !skills || lifetime.signal.aborted) return [];
      const deadline = new AbortController();
      const request = AbortSignal.any([signal, lifetime.signal, deadline.signal]);
      const timeout = setTimeout(() => deadline.abort(), SKILL_QUERY_TIMEOUT_MS);
      try {
        let opening = inFlight.get(binding);
        if (!opening) {
          const restoreDeadline = new AbortController();
          const preparation = AbortSignal.any([lifetime.signal, restoreDeadline.signal]);
          const restoreTimeout = setTimeout(() => restoreDeadline.abort(), SKILL_QUERY_TIMEOUT_MS);
          opening = waitFor(Promise.resolve().then(() => {
            preparation.throwIfAborted();
            return prepare(sessionId, preparation);
          }), preparation).then((success) => {
            if (success && !preparation.aborted) restored.add(binding);
            return success;
          }, (failure) => {
            if (preparation.aborted) return false;
            throw failure;
          }).finally(() => {
            clearTimeout(restoreTimeout);
            inFlight.delete(binding);
          });
          inFlight.set(binding, opening);
        }
        await waitFor(opening, request);
        request.throwIfAborted();
        if (!restored.has(binding) || bindingOf(sessionId) !== binding) return [];
        const [response, existing] = await Promise.all([
          waitFor(skills.list({ sessionId, query }, request), request),
          nativeSkillNames(inputTriggers.sessionOf(binding.ctx).menu, request)
        ]);
        request.throwIfAborted();
        if (!response.ok || bindingOf(sessionId) !== binding) return [];
        const matches = rankByName ? rankByName(response.value.skills, query) : response.value.skills.filter((skill) => skill.name.toLowerCase().includes(query.toLowerCase()));
        return matches.filter((skill) => !existing.has(skill.name));
      } catch (failure) {
        signal.throwIfAborted();
        if (request.aborted) return [];
        throw failure;
      } finally {
        clearTimeout(timeout);
        deadline.abort();
      }
    },
    onPick: ({ candidate }) => ({ text: `/${candidate.name} ` })
  });
  return () => {
    lifetime.abort();
    unregister();
  };
}

export {
  installNativeWorktreeSkills
};
