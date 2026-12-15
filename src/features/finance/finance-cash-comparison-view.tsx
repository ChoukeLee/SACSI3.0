"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeftRight } from "lucide-react";
import { directionDisplayLabel, financialBusinessLabel } from "@/lib/display-labels";
import type { Locale } from "@/lib/i18n";
import {
  cashDirections,
  type CashComparison,
  type ComparisonReason,
} from "./finance-cash-comparison";
import styles from "./finance-cash-comparison.module.css";

const reasons: Record<ComparisonReason, [string, string]> = {
  matched: ["收付与分录均在本期", "Paiement et écriture sur la période"],
  shifted: ["本期收付，分录在其他期间", "Paiement ici, écriture hors période"],
  operating: ["经营收付计入实际收支", "Mouvement d’actif comptabilisé"],
  noncash: ["非现金抵扣或作废分录", "Compensation ou écriture neutralisée"],
  reversed: ["冲正或被冲正", "Contrepassation ou paiement annulé"],
  unlinked: ["分录未关联付款", "Écriture sans paiement lié"],
  journalOnly: [
    "仅见当期分录，核对付款日期与凭证",
    "Écriture seule, vérifier date et justificatif",
  ],
  multipleBuildings: ["跨楼合款，未拆分实收", "Paiement multi-bâtiments non ventilé"],
  review: ["付款依据不完整或不一致", "Paiement à vérifier"],
  duplicate: ["已通过关联收付计入", "Déjà compté via une opération liée"],
  pending: ["经营记录待核", "Mouvement d’actif à vérifier"],
  voided: ["经营记录已作废", "Mouvement d’actif invalidé"],
};

export function CashComparisonView({
  locale,
  href,
  comparison,
  building,
  filtered = false,
}: {
  locale: Locale;
  href: string;
  comparison?: CashComparison | null;
  building?: string;
  filtered?: boolean;
}) {
  const zh = locale === "zh";
  const t = (a: string, b: string) => (zh ? a : b);
  const label = t("收支与分录核对", "Rapprocher paiements et écritures");
  if (comparison === undefined)
    return (
      <Link className={styles.link} prefetch={false} scroll={false} href={href}>
        <ArrowLeftRight size={15} aria-hidden="true" />
        {filtered
          ? t(
              "清除明细筛选并核对整段收支",
              "Retirer les filtres de détail et rapprocher la période",
            )
          : label}
      </Link>
    );
  return (
    <section className={styles.panel} aria-label={label}>
      <header className={styles.row}>
        <h2>{label}</h2>
        <Link className={styles.link} prefetch={false} scroll={false} href={href}>
          {t("收起", "Fermer")}
        </Link>
      </header>
      {comparison === null ? (
        <p role="alert">
          {t(
            "未取得完整且一致的核对数据。请刷新或缩短日期范围，暂不显示差额。",
            "Données incomplètes ou incohérentes. Actualisez ou réduisez la période. Écart indisponible.",
          )}
        </p>
      ) : (
        <ComparisonDetails key={href} locale={locale} data={comparison} building={building} />
      )}
    </section>
  );
}

const pageSize = 15;
function ComparisonDetails({
  data,
  locale,
  building,
}: {
  data: CashComparison;
  locale: Locale;
  building?: string;
}) {
  const zh = locale === "zh";
  const t = (a: string, b: string) => (zh ? a : b);
  const number = new Intl.NumberFormat(zh ? "zh-CN" : "fr-FR", { maximumFractionDigits: 2 });
  const amount = (value: number | null) => (value === null ? "—" : number.format(value));
  const contribution = (xof: number | null, currency: string, native?: number) =>
    native != null ? `${amount(native)} ${currency}` : xof == null ? "—" : `${amount(xof)} XOF`;
  const [filter, setFilter] = useState("different");
  const [page, setPage] = useState(1);
  const changed = data.lines.filter((line) => line.reason !== "matched" || line.currency !== "XOF");
  const available = new Set(data.lines.map((line) => line.reason));
  const filtered =
    filter === "different"
      ? changed
      : filter === "all"
        ? data.lines
        : data.lines.filter((line) => line.reason === filter);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, pages);
  const visible = filtered.slice((current - 1) * pageSize, current * pageSize);
  const columns = [
    ["journal", t("登记分录", "Écritures")],
    ["payments", t("已核付款", "Paiements justifiés")],
    ["operations", t("经营收付补充", "Autres mouvements d’actifs")],
    ["actual", t("实际收支", "Mouvements réels")],
    ["difference", t("实际 − 登记", "Réel − inscrit")],
  ] as const;
  return (
    <>
      <p>
        SACSI · {building || t("全部授权资产", "Tous les actifs autorisés")} · {data.dateFrom} —{" "}
        {data.dateTo} · {t("按记账币种分别核对", "Rapprochement par devise comptabilisée")}
      </p>
      <div className={styles.table}>
        <table>
          <thead>
            <tr>
              <th>{t("方向", "Sens")}</th>
              {columns.map(([key, title]) => (
                <th key={key}>{title}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cashDirections.map((key) => {
              const nativeOnly =
                data.lines.some((line) => line.direction === key && line.currency !== "XOF") &&
                !data.lines.some(
                  (line) =>
                    line.direction === key && (line.cashXof !== null || line.journalXof !== null),
                );
              return (
                <tr key={key}>
                  <th scope="row">XOF · {directionDisplayLabel(key, locale)}</th>
                  {columns.map(([name]) => (
                    <td key={name}>{nativeOnly ? "—" : amount(data[name][key])}</td>
                  ))}
                </tr>
              );
            })}
            {data.native.map((row) => (
              <tr key={row.currency + row.direction}>
                <th scope="row">
                  {row.currency} · {directionDisplayLabel(row.direction, locale)}
                </th>
                {columns.map(([name]) => (
                  <td key={name}>{amount(row[name])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        {t(
          "实际收支按收付日计算，包含已核付款和去重后的经营收付。分录按登记日计算。原币未折算时单列，横线表示未计入。",
          "Les paiements justifiés et les mouvements d’actifs dédoublonnés suivent la date de règlement. Le journal suit la date d’écriture. Devises non converties à part. Un tiret signifie hors total.",
        )}
      </p>
      <div className={styles.row}>
        <label>
          {t("追溯", "Détail")}
          <select
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setPage(1);
            }}
          >
            <option value="different">
              {t("差异、排除与原币", "Écarts, exclusions et devises")}
            </option>
            <option value="all">{t("所有来源", "Toutes les sources")}</option>
            {Array.from(available).map((reason) => (
              <option key={reason} value={reason}>
                {reasons[reason][zh ? 0 : 1]}
              </option>
            ))}
          </select>
        </label>
        <span aria-live="polite">
          {filtered.length} {t("条来源记录", "lignes sources")}
        </span>
      </div>
      {visible.length === 0 ? (
        <p>{t("当前筛选没有来源记录。", "Aucune ligne pour cette sélection.")}</p>
      ) : (
        <div className={styles.records}>
          {visible.map((line) => (
            <details key={line.id}>
              <summary>
                <span>
                  {line.asset || financialBusinessLabel(line.category, locale)} ·{" "}
                  {reasons[line.reason][zh ? 0 : 1]}
                </span>
                <strong>
                  {amount(line.amount)} {line.currency}
                </strong>
              </summary>
              <div className={styles.evidence}>
                <span>
                  {directionDisplayLabel(line.direction, locale, line.category)} ·{" "}
                  {financialBusinessLabel(line.category, locale)}
                </span>
                <span>
                  {t("收付日", "Règlement")} {line.cashDate ?? "—"} · {t("实际", "Réel")}{" "}
                  {contribution(line.cashXof, line.currency, line.cashNative)}
                </span>
                <span>
                  {t("登记日", "Écriture")} {line.journalDate ?? "—"} · {t("分录", "Inscrit")}{" "}
                  {contribution(line.journalXof, line.currency, line.journalNative)}
                </span>
                {line.paymentId ? (
                  <span>
                    {t("收付", "Paiement")} ID · {line.paymentId}
                  </span>
                ) : null}
                {line.ledgerId ? (
                  <span>
                    {t("分录", "Écriture")} ID · {line.ledgerId}
                  </span>
                ) : null}
                {line.assetId ? (
                  <Link
                    prefetch={false}
                    href={`${zh ? "" : "/fr"}/units?assetView=operations&operatingAsset=${encodeURIComponent(line.assetId)}`}
                  >
                    {t("查看经营资产", "Voir l’actif")} · {line.id}
                  </Link>
                ) : null}
              </div>
            </details>
          ))}
        </div>
      )}
      {pages > 1 ? (
        <div className={styles.row}>
          <button type="button" disabled={current <= 1} onClick={() => setPage(current - 1)}>
            {t("上一页", "Précédent")}
          </button>
          <span>
            {current} / {pages}
          </span>
          <button type="button" disabled={current >= pages} onClick={() => setPage(current + 1)}>
            {t("下一页", "Suivant")}
          </button>
        </div>
      ) : null}
    </>
  );
}
