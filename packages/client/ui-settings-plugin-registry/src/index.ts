/**
 * Plugin registry page, node half. The empty apply gives the package a Loader
 * row, from which the client module system serves the browser half. The value
 * is stored in the `plugin-manager` row, which that plugin registers.
 */

/** Host plugin body: this package has no Host behavior. */
export function apply(): void {}
