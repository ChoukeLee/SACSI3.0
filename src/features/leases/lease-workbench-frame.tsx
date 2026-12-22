import type { ReactNode } from "react";
import type { Locale } from "@/lib/i18n";
import { OperationalPage } from "@/components/ui/operational";
import styles from "./lease-workbench.module.css";

export function LeaseWorkbenchFrame({
  locale,
  action,
  children,
}: {
  locale: Locale;
  action?: ReactNode;
  children: ReactNode;
}) {
  const zh = locale === "zh";
  const title = zh ? "长租" : "Locations longue durée";
  return (
    <OperationalPage
      className={`${styles.workbench} ${styles.leaseHome}`}
      title={title}
      action={action}
    >
      {children}
    </OperationalPage>
  );
}
