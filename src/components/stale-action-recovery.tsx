"use client";

import type { Locale } from "@/lib/i18n";
import { reloadCurrentDocument } from "@/lib/stale-server-action";

export function StaleActionRecovery({ locale }: { locale: Locale }) {
  return (
    <div className="space-y-3">
      <p>
        {locale === "zh"
          ? "页面已过期，请重新加载最新版，再核对订单后继续。"
          : "Cette page n’est plus à jour. Rechargez la dernière version, puis vérifiez le séjour avant de continuer."}
      </p>
      <p className="text-xs">
        {locale === "zh"
          ? "重新加载不会自动重做操作；未提交的填写内容需要重新填写。"
          : "Le rechargement ne répète aucune opération. Les modifications non enregistrées devront être saisies à nouveau."}
      </p>
      <button
        type="button"
        className="rounded-md border border-current px-3 py-2 font-medium"
        onClick={reloadCurrentDocument}
      >
        {locale === "zh" ? "重新加载最新版" : "Recharger la dernière version"}
      </button>
    </div>
  );
}
