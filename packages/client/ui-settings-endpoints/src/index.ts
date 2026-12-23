/**
 * Vendor-neutral Models settings page, node half. The empty apply gives the
 * package a Loader row, from which the client module system serves the browser
 * half. Endpoints are stored in the `llm-pi-ai` row and the default model in
 * the `agent-default-model` row, so this package owns no Host configuration.
 */

/** Host plugin body: this package has no Host behavior. */
export function apply(): void {}
