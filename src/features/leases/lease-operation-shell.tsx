import type { Locale } from "@/lib/i18n";
import { RightDrawer } from "@/components/ui/operational";

export interface LeaseFormProps<T> {
  locale: Locale;
  closeOperation: () => void;
  saving: boolean;
  error: string;
  setError: (message: string) => void;
  submit: (payload: T) => Promise<void>;
}
export const inputClass =
  "w-full rounded-md border bg-card px-3 py-2 text-sm shadow-sm transition-colors hover:border-border-strong outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/60";
export const labelClass = "block text-xs font-semibold text-muted-foreground mb-1";
export function PanelShell({
  onClose,
  title,
  badge,
  actions,
  children,
}: {
  onClose: () => void;
  title: string;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <RightDrawer open title={title} badge={badge} actions={actions} onClose={onClose}>
      {children}
    </RightDrawer>
  );
}
