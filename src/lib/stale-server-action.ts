/** A missing action is a deployment mismatch, not a business validation failure. */
export function isStaleServerAction(error: unknown): boolean {
  const message = error instanceof Error ? error.message : error;
  if (typeof message !== "string") return false;
  return (
    /Server Action\s+["'][^"']+["']\s+was not found on the server/i.test(message) ||
    /Failed to find Server Action\b/i.test(message)
  );
}

/** A router refresh retains the old action imports; reload the document instead. */
export function reloadCurrentDocument(): void {
  window.location.reload();
}
