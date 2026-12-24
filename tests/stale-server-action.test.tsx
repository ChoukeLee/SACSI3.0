// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { StaleActionRecovery } from "@/components/stale-action-recovery";
import { isStaleServerAction, reloadCurrentDocument } from "@/lib/stale-server-action";

vi.mock("@/lib/stale-server-action", async (original) => ({
  ...(await original<typeof import("@/lib/stale-server-action")>()),
  reloadCurrentDocument: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  'Server Action "60e93553af1ae227281e8575e4cd02d02adaf8dc5e" was not found on the server.\nRead more: https://nextjs.org/docs/messages/failed-to-find-server-action',
  'Failed to find Server Action "abc". This request might be from an older or newer deployment.',
])("recognizes a missing deployed action: %s", (message) => {
  expect(isStaleServerAction(message)).toBe(true);
  expect(isStaleServerAction(new Error(message))).toBe(true);
});

it.each([
  undefined,
  null,
  {},
  "Failed to fetch",
  "dailyPaymentUnknown",
  "operationForbidden",
  "Booking was not found on the server",
  "Server Action rejected the amount",
])("keeps network, finance and permission failures separate: %s", (message) =>
  expect(isStaleServerAction(message)).toBe(false),
);

it.each(["zh", "fr"] as const)(
  "reloads only when requested, without replaying actions (%s)",
  async (locale) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<StaleActionRecovery locale={locale} />));
      expect(reloadCurrentDocument).not.toHaveBeenCalled();
      expect(host.textContent).toContain(
        locale === "zh" ? "不会自动重做操作" : "ne répète aucune opération",
      );
      const button = host.querySelector("button")!;
      expect(button.type).toBe("button");
      await act(async () => button.click());
      expect(reloadCurrentDocument).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  },
);
