/** Read an optional Cordis service and support plain host adapters. */
export function optionalDshService(scope: { get?(key: string): unknown } | undefined, key: string): any {
  if (!scope) return
  try {
    return scope.get?.(key) ?? Reflect.get(scope, key)
  } catch (error) {
    // A Cordis property read can throw after get() returns undefined. Only
    // handle absence for this key, so failures inside a provider still surface.
    if (error instanceof Error && (error.message === `cannot get property "${key}" without inject` ||
        error.message === `cannot get required service "${key}" in inactive context`)) return
    throw error
  }
}
