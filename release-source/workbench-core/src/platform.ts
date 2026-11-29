/**
 * The platform name used in user-facing text and generated Git commit messages.
 *
 * The shared core must never hard-code one host's name: the same build runs under
 * DSH today and pi tomorrow. Each adapter sets its own name at startup, so DSH
 * users keep seeing "DSH" while pi users see "Pi". The neutral fallback exists so
 * a new host never displays another platform's name by accident.
 */
let configured: string | undefined

export function setPlatformName(name: string | undefined): void {
  configured = typeof name === 'string' && name.trim() ? name.trim() : undefined
}

export function platformName(): string {
  return configured ?? '宿主'
}
