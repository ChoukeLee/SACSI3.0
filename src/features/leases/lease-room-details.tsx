import { leaseTenantDisplayName } from "./lease-display-model";
import { Plus } from "lucide-react";
import type { Locale } from "@/lib/i18n";
import { dictionaries } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { RightDrawer } from "@/components/ui/operational";
import type { LeaseContractRow, CustomerRow } from "@/types/database";
import {
  leaseRoomOccupancyLabel,
  leaseRoomFloorLabel,
  leaseRecordPeriodLabel,
} from "./lease-room-overview";
import { buildLeaseRecordOverview, type LeaseRoomOverviewRow } from "./lease-room-overview-model";
import styles from "./lease-workbench.module.css";

export function LeaseRoomHistory({
  locale,
  leaseRecordRows,
  unitId,
  previewId,
  saving,
  openDetail,
}: {
  locale: Locale;
  leaseRecordRows: ReturnType<typeof buildLeaseRecordOverview>;
  unitId: string;
  previewId?: string | null;
  saving: boolean;
  openDetail: (id: string) => void;
}) {
  return (
    <section
      className={styles.roomRecords}
      aria-label={locale === "zh" ? "本房租赁历史" : "Historique des locations du lot"}
    >
      <h3 className="mb-3 text-sm font-semibold">
        {locale === "zh" ? "本房租赁历史" : "Historique des locations du lot"}
      </h3>
      <p>
        {locale === "zh"
          ? "每次租赁分别保存。选择记录查看对应资料、已有收付款及账务。"
          : "Chaque location est conservée séparément. Sélectionnez un dossier pour consulter ses données, paiements et comptes."}
      </p>
      {leaseRecordRows
        .filter((row) => row.unit.id === unitId)
        .map((row) => (
          <button
            key={row.id}
            type="button"
            data-room-record-id={row.id}
            aria-pressed={row.id === previewId}
            disabled={saving}
            onClick={() => openDetail(row.id)}
          >
            <span>
              {leaseTenantDisplayName(row.unit, row.customer?.name) ??
                (locale === "zh" ? "租客待登记" : "Locataire à compléter")}
            </span>
            <small>
              {leaseRecordPeriodLabel(row.contract, locale)} ·{" "}
              {row.contract.status === "expired"
                ? locale === "zh"
                  ? "已过期"
                  : "Expiré"
                : row.historical
                  ? locale === "zh"
                    ? "历史租赁"
                    : "Ancienne location"
                  : locale === "zh"
                    ? "当前租赁"
                    : "Location actuelle"}
            </small>
          </button>
        ))}
    </section>
  );
}
export function LeaseAssetDetail({
  selectedAssetRow,
  customers,
  locale,
  openNew,
  onClose,
  openDetail,
  canCreate,
  formatRent,
}: {
  selectedAssetRow: LeaseRoomOverviewRow;
  customers: CustomerRow[];
  locale: Locale;
  openNew: (unitId: string) => void;
  onClose: () => void;
  openDetail: (id: string) => void;
  canCreate: boolean;
  formatRent: (contract: LeaseContractRow) => string;
}) {
  const t = dictionaries[locale].leases;
  return (
    <RightDrawer
      open
      title={`${selectedAssetRow.building?.display_name ?? ""} · ${selectedAssetRow.unit.unit_no}`}
      subtitle={locale === "zh" ? "房源资料" : "Dossier du lot"}
      onClose={onClose}
    >
      <dl className={styles.assetFacts}>
        <div>
          <dt>{locale === "zh" ? "使用状态" : "État d’utilisation"}</dt>
          <dd>{leaseRoomOccupancyLabel(selectedAssetRow, locale)}</dd>
        </div>
        <div>
          <dt>{locale === "zh" ? "楼层" : "Étage"}</dt>
          <dd>{leaseRoomFloorLabel(selectedAssetRow.unit, locale)}</dd>
        </div>
        <div>
          <dt>{locale === "zh" ? "面积" : "Surface"}</dt>
          <dd>
            {selectedAssetRow.unit.area_sqm == null ? "—" : `${selectedAssetRow.unit.area_sqm} m²`}
          </dd>
        </div>
        <div>
          <dt>{locale === "zh" ? "户型" : "Disposition"}</dt>
          <dd>{selectedAssetRow.unit.layout || "—"}</dd>
        </div>
      </dl>
      <p className={styles.assetNote}>
        {selectedAssetRow.conflict
          ? locale === "zh"
            ? "同一房源有多条待核租赁记录，请逐条查看，暂不自动选择租客或累计欠款。"
            : "Plusieurs locations sont à vérifier. Consultez-les séparément ; aucun locataire ni solde n’est choisi automatiquement."
          : locale === "zh"
            ? "当前没有可确认的在用租赁。房源状态按已登记资料显示；可继续查看历史记录。"
            : "Aucune location en cours n’est confirmée. L’état suit les données enregistrées ; l’historique reste consultable."}
      </p>
      {selectedAssetRow.records.length ? (
        <section className={styles.assetRecords}>
          <h2>{locale === "zh" ? "已有租赁记录" : "Locations enregistrées"}</h2>
          {selectedAssetRow.records.map((record) => (
            <button type="button" key={record.id} onClick={() => openDetail(record.id)}>
              <strong>
                {customers.find((customer) => customer.id === record.customer_id)?.name ??
                  (locale === "zh" ? "租客待登记" : "Locataire à compléter")}
              </strong>
              <span>{leaseRecordPeriodLabel(record, locale)}</span>
              <span>
                {t.contractStatus[record.status]} · {formatRent(record)}
              </span>
            </button>
          ))}
        </section>
      ) : null}
      {canCreate ? (
        <Button
          className="mt-5 w-full"
          onClick={() => {
            void openNew(selectedAssetRow.unit.id);
          }}
        >
          <Plus className="size-4" />
          {locale === "zh" ? "登记租赁" : "Enregistrer une location"}
        </Button>
      ) : null}
    </RightDrawer>
  );
}
